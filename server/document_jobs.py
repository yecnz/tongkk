"""Private, durable document conversion jobs with a bounded single worker.

Router integration::
    create_document_jobs_router(require_api_user, process_document,
        validate_callback=validate_content, read_limit=upload_limit,
        config_fingerprint=pipeline_fingerprint)

``validate_callback(bytes, suffix)`` validates content; ``read_limit(suffix)``
returns the maximum upload bytes. ``process_document(path, suffix, progress)`` is
async and owns the shared conversion limiter; progress accepts a dict or keyword
arguments from any processing thread. The job worker must not acquire that same
limiter again, because a nested acquisition would deadlock with a one-slot limit.
The result is ``{markdown: str, analysis: dict}``; analysis.status == "partial"
retains the source for a retry using the processor's page/stage caches.

No directories, databases, tasks, or file locks are created at import time.
The default *.local directory is already excluded by the repository .gitignore.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool

from usage import request_usage

logger = logging.getLogger("tongkk.document_jobs")
_TERMINAL = ("completed", "partial", "failed")
_SUFFIX = re.compile(r"^\.[a-z0-9]{1,10}$")
_SOURCE = re.compile(r"^[a-f0-9]{32}\.source\.[a-z0-9]{1,10}$")
_EXTENSIONS = {".pdf", ".ppt", ".pptx", ".docx", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"}
_INTERRUPTED = "서버가 재시작되어 분석이 중단됐어요. 재시도하면 저장된 분석부터 이어갑니다."
_FAILED = "문서 분석을 완료하지 못했어요. 잠시 후 재시도해 주세요."


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError:
        value = default
    return min(maximum, max(minimum, value))


def _progress(values: dict[str, Any] | None = None) -> dict[str, Any]:
    values = values or {}

    def count(key):
        value = values.get(key, 0)
        return min(1_000_000, max(0, value)) if isinstance(value, int) else 0

    stage = values.get("stage", "preparing")
    if stage not in {"preparing", "basic", "detail", "verify", "complete"}:
        stage = "preparing"
    return {"stage": stage,
            "completed": count("completed"), "total": count("total"),
            "detail": count("detail"), "verified": count("verified")}


class DocumentJobs:
    def __init__(self, process_document, *, config_fingerprint: Callable[[], str],
                 storage_dir: Path | str | None = None, max_pending: int | None = None,
                 ttl_seconds: int | None = None, runner=None, clock=time.time):
        self.process_document = process_document
        self.config_fingerprint = config_fingerprint
        self.root = Path(storage_dir or os.getenv("DOCUMENT_JOBS_DIR")
                         or Path(__file__).resolve().parent / "document_jobs.local").resolve()
        self.max_pending = max_pending if max_pending is not None else _env_int("DOCUMENT_JOBS_MAX_PENDING", 5, 1, 100)
        self.ttl = ttl_seconds if ttl_seconds is not None else _env_int("DOCUMENT_JOBS_TTL_SECONDS", 86400, 60, 604800)
        if self.max_pending < 1 or self.ttl < 1:
            raise ValueError("Job limits must be positive")
        self.runner, self.clock = runner, clock
        self.task: asyncio.Task | None = None
        self._ready = False
        self._stopping = False

    def _open_connection(self):
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        sources = self.root / "sources"
        if sources.is_symlink():
            raise ValueError("Source directory cannot be a symbolic link")
        sources.mkdir(mode=0o700, exist_ok=True)
        connection = sqlite3.connect(self.root / "jobs.sqlite3", timeout=10)
        connection.row_factory = sqlite3.Row
        if not self._ready:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute("""CREATE TABLE IF NOT EXISTS document_jobs (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, digest TEXT NOT NULL,
                fingerprint TEXT NOT NULL, suffix TEXT NOT NULL, status TEXT NOT NULL,
                progress TEXT NOT NULL, result TEXT, error TEXT, created_at REAL NOT NULL,
                updated_at REAL NOT NULL, expires_at REAL,
                UNIQUE(owner, digest, fingerprint))""")
            connection.execute("""CREATE TABLE IF NOT EXISTS document_job_contexts (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, job_id TEXT NOT NULL,
                content TEXT NOT NULL)""")
            connection.commit()
            self._ready = True
        return connection

    @contextmanager
    def _connect(self):
        connection = self._open_connection()
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def _source(self, job_id: str, suffix: str) -> Path:
        # Database values never become arbitrary filesystem paths.
        try:
            if uuid.UUID(hex=job_id).hex != job_id:
                raise ValueError
        except (ValueError, AttributeError):
            raise ValueError("Invalid job id") from None
        if not _SUFFIX.fullmatch(suffix):
            raise ValueError("Invalid document suffix")
        sources = self.root / "sources"
        if sources.is_symlink():
            raise ValueError("Source directory cannot be a symbolic link")
        path = sources / f"{job_id}.source{suffix}"
        if path.is_symlink() or path.parent.resolve() != sources.resolve():
            raise ValueError("Invalid document source")
        return path

    @staticmethod
    def _snapshot(row) -> dict[str, Any]:
        snapshot = {"id": row["id"], "status": row["status"],
                    "progress": json.loads(row["progress"]),
                    "created_at": row["created_at"], "updated_at": row["updated_at"],
                    "expires_at": row["expires_at"], "retryable": row["status"] in ("partial", "failed"),
                    "poll_after_seconds": 2}
        if row["result"] is not None:
            snapshot["result"] = json.loads(row["result"])
        if row["error"]:
            snapshot["error"] = row["error"]
        return snapshot

    def _capacity(self, connection):
        pending = connection.execute("SELECT count(*) FROM document_jobs WHERE status IN ('queued','running')").fetchone()[0]
        if pending >= self.max_pending:
            raise HTTPException(429, "분석 대기열이 가득 찼어요. 잠시 후 다시 시도해 주세요.", headers={"Retry-After": "5"})

    def create(self, owner: str, data: bytes, suffix: str) -> dict[str, Any]:
        if not isinstance(data, bytes) or not data or not _SUFFIX.fullmatch(suffix):
            raise HTTPException(400, "문서 파일을 다시 확인해 주세요.")
        self.cleanup()
        fingerprint = str(self.config_fingerprint())
        digest = hashlib.sha256(suffix.encode() + b"\0" + data).hexdigest()
        source = None
        try:
            with self._connect() as connection:
                connection.execute("BEGIN IMMEDIATE")
                row = connection.execute("SELECT * FROM document_jobs WHERE owner=? AND digest=? AND fingerprint=?",
                                         (owner, digest, fingerprint)).fetchone()
                if row is not None:
                    return self._snapshot(row)
                self._capacity(connection)
                job_id = uuid.uuid4().hex
                source = self._source(job_id, suffix)
                descriptor = os.open(source, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(descriptor, "wb") as output:
                    output.write(data)
                    output.flush()
                    os.fsync(output.fileno())
                now = self.clock()
                connection.execute("""INSERT INTO document_jobs
                    (id,owner,digest,fingerprint,suffix,status,progress,created_at,updated_at)
                    VALUES (?,?,?,?,?,'queued',?,?,?)""",
                                   (job_id, owner, digest, fingerprint, suffix, json.dumps(_progress()), now, now))
                row = connection.execute("SELECT * FROM document_jobs WHERE id=?", (job_id,)).fetchone()
            return self._snapshot(row)
        except BaseException:
            if source is not None:
                source.unlink(missing_ok=True)
            raise

    def get(self, owner: str, job_id: str) -> dict[str, Any]:
        self.cleanup()
        with self._connect() as connection:
            row = connection.execute("SELECT * FROM document_jobs WHERE id=? AND owner=?", (job_id, owner)).fetchone()
        if row is None:
            raise HTTPException(404, "분석 작업을 찾을 수 없어요.")
        return self._snapshot(row)

    def attach_context(self, owner: str, job_id: str, context: dict) -> str:
        """Bind trusted import metadata to a private job; never accept it from a client."""
        content = json.dumps(context, ensure_ascii=False, sort_keys=True, allow_nan=False)
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            if connection.execute("SELECT 1 FROM document_jobs WHERE id=? AND owner=?", (job_id, owner)).fetchone() is None:
                raise HTTPException(404, "분석 작업을 찾을 수 없어요.")
            existing = connection.execute("SELECT id FROM document_job_contexts WHERE owner=? AND job_id=? AND content=?",
                                          (owner, job_id, content)).fetchone()
            if existing:
                return existing[0]
            context_id = uuid.uuid4().hex
            connection.execute("INSERT INTO document_job_contexts(id,owner,job_id,content) VALUES(?,?,?,?)",
                               (context_id, owner, job_id, content))
            return context_id

    def get_context(self, owner: str, context_id: str) -> tuple[dict, dict]:
        self.cleanup()
        with self._connect() as connection:
            row = connection.execute("""SELECT c.content,j.* FROM document_job_contexts c
                JOIN document_jobs j ON j.id=c.job_id AND j.owner=c.owner
                WHERE c.id=? AND c.owner=?""", (context_id, owner)).fetchone()
        if row is None:
            raise HTTPException(404, "가져오기 작업을 찾을 수 없어요. 자료를 다시 선택해 주세요.")
        return json.loads(row["content"]), self._snapshot(row)

    def retry_context(self, owner: str, context_id: str) -> tuple[dict, dict]:
        context, old = self.get_context(owner, context_id)
        snapshot = self.retry(owner, old["id"])
        if snapshot["id"] != old["id"]:
            with self._connect() as connection:
                connection.execute("UPDATE document_job_contexts SET job_id=? WHERE id=? AND owner=?",
                                   (snapshot["id"], context_id, owner))
        return context, snapshot

    def retry(self, owner: str, job_id: str) -> dict[str, Any]:
        self.cleanup()
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT * FROM document_jobs WHERE id=? AND owner=?", (job_id, owner)).fetchone()
            if row is None:
                raise HTTPException(404, "분석 작업을 찾을 수 없어요.")
            if row["status"] in ("queued", "running", "completed"):
                return self._snapshot(row)
            fingerprint = str(self.config_fingerprint())
            existing = connection.execute("SELECT * FROM document_jobs WHERE owner=? AND digest=? AND fingerprint=? AND id<>?",
                                          (owner, row["digest"], fingerprint, job_id)).fetchone()
            if existing is not None:
                if existing["status"] in ("queued", "running", "completed"):
                    return self._snapshot(existing)
                row, job_id = existing, existing["id"]
            if not self._source(job_id, row["suffix"]).is_file():
                raise HTTPException(410, "보관 기간이 끝난 파일이에요. 파일을 다시 올려 주세요.")
            self._capacity(connection)
            connection.execute("""UPDATE document_jobs SET status='queued', fingerprint=?, progress=?,
                error=NULL, updated_at=?, expires_at=NULL WHERE id=?""",
                               (fingerprint, json.dumps(_progress()), self.clock(), job_id))
            return self._snapshot(connection.execute("SELECT * FROM document_jobs WHERE id=?", (job_id,)).fetchone())

    def cleanup(self):
        """Remove only expired terminal jobs and their generated source filenames."""
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            expired = connection.execute("SELECT id,suffix FROM document_jobs WHERE expires_at IS NOT NULL AND expires_at<=? AND status IN ('completed','partial','failed')",
                                         (self.clock(),)).fetchall()
            for row in expired:
                self._source(row["id"], row["suffix"]).unlink(missing_ok=True)
                connection.execute("DELETE FROM document_job_contexts WHERE job_id=?", (row["id"],))
                connection.execute("DELETE FROM document_jobs WHERE id=?", (row["id"],))
            retained = {row[0] for row in connection.execute("SELECT id FROM document_jobs")}
            # A crash between fsync and INSERT can leave an unregistered source.
            for path in (self.root / "sources").iterdir():
                if (_SOURCE.fullmatch(path.name) and not path.is_symlink() and path.is_file()
                        and path.name[:32] not in retained and path.stat().st_mtime <= self.clock() - self.ttl):
                    path.unlink()

    def _lock_worker(self):
        handle = open(self.root / "worker.lock", "a+b")
        try:
            if os.name == "nt":
                import msvcrt
                handle.seek(0, 2)
                if handle.tell() == 0:
                    handle.write(b"0")
                    handle.flush()
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            return handle
        except OSError:
            handle.close()
            return None

    def _recover_interrupted(self):
        # The OS lock proves no live worker owns these rows, even across processes.
        now = self.clock()
        with self._connect() as connection:
            connection.execute("UPDATE document_jobs SET status='failed',error=?,updated_at=?,expires_at=? WHERE status='running'",
                               (_INTERRUPTED, now, now + self.ttl))

    def _claim(self):
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT * FROM document_jobs WHERE status='queued' ORDER BY created_at,id LIMIT 1").fetchone()
            if row is None:
                return None
            connection.execute("UPDATE document_jobs SET status='running',updated_at=?,progress=? WHERE id=?",
                               (self.clock(), json.dumps(_progress({"stage": "preparing"})), row["id"]))
            return dict(row)

    def _set_progress(self, job_id: str, values=None, **kwargs):
        if not isinstance(values, dict) and values is not None:
            raise ValueError("Progress must be a mapping")
        update = _progress({**(values or {}), **kwargs})
        with self._connect() as connection:
            connection.execute("UPDATE document_jobs SET progress=?,updated_at=? WHERE id=? AND status='running'",
                               (json.dumps(update, ensure_ascii=False), self.clock(), job_id))

    def _finish(self, job_id: str, *, result=None, error=None):
        now = self.clock()
        with self._connect() as connection:
            if result is None:
                connection.execute("UPDATE document_jobs SET status='failed',error=?,updated_at=?,expires_at=? WHERE id=?",
                                   (error or _FAILED, now, now + self.ttl, job_id))
            else:
                analysis = result["analysis"]
                status = "completed" if (analysis.get("complete") is True and not analysis.get("failed_pages")
                                         and result.get("status") != "partial" and analysis.get("status") != "partial") else "partial"
                public_result = {"markdown": result["markdown"], "analysis": analysis}
                final_progress = _progress({"stage": "complete", "total": analysis.get("total_pages", 0),
                                            "completed": analysis.get("completed_pages", 0),
                                            "detail": analysis.get("detail_pages", 0), "verified": analysis.get("verified_pages", 0)})
                connection.execute("UPDATE document_jobs SET status=?,result=?,progress=?,error=NULL,updated_at=?,expires_at=? WHERE id=?",
                                   (status, json.dumps(public_result, ensure_ascii=False, allow_nan=False), json.dumps(final_progress),
                                    now, now + self.ttl, job_id))

    def schedule(self):
        if self._stopping:
            return
        if self.task is None or self.task.done():
            self.task = asyncio.create_task(self._drain())

    async def _drain(self):
        worker_lock = None
        try:
            await run_in_threadpool(self.cleanup)
            worker_lock = await run_in_threadpool(self._lock_worker)
            if worker_lock is None:
                return
            await run_in_threadpool(self._recover_interrupted)
            while not self._stopping:
                row = await run_in_threadpool(self._claim)
                if row is None:
                    return
                usage_token = request_usage.set({"owner": row["owner"], "request_id": row["id"], "feature": "/convert/jobs"})
                try:
                    path = self._source(row["id"], row["suffix"])
                    if not path.is_file():
                        raise FileNotFoundError

                    def progress(values=None, **kwargs):
                        self._set_progress(row["id"], values, **kwargs)

                    async def work():
                        return await self.process_document(str(path), row["suffix"], progress)

                    result = await self.runner("document_job", row["suffix"], work) if self.runner else await work()
                    if (not isinstance(result, dict) or not isinstance(result.get("markdown"), str)
                            or not isinstance(result.get("analysis"), dict)):
                        raise ValueError("Invalid conversion result")
                    await run_in_threadpool(self._finish, row["id"], result=result)
                except asyncio.CancelledError:
                    await run_in_threadpool(self._finish, row["id"], error=_INTERRUPTED)
                    raise
                except Exception:
                    # Do not return exception text, input paths, or provider responses.
                    logger.warning("Document job failed: %s", row["id"])
                    await run_in_threadpool(self._finish, row["id"], error=_FAILED)
                finally:
                    request_usage.reset(usage_token)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("Document job worker unavailable")
        finally:
            if worker_lock is not None:
                worker_lock.close()

    async def shutdown(self):
        self._stopping = True
        if self.task is not None and not self.task.done():
            self.task.cancel()
            try:
                await self.task
            except asyncio.CancelledError:
                pass


def create_document_jobs_router(auth_dependency, process_document, *, validate_callback, read_limit,
                                config_fingerprint: Callable[[], str], storage_dir=None,
                                manager: DocumentJobs | None = None) -> APIRouter:
    """Create the /convert/jobs endpoints without touching persistent storage."""
    jobs = manager or DocumentJobs(process_document, config_fingerprint=config_fingerprint, storage_dir=storage_dir)
    router = APIRouter(on_shutdown=[jobs.shutdown])

    def owner_id(user):
        if not isinstance(user, dict) or not isinstance(user.get("id"), str) or not user["id"].strip():
            raise HTTPException(401, "로그인이 필요한 API입니다.")
        return user["id"]

    @router.post("/convert/jobs", status_code=202)
    async def create_job(file: UploadFile = File(...), user=Depends(auth_dependency)):
        owner = owner_id(user)
        try:
            suffix = Path(file.filename or "").suffix.lower()
            if suffix not in _EXTENSIONS:
                raise HTTPException(400, "PDF, PPT/PPTX, DOCX, 이미지 파일만 지원합니다.")
            limit = read_limit(suffix)
            if not isinstance(limit, int) or limit < 1:
                raise HTTPException(503, "문서 업로드 설정을 확인해 주세요.")
            chunks = bytearray()
            while chunk := await file.read(min(64 * 1024, limit + 1 - len(chunks))):
                chunks.extend(chunk)
                if len(chunks) > limit:
                    raise HTTPException(413, "문서 파일 크기가 허용 한도를 초과합니다.")
            data = bytes(chunks)
            if not data:
                raise HTTPException(400, "빈 파일은 분석할 수 없어요.")
            await run_in_threadpool(validate_callback, data, suffix)
        finally:
            await file.close()
        snapshot = await run_in_threadpool(jobs.create, owner, data, suffix)
        jobs.schedule()
        return snapshot

    @router.get("/convert/jobs/{job_id}")
    async def get_job(job_id: str, user=Depends(auth_dependency)):
        snapshot = await run_in_threadpool(jobs.get, owner_id(user), job_id)
        jobs.schedule()
        return snapshot

    @router.post("/convert/jobs/{job_id}/retry", status_code=202)
    async def retry_job(job_id: str, user=Depends(auth_dependency)):
        snapshot = await run_in_threadpool(jobs.retry, owner_id(user), job_id)
        jobs.schedule()
        return snapshot

    return router
