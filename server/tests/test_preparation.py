from uuid import uuid4
import asyncio
import copy
from unittest.mock import AsyncMock
from fastapi import HTTPException
from preparation import build_config, projection
from learning_sessions.source_scope import source_hash
import pytest


def test_preparation_uses_real_source_scope_and_identity():
    user, course = str(uuid4()), str(uuid4())
    material = {'id': 'file:100', 'name': '강의', 'markdown': '<!-- p.1 -->\n첫 개념\n<!-- p.2 -->\n둘째 개념'}
    snapshot, config = build_config(user, course, material, '2')
    assert '첫 개념' not in snapshot and '둘째 개념' in snapshot
    assert config['pages'] == '2'
    assert config['pack']['source_hash'] == source_hash(material['markdown'])
    assert config['summary_identity']['source_hash'] == config['pack']['source_hash']
    with pytest.raises(ValueError):
        build_config(user, course, material, '3')


def test_draft_projection_does_not_expose_pack_answers_or_rubrics():
    projected = projection({'request': {'id': 'r', 'course_id': 'c', 'material_id': 'm', 'config': {'pages': ''}, 'source_snapshot': 'private source'},
        'source_changed': False, 'artifacts': [{'id': 'a', 'kind': 'pack', 'status': 'ready', 'result': {'content': {'concepts': [{'title': '개념', 'reference': 'private answer', 'criteria': ['private rubric']}]}}}]})
    assert projected['artifacts'][0]['preview']['concepts'] == ['개념']
    assert 'private' not in str(projected)
    with pytest.raises(HTTPException):
        projection(None)


def test_all_alias_and_long_source_guidance():
    material = {'id': 'm', 'name': '자료', 'markdown': '<!-- p.1 -->\n첫 내용'}
    assert build_config(str(uuid4()), str(uuid4()), material, '전체')[1]['pages'] == ''
    material['markdown'] += '가' * 13000
    with pytest.raises(HTTPException) as error:
        build_config(str(uuid4()), str(uuid4()), material, '')
    assert error.value.status_code == 422
    assert error.value.detail['error_code'] == 'SOURCE_LIMIT'


def test_regeneration_versions_pack_without_mutating_previous_sessions(monkeypatch):
    from preparation import Create, create
    monkeypatch.setattr('preparation.durable_enabled', lambda: True)
    user, course = str(uuid4()), uuid4()
    material = {'id': 'm', 'name': '자료', 'markdown': '<!-- p.1 -->\n개념'}
    payloads = []
    class Repo:
        async def material(self, *args): return material
        async def _rpc(self, name, payload):
            payloads.append(copy.deepcopy(payload))
            return {'request': {'id': payload['p_id'], 'course_id': str(course), 'material_id': 'm', 'config': payload['p_config']},
                    'artifacts': [], 'source_changed': False}
    async def scenario():
        request = Create(id=uuid4(), course_id=course, material_id='m', kinds=['pack'], regenerate=True)
        first = await create(request, (user, 'jwt'), Repo())
        repeat = await create(request, (user, 'jwt'), Repo())
        next_request = request.model_copy(update={'id': uuid4()})
        second = await create(next_request, (user, 'jwt'), Repo())
        assert first['prepared_pack_key'] == repeat['prepared_pack_key']
        assert first['prepared_pack_key'] != second['prepared_pack_key']
        canonical = build_config(user, str(course), material, '')[1]['pack']['preparation_key']
        assert canonical != first['prepared_pack_key']
        assert payloads[0] == payloads[1]
    asyncio.run(scenario())


def test_regenerate_does_not_reuse_cached_pack(monkeypatch):
    from preparation import generate_artifact
    generator = AsyncMock()
    generator.prepare.return_value = ({'concepts': [{'title': '새 내용'}]}, {})
    monkeypatch.setattr('preparation.Generator', lambda: generator)
    repo = AsyncMock()
    repo._rpc.return_value = {'source_changed': False, 'request': {'config': {'regenerate': True, 'pack': {'preparation_key': 'key'}}},
                             'artifact': {'kind': 'pack', 'status': 'queued', 'generation': 1}}
    repo.cached_pack.return_value = {'id': 'old', 'status': 'ready', 'content': {'concepts': [{'title': '이전 내용'}]}}
    result, _ = asyncio.run(generate_artifact(repo, {'user_id': 'user', 'target_id': 'artifact', 'generation': 1}))
    assert result == {'content': {'concepts': [{'title': '새 내용'}]}}
    generator.prepare.assert_awaited_once()
