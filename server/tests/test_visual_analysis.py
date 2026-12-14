"""Exercise the real page pipeline with generated files and a deterministic model.

No model/network calls, credentials, or production cache are used.
"""

import base64
import io
import json
from types import SimpleNamespace

import fitz
from PIL import Image
import pytest

import visual_analysis as visual


def page_result(number, **changes):
    result = {
        "page": number, "markdown": f"확인한 {number}페이지 내용", "visual_types": ["text"],
        "needs_detail": False, "uncertainties": [], "conflicts": [], "regions": [],
    }
    result.update(changes)
    return result


def response(pages, reason="stop"):
    return SimpleNamespace(content=json.dumps({"pages": pages}, ensure_ascii=False),
                           response_metadata={"finish_reason": reason})


class FakeModel:
    model = "test-vision-model"

    def __init__(self, handler=None):
        self.handler = handler
        self.calls = []

    def invoke(self, messages, **kwargs):
        prompt = messages[0]["content"]
        stage = "verify" if "3단계 재검증" in prompt else "detail" if "2단계 집중 분석" in prompt else "basic"
        blocks = messages[1]["content"]
        numbers = [int(value.strip()) for value in blocks[0]["text"].split(":", 1)[1].split(",")]
        images = []
        contexts = []
        for block in blocks[1:]:
            if block["type"] == "image_url":
                raw = base64.b64decode(block["image_url"]["url"].split(",", 1)[1])
                with Image.open(io.BytesIO(raw)) as image:
                    images.append(image.size)
            elif block.get("text", "").startswith("{"):
                contexts.append(json.loads(block["text"]))
        self.calls.append({"stage": stage, "pages": numbers, "images": images,
                           "contexts": contexts, "timeout": kwargs.get("timeout")})
        if self.handler:
            return self.handler(numbers, stage, len(self.calls))
        return response([page_result(number) for number in numbers])


@pytest.fixture
def cache(monkeypatch):
    entries = {}
    monkeypatch.setattr(visual.convert_cache, "get_visual_section", entries.get)
    monkeypatch.setattr(visual.convert_cache, "set_visual_section", entries.__setitem__)
    return entries


@pytest.fixture
def settings():
    return {"base_dpi": 72, "detail_dpi": 144, "verify_dpi": 180, "ocr_enabled": False}


def make_pdf(path, count=1, vector=False):
    document = fitz.open()
    for number in range(count):
        page = document.new_page(width=320, height=240)
        page.insert_textbox(fitz.Rect(15, 15, 305, 110), (f"Page {number + 1} useful native text " * 8), fontsize=10)
        if vector:
            page.draw_line((40, 200), (280, 200))
            page.draw_line((40, 200), (40, 120))
            page.draw_line((40, 190), (260, 135))
    document.save(path)
    document.close()
    return path


def analyze(path, model, settings, **kwargs):
    return visual.analyze_document(str(path), path.suffix, llm_factory=lambda: model,
                                   office_to_pdf=kwargs.pop("office_to_pdf", lambda _: b""),
                                   settings=settings, **kwargs)


def test_all_pages_over_old_forty_limit_and_cache_reuse(tmp_path, cache, settings):
    path = make_pdf(tmp_path / "lecture.pdf", 400)
    model = FakeModel()
    events = []
    result = analyze(path, model, settings, progress=events.append)
    assert result["analysis"] == {
        "total_pages": 400, "completed_pages": 400, "detail_pages": 0, "verified_pages": 0,
        "failed_pages": [], "uncertain_pages": [], "warnings": [], "complete": True,
    }
    assert len(model.calls) == 100
    assert max(len(call["images"]) for call in model.calls) == 4
    assert "<!-- p.400 -->" in result["markdown"]
    assert events[-1] == {"stage": "complete", "total": 400, "completed": 400, "detail": 0, "verified": 0}
    assert all(call["timeout"] == 120 for call in model.calls)
    again = FakeModel()
    assert analyze(path, again, settings)["analysis"]["complete"] is True
    assert again.calls == []


