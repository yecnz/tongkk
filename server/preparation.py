from uuid import UUID
from typing import Literal
import httpx
from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field
from learning_sessions.router import session_user
from learning_sessions.repository import Repository, WriteConflict
from learning_sessions.source_scope import source_hash, select_source, units
from learning_sessions.schemas import Scope
from learning_sessions.service import digest
from learning_sessions.generation import Generator, POLICY_VERSION
from learning_sessions.errors import fail
from summary_identity import PrepareSummary, MaterialIdentity, prepare_identity, normalize_pages
from workflow import durable_enabled
from config import SUPABASE_URL

router = APIRouter(prefix='/preparation-requests', tags=['preparation'])


def repository():
    return Repository()


class Create(BaseModel):
    model_config = ConfigDict(extra='forbid')
    id: UUID
    course_id: UUID
    material_id: str = Field(min_length=1, max_length=1000)
    kinds: list[Literal['summary', 'quiz', 'pack']] = Field(min_length=1, max_length=3)
    pages: str = Field(default='', max_length=1000)
    unit_ids: list[str] = Field(default_factory=list, max_length=100)
    source_hash: str | None = Field(default=None, pattern=r'^[a-f0-9]{64}$')
    regenerate: bool = False


class Action(BaseModel):
    action: Literal['apply', 'discard', 'retry']


def projection(value):
    if not value:
        fail('NOT_FOUND', '준비 작업을 찾을 수 없어요.', 404)
    r = value['request']
    artifacts = []
    for a in value['artifacts']:
        result = a.get('result') or {}
        preview = {'concepts': [c['title'] for c in result.get('content', {}).get('concepts', [])]} if a['kind'] == 'pack' else result
        artifacts.append({**{k: a.get(k) for k in ('id', 'kind', 'status', 'generation', 'error_code', 'applied_id')}, 'preview': preview})
    return {'id': r['id'], 'course_id': r['course_id'], 'material_id': r['material_id'], 'pages': r['config']['pages'],
            'unit_numbers': r['config'].get('unit_numbers'),
            'prepared_pack_key': r['config'].get('pack', {}).get('preparation_key'),
            'source_changed': value['source_changed'], 'artifacts': artifacts}


def build_config(user, course, material, pages, unit_ids=None):
    if unit_ids and pages.strip():
        raise ValueError('페이지 또는 원문 구간 중 하나만 선택해 주세요.')
    normalized = normalize_pages('' if pages.strip().lower() in {'전체', 'all'} else pages, material['markdown'])
    scope = Scope(type='units', unit_ids=unit_ids) if unit_ids else (
        Scope(type='pages', pages=[int(p) for p in normalized.split(',')]) if normalized else Scope())
    snapshot, selected = select_source(material['markdown'], scope)
    scope_value = {'type': 'units', 'unit_ids': [u['id'] for u in selected]}
    full_hash = source_hash(material['markdown'])
    identity = prepare_identity(PrepareSummary(markdown=snapshot, course_id=course, pages=normalized,
        materials=[MaterialIdentity(id=material['id'], name=material['name'])], source_names=[material['name']]),
        user, full_source_hash=full_hash)
    config = {'pages': normalized, 'material_name': material['name'], 'summary_identity': identity}
    if unit_ids:
        # Keep the existing full-source identity and page range format, but
        # never serve a partial paragraph summary from the full-document cache.
        indices = {unit['id']: i for i, unit in enumerate(units(material['markdown']), 1)}
        config['unit_numbers'] = [indices[u['id']] for u in selected]
        identity['generation_config']['unit_numbers'] = config['unit_numbers']
        identity['request_key'] = digest([identity['request_key'], scope_value])
    generator = Generator()
    pack = {'user_id': user, 'course_id': course, 'material_id': material['id'], 'material_name': material['name'],
            'source_hash': full_hash, 'source_snapshot': snapshot, 'source_units': selected, 'selected_scope': scope_value,
            'concept_count': 2, 'content_version': POLICY_VERSION,
            'preparation_key': digest([user, course, material['id'], full_hash, scope_value, 2, generator.model, POLICY_VERSION])}
    return snapshot, {**config, 'pack': pack}


@router.post('')
async def create(request: Create, auth=Depends(session_user), repo=Depends(repository)):
    if not durable_enabled():
        fail('WORKER_REQUIRED', '자료 자동 준비를 사용하려면 학습 워커 설정이 필요해요.', 503)
    material = await repo.material(*auth, str(request.course_id), request.material_id)
    if (request.unit_ids or request.source_hash is not None) and request.source_hash != source_hash(material['markdown']):
        fail('SOURCE_CHANGED', '원문이 변경됐습니다. 준비할 범위를 다시 확인해 주세요.')
    try:
        snapshot, config = build_config(auth[0], str(request.course_id), material, request.pages, request.unit_ids)
    except ValueError as exc:
        fail('INVALID_SCOPE', str(exc), 422)
    key = digest([auth[0], str(request.course_id), request.material_id, source_hash(material['markdown']), config,
                  sorted(set(request.kinds)), str(request.id) if request.regenerate else None])
    config['regenerate'] = request.regenerate
    if request.regenerate:
        # Keep packs referenced by earlier sessions immutable. A retry of this request
        # keeps the same version; a new regeneration gets a fresh cache identity.
        config['pack']['preparation_key'] = digest([config['pack']['preparation_key'], str(request.id)])
    try:
        value = await repo._rpc('preparation_create', {'p_user': auth[0], 'p_id': str(request.id), 'p_course': str(request.course_id),
            'p_material': request.material_id, 'p_hash': source_hash(material['markdown']), 'p_key': key, 'p_snapshot': snapshot,
            'p_config': config, 'p_kinds': sorted(set(request.kinds))})
    except WriteConflict:
        fail('CONFLICT', '준비 요청을 다시 확인해주세요.')
    return projection(value)


