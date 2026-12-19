# Re-Reader

> Natural human-like voice reader web app for PDF, DOCX, TXT, EPUB, RTF, MD, and HTML files. Open any document in your browser, extract clean text, and listen to smooth offline speech playback with custom speed and voice—no API keys or cloud uploads needed.

## 100% Static Website (GitHub Pages Ready)

Everything runs directly in your browser using `PDF.js`, `JSZip`, and the Web Speech API—zero server or API key required.

### Enable GitHub Pages

1. Open repository **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
3. Choose branch `main` and folder `/ (root)`, then click **Save**.
4. Open `https://karthik-xd.github.io/re-reader-/`.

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

## Run Locally

Double-click `start_rereader.bat` on Windows (starts a local static server with zero extra dependencies and opens your browser), or run:

```bash
python -m http.server 8000
```

Then open [http://127.0.0.1:8000](http://127.0.0.1:8000) in Chrome or Edge.

## Run Tests

```bash
node --test tests/test_extractor.mjs
pytest -v
```
