"""Multi-format document text extraction and natural speech chunking."""

from __future__ import annotations

import csv
import io
import json
import posixpath
import re
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

from bs4 import BeautifulSoup
from charset_normalizer import from_bytes
from docx import Document as DocxDocument
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph
from pypdf import PdfReader

SUPPORTED_FORMATS: dict[str, str] = {
    ".pdf": "PDF Document",
    ".docx": "Word Document",
    ".txt": "Plain Text",
    ".md": "Markdown",
    ".markdown": "Markdown",
    ".epub": "EPUB eBook",
    ".odt": "OpenDocument Text",
    ".rtf": "Rich Text Format",
    ".html": "HTML Page",
    ".htm": "HTML Page",
    ".csv": "CSV Table",
    ".tsv": "TSV Table",
    ".json": "JSON Data",
    ".log": "Log File",
}

_ABBREVIATIONS = {
    "mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.",
    "vs.", "etc.", "e.g.", "i.e.", "fig.", "no.", "vol.", "p.", "pp.",
    "u.s.", "u.k.", "inc.", "ltd.", "corp.",
}

_RTF_SKIP_DESTINATIONS = frozenset({
    "fonttbl", "colortbl", "stylesheet", "info", "pict", "object",
    "header", "footer", "headerl", "headerr", "headerf",
    "footerl", "footerr", "footerf", "fldinst", "datastore",
    "themedata", "colorschememapping", "latentstyles", "listtable",
    "listoverridetable", "revtbl", "rsidtbl", "generator",
})

_SPEECH_WPM = 155


class UnsupportedFormatError(ValueError):
    """Raised when a file extension is not supported."""


class ExtractionError(ValueError):
    """Raised when a supported file cannot be parsed or contains no text."""


@dataclass(frozen=True)
class ExtractedDocument:
    """Result of extracting and preparing a document for human speech."""

    filename: str
    format_ext: str
    format_label: str
    text: str
    chunks: list[str]
    stats: dict[str, Any]
    metadata: dict[str, Any]


