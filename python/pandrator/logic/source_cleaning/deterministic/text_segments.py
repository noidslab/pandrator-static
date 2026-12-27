"""Shared pure-text segmentation helpers (M05.5).

Extracted from ``pandrator.logic.text_preprocessor`` (structural blocks,
sentence splitting, long-sentence splitting, short-sentence appending) and
``footnotes.split_sentences_regex`` so the browser path can reuse the exact
native behavior.  Native entry points keep their names and delegate here;
``tests/test_text_preprocessor.py`` is the focused regression suite.

Constraints for this module (it ships verbatim into the browser worker):

* **stdlib + ``re`` only** — the packaged Pyodide runtime stages no
  third-party wheels, so ``regex``/``num2words``/``unidecode`` are not
  available there.  ``contains_cjk`` therefore mirrors the
  ``dubbing.text_units`` ranges with explicit code-point classes.
* **no I/O, no network, no model imports** — deterministic by construction.
* CJK natural-boundary candidates come from the caller via
  ``cjk_candidates``: native injects ``dubbing.natural_boundaries``;
  the browser (V1 English) passes none and leaves un-splittable CJK whole
  instead of pretending a model ran (M05.6).
"""

from __future__ import annotations

import math
import re

CHAPTER_MARKER = "[[Chapter]]"
CHAPTER_LINE_RE = re.compile(rf"(?m)^[ \t]*{re.escape(CHAPTER_MARKER)}[^\n]*$")

TERMINAL_PUNCTUATION = frozenset(".!?…。！？｡．‥⋯﹒﹖﹗")
CLOSING_TERMINAL_PUNCTUATION = frozenset(
    "\"'”’»›」』》〟〞〃)]}）］｝〕】〉》〘〙〚〛"
)
CLOSING_SPLIT_PUNCTUATION = "\"')]}”’»›」』》〟〞〃）］｝〕】〉》〘〙〚〛"
OPENING_NARRATION_QUOTES = frozenset("‘‚‛“„‟«‹「『《〝")

DOUBLE_QUOTATION_MARKS = (
    "\""
    "“”„‟"
    "«»‹›"
    "「」『』《》"
    "〝〞＂"
)
SINGLE_QUOTATION_MARKS = "'‘’‚‛`´"
DOUBLE_QUOTATION_MARK_TRANSLATION_TABLE = str.maketrans("", "", DOUBLE_QUOTATION_MARKS)
SINGLE_QUOTATION_MARK_PATTERN = re.compile(
    rf"(?<!\w)[{re.escape(SINGLE_QUOTATION_MARKS)}]|[{re.escape(SINGLE_QUOTATION_MARKS)}](?!\w)"
)

# --- UTF mirrors of dubbing.text_units (regex-free) -----------------------

# \p{Han}\p{Hiragana}\p{Katakana}\p{Hangul}, explicit ranges for stdlib re.
_CJK = re.compile(
    "["
    "\u3040-\u309f"  # Hiragana
    "\u30a0-\u30ff"  # Katakana
    "\u31f0-\u31ff"  # Katakana phonetic extensions
    "\uac00-\ud7af"  # Hangul syllables
    "\u1100-\u11ff"  # Hangul Jamo
    "\u3130-\u318f"  # Hangul compatibility Jamo
    "\u4e00-\u9fff"  # CJK unified ideographs
    "\u3400-\u4dbf"  # CJK extension A
    "\uf900-\ufaff"  # CJK compatibility ideographs
    "\U00020000-\U0002a6df"  # CJK extension B
    "]"
)
_UNSPACED = re.compile("[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff\u3400-\u4dbf]")
_HANGUL = re.compile("[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]")
_INLINE_SPACE = re.compile(r"[^\S\n\r　  ]+")
_LINE_BREAK = re.compile(r"[ \t]*[\r\n]+[ \t]*")