def test_vector_chart_with_native_text_is_not_skipped(tmp_path, cache, settings):
    path = make_pdf(tmp_path / "vector.pdf", vector=True)
    model = FakeModel()
    result = analyze(path, model, settings)
    assert [call["stage"] for call in model.calls] == ["basic", "detail"]
    assert result["analysis"]["detail_pages"] == 1
    assert model.calls[1]["contexts"][0]["previous_interpretation"]["page"] == 1


def test_pptx_whole_slide_callback_and_slide_markers(tmp_path, cache, settings):
    pdf = make_pdf(tmp_path / "preview.pdf", 2, vector=True).read_bytes()
    pptx = tmp_path / "lecture.pptx"
    pptx.write_bytes(b"fake presentation; converter is injected")
    converted = []

    def office(path):
        converted.append(path)
        return pdf

    model = FakeModel()
    result = analyze(pptx, model, settings, office_to_pdf=office)
    assert converted == [str(pptx)]
    assert result["analysis"]["total_pages"] == 2
    assert result["analysis"]["detail_pages"] == 2
    assert "<!-- Slide number: 2 -->" in result["markdown"]
    assert "<!-- p.2 -->" not in result["markdown"]
    assert model.calls[0]["images"] == [(320, 240), (320, 240)]


@pytest.mark.parametrize("extension", [".ppt", ".docx"])
def test_other_office_documents_use_pdf_pages(tmp_path, cache, settings, extension):
    pdf = make_pdf(tmp_path / "preview.pdf").read_bytes()
    path = tmp_path / ("document" + extension)
    path.write_bytes(b"office source")
    result = analyze(path, FakeModel(), settings, office_to_pdf=lambda _: pdf)
    assert result["analysis"]["total_pages"] == 1
    assert result["analysis"]["complete"]


def test_selected_regions_detail_then_conflict_verification_replaces_old_text(tmp_path, cache, settings):
    path = make_pdf(tmp_path / "graph.pdf")
    region = {"bbox": [0.1, 0.5, 0.6, 0.9], "reason": "작은 y축 단위"}

    def handler(numbers, stage, _):
        if stage == "basic":
            return response([page_result(1, markdown="기존 해석 30kg", visual_types=["graph"],
                                         needs_detail=True, regions=[region])])
        if stage == "detail":
            return response([page_result(1, markdown="확대 확인값 3.0kg", visual_types=["graph"],
                                         conflicts=["소수점 재확인"], regions=[region])])
        return response([page_result(1, markdown="최종 확인값 3.0kg", visual_types=["graph"])])

    model = FakeModel(handler)
    result = analyze(path, model, settings)
    assert [call["stage"] for call in model.calls] == ["basic", "detail", "verify"]
    assert result["analysis"]["verified_pages"] == 1
    assert result["analysis"]["complete"]
    assert "최종 확인값 3.0kg" in result["markdown"]
    assert "기존 해석 30kg" not in result["markdown"]
    assert "확대 확인값" not in result["markdown"]
    assert model.calls[1]["images"] == [(320, 240), (320, 192)]
    assert model.calls[2]["images"] == [(320, 240), (400, 240)]
    assert "전체 원본 맥락" in model.calls[1]["contexts"][1]["image_role"]
    assert "집중 확인 영역" in model.calls[1]["contexts"][2]["image_role"]
    assert model.calls[2]["contexts"][0]["previous_interpretation"]["markdown"] == "확대 확인값 3.0kg"


def test_decoration_avoids_deep_stages_even_for_visual_rich_page(tmp_path, cache, settings):
    path = make_pdf(tmp_path / "decoration.pdf", vector=True)
    model = FakeModel(lambda numbers, stage, _: response([
        page_result(number, markdown="유의미한 학습 내용 없음", visual_types=["decoration"])
        for number in numbers
    ]))
    result = analyze(path, model, settings)
    assert len(model.calls) == 1
    assert result["analysis"]["detail_pages"] == 0


