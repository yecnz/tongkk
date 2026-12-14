"""Exercise the application adapter with the real page analysis engine."""
import asyncio
import json
from types import SimpleNamespace

import fitz
from fastapi import HTTPException
from fastapi.testclient import TestClient
import pytest

import main


class Model:
    def __init__(self, broken_page=None):
        self.calls = []
        self.broken_page = broken_page

    def invoke(self, messages, **kwargs):
        pages = [int(n) for n in messages[1]["content"][0]["text"].split(":", 1)[1].split(",")]
        self.calls.append(pages)
        return SimpleNamespace(content=json.dumps({"pages": [
            {"page": n, "markdown": f"Verified page {n}", "visual_types": ["text"],
             "needs_detail": False, "uncertainties": [], "conflicts": [], "regions": []}
            for n in pages if n != self.broken_page
        ]}), response_metadata={"finish_reason": "stop"})


@pytest.fixture
def pipeline(tmp_path, monkeypatch):
    path = tmp_path / "lecture.pdf"
    with fitz.open() as doc:
        for n in range(2):
            page = doc.new_page(width=300, height=200)
            page.insert_text((20, 30), f"Original native text {n + 1}")
        doc.save(path)
    entries = {}
    monkeypatch.setattr(main.convert_cache, "get_visual_section", entries.get)
    monkeypatch.setattr(main.convert_cache, "set_visual_section", entries.__setitem__)
    monkeypatch.setattr(main, "VISUAL_ANALYSIS_MODE", "auto")
    monkeypatch.setattr(main, "_visual_llm_ready", lambda: True)
    model = Model()
    monkeypatch.setattr(main, "_build_document_visual_llm", lambda: model)
    return path, entries, model


def run(path):
    events = []
    result = asyncio.run(main._process_document_job(str(path), ".pdf", events.append))
    return result, events


def test_real_settings_native_text_and_full_cache(pipeline):
    path, entries, model = pipeline
    result, progress = run(path)
    assert result["analysis"]["complete"]
    assert result["analysis"]["completed_pages"] == 2
    assert "Original native text 1" in result["markdown"]
    assert "Verified page 2" in result["markdown"]
    assert "<!-- p.2 -->" in result["markdown"]
    assert progress[-1]["stage"] == "complete"
    assert sum(key.startswith("document-result|") for key in entries) == 1
    calls = len(model.calls)
    assert run(path)[0] == result
    assert len(model.calls) == calls


def test_partial_excluded_from_full_cache_and_retry_only_missing_page(pipeline):
    path, entries, model = pipeline
    model.broken_page = 2
    partial, _ = run(path)
    assert not partial["analysis"]["complete"]
    assert partial["analysis"]["failed_pages"] == [2]
    assert "Verified page 1" in partial["markdown"]
    assert not any(key.startswith("document-result|") for key in entries)
    model.calls.clear()
    model.broken_page = None
    result, _ = run(path)
    assert result["analysis"]["complete"]
    assert model.calls == [[2]]


def test_output_budget_invalidates_complete_and_stage_caches(pipeline, monkeypatch):
    path, _, model = pipeline
    run(path)
    model.calls.clear()
    monkeypatch.setattr(main, "VISUAL_ANALYSIS_MAX_OUTPUT_TOKENS", main.VISUAL_ANALYSIS_MAX_OUTPUT_TOKENS + 1)
    run(path)
    assert model.calls == [[1, 2]]


@pytest.mark.parametrize("disabled", ["mode", "key"])
def test_unavailable_analysis_never_returns_text_only_success(pipeline, monkeypatch, disabled):
    path, entries, _ = pipeline
    if disabled == "mode":
        monkeypatch.setattr(main, "VISUAL_ANALYSIS_MODE", "off")
    else:
        monkeypatch.setattr(main, "_visual_llm_ready", lambda: False)
    with pytest.raises(HTTPException) as error:
        run(path)
    assert error.value.status_code == 503
    assert not entries


def test_mounted_job_routes_require_owner_without_auth_configuration():
    main.app.dependency_overrides[main.require_api_user] = lambda: None
    try:
        with TestClient(main.app) as client:
            assert client.get("/convert/jobs/missing").status_code == 401
            assert client.post("/convert/jobs/missing/retry").status_code == 401
            assert client.post("/convert/jobs", files={"file": ("a.pdf", b"%PDF-1.4", "application/pdf")}).status_code == 401
    finally:
        main.app.dependency_overrides.pop(main.require_api_user, None)
