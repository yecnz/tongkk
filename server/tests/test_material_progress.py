import asyncio
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from learning_sessions.repository import Repository
from learning_sessions.router import get_service, router, session_user


def test_progress_is_scoped_and_never_returns_a_pack(monkeypatch):
    user, course = str(uuid4()), str(uuid4())
    repo = Repository()
    repo.key = "sb_secret_dummy"
    monkeypatch.setattr(repo, "available", lambda: None)

    async def request(self, url, *, params, headers):
        assert params["user_id"] == params["pack.user_id"] == f"eq.{user}"
        assert params["course_id"] == params["pack.course_id"] == f"eq.{course}"
        assert params["order"] == "updated_at.desc,id.desc"
        assert params["select"] == "id,status,pack:learning_session_packs!inner(material_id)"
        return httpx.Response(200, request=httpx.Request("GET", "https://example.invalid"), json=[
            {"id": str(i), "status": status, "pack": {"material_id": material, "source_snapshot": "hidden"}}
            for i, (material, status) in enumerate([("a", "completed"), ("a", "paused"),
                                                     ("a", "active"), ("b", "completed")])
        ])

    monkeypatch.setattr(httpx.AsyncClient, "get", request)
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[session_user] = lambda: (user, "token")
    app.dependency_overrides[get_service] = lambda: type("Service", (), {"repo": repo})()
    response = TestClient(app).get("/learning-sessions/material-progress", params={"course_id": course})
    assert response.status_code == 200
    assert response.json() == {"materials": [{"material_id": "a", "completed": 1, "resume_id": "1"},
                                             {"material_id": "b", "completed": 1, "resume_id": None}],
                               "limited": False}


def test_progress_failure_is_not_empty_history(monkeypatch):
    async def offline(*args, **kwargs):
        raise httpx.ReadTimeout("offline")

    repo = Repository()
    monkeypatch.setattr(repo, "_progress_rows", offline)
    with pytest.raises(HTTPException) as error:
        asyncio.run(repo.material_progress("u", "c"))
    assert error.value.status_code == 503