NO_LINE_START = frozenset(
    ",.!?:;%)]}…、。，．！？：；％）］｝」』】〉》〕〗〙〛"
    "ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶー々ゝゞヽヾ"
    "ｧｨｩｪｫｬｭｮｰﾞﾟ"
)
NO_LINE_END = frozenset("([{（［｛「『【〈《〔〖〘〚")
_CJK_PUNCTUATION = frozenset("、。，．！？：；（）［］｛｝「」『』【】〈〉《》〔〕")
_NO_SPACE_BEFORE = frozenset(",.!?:;%)]}…、。，．！？：；％）］｝」』】〉》〕\"\u201d\u2019")
_NO_SPACE_AFTER = NO_LINE_END | frozenset("£€$\u201c")


def contains_cjk(text: str) -> bool:
    """True when *text* contains Han/kana/Hangul (std-lib mirror)."""

    return bool(_CJK.search(str(text or "")))


def fragment_separator(left: str, right: str) -> str:
    """Join fragments without manufacturing Japanese spaces (text_units mirror)."""

    if not left or not right or left[-1].isspace() or right[0].isspace():
        return ""
    a, b = left[-1], right[0]
    if b in _NO_SPACE_BEFORE or a in _NO_SPACE_AFTER or right.startswith(("'", "\u2019")):
        return ""
    if not (_HANGUL.search(a) or _HANGUL.search(b)) and (
        _UNSPACED.search(a) or _UNSPACED.search(b)
        or a in _CJK_PUNCTUATION or b in _CJK_PUNCTUATION
    ):
        return ""
    return " "


def clean_text(value: object) -> str:
    """Flatten presentation line breaks without changing script (text_units mirror)."""

    text = _INLINE_SPACE.sub(" ", str(value or ""))
    if "\n" not in text and "\r" not in text:
        return text.strip(" \t\r\n")
    parts = _LINE_BREAK.split(text)
    result = parts[0]
    for part in parts[1:]:
        result += fragment_separator(result, part) + part
    return result.strip(" \t\r\n")


# --- punctuation normalization / structural blocks (text_preprocessor) ----


def normalize_punctuation(text: str) -> str:
    """Normalizes Unicode dashes, curly quotes, and ellipses to standard equivalents."""

    text = text.translate(
        str.maketrans(
            {
                "\u201c": '"',
                "\u201d": '"',
                "\u201e": '"',
                "\u201f": '"',
                "\u2018": "'",
                "\u2019": "'",
                "\u2012": "'",
                "\u201b": "'",
                "\u2039": "'",
                "\u203a": "'",
                "\u00ab": '"',
                "\u00bb": '"',
            }
        )
    )
    text = text.replace("\u2014", ", ")
    text = text.replace("\u2013", " - ")
    text = text.replace("\u2026", "...")
    return text


def protect_chapter_marker_lines(text: str) -> str:
    """Keep Pandrator chapter markers as standalone block boundaries."""

    if CHAPTER_MARKER not in text:
        return text

    def replace_marker(match: re.Match) -> str:
        return f"\n\n{match.group(0).strip()}\n\n"

    protected = CHAPTER_LINE_RE.sub(replace_marker, text)
    return re.sub(r"\n{3,}", "\n\n", protected)


def split_structural_text_blocks(text: str) -> list[dict]:
    """Split marked text into ``{"type": "chapter"|"text", "text": ...}`` blocks."""

    if CHAPTER_MARKER not in text:
        return [{"type": "text", "text": text}]

    blocks: list[dict] = []
    position = 0
    for match in CHAPTER_LINE_RE.finditer(text):
        body = text[position : match.start()]
        if body.strip():
            blocks.append({"type": "text", "text": body})

        marker_line = match.group(0).strip()
        title = marker_line[len(CHAPTER_MARKER) :].strip()
        title = re.sub(r"\s+", " ", title)
        if title:
            blocks.append({"type": "chapter", "text": title})
        position = match.end()

    body = text[position:]
    if body.strip():
        blocks.append({"type": "text", "text": body})

    return blocks


