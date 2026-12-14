import asyncio
import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from document_jobs import DocumentJobs, create_document_jobs_router
from usage import request_usage


async def direct_runner(_kind, _suffix, work):
    return await work()


def result(*, complete=True):
    return {"markdown": "# 강의 자료\n분석한 내용", "analysis": {
        "total_pages": 3, "completed_pages": 3 if complete else 2,
        "detail_pages": 2, "verified_pages": 1,
        "failed_pages": [] if complete else [3], "warnings": [], "complete": complete,
    }}


async def complete_process(_path, _suffix, _progress):
    return result()


def manager(tmp_path, process=complete_process, **options):
    return DocumentJobs(process, config_fingerprint=lambda: "pipeline-v1", storage_dir=tmp_path / "jobs.local",
                        runner=direct_runner, **options)


async def drain(jobs):
    jobs.schedule()
    await asyncio.wait_for(jobs.task, timeout=5)


def test_initialization_is_lazy_and_duplicate_uploads_are_scoped_by_owner_and_configuration(tmp_path):
    jobs = manager(tmp_path)
    assert not jobs.root.exists()
    first = jobs.create("alice", b"document", ".pdf")
    same = jobs.create("alice", b"document", ".pdf")
    other_owner = jobs.create("bob", b"document", ".pdf")
    jobs.config_fingerprint = lambda: "pipeline-v2"
    other_config = jobs.create("alice", b"document", ".pdf")
    assert first["id"] == same["id"]
    assert len({first["id"], other_owner["id"], other_config["id"]}) == 3
    assert all(key not in first for key in ("owner", "digest", "fingerprint", "path", "suffix"))
    assert first["poll_after_seconds"] == 2


def test_concurrent_duplicate_posts_use_one_source_and_capacity_is_atomic(tmp_path):
    jobs = manager(tmp_path, max_pending=1)
    # Initialize the schema separately; simultaneous jobs still race on INSERT.
    jobs.cleanup()
    with ThreadPoolExecutor(max_workers=6) as executor:
        snapshots = list(executor.map(lambda _: jobs.create("alice", b"same document", ".pdf"), range(6)))
    assert len({snapshot["id"] for snapshot in snapshots}) == 1
    assert len(list((jobs.root / "sources").iterdir())) == 1
    with pytest.raises(HTTPException) as caught:
        jobs.create("alice", b"another document", ".pdf")
    assert caught.value.status_code == 429
    assert caught.value.headers["Retry-After"] == "5"


def test_single_worker_progress_and_usage_context_are_scoped_to_each_job(tmp_path):
    async def scenario():
        observed = []
        active = 0
        peak = 0

        async def process(path, suffix, progress):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            assert Path(path).is_file() and suffix == ".pdf"
            await run_in_threadpool(progress, {"stage": "basic", "completed": 1, "total": 3, "detail": 0, "verified": 0})
            observed.append(dict(request_usage.get()))
            await asyncio.sleep(0)
            active -= 1
            return result()

        jobs = manager(tmp_path, process)
        first = jobs.create("alice", b"first", ".pdf")
        second = jobs.create("bob", b"second", ".pdf")
        token = request_usage.set({"owner": "wrong-request", "request_id": "wrong", "feature": "other"})
        try:
            await drain(jobs)
            assert request_usage.get()["owner"] == "wrong-request"
        finally:
            request_usage.reset(token)
        assert peak == 1
        assert observed == [
            {"owner": "alice", "request_id": first["id"], "feature": "/convert/jobs"},
            {"owner": "bob", "request_id": second["id"], "feature": "/convert/jobs"},
        ]
        done = jobs.get("alice", first["id"])
        assert done["status"] == "completed" and done["result"] == result()
        assert done["progress"] == {"stage": "complete", "completed": 3, "total": 3, "detail": 2, "verified": 1}
        assert jobs.create("alice", b"first", ".pdf")["id"] == first["id"]
        assert jobs.retry("alice", first["id"])["status"] == "completed"
        assert len(observed) == 2

    asyncio.run(scenario())


