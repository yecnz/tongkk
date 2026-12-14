import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from learning_sessions.repository import Repository
from learning_sessions.router import get_service, router, session_user


def test_history_page_has_a_stable_cursor_and_validates_cursor_pairs():
    owner = str(uuid4())
    rows = [dict(id=str(uuid4()), material_name=f'자료 {i}', status='completed', updated_at='2026-12-14T00:00:00Z') for i in range(3)]
    repo = SimpleNamespace(history_page=AsyncMock(return_value=rows))
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[session_user] = lambda: (owner, 'test-token')
    app.dependency_overrides[get_service] = lambda: SimpleNamespace(repo=repo)
    client = TestClient(app)
    page = client.get('/learning-sessions/history?limit=2').json()
    assert len(page['sessions']) == 2
    assert page['next_cursor']['id'] == rows[1]['id']
    repo.history_page.assert_awaited_once_with(owner, 2, None, None)
    repo.history_page.return_value = [rows[2]]
    next_page = client.get('/learning-sessions/history', params={
        'limit': 2, 'before_updated_at': page['next_cursor']['updated_at'], 'before_id': page['next_cursor']['id'],
    }).json()
    assert next_page['sessions'][0]['id'] == rows[2]['id']
    assert next_page['next_cursor'] is None
    assert client.get('/learning-sessions/history', params={'before_id': rows[1]['id']}).status_code == 422
    assert client.get('/learning-sessions/history', params={'before_updated_at': '2026-12-14', 'before_id': rows[1]['id']}).status_code == 422


def test_repository_forwards_owner_and_cursor_without_offset():
    repo = Repository()
    repo._rpc = AsyncMock(return_value=[])
    before = datetime(2026, 12, 14, tzinfo=timezone.utc)
    cursor_id = uuid4()
    asyncio.run(repo.history_page('owner', 30, before, cursor_id))
    repo._rpc.assert_awaited_once_with('learning_session_history_page', {
        'p_user': 'owner', 'p_limit': 30, 'p_before_at': before.isoformat(), 'p_before_id': str(cursor_id),
    })