def ensure_line_terminal_punctuation(text: str) -> str:
    """Treat one newline as wrapping and two or more as a paragraph break."""

    normalized = re.sub(r"\r\n?", "\n", text)
    paragraphs = []
    for paragraph in re.split(r"\n{2,}", normalized):
        paragraph = re.sub(r"[ \t]*\n[ \t]*", " ", paragraph)
        paragraph = re.sub(r"[ \t]+", " ", paragraph).strip()
        if not paragraph:
            continue

        terminal_index = len(paragraph)
        while terminal_index > 0 and paragraph[terminal_index - 1] in CLOSING_TERMINAL_PUNCTUATION:
            terminal_index -= 1
        if terminal_index == 0 or paragraph[terminal_index - 1] not in TERMINAL_PUNCTUATION:
            paragraph += "."
        paragraphs.append(paragraph)
    return "\n\n".join(paragraphs)


# --- deterministic sentence splitting (footnotes.py entry) ----------------


def split_sentences_regex(text: str) -> list[str]:
    """Fast sentence splitter that handles common abbreviations."""

    pattern = re.compile(r"([.!?])\s+(?=[A-Z\u0100-\u017f\u0400-\u04ff\u4e00-\u9fff])")
    abbreviations = {
        "mr", "st", "dr", "mrs", "ms", "jr", "sr", "prof", "gen", "capt", "col", "lt",
        "m", "mlle", "mme", "vs", "ca", "eg", "ie", "etc", "rozdzia", "rozdz",
    }

    sentences = []
    last_idx = 0

    for match in pattern.finditer(text):
        split_idx = match.start(1) + 1
        prev_text = text[max(0, split_idx - 15) : split_idx - 1]
        words = re.findall(r"\b\w+\b$", prev_text)
        if words:
            prev_word = words[0].lower()
            if prev_word in abbreviations:
                continue

        sentences.append(text[last_idx : match.end()].strip())
        last_idx = match.end()

    if last_idx < len(text):
        sentences.append(text[last_idx:].strip())

    return [s for s in sentences if s]


# --- long-sentence splitting (text_preprocessor entries) -------------------


def _is_opening_narration_quote(text: str) -> bool:
    if not text:
        return False

    first = text[0]
    if first in OPENING_NARRATION_QUOTES:
        return True
    if first not in {'"', "'"}:
        return False

    remainder = text[1:].lstrip()
    while remainder and remainder[0] in DOUBLE_QUOTATION_MARKS:
        remainder = remainder[1:].lstrip()
    if not remainder or remainder[0] in TERMINAL_PUNCTUATION:
        return False

    # An ASCII apostrophe followed by a lower-case word is a contraction such
    # as 'tis or 'em, rather than an opening dialogue quote.
    return first == '"' or not remainder[0].islower()


def _join_narration_fragments(values) -> str:
    """Join narration fragments while keeping dialogue quote seams readable."""

    result = ""
    for value in values:
        fragment = clean_text(value)
        if not fragment:
            continue

        separator = fragment_separator(result, fragment) if result else ""
        if (
            result
            and not result[-1].isspace()
            and _is_opening_narration_quote(fragment)
            and not contains_cjk(result)
            and not contains_cjk(fragment)
        ):
            separator = " "
        result += separator + fragment
    return result.strip(" \t\r\n")


def extend_split_index_past_closing_punctuation(sentence: str, split_index: int) -> int:
    while split_index < len(sentence) and sentence[split_index] in CLOSING_SPLIT_PUNCTUATION:
        split_index += 1
    return split_index


def _normalize_language_basic(language: str) -> str:
    value = str(language or "").strip().lower().replace("_", "-")
    if not value:
        return "en"
    aliases = {"en-us": "en", "en-gb": "en", "fr-fr": "fr", "pt-br": "pt"}
    if value in aliases:
        return aliases[value]
    return value