def test_partial_result_and_source_survive_idempotent_retry(tmp_path):
    async def scenario():
        calls = []

        async def process(path, _suffix, _progress):
            calls.append(Path(path).read_bytes())
            return result(complete=len(calls) > 1)

        jobs = manager(tmp_path, process)
        initial = jobs.create("alice", b"retained-source", ".pdf")
        await drain(jobs)
        partial = jobs.get("alice", initial["id"])
        assert partial["status"] == "partial"
        assert partial["result"]["analysis"]["failed_pages"] == [3]
        assert partial["retryable"] is True
        retry = jobs.retry("alice", initial["id"])
        duplicate = jobs.retry("alice", initial["id"])
        assert retry["id"] == duplicate["id"] == initial["id"]
        assert retry["status"] == duplicate["status"] == "queued"
        assert retry["result"] == partial["result"]
        await drain(jobs)
        assert jobs.get("alice", initial["id"])["status"] == "completed"
        assert calls == [b"retained-source", b"retained-source"]

    asyncio.run(scenario())


def test_restart_marks_orphan_running_failed_and_resumes_queued_jobs(tmp_path):
    async def scenario():
        jobs = manager(tmp_path)
        interrupted = jobs.create("alice", b"interrupted", ".pdf")
        queued = jobs.create("alice", b"queued", ".pdf")
        assert jobs._claim()["id"] == interrupted["id"]
        restarted = manager(tmp_path)
        assert restarted.get("alice", interrupted["id"])["status"] == "running"
        await drain(restarted)
        failed = restarted.get("alice", interrupted["id"])
        assert failed["status"] == "failed" and failed["retryable"]
        assert "재시작" in failed["error"]
        assert restarted.get("alice", queued["id"])["status"] == "completed"
        restarted.retry("alice", interrupted["id"])
        await drain(restarted)
        assert restarted.get("alice", interrupted["id"])["status"] == "completed"

    asyncio.run(scenario())


def test_live_worker_lock_prevents_another_instance_marking_running_job_as_orphan(tmp_path):
    async def scenario():
        entered, release = asyncio.Event(), asyncio.Event()

        async def process(_path, _suffix, _progress):
            entered.set()
            await release.wait()
            return result()

        jobs = manager(tmp_path, process)
        initial = jobs.create("alice", b"running", ".pdf")
        jobs.schedule()
        await asyncio.wait_for(entered.wait(), 5)
        another = manager(tmp_path)
        await drain(another)
        assert another.get("alice", initial["id"])["status"] == "running"
        release.set()
        await jobs.task
        assert another.get("alice", initial["id"])["status"] == "completed"

    asyncio.run(scenario())


@pytest.mark.parametrize("invalid_result", [None, {}, {"markdown": 123, "analysis": {}}, {"markdown": "text", "analysis": None}])
def test_invalid_processor_results_fail_safely(tmp_path, invalid_result):
    async def scenario():
        async def process(_path, _suffix, _progress):
            return invalid_result
        jobs = manager(tmp_path, process)
        initial = jobs.create("alice", b"document", ".pdf")
        await drain(jobs)
        failed = jobs.get("alice", initial["id"])
        assert failed["status"] == "failed" and failed["retryable"]
        assert "result" not in failed
    asyncio.run(scenario())


def test_processor_or_progress_callback_failure_keeps_source_and_does_not_expose_exception(tmp_path):
    async def scenario():
        async def process(path, _suffix, progress):
            progress("private invalid progress: " + path)
        jobs = manager(tmp_path, process)
        initial = jobs.create("alice", b"document", ".pdf")
        await drain(jobs)
        failed = jobs.get("alice", initial["id"])
        assert failed["status"] == "failed"
        assert "private" not in json.dumps(failed) and str(tmp_path) not in json.dumps(failed)
        assert len(list((jobs.root / "sources").iterdir())) == 1
        jobs.process_document = complete_process
        jobs.retry("alice", initial["id"])
        await drain(jobs)
        assert jobs.get("alice", initial["id"])["status"] == "completed"
    asyncio.run(scenario())


