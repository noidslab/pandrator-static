"""Entry points executed inside the browser's Pyodide worker.

Contract (section 5 of ``static-pandrator.md``): every function takes plain
bytes/str/dict inputs and returns JSON-compatible data. No network calls, no
subprocesses, no filesystem paths supplied by archive contents.
"""

from __future__ import annotations

import dataclasses
import io
import os
import sys
import tempfile
import zipfile
from typing import Any

from ..logic.audiobook_chunking import audiobook_chunk_budget
from ..logic.source_cleaning import deterministic as epub
from ..logic.source_cleaning.deterministic import text_segments
from . import PACKAGE_CORE_VERSION, markup_importers

# Import budgets (M05.2). Failures are structured rejections — the whole
# import is refused, never a silently truncated book.
MAX_TXT_BYTES = 10 * 1024 * 1024
MAX_EPUB_ZIP_BYTES = 64 * 1024 * 1024
MAX_EPUB_ENTRIES = 10_000
MAX_EPUB_ENTRY_BYTES = 32 * 1024 * 1024
MAX_EPUB_EXPANDED_BYTES = 256 * 1024 * 1024


def _limit_error(error_code: str, message: str) -> dict[str, Any]:
    return {
        "ok": False,
        "errorType": "LimitExceeded",
        "text": "",
        "category": "error",
        "errorCode": error_code,
        "message": message,
        "probe": {},
    }


def _json_value(value: Any) -> Any:
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return _json_value(dataclasses.asdict(value))
    if isinstance(value, dict):
        return {str(key): _json_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_value(item) for item in value]
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def package_info() -> dict[str, Any]:
    """Describe the loaded portable core (diagnostics only)."""

    return {
        "coreVersion": PACKAGE_CORE_VERSION,
        "module": __name__,
        "file": __file__,
        "pythonVersion": sys.version.split()[0],
    }


def extract_epub(
    data: bytes,
    *,
    remove_footnotes: bool = False,
    filter_citations: bool = True,
) -> dict[str, Any]:
    """Extract narrative text from EPUB bytes.

    Returns a JSON-compatible record: ``{ok, text, category, errorCode,
    message, probe}``. ``category`` is ``normal`` or a rejection class
    (``encrypted``, ``image_only``, ``parser_empty``, ``empty``). Structural
    errors return ``ok: false`` with a stable error type instead of raising.
    """

    if not isinstance(data, (bytes, bytearray)):
        raise TypeError("extract_epub expects bytes")
    if len(data) == 0:
        return {
            "ok": False,
            "errorType": "EmptyInput",
            "text": "",
            "category": "empty",
            "errorCode": "epub_empty",
            "message": "The uploaded file is empty.",
            "probe": {},
        }
    if len(data) > MAX_EPUB_ZIP_BYTES:
        return _limit_error(
            "epub_too_large",
            f"EPUB archive is {len(data)} bytes; the limit is {MAX_EPUB_ZIP_BYTES} bytes.",
        )

    # Budgets read from the central directory before any entry is inflated
    # (M05.2): reject oversized archives without allocating their content.
    try:
        with zipfile.ZipFile(io.BytesIO(bytes(data))) as archive:
            entries = archive.infolist()
    except (zipfile.BadZipFile, OSError):
        entries = None  # fall through; the extractor reports the parse failure
    if entries is not None:
        if len(entries) > MAX_EPUB_ENTRIES:
            return _limit_error(
                "epub_too_many_entries",
                f"EPUB has {len(entries)} entries; the limit is {MAX_EPUB_ENTRIES}.",
            )
        expanded = 0
        for entry in entries:
            if entry.file_size > MAX_EPUB_ENTRY_BYTES:
                return _limit_error(
                    "epub_entry_too_large",
                    f"EPUB entry expands to {entry.file_size} bytes; the per-entry limit is "
                    f"{MAX_EPUB_ENTRY_BYTES} bytes.",
                )
            expanded += entry.file_size
            if expanded > MAX_EPUB_EXPANDED_BYTES:
                return _limit_error(
                    "epub_expanded_too_large",
                    f"EPUB expands beyond {MAX_EPUB_EXPANDED_BYTES} bytes across all entries.",
                )

    # Temporary working file inside the worker's own filesystem. Archive
    # entry names are never used as filesystem destinations (M02.7).
    handle, path = tempfile.mkstemp(prefix="pandrator-import-", suffix=".epub")
    try:
        with os.fdopen(handle, "wb") as stream:
            stream.write(bytes(data))
        result = epub.extract_epub_with_diagnostics(
            path,
            remove_footnotes=remove_footnotes,
            filter_citations=filter_citations,
        )
    except Exception as exc:  # structured error is the contract, not a raise
        return {
            "ok": False,
            "errorType": type(exc).__name__,
            "text": "",
            "category": "error",
            "errorCode": "epub_extraction_failed",
            "message": str(exc),
            "probe": {},
        }
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass

    payload = _json_value(result)
    probe = payload.get("probe") or {}
    return {
        "ok": bool(result.ok),
        "errorType": None,
        "text": payload.get("text", ""),
        "category": payload.get("category", ""),
        "errorCode": payload.get("errorCode") or payload.get("error_code"),
        "message": payload.get("message", ""),
        "probe": {
            "narrativeDocumentCount": probe.get("narrative_document_count", 0),
            "encryptedNarrativeResources": list(probe.get("encrypted_narrative_resources") or []),
            "rawVisibleTextChars": probe.get("raw_visible_text_chars", 0),
            "imageCount": probe.get("image_count", 0),
        },
    }


