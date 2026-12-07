"""자료 없는 튜터 답변에서 '이 강의자료에는 나오지 않습니다' 문장만 지우는지 확인한다."""

from agent import _strip_no_material_sentence as strip


def test_removes_standalone_bold_line():
    text = "일반적으로 저장됩니다.\n\n다만 **이 강의자료에는 이 내용이 나오지 않습니다**.\n근거로 본 자료: 일반 지식"
    assert strip(text) == "일반적으로 저장됩니다.\n\n근거로 본 자료: 일반 지식"


def test_removes_bullet_and_mid_line_sentence():
    text = "- 설계에 따라 다릅니다. 다만 이 강의자료에는 없습니다.\n- 다만 이 강의자료에는 이 내용이 나오지 않습니다.\n- 트랙 단위로 저장"
    assert strip(text) == "- 설계에 따라 다릅니다.\n- 트랙 단위로 저장"


def test_keeps_unrelated_text():
    text = "- **플래터**는 원판입니다.\n\n다음으로 알려드릴게요:\n- 트랙 구조"
    assert strip(text) == text


def test_removes_other_phrasings():
    text = ("- 제공된 강의자료에서 **TRIM**이라는 용어는 확인되지 않았습니다.\n"
            "   - 제공된 강의자료에는 **TRIM**이 등장하지 않습니다.\n"
            "- **TRIM**은 SSD 명령입니다.")
    assert strip(text) == "- **TRIM**은 SSD 명령입니다."


def test_keeps_how_to_add_material_guide():
    text = "1. Tongkk 대시보드에서 `+ 강의 추가하기`\n2. `추가하고 자료 올리기` (PDF·PPT·이미지 등)"
    assert strip(text) == text


def test_term_format_drops_source_slot_without_material():
    from agent import term_explanation_format as tool_fn
    with_ref = tool_fn.func(state={"reference_context": "[원본 강의자료 본문]\n..."})
    no_ref = tool_fn.func(state={})
    assert "원문 내용" in with_ref
    assert "원문 내용" not in no_ref and "근거로 본 자료: 일반 지식" in no_ref


def test_keeps_needed_sentences_mentioning_material():
    keep = [
        "네, 강의자료에 없는 내용도 일반 지식으로 답해드릴게요.",
        "업로드한 강의자료가 없으면 대시보드에서 추가하세요.",
        "강의자료에서 확인되지 않아 일반 지식으로 설명하면, TRIM은 SSD 명령입니다.",
        "이 강의자료에 상관없이 설명할게요.",
        "강의자료에 나오지 않는 내용도 물어봐도 돼요.",
    ]
    for text in keep:
        assert strip(text) == text