def test_explicit_detail_request_overrides_decoration_classification(tmp_path, cache, settings):
    path = make_pdf(tmp_path / "decoration-detail.pdf")

    def handler(numbers, stage, _):
        return response([page_result(1, visual_types=["decoration"], needs_detail=stage == "basic")])

    model = FakeModel(handler)
    result = analyze(path, model, settings)
    assert [call["stage"] for call in model.calls] == ["basic", "detail"]
    assert result["analysis"]["detail_pages"] == 1


def test_partial_batch_failure_keeps_good_page_and_resumes_only_missing(tmp_path, cache, settings):
    path = make_pdf(tmp_path / "partial.pdf", 3)

    def handler(numbers, stage, _):
        if numbers == [2]:
            raise RuntimeError("temporary provider issue; do not expose")
        return response([page_result(number) for number in numbers if number != 2])

    model = FakeModel(handler)
    result = analyze(path, model, settings)
    assert result["analysis"]["failed_pages"] == [2]
    assert result["analysis"]["completed_pages"] == 2
    assert result["analysis"]["complete"] is False
    assert "확인한 1페이지 내용" in result["markdown"]
    assert "확인한 3페이지 내용" in result["markdown"]
    assert "[분석 미완료]" in result["markdown"]
    resumed = FakeModel()
    complete = analyze(path, resumed, settings)
    assert [call["pages"] for call in resumed.calls] == [[2]]
    assert complete["analysis"]["complete"]


def test_failed_detail_retains_basic_and_reuses_it_on_retry(tmp_path, cache, settings):
    path = make_pdf(tmp_path / "detail.pdf")

    def handler(numbers, stage, _):
        if stage == "detail":
            raise TimeoutError("private upstream details")
        return response([page_result(1, markdown="확인된 기본 해석", visual_types=["table"])])

    model = FakeModel(handler)
    partial = analyze(path, model, settings)
    assert "확인된 기본 해석" in partial["markdown"]
    assert "private upstream details" not in partial["markdown"]
    assert partial["analysis"]["failed_pages"] == [1]
    assert not partial["analysis"]["complete"]
    resumed = FakeModel()
    final = analyze(path, resumed, settings)
    assert [call["stage"] for call in resumed.calls] == ["detail"]
    assert final["analysis"]["complete"]


def test_interrupted_retry_does_not_lose_already_validated_pages(tmp_path, cache, settings):
    path = make_pdf(tmp_path / "interrupted.pdf", 2)

    class Interrupted(BaseException):
        pass

    def handler(numbers, stage, _):
        if numbers == [2]:
            raise Interrupted()
        return response([page_result(1)])

    with pytest.raises(Interrupted):
        analyze(path, FakeModel(handler), settings)
    resumed = FakeModel()
    result = analyze(path, resumed, settings)
    assert [call["pages"] for call in resumed.calls] == [[2]]
    assert result["analysis"]["complete"]


@pytest.mark.parametrize("failure", ["truncated", "empty", "bad_box", "wrong_page", "duplicate"])
def test_invalid_or_truncated_responses_are_not_cached_as_complete(tmp_path, cache, settings, failure):
    path = make_pdf(tmp_path / "invalid.pdf")

    def handler(numbers, stage, _):
        if failure == "truncated":
            return response([page_result(1)], reason="MAX_TOKENS")
        if failure == "empty":
            return SimpleNamespace(content="", response_metadata={})
        if failure == "bad_box":
            return response([page_result(1, regions=[{"bbox": [-0.2, 0, 1, 1], "reason": "bad"}])])
        if failure == "wrong_page":
            return response([page_result(2)])
        return response([page_result(1), page_result(1)])

    result = analyze(path, FakeModel(handler), settings)
    assert result["analysis"]["failed_pages"] == [1]
    assert not result["analysis"]["complete"]
    assert cache == {}


def test_unresolved_verification_is_explicit_but_execution_is_complete(tmp_path, cache, settings):
    path = make_pdf(tmp_path / "blurred.pdf")
    model = FakeModel(lambda numbers, stage, _: response([
        page_result(1, markdown="수치 [불확실]", visual_types=["graph"],
                    uncertainties=["원본 축 숫자가 흐려 읽을 수 없음"])
    ]))
    result = analyze(path, model, settings)
    assert result["analysis"]["verified_pages"] == 1
    assert result["analysis"]["uncertain_pages"] == [1]
    assert result["analysis"]["failed_pages"] == []
    assert result["analysis"]["complete"]
    assert "[확인 필요]" in result["markdown"]