def extract_text(data: bytes, *, file_name: str = "") -> dict[str, Any]:
    """Extract narrative text from plain text / pasted text (M05.1).

    UTF-8 (with or without BOM) plus BOM-marked UTF-16/UTF-32 are
    accepted; anything else (missing-BOM non-UTF-8 bytes, invalid
    sequences) is rejected with a structured error instead of producing
    mojibake narration. Paragraph structure (blank-line separated) and
    ``[[Chapter]]Title`` marker lines are preserved for
    ``segment_text``; total size is bounded by ``MAX_TXT_BYTES``.
    """

    if not isinstance(data, (bytes, bytearray)):
        raise TypeError("extract_text expects bytes")
    data = bytes(data)
    if len(data) == 0:
        return {
            "ok": False,
            "errorType": "EmptyInput",
            "text": "",
            "category": "empty",
            "errorCode": "txt_empty",
            "message": "The uploaded text is empty.",
            "probe": {},
        }
    if len(data) > MAX_TXT_BYTES:
        return _limit_error(
            "txt_too_large",
            f"Text is {len(data)} bytes; the limit is {MAX_TXT_BYTES} bytes.",
        )
    if markup_importers.is_markup_file_name(file_name):
        # HTML / Markdown / FB2 / DOCX: converted to narration text with the
        # same paragraph + [[Chapter]] contract as plain TXT (M12).
        try:
            text = markup_importers.convert(data, file_name)
        except UnicodeDecodeError as exc:
            return {
                "ok": False,
                "errorType": "UnicodeDecodeError",
                "text": "",
                "category": "error",
                "errorCode": "txt_not_utf8",
                "message": f"{file_name or 'The file'} is not valid UTF-8 (byte offset {exc.start}). "
                "Re-save it as UTF-8 and import again.",
                "probe": {},
            }
        except markup_importers.MarkupFormatError as exc:
            return {
                "ok": False,
                "errorType": "MarkupFormatError",
                "text": "",
                "category": "error",
                "errorCode": exc.error_code,
                "message": str(exc),
                "probe": {},
            }
    else:
        try:
            text = markup_importers.decode_text(data)
        except UnicodeDecodeError as exc:
            encoding = markup_importers.bom_codec(data) or "UTF-8"
            if encoding != "UTF-8":
                hint = "Re-save it as UTF-8 or keep the byte order mark and import again."
            else:
                hint = "Re-save it as UTF-8 and import again."
            return {
                "ok": False,
                "errorType": "UnicodeDecodeError",
                "text": "",
                "category": "error",
                "errorCode": "txt_not_utf8",
                "message": f"{file_name or 'The text'} is not valid {encoding} (byte offset {exc.start}). {hint}",
                "probe": {},
            }

    text = text.replace("\r\n", "\n").replace("\r", "\n")
    if not text.strip():
        return {
            "ok": False,
            "errorType": "EmptyInput",
            "text": "",
            "category": "empty",
            "errorCode": "txt_empty",
            "message": "The uploaded text contains no narrative content.",
            "probe": {},
        }
    return {
        "ok": True,
        "errorType": None,
        "text": text,
        "category": "normal",
        "errorCode": None,
        "message": "",
        "probe": {
            "chars": len(text),
            "lines": text.count("\n") + 1,
            "file_name": file_name,
        },
    }


def _kokoro_policy_budget(language: str) -> dict[str, Any]:
    """Use the shared policy with explicit metadata for the browser's fixed model."""

    policy = audiobook_chunk_budget(
        {"audiobook_chunking": "model"},
        {"service": "Kokoro", "model": "kokoro"},
        language,
        model_metadata={},
    )
    return {
        "mode": policy["mode"],
        "profile": policy["profile"],
        "target_chars": policy["target_chars"],
        "cap_chars": policy["policy_limit_chars"],
        "reason": policy["reason"],
    }


def segment_text(text: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
    """Segment cleaned narration text sequentially (M05.5–M05.9).

    Delegates to the shared ``deterministic.text_segments`` helper — the
    same code the native preprocessor delegates to. The browser path is
    deterministic and sequential only; no ProcessPoolExecutor, no model
    segmentation is ever implied (M05.6, M05.7). The reported budget comes
    from ``audiobook_chunk_budget`` (M05.8), the same policy function the
    native app uses.
    """

    if not isinstance(text, str):
        raise TypeError("segment_text expects str")
    opts = options if isinstance(options, dict) else {}
    language = str(opts.get("language") or "en")
    max_sentence_length = opts.get("maxSentenceLength")
    if max_sentence_length is not None:
        max_sentence_length = int(max_sentence_length)
    budget = _kokoro_policy_budget(language)
    cap = max_sentence_length if max_sentence_length is not None else int(budget["cap_chars"])
    result = _json_value(
        text_segments.segment_text(text, language=language, max_sentence_length=cap)
    )
    result["budget"] = {**budget, "cap_chars": cap}
    return result