def test_ttl_cleanup_deletes_only_own_expired_sources_and_keeps_active_jobs(tmp_path):
    async def scenario():
        now = [1000.0]
        jobs = manager(tmp_path, ttl_seconds=60, clock=lambda: now[0])
        initial = jobs.create("alice", b"done", ".pdf")
        await drain(jobs)
        expired_source = jobs._source(initial["id"], ".pdf")
        active = jobs.create("alice", b"queued", ".pdf")
        active_source = jobs._source(active["id"], ".pdf")
        foreign = jobs.root / "sources" / "keep-user-file.pdf"
        foreign.write_text("not a job file")
        orphan = jobs.root / "sources" / ("a" * 32 + ".source.pdf")
        orphan.write_text("orphaned upload")
        os.utime(orphan, (900, 900))
        now[0] = 1061
        jobs.cleanup()
        assert not expired_source.exists() and not orphan.exists()
        assert foreign.exists() and active_source.exists()
        assert jobs.get("alice", active["id"])["status"] == "queued"
        with pytest.raises(HTTPException) as caught:
            jobs.get("alice", initial["id"])
        assert caught.value.status_code == 404
    asyncio.run(scenario())


def test_corrupt_database_suffix_cannot_delete_an_external_file(tmp_path):
    jobs = manager(tmp_path, clock=lambda: 1000)
    initial = jobs.create("alice", b"document", ".pdf")
    outside = tmp_path / "outside.pdf"
    outside.write_text("private unrelated file")
    with jobs._connect() as connection:
        connection.execute("UPDATE document_jobs SET suffix='../outside.pdf',status='failed',expires_at=999 WHERE id=?", (initial["id"],))
    with pytest.raises(ValueError, match="suffix"):
        jobs.cleanup()
    assert outside.read_text() == "private unrelated file"


def test_routes_return_202_without_waiting_enforce_ownership_and_validate_before_persisting(tmp_path):
    async def scenario():
        entered, release = asyncio.Event(), asyncio.Event()

        async def process(_path, _suffix, progress):
            progress(stage="basic", completed=1, total=3)
            entered.set()
            await release.wait()
            return result()

        async def auth(request: Request):
            user = request.headers.get("x-user")
            return {"id": user} if user else None

        def validate(data, suffix):
            if suffix != ".pdf" or not data.startswith(b"%PDF-"):
                raise HTTPException(400, "invalid content")

        jobs = manager(tmp_path, process, max_pending=1)
        app = FastAPI()
        app.include_router(create_document_jobs_router(auth, process, validate_callback=validate,
                           read_limit=lambda _suffix: 20, config_fingerprint=lambda: "v1", manager=jobs))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            assert (await client.post("/convert/jobs", files={"file": ("x.pdf", b"%PDF-good")})).status_code == 401
            for filename, data, status in [("x.exe", b"bad", 400), ("x.pdf", b"", 400), ("x.pdf", b"bad", 400), ("x.pdf", b"x" * 21, 413)]:
                response = await client.post("/convert/jobs", headers={"x-user": "alice"}, files={"file": (filename, data)})
                assert response.status_code == status
            assert not jobs.root.exists()
            response = await client.post("/convert/jobs", headers={"x-user": "alice"}, files={"file": ("../../x.pdf", b"%PDF-good")})
            assert response.status_code == 202
            job_id = response.json()["id"]
            await asyncio.wait_for(entered.wait(), 5)
            assert not jobs.task.done()
            path = f"/convert/jobs/{job_id}"
            assert (await client.get(path, headers={"x-user": "bob"})).status_code == 404
            assert (await client.post(path + "/retry", headers={"x-user": "bob"})).status_code == 404
            current = (await client.get(path, headers={"x-user": "alice"})).json()
            assert current["status"] == "running" and current["progress"]["completed"] == 1
            full = await client.post("/convert/jobs", headers={"x-user": "alice"}, files={"file": ("other.pdf", b"%PDF-other")})
            assert full.status_code == 429
            duplicate = await client.post(path + "/retry", headers={"x-user": "alice"})
            assert duplicate.status_code == 202 and duplicate.json()["id"] == job_id
            release.set()
            await jobs.task
            completed = (await client.get(path, headers={"x-user": "alice"})).json()
            assert completed["status"] == "completed"
        await jobs.shutdown()
    asyncio.run(scenario())
