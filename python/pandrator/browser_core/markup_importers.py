"""Convert markup document formats into plain narration text (M12).

Each converter maps its format onto the TXT contract consumed downstream
(``extract_text`` → ``segment_text``): UTF-8 text, paragraphs separated by a
blank line, chapter headings as ``[[Chapter]]Title`` marker lines. Only the
Python standard library is used — these modules must run inside Pyodide.

Supported suffixes: ``.html``/``.htm``, ``.md``/``.markdown``, ``.fb2``,
``.docx``, ``.odt``.
"""

from __future__ import annotations

import io
import re
import zipfile
from html.parser import HTMLParser
from xml.etree import ElementTree as ET

CHAPTER_MARKER = "[[Chapter]]"
MARKUP_SUFFIXES = frozenset({".html", ".htm", ".md", ".markdown", ".fb2", ".docx", ".odt"})


class MarkupFormatError(ValueError):
    """A file with a supported extension could not be parsed as that format."""

    def __init__(self, message: str, *, error_code: str = "import_invalid_markup") -> None:
        super().__init__(message)
        self.error_code = error_code


def is_markup_file_name(file_name: str) -> bool:
    return _suffix(file_name) in MARKUP_SUFFIXES


def convert(data: bytes, file_name: str) -> str:
    """Convert *data* to narration text, or raise a structured parse error."""

    suffix = _suffix(file_name)
    if suffix in {".html", ".htm"}:
        return html_to_text(data, file_name)
    if suffix in {".md", ".markdown"}:
        return markdown_to_text(data, file_name)
    if suffix == ".fb2":
        return fb2_to_text(data, file_name)
    if suffix == ".docx":
        return docx_to_text(data, file_name)
    if suffix == ".odt":
        return odt_to_text(data, file_name)
    raise MarkupFormatError(f"No converter for {suffix or file_name!r}")


def _suffix(file_name: str) -> str:
    lower = file_name.lower()
    dot = lower.rfind(".")
    return lower[dot:] if dot > 0 else ""


_BOM_CODECS: tuple[tuple[bytes, str], ...] = (
    (b"\xff\xfe\x00\x00", "utf-32"),  # UTF-32 LE (must precede its UTF-16 LE prefix)
    (b"\x00\x00\xfe\xff", "utf-32"),  # UTF-32 BE
    (b"\xff\xfe", "utf-16"),          # UTF-16 LE
    (b"\xfe\xff", "utf-16"),          # UTF-16 BE
)


def bom_codec(data: bytes) -> str | None:
    """Return the codec for a BOM-prefixed UTF-16/32 payload, else None."""
    for bom, codec in _BOM_CODECS:
        if data.startswith(bom):
            return codec
    return None


def decode_text(data: bytes) -> str:
    """Decode text honoring a UTF-16/32 byte-order mark; otherwise strict UTF-8.

    BOM'd UTF-16/UTF-32 text files are a common export from Windows
    editors. Without a BOM the encoding is ambiguous, so non-UTF-8 bytes
    still raise UnicodeDecodeError (structured ``txt_not_utf8`` error)
    instead of producing mojibake narration.
    """
    codec = bom_codec(data)
    if codec is not None:
        return data.decode(codec, errors="strict")
    return data.decode("utf-8-sig", errors="strict")


def _collapse_ws(text: str) -> str:
    return re.sub(r"[ \t 　]+", " ", text).strip()


def _join_blocks(blocks: list[str]) -> str:
    cleaned = [_collapse_ws(block) for block in blocks]
    return "\n\n".join(block for block in cleaned if block)


# --------------------------------------------------------------------------
# HTML
# --------------------------------------------------------------------------

