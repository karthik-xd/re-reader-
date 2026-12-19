"""Optional FastAPI server for Re-Reader (also runs 100% statically via GitHub Pages)."""

from __future__ import annotations

import mimetypes
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from extractor import (
    SUPPORTED_FORMATS,
    ExtractionError,
    UnsupportedFormatError,
    build_stats,
    chunk_for_speech,
    extract_document,
)

# Ensure Windows serves ES module .mjs files with a valid JS MIME type
mimetypes.add_type("application/javascript", ".mjs")

BASE_DIR = Path(__file__).resolve().parent
ASSETS_DIR = BASE_DIR / "assets"
VENDOR_DIR = BASE_DIR / "vendor"
MAX_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MB

app = FastAPI(
    title="Re-Reader",
    description=(
        "Natural human-like voice reader web app for PDF, DOCX, TXT, EPUB, RTF, MD, "
        "and HTML files. Open any document in your browser, extract clean text, and "
        "listen to smooth offline speech playback with custom speed and voice."
    ),
    version="1.1.0",
)

app.mount("/assets", StaticFiles(directory=str(ASSETS_DIR)), name="assets")
app.mount("/vendor", StaticFiles(directory=str(VENDOR_DIR)), name="vendor")


class TextChunkRequest(BaseModel):
    """Payload for preparing pasted plain text for speech playback."""

    text: str = Field(..., min_length=1, max_length=2_000_000)
    title: str = Field(default="Pasted Text", max_length=200)


@app.get("/", include_in_schema=False)
def serve_index() -> FileResponse:
    """Serve the static Re-Reader web application."""
    return FileResponse(BASE_DIR / "index.html")


@app.get("/api/health")
def health() -> dict[str, Any]:
    """Return service status and supported file extensions."""
    return {
        "status": "ok",
        "formats": sorted(SUPPORTED_FORMATS.keys()),
    }


@app.get("/api/formats")
def list_formats() -> dict[str, Any]:
    """List supported extensions with human-readable format names."""
    return {
        "formats": [
            {"extension": ext, "label": label}
            for ext, label in SUPPORTED_FORMATS.items()
        ]
    }


@app.post("/api/extract")
async def extract_uploaded_file(file: UploadFile = File(...)) -> dict[str, Any]:
    """Extract clean readable text and speech chunks from an uploaded document."""
    filename = file.filename or "document.txt"
    data = await file.read()
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File exceeds 25 MB upload limit.")

    try:
        doc = extract_document(filename, data)
    except UnsupportedFormatError as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    except ExtractionError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    return {
        "filename": doc.filename,
        "format": doc.format_ext,
        "format_label": doc.format_label,
        "text": doc.text,
        "chunks": doc.chunks,
        "stats": doc.stats,
        "metadata": doc.metadata,
    }


@app.post("/api/chunk")
def prepare_pasted_text(payload: TextChunkRequest) -> dict[str, Any]:
    """Normalize and split pasted text into speech-ready chunks."""
    chunks = chunk_for_speech(payload.text)
    if not chunks:
        raise HTTPException(status_code=422, detail="Text contains no readable words.")
    clean_text = "\n\n".join(chunks)
    stats = build_stats(clean_text, chunks)
    return {
        "filename": payload.title.strip() or "Pasted Text",
        "format": ".txt",
        "format_label": "Plain Text",
        "text": clean_text,
        "chunks": chunks,
        "stats": stats,
        "metadata": {},
    }