@router.get('')
async def listing(course_id: UUID, material_id: str = Query(min_length=1, max_length=1000), auth=Depends(session_user), repo=Depends(repository)):
    values = await repo._rpc('preparation_list', {'p_user': auth[0], 'p_course': str(course_id), 'p_material': material_id})
    return {'requests': [projection(v) for v in values]}


@router.get('/statuses')
async def statuses(course_id: UUID, auth=Depends(session_user), repo=Depends(repository)):
    return {'materials': await repo._rpc('preparation_statuses', {'p_user': auth[0], 'p_course': str(course_id)}) or []}


@router.get('/history')
async def history(course_id: UUID, material_id: str = Query(min_length=1, max_length=1000),
                  offset: int = Query(default=10, ge=0), auth=Depends(session_user), repo=Depends(repository)):
    """List older draft labels without fetching source text or generated content."""
    repo.available()
    headers = {'apikey': repo.key}
    if not repo.key.startswith('sb_secret_'):
        headers['Authorization'] = f'Bearer {repo.key}'
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            res = await client.get(f'{SUPABASE_URL}/rest/v1/preparation_requests', params={
                'select': 'id,created_at,pages:config->>pages,unit_numbers:config->unit_numbers,artifacts:preparation_artifacts(kind)',
                'user_id': f'eq.{auth[0]}', 'artifacts.user_id': f'eq.{auth[0]}',
                'course_id': f'eq.{course_id}', 'material_id': f'eq.{material_id}',
                'order': 'created_at.desc,id.asc', 'limit': '11', 'offset': str(offset),
            }, headers=headers)
        res.raise_for_status()
        rows = res.json()
        return {'requests': [{'id': r['id'], 'created_at': r['created_at'], 'pages': r['pages'],
                              'unit_numbers': r.get('unit_numbers'),
                              'artifacts': [{'kind': a['kind']} for a in r['artifacts']]}
                             for r in rows[:10]], 'has_more': len(rows) > 10}
    except (httpx.HTTPError, ValueError, TypeError, KeyError):
        fail('DB_UNAVAILABLE', '이전 준비 기록을 불러오지 못했어요.', 503)


@router.get('/{request_id}')
async def read(request_id: UUID, auth=Depends(session_user), repo=Depends(repository)):
    return projection(await repo._rpc('preparation_read', {'p_user': auth[0], 'p_id': str(request_id)}))


@router.post('/artifacts/{artifact_id}/actions')
async def action(artifact_id: UUID, request: Action, auth=Depends(session_user), repo=Depends(repository)):
    try:
        result = await repo._rpc('preparation_action', {'p_user': auth[0], 'p_artifact': str(artifact_id), 'p_action': request.action})
    except WriteConflict:
        fail('CONFLICT', '준비 결과가 바뀌었어요. 작업을 다시 확인해주세요.')
    return {'id': result['id'], 'status': result['status'], 'applied_id': result.get('applied_id')}


async def generate_artifact(repo, job):
    ctx = await repo._rpc('preparation_context', {'p_user': job['user_id'], 'p_artifact': job['target_id']})
    if not ctx or ctx['source_changed']:
        raise ValueError('Source changed or deleted')
    r, a = ctx['request'], ctx['artifact']
    if a['status'] != 'queued' or a['generation'] != job['generation']:
        raise ValueError('Work was superseded')
    config = r['config']
    from usage import request_usage
    usage_context = request_usage.get()
    if usage_context:
        usage_context['feature'] = 'preparation_' + a['kind']
    if a['kind'] == 'pack':
        cached = await repo.cached_pack(job['user_id'], config['pack']['preparation_key'])
        if cached and cached['status'] == 'ready' and not config.get('regenerate'):
            return {'reused_id': cached['id'], 'content': cached['content']}, {}
        content, metrics = await Generator().prepare(config['pack'])
        return {'content': content}, metrics
    if a['kind'] == 'summary' and not config.get('regenerate'):
        cached = await repo._rpc('preparation_summary_lookup', {'p_user': job['user_id'], 'p_key': config['summary_identity']['request_key']})
        if cached:
            return cached, {}
    # Reuse the same validated generation entry points as interactive authoring.
    from main import summarize, generate_quiz
    from schemas import SummarizeRequest, QuizRequest
    if a['kind'] == 'summary':
        result = await summarize(SummarizeRequest(markdown=r['source_snapshot'], source_names=[config['material_name']]), _user={'id': job['user_id']})
        if not result.get('result', '').strip():
            raise ValueError('Empty summary')
        return {'content': result['result']}, {}
    result = await generate_quiz(QuizRequest(subject=config['material_name'], count=5, difficulty='보통', question_type='객관식', markdown=r['source_snapshot']), _user={'id': job['user_id']})
    from uuid import uuid4
    return {'questions': [{**q, 'id': str(uuid4()), 'version': 1} for q in result['questions']]}, {}