_BLOCK_TAGS = frozenset(
    {
        "address", "article", "aside", "blockquote", "dd", "details", "div", "dl", "dt",
        "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4",
        "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section",
        "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
    }
)
_SKIP_TAGS = frozenset({"script", "style", "noscript", "template", "head", "svg", "canvas"})
_HEADING_TAGS = {"h1", "h2", "h3"}
_VOID_TAGS = frozenset(
    {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
)


class _NarrativeHtmlParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.blocks: list[str] = []
        self._skip_depth = 0
        self._buf: list[str] = []
        self._heading: str | None = None  # tag name when inside h1–h3
        self._open_heading: str | None = None

    def _flush(self) -> None:
        if self._heading is None and self._buf:
            self.blocks.append("".join(self._buf))
        self._buf = []

    def _flush_chapter(self) -> None:
        if self._heading is not None:
            title = _collapse_ws("".join(self._buf))
            if title:
                self.blocks.append(f"{CHAPTER_MARKER}{title}")
            self._buf = []
            self._heading = None

    def handle_starttag(self, tag: str, attrs) -> None:  # noqa: ANN001 - HTMLParser API
        if tag in _SKIP_TAGS:
            self._flush()
            self._skip_depth += 1
            return
        if self._skip_depth:
            return
        if tag in _HEADING_TAGS:
            self._flush()
            self._heading = tag
            self._open_heading = tag
            return
        if tag == "br":
            self._flush()
            return
        if tag in _BLOCK_TAGS:
            self._flush()

    def handle_endtag(self, tag: str) -> None:
        if tag in _SKIP_TAGS:
            self._flush()
            self._skip_depth = max(0, self._skip_depth - 1)
            return
        if self._skip_depth:
            return
        if self._open_heading is not None and tag == self._open_heading:
            self._flush_chapter()
            self._open_heading = None
            return
        if tag in _BLOCK_TAGS:
            self._flush()

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        self._buf.append(data)

    def close(self) -> None:
        super().close()
        if self._heading is not None:
            self._flush_chapter()
        else:
            self._flush()


def html_to_text(data: bytes, file_name: str = "") -> str:
    source = decode_text(data)
    parser = _NarrativeHtmlParser()
    parser.feed(source)
    parser.close()
    return _join_blocks(parser.blocks)


# --------------------------------------------------------------------------
# Markdown
# --------------------------------------------------------------------------

_ATX_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
_SETEXT_RE = re.compile(r"^(?:=+|-{2,})\s*$")
_FENCE_RE = re.compile(r"^\s*(```|~~~)")
_LIST_RE = re.compile(r"^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+(.*)$")
_HR_RE = re.compile(r"^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$")
_TABLE_SEP_RE = re.compile(r"^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$")
_LINK_DEF_RE = re.compile(r"^\s*\[[^\]]+\]:\s+\S+")
_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\([^)]*\)")
_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]*\)")
_REF_LINK_RE = re.compile(r"\[([^\]]+)\]\[[^\]]*\]")
_INLINE_CODE_RE = re.compile(r"`([^`]+)`")
_BOLD_RE = re.compile(r"(\*\*|__)(.+?)\1", re.DOTALL)
_ITALIC_RE = re.compile(r"(?<!\w)[*_]([^*_\n]+)[*_](?!\w)")
_ESCAPE_RE = re.compile(r"\\([\\`*_{}\[\]()#+\-.!|>~])")


def _md_inline(text: str) -> str:
    text = _IMAGE_RE.sub("", text)
    text = _LINK_RE.sub(r"\1", text)
    text = _REF_LINK_RE.sub(r"\1", text)
    text = _INLINE_CODE_RE.sub(r"\1", text)
    text = _BOLD_RE.sub(r"\2", text)
    text = _ITALIC_RE.sub(r"\1", text)
    text = _ESCAPE_RE.sub(r"\1", text)
    return text.strip()


