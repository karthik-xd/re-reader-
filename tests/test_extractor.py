"""Unit tests for multi-format extraction and speech chunking."""

from __future__ import annotations

import io
import zipfile

import pytest
from docx import Document as DocxDocument

from extractor import (
    ExtractionError,
    UnsupportedFormatError,
    build_stats,
    chunk_for_speech,
    extract_document,
)


def _build_minimal_pdf(text: str) -> bytes:
    """Create a valid single-page PDF containing uncompressed ASCII text."""
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT /F1 12 Tf 72 720 Td ({escaped}) Tj ET\n".encode("latin-1")
    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
        ),
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        (
            f"5 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode("latin-1")
            + stream
            + b"endstream\nendobj\n"
        ),
    ]
    header = b"%PDF-1.4\n"
    offsets: list[int] = []
    body = bytearray(header)
    for obj in objects:
        offsets.append(len(body))
        body.extend(obj)

    xref_pos = len(body)
    body.extend(f"xref\n0 {len(objects) + 1}\n".encode("latin-1"))
    body.extend(b"0000000000 65535 f \n")
    for off in offsets:
        body.extend(f"{off:010d} 00000 n \n".encode("latin-1"))
    body.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "latin-1"
        )
    )
    return bytes(body)


def _build_docx(paragraphs: list[str], table_rows: list[list[str]] | None = None) -> bytes:
    doc = DocxDocument()
    for p in paragraphs:
        doc.add_paragraph(p)
    if table_rows:
        table = doc.add_table(rows=len(table_rows), cols=len(table_rows[0]))
        for r_idx, row in enumerate(table_rows):
            for c_idx, val in enumerate(row):
                table.cell(r_idx, c_idx).text = val
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _build_epub(chapters: list[tuple[str, str]]) -> bytes:
    buf = io.BytesIO()
    manifest_items = []
    spine_items = []
    for idx, (filename, _) in enumerate(chapters, start=1):
        manifest_items.append(
            f'<item id="ch{idx}" href="{filename}" media-type="application/xhtml+xml"/>'
        )
        spine_items.append(f'<itemref idref="ch{idx}"/>')

    container_xml = (
        '<?xml version="1.0"?>'
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        "<rootfiles>"
        '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>'
        "</rootfiles></container>"
    )
    opf_xml = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0">'
        f"<manifest>{''.join(manifest_items)}</manifest>"
        f"<spine>{''.join(spine_items)}</spine>"
        "</package>"
    )
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("META-INF/container.xml", container_xml)
        zf.writestr("OEBPS/content.opf", opf_xml)
        for filename, html in chapters:
            zf.writestr(f"OEBPS/{filename}", html)
    return buf.getvalue()


def _build_odt(paragraphs: list[str]) -> bytes:
    buf = io.BytesIO()
    p_xml = "".join(f"<text:p>{p}</text:p>" for p in paragraphs)
    content_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<office:document-content '
        'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
        'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">'
        f"<office:body><office:text>{p_xml}</office:text></office:body>"
        "</office:document-content>"
    )
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("content.xml", content_xml)
    return buf.getvalue()


def test_extract_pdf():
    pdf_bytes = _build_minimal_pdf("Hello from PDF document.")
    doc = extract_document("sample.pdf", pdf_bytes)
    assert doc.format_ext == ".pdf"
    assert "Hello from PDF document." in doc.text
    assert doc.metadata["pages"] == 1


def test_extract_docx_with_table():
    docx_bytes = _build_docx(
        ["First paragraph here."],
        table_rows=[["Name", "Role"], ["Ava", "Narrator"]],
    )
    doc = extract_document("notes.docx", docx_bytes)
    assert doc.format_ext == ".docx"
    assert "First paragraph here." in doc.text
    assert "Ava. Narrator." in doc.text


def test_extract_txt_and_markdown():
    txt_doc = extract_document("story.txt", b"Line one.\nLine two.")
    assert txt_doc.chunks == ["Line one.", "Line two."]

    md_bytes = b"# Heading\n\nRead **this** [important link](https://example.com) now."
    md_doc = extract_document("readme.md", md_bytes)
    assert "#" not in md_doc.text
    assert "https://example.com" not in md_doc.text
    assert "Read this important link now." in md_doc.text


def test_extract_epub():
    epub_bytes = _build_epub([
        ("ch1.xhtml", "<html><body><h1>Chapter One</h1><p>Opening scene.</p></body></html>"),
        ("ch2.xhtml", "<html><body><p>Second chapter text.</p></body></html>"),
    ])
    doc = extract_document("book.epub", epub_bytes)
    assert doc.metadata["chapters"] == 2
    assert "Chapter One" in doc.text
    assert "Second chapter text." in doc.text


def test_extract_odt():
    odt_bytes = _build_odt(["LibreOffice Writer paragraph.", "Second sentence."])
    doc = extract_document("writer.odt", odt_bytes)
    assert "LibreOffice Writer paragraph." in doc.text
    assert doc.metadata["paragraphs"] == 2


def test_extract_rtf():
    rtf_bytes = br"{\rtf1\ansi{\fonttbl{\f0 Arial;}}Hello \b bold\b0  world!\par Second line.}"
    doc = extract_document("memo.rtf", rtf_bytes)
    assert "Arial" not in doc.text
    assert "Hello bold world!" in doc.text
    assert "Second line." in doc.text


def test_extract_html_csv_json():
    html_doc = extract_document(
        "page.html",
        b"<html><script>bad()</script><body><p>Clean voice text.</p></body></html>",
    )
    assert "bad()" not in html_doc.text
    assert "Clean voice text." in html_doc.text

    csv_doc = extract_document("data.csv", b"Name,Age\nMaya,29\n")
    assert "Row 1: Name is Maya, Age is 29." in csv_doc.text

    json_doc = extract_document("info.json", b'{"title": "Reader", "items": ["a", "b"]}')
    assert "title: Reader." in json_doc.text
    assert "items item 1: a." in json_doc.text


def test_chunk_for_speech_respects_abbreviations_and_length():
    text = "Dr. Smith earned 3.14 points today. Next sentence starts now! " + ("word " * 80)
    chunks = chunk_for_speech(text, max_chars=120)
    assert chunks[0] == "Dr. Smith earned 3.14 points today."
    assert chunks[1] == "Next sentence starts now!"
    assert all(len(c) <= 120 for c in chunks)


def test_build_stats_preview_max_300():
    long_text = "Sentence number one is fairly detailed. " * 20
    chunks = chunk_for_speech(long_text)
    stats = build_stats(long_text, chunks)
    assert len(stats["preview_300"]) <= 300
    assert stats["words"] > 50


def test_error_cases():
    with pytest.raises(UnsupportedFormatError):
        extract_document("archive.exe", b"123")
    with pytest.raises(ExtractionError):
        extract_document("empty.txt", b"")
    with pytest.raises(ExtractionError):
        extract_document("broken.pdf", b"not a pdf")
