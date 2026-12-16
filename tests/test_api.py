"""Integration tests for FastAPI endpoints."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app import app
from tests.test_extractor import _build_docx, _build_minimal_pdf

client = TestClient(app)


def test_index_and_health():
    home = client.get("/")
    assert home.status_code == 200
    assert "Re-Reader" in home.text

    health = client.get("/api/health")
    assert health.status_code == 200
    payload = health.json()
    assert payload["status"] == "ok"
    assert ".pdf" in payload["formats"]
    assert ".docx" in payload["formats"]
    assert ".txt" in payload["formats"]


def test_formats_endpoint():
    resp = client.get("/api/formats")
    assert resp.status_code == 200
    extensions = {item["extension"] for item in resp.json()["formats"]}
    assert {".pdf", ".docx", ".txt", ".epub", ".odt", ".rtf", ".md", ".html"}.issubset(extensions)


def test_extract_endpoint_pdf_and_docx():
    pdf_bytes = _build_minimal_pdf("Speaking from uploaded PDF.")
    resp_pdf = client.post(
        "/api/extract",
        files={"file": ("voice.pdf", pdf_bytes, "application/pdf")},
    )
    assert resp_pdf.status_code == 200
    data_pdf = resp_pdf.json()
    assert data_pdf["format"] == ".pdf"
    assert "Speaking from uploaded PDF." in data_pdf["text"]
    assert len(data_pdf["chunks"]) >= 1

    docx_bytes = _build_docx(["Speaking from uploaded DOCX."])
    resp_docx = client.post(
        "/api/extract",
        files={
            "file": (
                "voice.docx",
                docx_bytes,
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
    )
    assert resp_docx.status_code == 200
    assert "Speaking from uploaded DOCX." in resp_docx.json()["text"]


def test_extract_endpoint_rejects_unsupported():
    resp = client.post(
        "/api/extract",
        files={"file": ("image.png", b"\x89PNG\r\n", "image/png")},
    )
    assert resp.status_code == 415


def test_chunk_endpoint_pasted_text():
    resp = client.post(
        "/api/chunk",
        json={"title": "Quick Note", "text": "Hello world. Read this naturally!"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["filename"] == "Quick Note"
    assert body["chunks"] == ["Hello world.", "Read this naturally!"]
    assert len(body["stats"]["preview_300"]) <= 300