def markdown_to_text(data: bytes, file_name: str = "") -> str:
    source = decode_text(data).replace("\r\n", "\n").replace("\r", "\n")
    lines = source.split("\n")
    blocks: list[str] = []
    paragraph: list[str] = []
    in_fence = False
    fence_marker = ""
    in_front_matter = False
    in_list = False
    # Front matter only when a closing delimiter actually follows; otherwise a
    # leading '---' is just a horizontal rule and must not swallow the file.
    has_front_matter = (
        len(lines) > 1
        and lines[0].strip() in {"---", "..."}
        and any(line.strip() in {"---", "..."} for line in lines[1:51])
    )

    def flush_paragraph() -> None:
        nonlocal paragraph
        if paragraph:
            blocks.append(" ".join(paragraph))
            paragraph = []

    for index, line in enumerate(lines):
        if index == 0 and has_front_matter:
            in_front_matter = True
            continue
        if in_front_matter:
            if line.strip() in {"---", "..."}:
                in_front_matter = False
            continue
        fence = _FENCE_RE.match(line)
        if fence:
            if not in_fence:
                in_fence = True
                fence_marker = fence.group(1)
                flush_paragraph()
                continue
            if line.strip().startswith(fence_marker):
                in_fence = False
            continue
        if in_fence:
            continue
        stripped = line.strip()

        # Setext heading: an underline directly under a paragraph line.
        # Checked before the HR rule — CommonMark reads `Title\n---` as an h2.
        # Only the last line becomes the heading; earlier lines stay a
        # paragraph (lazy-continued text directly above the underline).
        if _SETEXT_RE.match(stripped):
            if paragraph and not in_list:
                last_line = paragraph.pop()
                if paragraph:
                    blocks.append(" ".join(paragraph))
                    paragraph = []
                paragraph = []
                title = _md_inline(last_line)
                if title:
                    blocks.append(f"{CHAPTER_MARKER}{title}")
                in_list = False
                continue
            # Stray underline with nothing to head: decorative, drop it.
            continue
        if _HR_RE.match(line):
            flush_paragraph()
            in_list = False
            continue
        if _TABLE_SEP_RE.match(line) and "|" in line:
            flush_paragraph()
            continue
        if _LINK_DEF_RE.match(line):
            flush_paragraph()
            continue
        if not stripped:
            flush_paragraph()
            in_list = False
            continue

        atx = _ATX_RE.match(stripped)
        if atx:
            flush_paragraph()
            level = len(atx.group(1))
            title = _md_inline(atx.group(2))
            if not title:
                in_list = False
                continue
            if level <= 3:
                blocks.append(f"{CHAPTER_MARKER}{title}")
            else:
                blocks.append(title)
            in_list = False
            continue

        item = _LIST_RE.match(line)
        if item:
            flush_paragraph()
            text = _md_inline(item.group(1))
            if text:
                blocks.append(text)
            in_list = True
            continue

        if stripped.startswith("|"):
            # Pipe row without being a separator: table content, not narration.
            flush_paragraph()
            in_list = False
            continue

        text = _md_inline(stripped.lstrip("> ").strip())
        if not text:
            continue
        if in_list:
            flush_paragraph()
            in_list = False
        paragraph.append(text)

    flush_paragraph()
    return _join_blocks(blocks)


# --------------------------------------------------------------------------
# FB2 (FictionBook 2)
# --------------------------------------------------------------------------


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def fb2_to_text(data: bytes, file_name: str = "") -> str:
    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        try:
            root = ET.fromstring(decode_text(data))
        except ET.ParseError as exc:
            raise MarkupFormatError(
                f"{file_name or 'The file'} is not valid FB2 XML ({exc}).",
                error_code="import_invalid_fb2",
            ) from exc
    if _local(root.tag).lower() != "fictionbook":
        raise MarkupFormatError(
            f"{file_name or 'The file'} is not an FB2 (FictionBook) document.",
            error_code="import_invalid_fb2",
        )

    blocks: list[str] = []

    def emit_paragraph(element: ET.Element) -> None:
        # itertext keeps strong/emphasis/a inner text, drops embedded markup.
        text = _collapse_ws("".join(element.itertext()))
        if text:
            blocks.append(text)

    def emit_title(title_element: ET.Element) -> None:
        title = " ".join(
            _collapse_ws("".join(p.itertext())) for p in title_element.iter() if _local(p.tag) == "p"
        ).strip()
        if title:
            blocks.append(f"{CHAPTER_MARKER}{title}")

    def walk_section(section: ET.Element) -> None:
        for part in section:
            tag = _local(part.tag)
            if tag == "title":
                emit_title(part)
            elif tag == "section":
                if not part.get("name"):  # nested notes/comments bodies
                    walk_section(part)
            elif tag == "subtitle":
                emit_paragraph(part)
            elif tag in {"p", "epigraph", "cite", "poem", "stanza", "v"}:
                emit_paragraph(part)
            elif tag == "empty-line":
                blocks.append("")

    for body in root:
        if _local(body.tag) != "body":
            continue
        if body.get("name"):  # notes/comments bodies are not narration
            continue
        walk_section(body)

    joined = _join_blocks(blocks)
    if not joined.strip():
        raise MarkupFormatError(
            f"{file_name or 'The file'} contains no narrative text.",
            error_code="import_empty_markup",
        )
    return joined


# --------------------------------------------------------------------------
# DOCX (Office Open XML)
# --------------------------------------------------------------------------

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_CHAPTER_STYLES = re.compile(r"^(heading1|heading2|title)$", re.IGNORECASE)


def _docx_paragraph_text(paragraph: ET.Element) -> str:
    parts: list[str] = []
    for element in paragraph.iter():
        tag = element.tag
        if tag == f"{_W}t":
            parts.append(element.text or "")
        elif tag == f"{_W}tab":
            parts.append(" ")
        elif tag in {f"{_W}br", f"{_W}cr"}:
            parts.append(" ")
        elif tag == f"{_W}noBreakHyphen":
            parts.append("-")
    return "".join(parts)


