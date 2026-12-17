"""The only production persistence path; no local/in-memory fallback."""
import logging
import os

import httpx

from config import SUPABASE_ANON_KEY, SUPABASE_URL
from .errors import fail

log = logging.getLogger(__name__)


class WriteConflict(Exception):
    pass


class Repository:
    def __init__(self):
        self.key = os.getenv("SUPABASE_SECRET_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")

    def available(self):
        if not self.key or not SUPABASE_URL:
            fail("SETUP_REQUIRED", "학습 세션 DB 연결 설정이 필요합니다. 서버 관리자에게 문의해주세요.", 503)

    async def _rpc(self, name: str, payload: dict):
        self.available()
        headers = {"apikey": self.key, "Content-Type": "application/json"}
        if not self.key.startswith("sb_secret_"):
            headers["Authorization"] = f"Bearer {self.key}"
        try:
            async with httpx.AsyncClient(timeout=15) as client:
                res = await client.post(f"{SUPABASE_URL}/rest/v1/rpc/{name}", headers=headers, json=payload)
        except httpx.HTTPError:
            fail("DB_UNAVAILABLE", "학습 기록 서버에 연결하지 못했습니다. 잠시 후 다시 시도해주세요.", 503)
        if res.is_error:
            # Never forward SQL parameters, answer text, or provider responses.
            message = res.json().get("message", "") if "json" in res.headers.get("content-type", "") else ""
            if "LS_GRAPH_CYCLE" in message:
                fail("GRAPH_CYCLE", "선수 관계가 순환하거나 같은 개념과 충돌해요. 연결을 확인해주세요.", 409)
            if "LS_CONFLICT" in message or res.status_code == 409:
                raise WriteConflict()
            if "LS_BUSY" in message:
                fail("WORK_IN_PROGRESS", "진행 중인 AI 작업이 있습니다. 잠시 후 다시 시도해주세요.", 429)
            if "LS_SOURCE_CHANGED" in message:
                fail("SOURCE_CHANGED", "원문이 변경됐습니다. 학습 범위를 다시 선택해주세요.")
            if "LS_NOT_FOUND" in message:
                fail("NOT_FOUND", "자료 또는 학습 세션을 찾을 수 없습니다.", 404)
            # 원인(PGRST205 표 없음, PGRST202 함수 없음 등)은 서버 로그에만 남긴다. 파라미터는 기록하지 않는다.
            code = res.json().get("code", "") if "json" in res.headers.get("content-type", "") else ""
            log.error("Supabase RPC %s failed: status=%s code=%s", name, res.status_code, code)
            fail("DB_UNAVAILABLE", "학습 기록을 처리하지 못했어요. 잠시 후 다시 시도해주세요.", 503)
        # returns void 함수(source_begin 등)는 204 빈 본문을 돌려준다.
        return res.json() if res.content else None

    async def material(self, user: str, token: str, course: str, material: str):
        self.available()
        try:
            async with httpx.AsyncClient(timeout=15) as client:
                res = await client.get(f"{SUPABASE_URL}/rest/v1/materials", params={
                    "select": "id,course_id,user_id,name,markdown", "course_id": f"eq.{course}",
                    "id": f"eq.{material}", "user_id": f"eq.{user}", "limit": "1",
                }, headers={"apikey": SUPABASE_ANON_KEY, "Authorization": f"Bearer {token}"})
        except httpx.HTTPError:
            fail("DB_UNAVAILABLE", "원문을 불러오지 못했습니다.", 503)
        if res.is_error:
            fail("DB_UNAVAILABLE", "원문을 불러오지 못했습니다.", 503)
        rows = res.json()
        if not rows:
            fail("NOT_FOUND", "학습 자료를 찾을 수 없습니다.", 404)
        return rows[0]

    async def _progress_rows(self, user, course, *, material=None, current_hash=None):
        """Only identifiers and progress. Scope both sides of the service-role join."""
        self.available()
        headers = {"apikey": self.key}
        if not self.key.startswith("sb_secret_"):
            headers["Authorization"] = f"Bearer {self.key}"
        column = 'selected_scope' if material is not None else 'material_id'
        params = {
            "select": f"id,status,pack:learning_session_packs!inner({column})",
            "user_id": f"eq.{user}", "course_id": f"eq.{course}",
            "pack.user_id": f"eq.{user}", "pack.course_id": f"eq.{course}",
            "status": "in.(preparing,active,paused,completed)",
            "order": "updated_at.desc,id.desc", "limit": "300",
        }
        if material is not None:
            params.update({"pack.material_id": f"eq.{material}", "pack.source_hash": f"eq.{current_hash}"})
        async with httpx.AsyncClient(timeout=5) as client:
            res = await client.get(f"{SUPABASE_URL}/rest/v1/learning_sessions", params=params, headers=headers)
        res.raise_for_status()
        return res.json()

    async def material_progress(self, user, course):
        try:
            rows = await self._progress_rows(user, course)
            latest = {}
            for row in rows:
                key = row['pack']['material_id']
                state = latest.setdefault(key, {'material_id': key, 'completed': 0, 'resume_id': None})
                if row['status'] == 'completed':
                    state['completed'] += 1
                elif not state['resume_id']:
                    state['resume_id'] = row['id']
            return {'materials': list(latest.values()), 'limited': len(rows) >= 300}
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            fail("DB_UNAVAILABLE", "설명 학습 진행 상태를 불러오지 못했어요.", 503)

    async def range_progress(self, user, course, material, current_hash):
        """Recent activity for one version only. Omit answers and source text."""
        try:
            rows = await self._progress_rows(user, course, material=material, current_hash=current_hash)
            latest = {}
            for row in rows:
                ids = tuple(row["pack"]["selected_scope"].get("unit_ids", []))
                if ids and ids not in latest:
                    latest[ids] = {"session_id": row["id"], "status": row["status"], "unit_ids": list(ids)}
            return list(latest.values())
        except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError):
            # Progress is optional. A failed lookup must not prevent starting.
            log.warning("Learning range progress unavailable")
            return []

    async def load(self, user, session):
        result = await self._rpc("learning_session_read", {"p_user": user, "p_session": session})
        if not result:
            fail("NOT_FOUND", "학습 세션을 찾을 수 없습니다.", 404)
        return result

    async def command(self, user, key):
        return await self._rpc("learning_session_find_command", {"p_user": user, "p_key": key})

    async def cached_pack(self, user, key):
        return await self._rpc("learning_session_cached_pack", {"p_user": user, "p_key": key})

    async def open_pack(self, user, key):
        return await self._rpc("learning_session_open", {"p_user": user, "p_key": key})

    async def listing(self, user, limit):
        return await self._rpc("learning_session_list", {"p_user": user, "p_limit": limit})

    async def save(self, user, bundle, expected_version):
        return await self._rpc("learning_session_write", {
            "p_user": user, "p_bundle": bundle, "p_expected_version": expected_version,
        })

    async def history(self, user, limit):
        return await self._rpc("learning_session_history", {"p_user": user, "p_limit": limit})

    async def history_page(self, user, limit, before_at=None, before_id=None):
        return await self._rpc("learning_session_history_page", {
            "p_user": user, "p_limit": limit,
            "p_before_at": before_at.isoformat() if before_at else None,
            "p_before_id": str(before_id) if before_id else None,
        })
