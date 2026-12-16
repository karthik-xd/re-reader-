# Re-Reader

> Natural human-like voice reader web app for PDF, DOCX, TXT, EPUB, RTF, MD, and HTML files. Open any document in your browser, extract clean text, and listen to smooth offline speech playback with custom speed and voice—no API keys or cloud uploads needed.

## Supported Formats

- **Documents:** `.pdf`, `.docx`, `.odt`, `.rtf`, `.epub`
- **Text & Markup:** `.txt`, `.md`, `.markdown`, `.log`, `.html`, `.htm`
- **Structured Data:** `.csv`, `.tsv`, `.json`
- **Direct Input:** Paste any text directly in the browser

## Features

- Human-like voice selection prioritizing Natural / Neural browser voices
- Smart sentence chunking with live sentence highlighting and auto-scroll
- Click any sentence to jump straight to it, plus speed and pitch sliders
- Keyboard shortcuts: `Space` (play/pause), `←` / `→` (previous/next sentence)
- Word count, estimated listen time, and <=300-character preview snippet

## Quick Start

Double-click `start_rereader.bat` on Windows (auto-detects Python, installs dependencies if needed, starts the server, and opens your browser), or run manually:

```bash
pip install -r requirements.txt
uvicorn app:app --host 127.0.0.1 --port 8000 --reload
```

Then open [http://127.0.0.1:8000](http://127.0.0.1:8000) in Chrome or Edge.

## Run Tests

```bash
pytest -v
```