def test_cache_invalidates_for_model_prompt_and_configuration(tmp_path, cache, settings, monkeypatch):
    path = make_pdf(tmp_path / "cached.pdf")
    analyze(path, FakeModel(), settings)
    changed_model = FakeModel()
    changed_model.model = "different-vision-model"
    analyze(path, changed_model, settings)
    assert len(changed_model.calls) == 1
    original = visual.pipeline_fingerprint(settings)
    monkeypatch.setattr(visual, "_COMMON_PROMPT", visual._COMMON_PROMPT + "\nnew rule")
    assert visual.pipeline_fingerprint(settings) != original
    new_prompt = FakeModel()
    analyze(path, new_prompt, settings)
    assert len(new_prompt.calls) == 1
    new_config = FakeModel()
    analyze(path, new_config, {**settings, "context_chars": 1600})
    assert len(new_config.calls) == 1


def test_image_preserves_resolution_exif_orientation_and_white_transparency(tmp_path, settings):
    path = tmp_path / "oriented.png"
    image = Image.new("RGBA", (90, 30), (0, 0, 0, 0))
    exif = image.getexif()
    exif[274] = 6
    image.save(path, exif=exif)
    source = visual._Source(str(path), ".png", lambda _: b"", visual.AnalysisSettings.from_value(settings))
    try:
        full = source.render(1, 72)
        with Image.open(io.BytesIO(full.data)) as rendered:
            assert rendered.size == (30, 90)
            assert rendered.getpixel((0, 0)) == (255, 255, 255)
        cropped = source.render(1, 280, [0, 0, 0.5, 0.5])
        assert (cropped.width, cropped.height) == (15, 45)
    finally:
        source.close()