def docx_to_text(data: bytes, file_name: str = "") -> str:
    label = file_name or "The file"
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            try:
                document_xml = archive.read("word/document.xml")
            except KeyError as exc:
                raise MarkupFormatError(
                    f"{label} is not a DOCX document (word/document.xml missing).",
                    error_code="import_invalid_docx",
                ) from exc
    except zipfile.BadZipFile as exc:
        raise MarkupFormatError(
            f"{label} is not a valid DOCX (zip) package.",
            error_code="import_invalid_docx",
        ) from exc

    try:
        root = ET.fromstring(document_xml)
    except ET.ParseError as exc:
        raise MarkupFormatError(
            f"{label} contains unreadable DOCX XML ({exc}).",
            error_code="import_invalid_docx",
        ) from exc

    blocks: list[str] = []
    for paragraph in root.iter(f"{_W}p"):
        text = _collapse_ws(_docx_paragraph_text(paragraph))
        if not text:
            continue
        style = ""
        for element in paragraph.iter(f"{_W}pStyle"):
            style = (element.get(f"{_W}val") or "").replace(" ", "").strip()
            break
        if _CHAPTER_STYLES.match(style):
            blocks.append(f"{CHAPTER_MARKER}{text}")
        else:
            blocks.append(text)

    joined = _join_blocks(blocks)
    if not joined.strip():
        raise MarkupFormatError(
            f"{label} contains no narrative text.",
            error_code="import_empty_markup",
        )
    return joined


# --------------------------------------------------------------------------
# ODT (OpenDocument Text)
# --------------------------------------------------------------------------

_OFFICE = "{urn:oasis:names:tc:opendocument:xmlns:office:1.0}"
_TEXT = "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}"
_ODT_CHAPTER_STYLES = re.compile(r"^(heading1|heading_20_1|heading2|heading_20_2|title)$", re.IGNORECASE)


def _odt_paragraph_text(paragraph: ET.Element) -> str:
    """Flatten one ``text:p``/``text:h`` node in document order.

    ``text:s`` is a counted space run (``text:c`` count, default 1),
    ``text:tab`` and ``text:line-break`` are single spaces, link/span text
    is narration (link targets are dropped), and every tail belongs to the
    narration flow.
    """

    ordered: list[str] = []
    if paragraph.text:
        ordered.append(paragraph.text)
    for element in paragraph.iter():
        if element is paragraph:
            continue
        tag = element.tag
        if tag == f"{_TEXT}s":
            count = element.get(f"{_TEXT}c")
            try:
                ordered.append(" " * (int(count) if count else 1))
            except ValueError:
                ordered.append(" ")
            if element.tail:
                ordered.append(element.tail)
        elif tag in {f"{_TEXT}tab", f"{_TEXT}line-break"}:
            ordered.append(" ")
            if element.tail:
                ordered.append(element.tail)
        else:
            if element.text:
                ordered.append(element.text)
            if element.tail:
                ordered.append(element.tail)
    return "".join(ordered)


def odt_to_text(data: bytes, file_name: str = "") -> str:
    label = file_name or "The file"
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            try:
                content_xml = archive.read("content.xml")
            except KeyError as exc:
                raise MarkupFormatError(
                    f"{label} is not an ODT document (content.xml missing).",
                    error_code="import_invalid_odt",
                ) from exc
    except zipfile.BadZipFile as exc:
        raise MarkupFormatError(
            f"{label} is not a valid ODT (zip) package.",
            error_code="import_invalid_odt",
        ) from exc

    try:
        root = ET.fromstring(content_xml)
    except ET.ParseError as exc:
        raise MarkupFormatError(
            f"{label} contains unreadable ODT XML ({exc}).",
            error_code="import_invalid_odt",
        ) from exc

    blocks: list[str] = []
    for paragraph in root.iter():
        tag = _local(paragraph.tag)
        if tag not in {"p", "h"}:
            continue
        if paragraph.tag not in {f"{_TEXT}p", f"{_TEXT}h"}:
            continue
        text = _collapse_ws(_odt_paragraph_text(paragraph))
        if not text:
            continue
        style = (paragraph.get(f"{_TEXT}style-name") or "").replace(" ", "").strip()
        if tag == "h" or _ODT_CHAPTER_STYLES.match(style):
            blocks.append(f"{CHAPTER_MARKER}{text}")
        else:
            blocks.append(text)

    joined = _join_blocks(blocks)
    if not joined.strip():
        raise MarkupFormatError(
            f"{label} contains no narrative text.",
            error_code="import_empty_markup",
        )
    return joined
