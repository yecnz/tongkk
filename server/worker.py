"""Durable learning worker. Run separately with: python -m worker [--once]."""
import argparse
import asyncio
import logging
import signal
import time
from fastapi import HTTPException
from learning_sessions.repository import Repository
from learning_sessions.repository import WriteConflict
from learning_sessions.service import Service, concept_for, RetryableOperationError
from learning_sessions.generation import Generator
from workflow import durable_enabled

logger = logging.getLogger('tongkk.worker')


async def run_one(repo=None, generator=None):
    repo = repo or Repository()
    job = await repo._rpc('workflow_claim', {})
    if not job:
        return False
    from usage import request_usage
    usage_token = request_usage.set({'owner': job['user_id'], 'feature': 'learning_' + job['kind'], 'request_id': job['id']})
    feedback, metrics, error = None, {}, None
    try:
        if job['kind'] == 'session':
            error = await Service(repository=repo, generator=generator).run(
                job['user_id'], job['session_id'], job['target_id'], durable=True)
        elif job['kind'] == 'review':
            ctx = await repo._rpc('review_context', {'p_user': job['user_id'], 'p_card': job['review_card_id']})
            entry = next(a for a in ctx['attempts'] if a['id'] == job['target_id'])
            if ctx['source_changed']:
                error = 'SOURCE_CHANGED'
            else:
                from reviews import review_concept
                feedback, metrics = await (generator or Generator()).evaluate(ctx['pack'], review_concept(ctx, entry), entry['answer'])
        elif job['kind'] == 'revision':
            ctx = await repo._rpc('explanation_read', {'p_user': job['user_id'], 'p_id': job['revision_id']})
            r = ctx['revision']
            if ctx['source_changed']:
                error = 'SOURCE_CHANGED'
            else:
                bundle = await repo.load(job['user_id'], r['session_id'])
                item = next(i for i in bundle['items'] if i['id'] == r['item_id'])
                feedback, metrics = await (generator or Generator()).evaluate(bundle['pack'], concept_for(bundle, item), r['answer'])
        elif job['kind'] == 'review_question':
            ctx = await repo._rpc('review_context', {'p_user':job['user_id'],'p_card':job['review_card_id']})
            if ctx['source_changed']:
                error = 'SOURCE_CHANGED'
            else:
                feedback, metrics = await asyncio.wait_for((generator or Generator()).review_question(ctx['pack'],ctx['concept'],[q['content']['question'] for q in ctx.get('questions',[]) if q.get('content')]),timeout=65)
        elif job['kind'] == 'calendar_sync':
            from calendar_integration import fetch_calendar
            feedback = await asyncio.wait_for(fetch_calendar(repo, job), timeout=90)
        elif job['kind'] == 'preparation':
            from preparation import generate_artifact
            feedback, metrics = await asyncio.wait_for(generate_artifact(repo, job), timeout=95)
        else:
            error = 'UNSUPPORTED_JOB'
    except (RetryableOperationError, WriteConflict):
        # No confirmed result was saved. Keep the running lease so workflow_claim
        # retries it after expiry, or records WORKER_EXPIRED at the attempt limit.
        logger.warning('job_retry_pending kind=%s', job['kind'])
        return True
    except HTTPException as exc:
        if exc.status_code == 503:
            logger.warning('job_retry_pending kind=%s', job['kind'])
            return True
        error = 'WORKER_FAILED'
    except Exception as exc:
        error, metrics = getattr(exc, 'error_code', 'WORKER_FAILED'), getattr(exc, 'metrics', {})
        logger.warning('job_failed kind=%s error_type=%s', job['kind'], type(exc).__name__)
    finally:
        request_usage.reset(usage_token)
    if job['kind'] == 'review_question':
        await repo._rpc('review_question_finish', {'p_job':job['id'],'p_token':job['lease_token'],'p_content':feedback,'p_error':error})
        return True
    if job['kind'] == 'calendar_sync':
        await repo._rpc('integration_sync_finish', {'p_job': job['id'], 'p_token': job['lease_token'], 'p_events': feedback, 'p_error': error})
        return True
    await repo._rpc('workflow_complete', {'p_job': job['id'], 'p_token': job['lease_token'],
        'p_feedback': feedback, 'p_metrics': metrics, 'p_error': error})
    return True


async def main(once=False):
    if not durable_enabled():
        raise SystemExit('Set LEARNING_WORKER_ENABLED=true on both API and worker before starting.')
    repo = Repository()
    repo.available()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    next_schedule = 0
    while not stop.is_set():
        try:
            if time.monotonic() >= next_schedule:
                await repo._rpc('workflow_schedule', {})
                next_schedule = time.monotonic() + 30
            processed = await run_one(repo)
        except Exception as exc:
            logger.warning('worker_unavailable error_type=%s', type(exc).__name__)
            processed = False
        if once:
            return
        if not processed:
            try:
                await asyncio.wait_for(stop.wait(), timeout=2)
            except TimeoutError:
                pass


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--once', action='store_true')
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    # 2초마다 도는 일감 확인 요청 로그가 쌓이지 않게 한다. 실패(경고)는 그대로 남는다.
    logging.getLogger('httpx').setLevel(logging.WARNING)
    asyncio.run(main(args.once))