@pytest.mark.parametrize("rotation", [90, 180, 270])
def test_pdf_rotation_aligns_extracted_regions_with_rendered_content(tmp_path, settings, monkeypatch, rotation):
    path = tmp_path / f"rotated-{rotation}.pdf"
    document = fitz.open()
    page = document.new_page(width=300, height=200)
    buffer = io.BytesIO()
    Image.new("RGB", (80, 60), (0, 0, 255)).save(buffer, format="PNG")
    image_rect = fitz.Rect(180, 90, 260, 150)
    page.insert_image(image_rect, stream=buffer.getvalue())
    page.insert_text((30, 60), "small axis labels", fontsize=7)
    span_rect = fitz.Rect(page.get_text("dict")["blocks"][1]["lines"][0]["spans"][0]["bbox"])
    graphic_rect = fitz.Rect(30, 90, 100, 130)
    page.draw_line((30, 130), (100, 130))
    page.draw_line((30, 130), (30, 90))
    page.draw_line((30, 125), (100, 95))
    page.set_rotation(rotation)
    bounds = page.rect
    matrix = page.rotation_matrix
    expected = {
        "삽입 이미지의 글자·도식": visual._normal_box(image_rect * matrix, bounds),
        "작은 글자·수치": visual._normal_box(span_rect * matrix, bounds),
        "벡터 그래프·도형·화살표": visual._normal_box(graphic_rect * matrix, bounds),
        "자동 추출 표의 행열·수치 대조": visual._normal_box(graphic_rect * matrix, bounds),
    }
    document.save(path)
    document.close()
    table = SimpleNamespace(bbox=tuple(graphic_rect), to_markdown=lambda: "|x|y|\n|-|-|\n|1|2|")
    monkeypatch.setattr(fitz.Page, "find_tables", lambda self: SimpleNamespace(tables=[table]))
    source = visual._Source(str(path), ".pdf", lambda _: b"", visual.AnalysisSettings.from_value(settings))
    try:
        info = source.info(1)
        regions = {region["reason"]: region["bbox"] for region in info.regions}
        for reason, box in expected.items():
            assert regions[reason] == pytest.approx(box)
        cropped = source.render(1, 144, regions["삽입 이미지의 글자·도식"])
        with Image.open(io.BytesIO(cropped.data)) as image:
            red, green, blue = image.getpixel((image.width // 2, image.height // 2))
            assert blue > 240 and red < 15 and green < 15
    finally:
        source.close()


@pytest.mark.parametrize("rotation", [90, 180, 270])
def test_real_table_detector_uses_consistent_native_coordinates_then_restores_rotation(tmp_path, settings, rotation):
    path = tmp_path / f"table-{rotation}.pdf"
    document = fitz.open()
    page = document.new_page(width=300, height=200)
    for x in (30, 100, 170):
        page.draw_line((x, 70), (x, 130))
    for y in (70, 100, 130):
        page.draw_line((30, y), (170, y))
    for x, title in ((35, "A"), (105, "B")):
        page.insert_text((x, 90), title, fontsize=10)
        page.insert_text((x, 120), "2", fontsize=10)
    page.set_rotation(rotation)
    expected = visual._normal_box(fitz.Rect(30, 70, 170, 130) * page.rotation_matrix, page.rect)
    document.save(path)
    document.close()
    source = visual._Source(str(path), ".pdf", lambda _: b"", visual.AnalysisSettings.from_value(settings))
    try:
        info = source.info(1)
        table_region = next(region for region in info.regions if "자동 추출 표" in region["reason"])
        assert table_region["bbox"] == pytest.approx(expected)
        assert "|A|B|" in info.tables
        assert source.pdf.load_page(0).rotation == rotation
    finally:
        source.close()


def test_pixel_limit_fails_one_page_without_discarding_others(tmp_path, cache, settings, monkeypatch):
    path = make_pdf(tmp_path / "large.pdf", 2)
    original = visual._Source.render

    def limited(self, number, dpi, bbox=None):
        if number == 2:
            raise ValueError("resolution too high")
        return original(self, number, dpi, bbox)

    monkeypatch.setattr(visual._Source, "render", limited)
    result = analyze(path, FakeModel(), settings)
    assert result["analysis"]["failed_pages"] == [2]
    assert "확인한 1페이지 내용" in result["markdown"]


def test_ocr_boxes_map_back_to_original_region(monkeypatch, settings):
    import pytesseract

    monkeypatch.setattr(pytesseract, "image_to_data", lambda *args, **kwargs: {
        "text": ["3.0"], "left": [10], "top": [5], "width": [20], "height": [10], "conf": [76.5],
    })
    buffer = io.BytesIO()
    Image.new("RGB", (100, 50), "white").save(buffer, format="PNG")
    rendered = visual.Rendered(buffer.getvalue(), 100, 50, [0.2, 0.4, 0.6, 0.8])
    text, warning = visual._ocr(rendered, visual.AnalysisSettings.from_value({**settings, "ocr_enabled": True}))
    words = json.loads(text)
    assert warning is None
    assert words[0]["bbox"] == [0.24, 0.44, 0.32, 0.52]
    assert words[0]["ocr_confidence"] == 76.5


def test_overflow_regions_are_merged_not_dropped():
    result = page_result(1, regions=[
        {"bbox": [i / 10, 0.1, (i + 1) / 10, 0.2], "reason": str(i)} for i in range(6)
    ])
    regions = visual._regions(result, visual.PageInfo(), 3)
    assert len(regions) == 3
    assert regions[-1]["bbox"] == [0.2, 0.1, 0.6, 0.2]


def test_adjacent_small_regions_are_not_deduplicated_by_coordinate_distance():
    result = page_result(1, regions=[
        {"bbox": [0.1, 0.1, 0.11, 0.12], "reason": "첫 수치"},
        {"bbox": [0.12, 0.1, 0.13, 0.12], "reason": "둘째 수치"},
    ])
    assert len(visual._regions(result, visual.PageInfo(), 6)) == 2


def test_duplicate_json_fields_are_rejected():
    with pytest.raises(ValueError, match="중복"):
        visual._strict_json('{"page": 1, "page": 2}')
