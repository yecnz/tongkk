import asyncio
from types import SimpleNamespace
from worker import run_one
from fastapi import HTTPException
from learning_sessions.service import RetryableOperationError
from usage import request_usage
import pytest


def test_worker_saves_review_result_with_its_lease():
    calls = []

    class Repo:
        async def _rpc(self, name, params):
            calls.append((name, params))
            if name == 'workflow_claim':
                return {'id': 'job', 'user_id': 'user', 'kind': 'review', 'target_id': 'attempt', 'review_card_id': 'card', 'lease_token': 'lease'}
            if name == 'review_context':
                return {'attempts': [{'id': 'attempt', 'answer': 'my answer'}], 'source_changed': False, 'pack': {}, 'concept': {}}
            return True

    async def evaluate(*args):
        return {'criteria': []}, {'usage': None}

    assert asyncio.run(run_one(Repo(), SimpleNamespace(evaluate=evaluate)))
    finish = calls[-1][1]
    assert finish['p_token'] == 'lease' and finish['p_job'] == 'job'
    assert finish['p_error'] is None
    assert 'my answer' not in str(finish)


def test_worker_does_not_call_model_for_changed_source():
    class Repo:
        async def _rpc(self, name, params):
            if name == 'workflow_claim':
                return {'id': 'j', 'user_id': 'u', 'kind': 'review', 'target_id': 'a', 'review_card_id': 'c', 'lease_token': 'l'}
            if name == 'review_context':
                return {'attempts': [{'id': 'a'}], 'source_changed': True}
            assert params['p_error'] == 'SOURCE_CHANGED'
            return True

    assert asyncio.run(run_one(Repo(), object()))


def test_session_database_outage_keeps_lease_without_acknowledging_success():
    calls = []

    class Repo:
        async def _rpc(self, name, params):
            calls.append(name)
            assert name == 'workflow_claim'
            return {'id': 'j', 'user_id': 'u', 'kind': 'session', 'session_id': 's',
                    'target_id': 'o', 'lease_token': 'l'}

        async def load(self, *_args):
            raise HTTPException(503)

    async def scenario():
        context = {'owner': 'parent'}
        token = request_usage.set(context)
        try:
            assert await run_one(Repo(), object())
            assert request_usage.get() is context
        finally:
            request_usage.reset(token)

    asyncio.run(scenario())
    assert calls == ['workflow_claim']


@pytest.mark.parametrize('outcome', ['MODEL_FAILED', RetryableOperationError()])
def test_worker_preserves_session_failure_or_unconfirmed_persistence(monkeypatch, outcome):
    import worker
    calls = []

    class Repo:
        async def _rpc(self, name, params):
            calls.append((name, params))
            if name == 'workflow_claim':
                return {'id': 'j', 'user_id': 'u', 'kind': 'session', 'session_id': 's',
                        'target_id': 'o', 'lease_token': 'l'}
            return True

    async def run(_self, *_args, durable=False):
        assert durable
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setattr(worker.Service, 'run', run)
    assert asyncio.run(run_one(Repo(), object()))
    if isinstance(outcome, Exception):
        assert len(calls) == 1
    else:
        assert calls[-1][0] == 'workflow_complete'
        assert calls[-1][1]['p_error'] == 'MODEL_FAILED'