def find_best_split_index(
    sentence: str,
    language: str,
    max_sentence_length: int,
    *,
    cjk_candidates=None,
):
    """Pick a split index near the midpoint at punctuation/conjunction seams.

    ``cjk_candidates(sentence, code)`` returns ``(offset, kind)`` pairs from a
    native-only natural-boundary model.  The browser passes ``None`` and
    leaves un-splittable CJK unsplit rather than fabricating a boundary
    (M05.6: no pretending a missing ML step ran).
    """

    code = _normalize_language_basic(language)
    if code.split("-")[0] in {"ja", "zh", "ko"} or contains_cjk(sentence):
        if cjk_candidates is None:
            return None
        target = min(len(sentence) // 2, max_sentence_length)
        candidates = [
            offset
            for offset, _kind in cjk_candidates(sentence, code)
            if 4 <= offset <= max_sentence_length and len(sentence[offset:].strip()) >= 4
        ]
        return min(candidates, key=lambda offset: abs(offset - target)) if candidates else None

    punctuation_marks = (
        ["\uff0c", "\uff1b", "\uff1a", "\u3002", "\uff01", "\uff1f"]
        if language == "zh-cn"
        else [",", ":", ";", "\u2013", "\u2014", "â€“", "â€”"]
    )
    conjunction_marks = (
        [" and ", " or ", " but ", " because ", " which "] if language != "zh-cn" else []
    )
    min_distance = 10 if language == "zh-cn" else 30
    best_split_index, min_diff = None, float("inf")
    target_index = min(len(sentence) // 2, max_sentence_length)

    for mark in punctuation_marks:
        for match in re.finditer(re.escape(mark), sentence):
            index = match.start()
            split_index = extend_split_index_past_closing_punctuation(sentence, index + len(mark))
            if min_distance <= index <= len(sentence) - min_distance and split_index <= max_sentence_length:
                if not (mark == "," and sentence[index - 1 : index].isdigit() and sentence[index + 1 : index + 2].isdigit()):
                    diff = abs(split_index - target_index)
                    if diff < min_diff:
                        min_diff, best_split_index = diff, split_index

    if best_split_index is None:
        min_diff = float("inf")
        for mark in conjunction_marks:
            for match in re.finditer(re.escape(mark), sentence, flags=re.IGNORECASE):
                index = match.start()
                if min_distance <= index <= len(sentence) - min_distance and index <= max_sentence_length:
                    diff = abs(index - target_index)
                    if diff < min_diff:
                        min_diff, best_split_index = diff, index

    return best_split_index


def split_long_sentences(sentence_dict, max_sentence_length, language: str, *, cjk_candidates=None):
    sentence = sentence_dict["original_sentence"]
    if len(sentence) <= max_sentence_length:
        return [sentence_dict.copy()]

    best_split_index = find_best_split_index(
        sentence, language, max_sentence_length, cjk_candidates=cjk_candidates
    )
    if best_split_index is None:
        return [sentence_dict.copy()]

    first_part = sentence[:best_split_index].strip()
    second_part = sentence[best_split_index:].strip()

    first_part_dict = sentence_dict.copy()
    first_part_dict.update(
        {
            "original_sentence": first_part,
            "split_part": 0,
            "paragraph": "no",
            "sentence_continues_after": True,
        }
    )

    second_part_dict = sentence_dict.copy()
    second_part_dict.update({"original_sentence": second_part, "split_part": 1})

    return [first_part_dict, second_part_dict]


def split_long_sentences_2(sentence_dict, max_sentence_length, language: str, *, cjk_candidates=None):
    sentence = sentence_dict["original_sentence"]
    if len(sentence) <= max_sentence_length:
        return [sentence_dict]

    best_split_index = find_best_split_index(
        sentence, language, max_sentence_length, cjk_candidates=cjk_candidates
    )
    if best_split_index is None:
        if contains_cjk(sentence):
            raise ValueError(
                f"CJK narration exceeds the {max_sentence_length}-character speech limit "
                "without a natural sentence or clause boundary. Add suitable punctuation "
                "or increase max_sentence_length; subtitle character wrapping is not a safe speech split."
            )
        potential_split = sentence.rfind(" ", 0, max_sentence_length)
        best_split_index = potential_split + 1 if potential_split > 0 else max_sentence_length

    first_part, second_part = sentence[:best_split_index].strip(), sentence[best_split_index:].strip()
    split_part_prefix = "0" if sentence_dict.get("split_part") is None else str(sentence_dict["split_part"])

    first_part_dict = sentence_dict.copy()
    first_part_dict.update(
        {
            "original_sentence": first_part,
            "split_part": split_part_prefix + "a",
            "paragraph": "no",
            "sentence_continues_after": True,
        }
    )

    split_sentences = [first_part_dict]

    if second_part:
        second_part_initial_dict = sentence_dict.copy()
        second_part_initial_dict.update(
            {"original_sentence": second_part, "split_part": split_part_prefix + "b"}
        )

        further_splits = split_long_sentences_2(
            second_part_initial_dict, max_sentence_length, language, cjk_candidates=cjk_candidates
        )
        if further_splits:
            for part in further_splits[:-1]:
                part["paragraph"] = "no"
            # The last part inherits the original paragraph status
            further_splits[-1]["paragraph"] = sentence_dict["paragraph"]
        split_sentences.extend(further_splits)

    return split_sentences


def append_short_sentences(sentence_dicts, max_sentence_length):
    appended_sentences = []
    i = 0
    while i < len(sentence_dicts):
        current_sentence_dict = sentence_dicts[i].copy()

        # Chapter sentences are never modified
        if current_sentence_dict.get("chapter") == "yes":
            appended_sentences.append(current_sentence_dict)
            i += 1
            continue

        # Paragraph sentences: attempt to append to the previous non-chapter/non-paragraph sentence
        if current_sentence_dict.get("paragraph") == "yes":
            if appended_sentences:
                prev_sentence_dict = appended_sentences[-1]
                if prev_sentence_dict.get("chapter") != "yes" and prev_sentence_dict.get("paragraph") != "yes":
                    combined_text = _join_narration_fragments(
                        (
                            prev_sentence_dict["original_sentence"],
                            current_sentence_dict["original_sentence"],
                        )
                    )
                    if len(combined_text) <= max_sentence_length:
                        prev_sentence_dict["original_sentence"] = combined_text
                        prev_sentence_dict["paragraph"] = "yes"
                        prev_sentence_dict["sentence_continues_after"] = bool(
                            current_sentence_dict.get("sentence_continues_after", False)
                        )
                        i += 1
                        continue
            appended_sentences.append(current_sentence_dict)
            i += 1
            continue

        if appended_sentences:
            prev_sentence_dict = appended_sentences[-1]
            if (
                prev_sentence_dict.get("chapter") != "yes"
                and prev_sentence_dict.get("paragraph") != "yes"
            ):
                combined_text = _join_narration_fragments(
                    (
                        prev_sentence_dict["original_sentence"],
                        current_sentence_dict["original_sentence"],
                    )
                )
                if len(combined_text) <= max_sentence_length:
                    prev_sentence_dict["original_sentence"] = combined_text
                    prev_sentence_dict["sentence_continues_after"] = bool(
                        current_sentence_dict.get("sentence_continues_after", False)
                    )
                    i += 1
                    continue

        if i + 1 < len(sentence_dicts):
            next_sentence_dict = sentence_dicts[i + 1]
            if next_sentence_dict.get("chapter") != "yes" and next_sentence_dict.get("paragraph") != "yes":
                combined_text = _join_narration_fragments(
                    (
                        current_sentence_dict["original_sentence"],
                        next_sentence_dict["original_sentence"],
                    )
                )
                if len(combined_text) <= max_sentence_length:
                    merged_dict = next_sentence_dict.copy()
                    merged_dict["original_sentence"] = combined_text
                    merged_dict["paragraph"] = "no"
                    merged_dict["split_part"] = None

                    appended_sentences.append(merged_dict)
                    i += 2
                    continue

        appended_sentences.append(current_sentence_dict)
        i += 1

    return appended_sentences


# --- V1 segmentation budget (M05.8) ----------------------------------------

# Fallback mirror of ``audiobook_chunking._provider_profile``'s "Kokoro
# application policy" row, used when ``segment_text`` runs directly on this
# module. ``pandrator.browser_core.api.segment_text`` overrides the reported
# budget with the real ``audiobook_chunk_budget`` (M05.8) — the policy module
# ships in the packaged core with lazy TTS-handler imports — and
# ``tests/test_audiobook_chunking.py`` pins the native value (240).
KOKORO_POLICY_LIMIT_CHARS = 240


def segmentation_budget(max_sentence_length: int | None = None) -> dict:
    """Target/cap character budget for one narration segment.

    ``target_chars`` follows Pandrator's Kokoro application policy
    (``floor(240 * 0.9)``) and ``cap_chars`` is the hard policy limit; the
    long-sentence splitters enforce the cap and the appender fills toward
    the target.  A character count is a policy bound, not a model-safety
    proof — see ``M05.8``; real-inference validation of the staged Kokoro
    tokenizer limits runs in ``npm run test:tts-real``.

    Measured token evidence (M05.8, pinned by
    ``web-browser/tests/unit/token-budget.test.ts``): the staged tokenizer
    declares ``model_max_length: 512`` and kokoro-js ``generate()``
    tokenizes with ``truncation: true`` — inputs past 512 phoneme tokens
    are silently dropped, never raised.  Token/char ratios measured on the
    staged tokenizer after phonemization: English prose 0.94–1.05 (long
    compounds up to 1.19), digit runs ~3x, decimal-heavy runs ~6.8x, so
    216 prose chars ≈ 216 tokens ≈ 44% of the cap while number-dense text
    is why the char cap stays a policy bound rather than a token proof.
    """

    cap = KOKORO_POLICY_LIMIT_CHARS if max_sentence_length is None else int(max_sentence_length)
    if cap < 1:
        raise ValueError("max_sentence_length must be positive")
    return {
        "mode": "model",
        "profile": "kokoro",
        "target_chars": max(1, math.floor(KOKORO_POLICY_LIMIT_CHARS * 0.9)),
        "cap_chars": cap,
        "reason": "Kokoro application policy",
    }


# --- browser entry point (M05.5–M05.9) ------------------------------------


def segment_text(
    text: str,
    *,
    language: str = "en",
    max_sentence_length: int | None = None,
) -> dict:
    """Deterministically segment cleaned book text for narration (browser path).

    Sequential only — the browser path never touches the native
    ``ProcessPoolExecutor`` preprocessing (M05.7).  Mirrors the native
    ``_process_chunk`` narration flow: structural chapter blocks, paragraph
    preservation, sentence splitting, overlong splitting at safe seams
    (M05.9), and short-sentence appending within the budget.

    Returns ``{"chapters": [{ordinal, title}], "segments": [{chapter,
    text, boundary_after}], "budget": {...}, "stats": {...}}``.
    """

    budget = segmentation_budget(max_sentence_length)
    cap = budget["cap_chars"]

    normalized = normalize_punctuation(str(text or ""))
    normalized = protect_chapter_marker_lines(normalized)
    blocks = split_structural_text_blocks(normalized)

    chapters: list[dict] = []
    segments: list[dict] = []
    current_chapter: int | None = None
    pending_text_before_first_chapter = ""

    for block in blocks:
        if block["type"] == "chapter":
            # Text before the first explicit marker becomes an "Introduction"
            # chapter so no narrative content is dropped (M05.3).
            if current_chapter is None and pending_text_before_first_chapter.strip():
                chapters.append({"ordinal": len(chapters), "title": "Introduction"})
                current_chapter = len(chapters) - 1
                _emit_paragraph_segments(
                    pending_text_before_first_chapter,
                    current_chapter,
                    chapters,
                    segments,
                    cap,
                    language,
                )
            pending_text_before_first_chapter = ""
            chapters.append({"ordinal": len(chapters), "title": block["text"]})
            current_chapter = len(chapters) - 1
            continue

        if current_chapter is None:
            pending_text_before_first_chapter += block["text"]
            continue

        _emit_paragraph_segments(block["text"], current_chapter, chapters, segments, cap, language)

    if current_chapter is None:
        # No markers at all (plain TXT): one chapter, whole book.
        chapters.append({"ordinal": 0, "title": "Book"})
        current_chapter = 0
        _emit_paragraph_segments(pending_text_before_first_chapter, 0, chapters, segments, cap, language)

    # Boundary assignment: last segment of the book/chapter -> "chapter",
    # last segment of a paragraph -> "paragraph", else "none".
    for segment in segments:
        segment["boundary_after"] = "none"
    paragraph_ends = sorted(
        {s["_paragraph_end_index"] for s in segments if "_paragraph_end_index" in s}
    )
    chapter_ends = {}
    for segment in segments:
        chapter_ends[segment["chapter"]] = segment
    for index in paragraph_ends:
        segments[index]["boundary_after"] = "paragraph"
    for last in chapter_ends.values():
        last["boundary_after"] = "chapter"

    for segment in segments:
        segment.pop("_paragraph_end_index", None)

    return {
        "chapters": [{"ordinal": c["ordinal"], "title": c["title"]} for c in chapters],
        "segments": [
            {"chapter": s["chapter"], "text": s["text"], "boundary_after": s["boundary_after"]}
            for s in segments
        ],
        "budget": budget,
        "stats": {
            "chars": len(str(text or "")),
            "segments": len(segments),
            "chapters": len(chapters),
        },
    }


def _emit_paragraph_segments(
    block_text: str,
    chapter_ordinal: int,
    chapters: list[dict],
    segments: list[dict],
    cap: int,
    language: str,
) -> None:
    for paragraph_text in re.split(r"\n{2,}", block_text):
        body_text = ensure_line_terminal_punctuation(paragraph_text.strip())
        if not body_text:
            continue

        sentence_dicts = [
            {"original_sentence": s, "paragraph": "no", "chapter": "no",
             "split_part": None, "sentence_continues_after": False}
            for s in split_sentences_regex(body_text)
            if s.strip()
        ]
        if not sentence_dicts:
            continue

        processed: list[dict] = []
        for sentence in sentence_dicts:
            processed.extend(split_long_sentences(sentence, cap, language))
        # Mark the paragraph's final sentence before appending.
        processed[-1]["paragraph"] = "yes"

        processed = append_short_sentences(processed, cap)
        processed_final: list[dict] = []
        for sentence in processed:
            processed_final.extend(split_long_sentences_2(sentence, cap, language))

        # Recompute paragraph-end after the second split pass: the segment
        # whose source paragraph ended here. append_short_sentences moved the
        # "yes" flag onto the merged paragraph-ending segment; split pass 2
        # inherits it from the copied dict.
        for sentence in processed_final:
            entry = {
                "chapter": chapter_ordinal,
                "text": sentence["original_sentence"].strip(),
                "boundary_after": "none",
            }
            segments.append(entry)
            if sentence.get("paragraph") == "yes":
                entry["_paragraph_end_index"] = len(segments) - 1


__all__ = [
    "CHAPTER_MARKER",
    "KOKORO_POLICY_LIMIT_CHARS",
    "append_short_sentences",
    "clean_text",
    "contains_cjk",
    "ensure_line_terminal_punctuation",
    "extend_split_index_past_closing_punctuation",
    "find_best_split_index",
    "fragment_separator",
    "normalize_punctuation",
    "protect_chapter_marker_lines",
    "segment_text",
    "segmentation_budget",
    "split_long_sentences",
    "split_long_sentences_2",
    "split_sentences_regex",
    "split_structural_text_blocks",
]