def _decode_bytes(data: bytes) -> str:
    """Decode raw bytes using UTF-8 first, then charset detection, then Latin-1."""
    if not data:
        return ""
    for encoding in ("utf-8-sig", "utf-8"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            pass
    best = from_bytes(data).best()
    if best is not None:
        return str(best)
    return data.decode("latin-1", errors="replace")


def _normalize_text(text: str) -> str:
    """Normalize line breaks, hyphenated wraps, and repeated spacing."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.split("\n")]
    cleaned = "\n".join(lines)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


def _strip_markdown(raw: str) -> str:
    """Convert Markdown markup into clean prose suitable for speech synthesis."""
    text = raw
    text = re.sub(r"```[\s\S]*?```", lambda m: "\n" + m.group(0).strip("`").strip() + "\n", text)
    text = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"^\s{0,3}#{1,6}\s+", "", text, flags=re.MULTILINE)
    text = re.sub(r"^\s*>\s?", "", text, flags=re.MULTILINE)
    text = re.sub(r"^\s*[-*+]\s+", "", text, flags=re.MULTILINE)
    text = re.sub(r"(\*\*|__|\*|_|~~)", "", text)
    text = re.sub(r"^\s*[-*_]{3,}\s*$", "", text, flags=re.MULTILINE)
    return text


def _extract_html_text(html_content: str) -> str:
    """Extract clean readable text from HTML/XHTML markup."""
    soup = BeautifulSoup(html_content, "lxml")
    for tag in soup(["script", "style", "noscript", "svg", "template"]):
        tag.decompose()
    blocks: list[str] = []
    for elem in soup.find_all(["h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "blockquote", "pre", "td", "th"]):
        if elem.find(["p", "li", "h1", "h2", "h3", "h4", "h5", "h6"]):
            continue
        snippet = elem.get_text(" ", strip=True)
        if snippet:
            blocks.append(snippet)
    if blocks:
        return "\n\n".join(blocks)
    return soup.get_text("\n", strip=True)


def _extract_pdf(data: bytes) -> tuple[str, dict[str, Any]]:
    """Extract text page by page from a PDF file."""
    try:
        reader = PdfReader(io.BytesIO(data))
    except Exception as exc:
        raise ExtractionError(f"Could not read PDF: {exc}") from exc

    if reader.is_encrypted:
        try:
            if reader.decrypt("") == 0:
                raise ExtractionError("PDF is password-protected and cannot be read.")
        except ExtractionError:
            raise
        except Exception as exc:
            raise ExtractionError(f"PDF is encrypted: {exc}") from exc

    pages: list[str] = []
    for page in reader.pages:
        page_text = page.extract_text() or ""
        if page_text.strip():
            pages.append(page_text.strip())

    return "\n\n".join(pages), {"pages": len(reader.pages)}


def _extract_docx(data: bytes) -> tuple[str, dict[str, Any]]:
    """Extract paragraphs and tables in reading order from a DOCX file."""
    try:
        doc = DocxDocument(io.BytesIO(data))
    except Exception as exc:
        raise ExtractionError(f"Could not read DOCX: {exc}") from exc

    parts: list[str] = []
    para_count = 0
    table_count = 0
    for child in doc.element.body.iterchildren():
        if isinstance(child, CT_P):
            text = Paragraph(child, doc).text.strip()
            if text:
                parts.append(text)
                para_count += 1
        elif isinstance(child, CT_Tbl):
            table = Table(child, doc)
            table_count += 1
            for row in table.rows:
                cells = [cell.text.strip() for cell in row.cells if cell.text.strip()]
                if cells:
                    parts.append(". ".join(cells) + ".")

    return "\n\n".join(parts), {"paragraphs": para_count, "tables": table_count}


def _extract_epub(data: bytes) -> tuple[str, dict[str, Any]]:
    """Extract chapter text in spine order from an EPUB archive."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except Exception as exc:
        raise ExtractionError(f"Could not read EPUB: {exc}") from exc

    with zf:
        names = set(zf.namelist())
        spine_paths: list[str] = []

        if "META-INF/container.xml" in names:
            try:
                container_root = ET.fromstring(zf.read("META-INF/container.xml"))
                rootfile_el = container_root.find(".//{*}rootfile")
                if rootfile_el is not None and rootfile_el.attrib.get("full-path"):
                    opf_path = rootfile_el.attrib["full-path"]
                    opf_dir = posixpath.dirname(opf_path)
                    opf_root = ET.fromstring(zf.read(opf_path))
                    manifest: dict[str, str] = {}
                    for item in opf_root.findall(".//{*}manifest/{*}item"):
                        item_id = item.attrib.get("id")
                        href = item.attrib.get("href")
                        if item_id and href:
                            resolved = posixpath.normpath(posixpath.join(opf_dir, href)) if opf_dir else href
                            manifest[item_id] = resolved
                    for itemref in opf_root.findall(".//{*}spine/{*}itemref"):
                        idref = itemref.attrib.get("idref")
                        if idref and idref in manifest and manifest[idref] in names:
                            spine_paths.append(manifest[idref])
            except ET.ParseError:
                spine_paths = []

        if not spine_paths:
            spine_paths = sorted(
                n for n in names if n.lower().endswith((".xhtml", ".html", ".htm"))
            )

        chapters: list[str] = []
        for path in spine_paths:
            raw_html = _decode_bytes(zf.read(path))
            chapter_text = _extract_html_text(raw_html)
            if chapter_text.strip():
                chapters.append(chapter_text.strip())

    return "\n\n".join(chapters), {"chapters": len(chapters)}


def _extract_odt(data: bytes) -> tuple[str, dict[str, Any]]:
    """Extract text paragraphs from an OpenDocument Text (.odt) archive."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except Exception as exc:
        raise ExtractionError(f"Could not read ODT: {exc}") from exc

    with zf:
        if "content.xml" not in zf.namelist():
            raise ExtractionError("Invalid ODT archive: missing content.xml.")
        try:
            root = ET.fromstring(zf.read("content.xml"))
        except ET.ParseError as exc:
            raise ExtractionError(f"Invalid ODT content.xml: {exc}") from exc

    paragraphs: list[str] = []
    for elem in root.iter():
        tag = elem.tag.split("}")[-1]
        if tag in ("h", "p"):
            text = "".join(elem.itertext()).strip()
            if text:
                paragraphs.append(text)

    return "\n\n".join(paragraphs), {"paragraphs": len(paragraphs)}


def _extract_rtf(data: bytes) -> tuple[str, dict[str, Any]]:
    """Parse RTF control words and Unicode/hex escapes into clean plain text."""
    src = data.decode("latin-1", errors="replace")
    out: list[str] = []
    stack: list[tuple[int, bool]] = []
    uc_skip = 1
    skip_group = False
    i = 0
    n = len(src)

    while i < n:
        ch = src[i]
        if ch == "{":
            stack.append((uc_skip, skip_group))
            i += 1
        elif ch == "}":
            if stack:
                uc_skip, skip_group = stack.pop()
            i += 1
        elif ch == "\\":
            i += 1
            if i >= n:
                break
            nxt = src[i]
            if nxt in ("\\", "{", "}"):
                if not skip_group:
                    out.append(nxt)
                i += 1
            elif nxt == "'":
                hex_part = src[i + 1 : i + 3]
                if len(hex_part) == 2 and all(c in "0123456789abcdefABCDEF" for c in hex_part):
                    if not skip_group:
                        out.append(bytes([int(hex_part, 16)]).decode("cp1252", errors="replace"))
                    i += 3
                else:
                    i += 1
            elif nxt == "*":
                skip_group = True
                i += 1
            elif nxt in ("\r", "\n"):
                if not skip_group:
                    out.append("\n")
                i += 1
            elif nxt == "~":
                if not skip_group:
                    out.append(" ")
                i += 1
            elif nxt in ("-", "_"):
                if not skip_group and nxt == "_":
                    out.append("-")
                i += 1
            elif nxt.isalpha():
                word_start = i
                while i < n and src[i].isalpha():
                    i += 1
                word = src[word_start:i]
                param_start = i
                if i < n and src[i] in ("-", "+"):
                    i += 1
                while i < n and src[i].isdigit():
                    i += 1
                param = src[param_start:i]
                if i < n and src[i] == " ":
                    i += 1

                if word in _RTF_SKIP_DESTINATIONS:
                    skip_group = True
                elif word == "uc" and param.lstrip("+-").isdigit():
                    uc_skip = max(0, int(param))
                elif word == "u" and param.lstrip("+-").isdigit():
                    code = int(param)
                    if code < 0:
                        code += 65536
                    if not skip_group:
                        out.append(chr(code))
                    # Skip fallback ANSI chars following \uN
                    skipped = 0
                    while skipped < uc_skip and i < n and src[i] not in ("{", "}", "\\"):
                        i += 1
                        skipped += 1
                elif not skip_group:
                    if word in ("par", "line"):
                        out.append("\n")
                    elif word == "tab":
                        out.append(" ")
                    elif word == "emdash":
                        out.append("—")
                    elif word == "endash":
                        out.append("–")
                    elif word == "lquote":
                        out.append("'")
                    elif word == "rquote":
                        out.append("'")
                    elif word == "ldblquote":
                        out.append('"')
                    elif word == "rdblquote":
                        out.append('"')
                    elif word == "bullet":
                        out.append("• ")
            else:
                i += 1
        elif ch in ("\r", "\n"):
            i += 1
        else:
            if not skip_group:
                out.append(ch)
            i += 1

    return "".join(out), {}


def _extract_delimited(data: bytes, delimiter: str) -> tuple[str, dict[str, Any]]:
    """Convert CSV/TSV rows into spoken sentences using header labels."""
    text = _decode_bytes(data)
    rows = list(csv.reader(io.StringIO(text), delimiter=delimiter))
    if not rows:
        return "", {"rows": 0}

    headers = [h.strip() for h in rows[0]]
    has_header = len(rows) > 1 and any(h for h in headers)
    data_rows = rows[1:] if has_header else rows
    spoken_lines: list[str] = []

    for idx, row in enumerate(data_rows, start=1):
        cells = [c.strip() for c in row]
        if not any(cells):
            continue
        if has_header:
            pairs = [
                f"{headers[col] if col < len(headers) and headers[col] else f'Column {col + 1}'} is {val}"
                for col, val in enumerate(cells)
                if val
            ]
            if pairs:
                spoken_lines.append(f"Row {idx}: " + ", ".join(pairs) + ".")
        else:
            spoken_lines.append(", ".join(c for c in cells if c) + ".")

    return "\n".join(spoken_lines), {"rows": len(spoken_lines)}


def _flatten_json(value: Any, prefix: str = "") -> list[str]:
    """Turn nested JSON objects/arrays into readable spoken statements."""
    lines: list[str] = []
    if isinstance(value, dict):
        for k, v in value.items():
            label = f"{prefix} {k}".strip() if prefix else str(k)
            if isinstance(v, (dict, list)):
                lines.extend(_flatten_json(v, label))
            else:
                lines.append(f"{label}: {v}.")
    elif isinstance(value, list):
        for idx, item in enumerate(value, start=1):
            label = f"{prefix} item {idx}".strip()
            if isinstance(item, (dict, list)):
                lines.extend(_flatten_json(item, label))
            else:
                lines.append(f"{label}: {item}.")
    else:
        lines.append(f"{prefix}: {value}." if prefix else f"{value}.")
    return lines


def _extract_json(data: bytes) -> tuple[str, dict[str, Any]]:
    """Parse JSON and format it cleanly for reading aloud."""
    raw = _decode_bytes(data)
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ExtractionError(f"Invalid JSON file: {exc}") from exc
    lines = _flatten_json(parsed)
    return "\n".join(lines), {}


def _split_long_sentence(sentence: str, max_chars: int) -> list[str]:
    """Break an oversized sentence at natural pauses or word boundaries."""
    if len(sentence) <= max_chars:
        return [sentence]

    chunks: list[str] = []
    remaining = sentence.strip()
    while len(remaining) > max_chars:
        window = remaining[: max_chars + 1]
        cut = -1
        for sep in ("; ", ": ", ", ", " — ", " - "):
            pos = window.rfind(sep)
            if pos >= max_chars // 3:
                cut = pos + len(sep.rstrip())
                break
        if cut == -1:
            space_pos = window.rfind(" ")
            cut = space_pos if space_pos >= max_chars // 3 else max_chars
        part = remaining[:cut].strip()
        if part:
            chunks.append(part)
        remaining = remaining[cut:].strip()
    if remaining:
        chunks.append(remaining)
    return chunks


def chunk_for_speech(text: str, max_chars: int = 260) -> list[str]:
    """Split normalized text into natural sentence-sized chunks for human-like TTS."""
    normalized = _normalize_text(text)
    if not normalized:
        return []

    chunks: list[str] = []
    for paragraph in normalized.split("\n\n"):
        para = re.sub(r"\s+", " ", paragraph).strip()
        if not para:
            continue

        start = 0
        i = 0
        length = len(para)
        sentences: list[str] = []
        while i < length:
            ch = para[i]
            if ch in ".!?…":
                end = i + 1
                while end < length and para[end] in ".!?…\"')]}":
                    end += 1
                if end == length or para[end].isspace():
                    candidate = para[start:end].strip()
                    last_word = candidate.rstrip("\"' )]}").split()[-1].lower() if candidate.split() else ""
                    is_abbrev = last_word in _ABBREVIATIONS
                    is_decimal = (
                        ch == "."
                        and i > 0
                        and i + 1 < length
                        and para[i - 1].isdigit()
                        and para[i + 1].isdigit()
                    )
                    if not is_abbrev and not is_decimal:
                        sentences.append(candidate)
                        start = end
                        while start < length and para[start].isspace():
                            start += 1
                        i = start
                        continue
            i += 1

        tail = para[start:].strip()
        if tail:
            sentences.append(tail)

        for sentence in sentences:
            chunks.extend(_split_long_sentence(sentence, max_chars=max_chars))

    return chunks


def build_stats(text: str, chunks: list[str]) -> dict[str, Any]:
    """Compute reading and listening statistics plus a <=300-char preview."""
    words = re.findall(r"\S+", text)
    word_count = len(words)
    est_seconds = round((word_count / _SPEECH_WPM) * 60) if word_count else 0
    flat = re.sub(r"\s+", " ", text).strip()
    if len(flat) <= 300:
        preview = flat
    else:
        cut = flat[:297].rfind(" ")
        preview = (flat[:cut] if cut > 180 else flat[:297]).rstrip(" ,;:-") + "..."
    return {
        "words": word_count,
        "characters": len(text),
        "chunks": len(chunks),
        "estimated_seconds": est_seconds,
        "preview_300": preview,
    }


def extract_document(filename: str, data: bytes) -> ExtractedDocument:
    """Extract clean readable text and speech chunks from a supported document."""
    ext = Path(filename).suffix.lower()
    if ext not in SUPPORTED_FORMATS:
        supported_list = ", ".join(sorted(SUPPORTED_FORMATS))
        raise UnsupportedFormatError(f"Unsupported format '{ext or 'none'}'. Supported: {supported_list}")

    if not data:
        raise ExtractionError("Uploaded file is empty.")

    metadata: dict[str, Any] = {}
    if ext == ".pdf":
        raw_text, metadata = _extract_pdf(data)
    elif ext == ".docx":
        raw_text, metadata = _extract_docx(data)
    elif ext == ".epub":
        raw_text, metadata = _extract_epub(data)
    elif ext == ".odt":
        raw_text, metadata = _extract_odt(data)
    elif ext == ".rtf":
        raw_text, metadata = _extract_rtf(data)
    elif ext in (".html", ".htm"):
        raw_text = _extract_html_text(_decode_bytes(data))
    elif ext in (".md", ".markdown"):
        raw_text = _strip_markdown(_decode_bytes(data))
    elif ext == ".csv":
        raw_text, metadata = _extract_delimited(data, ",")
    elif ext == ".tsv":
        raw_text, metadata = _extract_delimited(data, "\t")
    elif ext == ".json":
        raw_text, metadata = _extract_json(data)
    else:
        raw_text = _decode_bytes(data)

    clean_text = _normalize_text(raw_text)
    if not clean_text:
        raise ExtractionError(
            "No readable text found in this file (scanned image PDFs without OCR have no text layer)."
        )

    chunks = chunk_for_speech(clean_text)
    stats = build_stats(clean_text, chunks)
    return ExtractedDocument(
        filename=Path(filename).name,
        format_ext=ext,
        format_label=SUPPORTED_FORMATS[ext],
        text=clean_text,
        chunks=chunks,
        stats=stats,
        metadata=metadata,
    )
