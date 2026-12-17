import asyncio
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException

from learning_sessions.repository import Repository
from learning_sessions.schemas import Scope, ScopesView
from learning_sessions.service import Service
from learning_sessions.source_scope import MAX_SOURCE_CHARS, select_source, source_hash, units
from preparation import Create, build_config, create, history, projection
from summary_identity import MaterialIdentity, PrepareSummary, prepare_identity


def test_one_character_over_the_limit_does_not_leave_a_one_character_fragment():
    assert [u['chars'] for u in units('긴' * 12001)] == [6001, 6000]


def test_small_selection_in_a_very_large_stored_material_and_canonical_identity():
    user, course = str(uuid4()), uuid4()
    material = {'id': 'lecture', 'name': '자료', 'markdown': '<!-- p.1 -->\n대상\n<!-- p.2 -->\n이후 내용'}
    _, expected = build_config(user, str(course), material, '1')
    interactive = prepare_identity(PrepareSummary(course_id=course, markdown=material['markdown'], pages='1',
                                   materials=[MaterialIdentity(id='lecture', name='자료')]), user)
    assert expected['summary_identity'] == interactive
    material['markdown'] += 'a' * 2_000_001
    snapshot, config = build_config(user, str(course), material, '1')
    assert snapshot == '<!-- p.1 -->\n대상\n'
    assert config['summary_identity']['source_hash'] == source_hash(material['markdown'])
    assert config['summary_identity']['request_key'] != interactive['request_key']


def test_older_preparations_are_owner_scoped_and_only_expose_labels(monkeypatch):
    user, course = str(uuid4()), uuid4()
    repo = Repository()
    repo.key = 'sb_secret_fixture'
    monkeypatch.setattr(repo, 'available', lambda: None)

    async def request(self, url, *, params, headers):
        assert params['user_id'] == params['artifacts.user_id'] == f'eq.{user}'
        assert params['course_id'] == f'eq.{course}' and params['material_id'] == 'eq.lecture'
        assert params['offset'] == '10' and params['limit'] == '11'
        assert 'source_snapshot' not in params['select']
        return httpx.Response(200, request=httpx.Request('GET', 'https://example.invalid'), json=[
            {'id': str(i), 'created_at': '2026-12-01', 'pages': '1,2', 'source_snapshot': 'hidden',
             'artifacts': [{'kind': 'pack', 'result': 'hidden'}]} for i in range(11)])

    monkeypatch.setattr(httpx.AsyncClient, 'get', request)
    response = asyncio.run(history(course, 'lecture', 10, (user, 'token'), repo))
    assert response['has_more'] and len(response['requests']) == 10
    assert 'hidden' not in str(response)


@pytest.mark.parametrize('prefix', ['', '<!-- p.1 -->\n'])
def test_split_long_units_preserves_original_offsets_and_text(prefix):
    text = prefix + '가' * 9500 + '문장. ' + '🙌' * 25000
    parts = units(text)
    assert len(parts) > 2 and parts[0]['text'].endswith('문장. ')
    assert ''.join(item['text'] for item in parts) == text
    for item in parts:
        assert item['text'] == text[item['start']:item['end']]
        assert item['chars'] == len(item['text']) <= MAX_SOURCE_CHARS
        snapshot, chosen = select_source(text, Scope(type='units', unit_ids=[item['id']]))
        assert chosen == [item] and snapshot == item['text']
    with pytest.raises(HTTPException):
        select_source(text, Scope())


def test_unit_preparation_identity_is_distinct_from_full_or_other_ranges():
    user, course = str(uuid4()), str(uuid4())
    material = {'id': 'lecture', 'name': '교안', 'markdown': '첫 번째\n\n두 번째'}
    first, second = units(material['markdown'])
    _, full = build_config(user, course, material, '')
    snapshot, cfg = build_config(user, course, material, '', [first['id']])
    _, other = build_config(user, course, material, '', [second['id']])
    assert snapshot == first['text']
    assert cfg['pack']['selected_scope'] == {'type': 'units', 'unit_ids': [first['id']]}
    assert len({c['summary_identity']['request_key'] for c in (full, cfg, other)}) == 3
    assert len({c['pack']['preparation_key'] for c in (full, cfg, other)}) == 3
    assert projection({'request': {'id': 'r', 'course_id': course, 'material_id': 'lecture', 'config': other},
                       'source_changed': False, 'artifacts': []})['unit_numbers'] == [2]
    with pytest.raises(ValueError):
        build_config(user, course, material, '1', [first['id']])


def test_stale_source_never_schedules_jobs(monkeypatch):
    monkeypatch.setattr('preparation.durable_enabled', lambda: True)
    repo = AsyncMock()
    repo.material.return_value = {'id': 'm', 'name': '자료', 'markdown': '새 내용'}
    request = Create(id=uuid4(), course_id=uuid4(), material_id='m', kinds=['quiz'],
                     unit_ids=['u0'], source_hash=source_hash('이전 내용'))
    with pytest.raises(HTTPException) as exc:
        asyncio.run(create(request, (str(uuid4()), 'token'), repo))
    assert exc.value.detail['error_code'] == 'SOURCE_CHANGED'
    repo._rpc.assert_not_awaited()


def test_scope_progress_only_reads_recent_matching_source_and_keeps_latest(monkeypatch):
    user, course, session = str(uuid4()), str(uuid4()), str(uuid4())
    material = {'name': '강의', 'markdown': '개념' * 9000}
    repo = Repository()
    repo.key = 'sb_secret_fixture'
    monkeypatch.setattr(repo, 'available', lambda: None)
    monkeypatch.setattr(repo, 'material', AsyncMock(return_value=material))

    async def request(self, url, *, params, headers):
        assert params['pack.user_id'] == params['user_id'] == f'eq.{user}'
        assert params['pack.course_id'] == params['course_id'] == f'eq.{course}'
        assert params['pack.material_id'] == 'eq.lecture'
        assert params['pack.source_hash'] == 'eq.' + source_hash(material['markdown'])
        assert params['select'] == 'id,status,pack:learning_session_packs!inner(selected_scope)'
        return httpx.Response(200, request=httpx.Request('GET', 'https://example.invalid'), json=[
            {'id': session, 'status': 'paused', 'pack': {'selected_scope': {'unit_ids': ['u0']}}},
            {'id': str(uuid4()), 'status': 'completed', 'pack': {'selected_scope': {'unit_ids': ['u0']}}},
        ])

    monkeypatch.setattr(httpx.AsyncClient, 'get', request)
    service = Service(repository=repo)
    response = asyncio.run(service.scopes(user, 'token', course, 'lecture'))
    assert ScopesView.model_validate(response).model_dump(mode='json')['progress'] == [
        {'session_id': session, 'status': 'paused', 'unit_ids': ['u0']},
    ]
    monkeypatch.setattr(repo, '_progress_rows', AsyncMock(side_effect=httpx.ReadTimeout('timeout')))
    response = asyncio.run(service.scopes(user, 'token', course, 'lecture'))
    assert response['progress'] == [] and len(response['units']) == 2
