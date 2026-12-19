/**
 * Client-side multi-format document text extractor and natural speech chunker.
 * Works 100% statically in the browser (zero backend required).
 */

export const SUPPORTED_FORMATS = {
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
};

const ABBREVIATIONS = new Set([
  "mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.",
  "vs.", "etc.", "e.g.", "i.e.", "fig.", "no.", "vol.", "p.", "pp.",
  "u.s.", "u.k.", "inc.", "ltd.", "corp.",
]);

const RTF_SKIP_DESTINATIONS = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "object",
  "header", "footer", "headerl", "headerr", "headerf",
  "footerl", "footerr", "footerf", "fldinst", "datastore",
  "themedata", "colorschememapping", "latentstyles", "listtable",
  "listoverridetable", "revtbl", "rsidtbl", "generator",
]);

const SPEECH_WPM = 155;
let cachedPdfJs = null;

export class UnsupportedFormatError extends Error {}
export class ExtractionError extends Error {}

function getExtension(filename) {
  const name = String(filename || "").trim();
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  return name.slice(dot).toLowerCase();
}

function getBaseName(filename) {
  const cleaned = String(filename || "document").replace(/\\/g, "/");
  const idx = cleaned.lastIndexOf("/");
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export function decodeBytes(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!view.byteLength) return "";

  let start = 0;
  if (view.length >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf) {
    start = 3;
  }
  const slice = start ? view.subarray(start) : view;

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(slice);
  } catch {
    try {
      return new TextDecoder("windows-1252").decode(slice);
    } catch {
      return new TextDecoder("latin1").decode(slice);
    }
  }
}

export function normalizeText(text) {
  let out = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  out = out.replace(/(\w)-\n(\w)/g, "$1$2");
  out = out
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n");
  out = out.replace(/\n{3,}/g, "\n\n");
  return out.trim();
}

export function stripMarkdown(raw) {
  let text = String(raw || "");
  text = text.replace(/```[\s\S]*?```/g, (m) => `\n${m.replace(/^`+|`+$/g, "").trim()}\n`);
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/^\s*[-*+]\s+/gm, "");
  text = text.replace(/(\*\*|__|\*|_|~~)/g, "");
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, "");
  return text;
}

function defaultParseHtml(html) {
  return new DOMParser().parseFromString(html, "text/html");
}

function defaultParseXml(xml) {
  return new DOMParser().parseFromString(xml, "application/xml");
}

export function extractHtmlText(htmlContent, parseHtml = defaultParseHtml) {
  const doc = parseHtml(htmlContent);
  const root = doc.body || doc.documentElement;
  if (!root) return "";

  root.querySelectorAll("script, style, noscript, svg, template").forEach((el) => el.remove());

  const blockTags = new Set(["H1", "H2", "H3", "H4", "H5", "H6", "P", "LI", "BLOCKQUOTE", "PRE", "TD", "TH"]);
  const blocks = [];
  root.querySelectorAll("h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, td, th").forEach((el) => {
    const hasNestedBlock = Array.from(el.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6")).length > 0;
    if (hasNestedBlock) return;
    if (blockTags.has((el.tagName || "").toUpperCase())) {
      const snippet = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (snippet) blocks.push(snippet);
    }
  });

  if (blocks.length) return blocks.join("\n\n");
  return (root.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
}

export function extractRtfText(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const src = new TextDecoder("latin1").decode(view);
  const win1252 = new TextDecoder("windows-1252");

  const out = [];
  const stack = [];
  let ucSkip = 1;
  let skipGroup = false;
  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i];
    if (ch === "{") {
      stack.push([ucSkip, skipGroup]);
      i += 1;
    } else if (ch === "}") {
      if (stack.length) {
        [ucSkip, skipGroup] = stack.pop();
      }
      i += 1;
    } else if (ch === "\\") {
      i += 1;
      if (i >= n) break;
      const nxt = src[i];
      if (nxt === "\\" || nxt === "{" || nxt === "}") {
        if (!skipGroup) out.push(nxt);
        i += 1;
      } else if (nxt === "'") {
        const hexPart = src.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hexPart)) {
          if (!skipGroup) {
            out.push(win1252.decode(new Uint8Array([parseInt(hexPart, 16)])));
          }
          i += 3;
        } else {
          i += 1;
        }
      } else if (nxt === "*") {
        skipGroup = true;
        i += 1;
      } else if (nxt === "\r" || nxt === "\n") {
        if (!skipGroup) out.push("\n");
        i += 1;
      } else if (nxt === "~") {
        if (!skipGroup) out.push(" ");
        i += 1;
      } else if (nxt === "-" || nxt === "_") {
        if (!skipGroup && nxt === "_") out.push("-");
        i += 1;
      } else if (/[a-zA-Z]/.test(nxt)) {
        const wordStart = i;
        while (i < n && /[a-zA-Z]/.test(src[i])) i += 1;
        const word = src.slice(wordStart, i);

        const paramStart = i;
        if (i < n && (src[i] === "-" || src[i] === "+")) i += 1;
        while (i < n && /[0-9]/.test(src[i])) i += 1;
        const param = src.slice(paramStart, i);
        if (i < n && src[i] === " ") i += 1;

        if (RTF_SKIP_DESTINATIONS.has(word)) {
          skipGroup = true;
        } else if (word === "uc" && /^[+-]?\d+$/.test(param)) {
          ucSkip = Math.max(0, parseInt(param, 10));
        } else if (word === "u" && /^[+-]?\d+$/.test(param)) {
          let code = parseInt(param, 10);
          if (code < 0) code += 65536;
          if (!skipGroup) out.push(String.fromCodePoint(code));
          let skipped = 0;
          while (skipped < ucSkip && i < n && src[i] !== "{" && src[i] !== "}" && src[i] !== "\\") {
            i += 1;
            skipped += 1;
          }
        } else if (!skipGroup) {
          if (word === "par" || word === "line") out.push("\n");
          else if (word === "tab") out.push(" ");
          else if (word === "emdash") out.push("—");
          else if (word === "endash") out.push("–");
          else if (word === "lquote" || word === "rquote") out.push("'");
          else if (word === "ldblquote" || word === "rdblquote") out.push('"');
          else if (word === "bullet") out.push("• ");
        }
      } else {
        i += 1;
      }
    } else if (ch === "\r" || ch === "\n") {
      i += 1;
    } else {
      if (!skipGroup) out.push(ch);
      i += 1;
    }
  }

  return out.join("");
}

function parseCsvRows(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function extractDelimitedText(bytes, delimiter) {
  const text = decodeBytes(bytes);
  const rows = parseCsvRows(text, delimiter);
  if (!rows.length) return { text: "", metadata: { rows: 0 } };

  const headers = rows[0].map((h) => h.trim());
  const hasHeader = rows.length > 1 && headers.some(Boolean);
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const spokenLines = [];

  dataRows.forEach((row, idx) => {
    const cells = row.map((c) => c.trim());
    if (!cells.some(Boolean)) return;
    if (hasHeader) {
      const pairs = [];
      cells.forEach((val, col) => {
        if (!val) return;
        const header = col < headers.length && headers[col] ? headers[col] : `Column ${col + 1}`;
        pairs.push(`${header} is ${val}`);
      });
      if (pairs.length) spokenLines.push(`Row ${idx + 1}: ${pairs.join(", ")}.`);
    } else {
      spokenLines.push(`${cells.filter(Boolean).join(", ")}.`);
    }
  });

  return { text: spokenLines.join("\n"), metadata: { rows: spokenLines.length } };
}

function flattenJson(value, prefix = "") {
  const lines = [];
  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      const label = `${prefix} item ${idx + 1}`.trim();
      if (item !== null && typeof item === "object") {
        lines.push(...flattenJson(item, label));
      } else {
        lines.push(`${label}: ${item}.`);
      }
    });
  } else if (value !== null && typeof value === "object") {
    for (const [key, val] of Object.entries(value)) {
      const label = prefix ? `${prefix} ${key}` : String(key);
      if (val !== null && typeof val === "object") {
        lines.push(...flattenJson(val, label));
      } else {
        lines.push(`${label}: ${val}.`);
      }
    }
  } else {
    lines.push(prefix ? `${prefix}: ${value}.` : `${value}.`);
  }
  return lines;
}

export function extractJsonText(bytes) {
  const raw = decodeBytes(bytes);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new ExtractionError(`Invalid JSON file: ${err.message}`);
  }
  return flattenJson(parsed).join("\n");
}

function collectDocxParagraphText(pNode) {
  const parts = [];
  function walk(node) {
    if (node.nodeType !== 1) return;
    const local = node.localName || node.nodeName.split(":").pop();
    if (local === "t" || local === "delText") {
      parts.push(node.textContent || "");
      return;
    }
    if (local === "tab") {
      parts.push(" ");
      return;
    }
    if (local === "br" || local === "cr") {
      parts.push("\n");
      return;
    }
    for (const child of Array.from(node.childNodes || [])) {
      walk(child);
    }
  }
  walk(pNode);
  return parts.join("").trim();
}

export async function extractDocx(bytes, deps = {}) {
  const JSZipLib = deps.JSZip || globalThis.JSZip;
  const parseXml = deps.parseXml || defaultParseXml;
  if (!JSZipLib) throw new ExtractionError("ZIP library unavailable.");

  let zip;
  try {
    zip = await JSZipLib.loadAsync(bytes);
  } catch (err) {
    throw new ExtractionError(`Could not read DOCX: ${err.message}`);
  }

  const docEntry = zip.file("word/document.xml");
  if (!docEntry) throw new ExtractionError("Invalid DOCX: missing word/document.xml.");

  const xmlString = await docEntry.async("string");
  const xmlDoc = parseXml(xmlString);
  const body = xmlDoc.getElementsByTagNameNS("*", "body")[0] || xmlDoc.getElementsByTagName("w:body")[0];
  if (!body) throw new ExtractionError("Invalid DOCX: missing document body.");

  const parts = [];
  let paraCount = 0;
  let tableCount = 0;

  for (const child of Array.from(body.childNodes || [])) {
    if (child.nodeType !== 1) continue;
    const local = child.localName || child.nodeName.split(":").pop();
    if (local === "p") {
      const text = collectDocxParagraphText(child);
      if (text) {
        parts.push(text);
        paraCount += 1;
      }
    } else if (local === "tbl") {
      tableCount += 1;
      const rows = Array.from(child.getElementsByTagNameNS("*", "tr"));
      const fallbackRows = rows.length ? rows : Array.from(child.getElementsByTagName("w:tr"));
      for (const row of fallbackRows) {
        const cellNodes = Array.from(row.childNodes || []).filter((n) => {
          if (n.nodeType !== 1) return false;
          const lname = n.localName || n.nodeName.split(":").pop();
          return lname === "tc";
        });
        const cellTexts = [];
        for (const cell of cellNodes) {
          const pNodes = Array.from(cell.getElementsByTagNameNS("*", "p"));
          const cellPs = pNodes.length ? pNodes : Array.from(cell.getElementsByTagName("w:p"));
          const combined = cellPs.map(collectDocxParagraphText).filter(Boolean).join(" ").trim();
          if (combined) cellTexts.push(combined);
        }
        if (cellTexts.length) {
          parts.push(`${cellTexts.join(". ")}.`);
        }
      }
    }
  }

  return { text: parts.join("\n\n"), metadata: { paragraphs: paraCount, tables: tableCount } };
}

export async function extractOdt(bytes, deps = {}) {
  const JSZipLib = deps.JSZip || globalThis.JSZip;
  const parseXml = deps.parseXml || defaultParseXml;
  if (!JSZipLib) throw new ExtractionError("ZIP library unavailable.");

  let zip;
  try {
    zip = await JSZipLib.loadAsync(bytes);
  } catch (err) {
    throw new ExtractionError(`Could not read ODT: ${err.message}`);
  }

  const entry = zip.file("content.xml");
  if (!entry) throw new ExtractionError("Invalid ODT archive: missing content.xml.");

  const xmlDoc = parseXml(await entry.async("string"));
  const paragraphs = [];
  const all = Array.from(xmlDoc.getElementsByTagName("*"));
  for (const el of all) {
    const local = el.localName || el.nodeName.split(":").pop();
    if (local === "h" || local === "p") {
      const text = (el.textContent || "").trim();
      if (text) paragraphs.push(text);
    }
  }

  return { text: paragraphs.join("\n\n"), metadata: { paragraphs: paragraphs.length } };
}

function normalizeZipPath(baseDir, href) {
  const cleanHref = decodeURIComponent(String(href || "").split("#")[0]);
  const combined = baseDir ? `${baseDir}/${cleanHref}` : cleanHref;
  const segments = [];
  for (const seg of combined.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") segments.pop();
    else segments.push(seg);
  }
  return segments.join("/");
}

export async function extractEpub(bytes, deps = {}) {
  const JSZipLib = deps.JSZip || globalThis.JSZip;
  const parseXml = deps.parseXml || defaultParseXml;
  const parseHtml = deps.parseHtml || defaultParseHtml;
  if (!JSZipLib) throw new ExtractionError("ZIP library unavailable.");

  let zip;
  try {
    zip = await JSZipLib.loadAsync(bytes);
  } catch (err) {
    throw new ExtractionError(`Could not read EPUB: ${err.message}`);
  }

  const names = new Set(Object.keys(zip.files).filter((k) => !zip.files[k].dir));
  let spinePaths = [];

  const containerFile = zip.file("META-INF/container.xml");
  if (containerFile) {
    try {
      const containerDoc = parseXml(await containerFile.async("string"));
      const rootfileEl = containerDoc.getElementsByTagNameNS("*", "rootfile")[0]
        || containerDoc.getElementsByTagName("rootfile")[0];
      const opfPath = rootfileEl?.getAttribute("full-path");
      if (opfPath && zip.file(opfPath)) {
        const lastSlash = opfPath.lastIndexOf("/");
        const opfDir = lastSlash >= 0 ? opfPath.slice(0, lastSlash) : "";
        const opfDoc = parseXml(await zip.file(opfPath).async("string"));
        const manifest = new Map();
        const items = Array.from(opfDoc.getElementsByTagNameNS("*", "item"));
        const itemFallback = items.length ? items : Array.from(opfDoc.getElementsByTagName("item"));
        for (const item of itemFallback) {
          const id = item.getAttribute("id");
          const href = item.getAttribute("href");
          if (id && href) manifest.set(id, normalizeZipPath(opfDir, href));
        }

        const itemrefs = Array.from(opfDoc.getElementsByTagNameNS("*", "itemref"));
        const refFallback = itemrefs.length ? itemrefs : Array.from(opfDoc.getElementsByTagName("itemref"));
        for (const ref of refFallback) {
          const idref = ref.getAttribute("idref");
          const resolved = idref ? manifest.get(idref) : null;
          if (resolved && names.has(resolved)) spinePaths.push(resolved);
        }
      }
    } catch {
      spinePaths = [];
    }
  }

  if (!spinePaths.length) {
    spinePaths = Array.from(names)
      .filter((n) => /\.(xhtml|html|htm)$/i.test(n))
      .sort();
  }

  const chapters = [];
  for (const path of spinePaths) {
    const fileEntry = zip.file(path);
    if (!fileEntry) continue;
    const rawBytes = await fileEntry.async("uint8array");
    const chapterText = extractHtmlText(decodeBytes(rawBytes), parseHtml).trim();
    if (chapterText) chapters.push(chapterText);
  }

  return { text: chapters.join("\n\n"), metadata: { chapters: chapters.length } };
}

async function getPdfJs() {
  if (cachedPdfJs) return cachedPdfJs;
  const mod = await import("../vendor/pdf.min.mjs");
  mod.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.mjs", import.meta.url).href;
  cachedPdfJs = mod;
  return mod;
}

export async function extractPdf(bytes, deps = {}) {
  const loadPdfJs = deps.loadPdfJs || getPdfJs;
  let pdfjsLib;
  try {
    pdfjsLib = await loadPdfJs();
  } catch (err) {
    throw new ExtractionError(`Could not load PDF reader: ${err.message}`);
  }

  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let doc;
  try {
    const loadingTask = pdfjsLib.getDocument({ data });
    doc = await loadingTask.promise;
  } catch (err) {
    if (/password/i.test(err?.message || "")) {
      throw new ExtractionError("PDF is password-protected and cannot be read.");
    }
    throw new ExtractionError(`Could not read PDF: ${err.message || err}`);
  }

  const pages = [];
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum += 1) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    let pageOut = "";
    for (const item of content.items || []) {
      const str = item.str || "";
      if (str) {
        if (pageOut && !pageOut.endsWith("\n") && !pageOut.endsWith(" ") && !str.startsWith(" ")) {
          pageOut += " ";
        }
        pageOut += str;
      }
      if (item.hasEOL) {
        pageOut += "\n";
      }
    }
    if (pageOut.trim()) pages.push(pageOut.trim());
  }

  return { text: pages.join("\n\n"), metadata: { pages: doc.numPages } };
}

function splitLongSentence(sentence, maxChars) {
  if (sentence.length <= maxChars) return [sentence];

  const chunks = [];
  let remaining = sentence.trim();
  while (remaining.length > maxChars) {
    const window = remaining.slice(0, maxChars + 1);
    let cut = -1;
    for (const sep of ["; ", ": ", ", ", " — ", " - "]) {
      const pos = window.lastIndexOf(sep);
      if (pos >= Math.floor(maxChars / 3)) {
        cut = pos + sep.trimEnd().length;
        break;
      }
    }
    if (cut === -1) {
      const spacePos = window.lastIndexOf(" ");
      cut = spacePos >= Math.floor(maxChars / 3) ? spacePos : maxChars;
    }
    const part = remaining.slice(0, cut).trim();
    if (part) chunks.push(part);
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export function chunkForSpeech(text, maxChars = 260) {
  const normalized = normalizeText(text);
  if (!normalized) return [];

  const chunks = [];
  for (const paragraph of normalized.split("\n\n")) {
    const para = paragraph.replace(/\s+/g, " ").trim();
    if (!para) continue;

    let start = 0;
    let i = 0;
    const len = para.length;
    const sentences = [];

    while (i < len) {
      const ch = para[i];
      if (ch === "." || ch === "!" || ch === "?" || ch === "…") {
        let end = i + 1;
        while (end < len && `.!?…"')]}”’`.includes(para[end])) end += 1;
        if (end === len || /\s/.test(para[end])) {
          const candidate = para.slice(start, end).trim();
          const words = candidate.replace(/["' )\]}”’]+$/g, "").split(/\s+/);
          const lastWord = (words[words.length - 1] || "").toLowerCase();
          const isAbbrev = ABBREVIATIONS.has(lastWord);
          const isDecimal = ch === "." && i > 0 && i + 1 < len && /\d/.test(para[i - 1]) && /\d/.test(para[i + 1]);
          if (!isAbbrev && !isDecimal) {
            sentences.push(candidate);
            start = end;
            while (start < len && /\s/.test(para[start])) start += 1;
            i = start;
            continue;
          }
        }
      }
      i += 1;
    }

    const tail = para.slice(start).trim();
    if (tail) sentences.push(tail);

    for (const sentence of sentences) {
      chunks.push(...splitLongSentence(sentence, maxChars));
    }
  }

  return chunks;
}

export function buildStats(text, chunks) {
  const words = text.match(/\S+/g) || [];
  const wordCount = words.length;
  const estSeconds = wordCount ? Math.round((wordCount / SPEECH_WPM) * 60) : 0;
  const flat = text.replace(/\s+/g, " ").trim();
  let preview;
  if (flat.length <= 300) {
    preview = flat;
  } else {
    const cut = flat.slice(0, 297).lastIndexOf(" ");
    preview = `${(cut > 180 ? flat.slice(0, cut) : flat.slice(0, 297)).replace(/[ ,;:-]+$/, "")}...`;
  }
  return {
    words: wordCount,
    characters: text.length,
    chunks: chunks.length,
    estimated_seconds: estSeconds,
    preview_300: preview,
  };
}

export function preparePastedText(rawText, title = "Pasted Text") {
  const chunks = chunkForSpeech(rawText);
  if (!chunks.length) {
    throw new ExtractionError("Text contains no readable words.");
  }
  const cleanText = chunks.join("\n\n");
  return {
    filename: (title || "").trim() || "Pasted Text",
    format: ".txt",
    format_label: "Plain Text",
    text: cleanText,
    chunks,
    stats: buildStats(cleanText, chunks),
    metadata: {},
  };
}

export async function extractDocument(filename, bytesOrBuffer, deps = {}) {
  const ext = getExtension(filename);
  if (!(ext in SUPPORTED_FORMATS)) {
    const list = Object.keys(SUPPORTED_FORMATS).sort().join(", ");
    throw new UnsupportedFormatError(`Unsupported format '${ext || "none"}'. Supported: ${list}`);
  }

  const bytes = bytesOrBuffer instanceof Uint8Array ? bytesOrBuffer : new Uint8Array(bytesOrBuffer);
  if (!bytes.byteLength) {
    throw new ExtractionError("Uploaded file is empty.");
  }

  let rawText = "";
  let metadata = {};

  if (ext === ".pdf") {
    ({ text: rawText, metadata } = await extractPdf(bytes, deps));
  } else if (ext === ".docx") {
    ({ text: rawText, metadata } = await extractDocx(bytes, deps));
  } else if (ext === ".epub") {
    ({ text: rawText, metadata } = await extractEpub(bytes, deps));
  } else if (ext === ".odt") {
    ({ text: rawText, metadata } = await extractOdt(bytes, deps));
  } else if (ext === ".rtf") {
    rawText = extractRtfText(bytes);
  } else if (ext === ".html" || ext === ".htm") {
    rawText = extractHtmlText(decodeBytes(bytes), deps.parseHtml || defaultParseHtml);
  } else if (ext === ".md" || ext === ".markdown") {
    rawText = stripMarkdown(decodeBytes(bytes));
  } else if (ext === ".csv") {
    ({ text: rawText, metadata } = extractDelimitedText(bytes, ","));
  } else if (ext === ".tsv") {
    ({ text: rawText, metadata } = extractDelimitedText(bytes, "\t"));
  } else if (ext === ".json") {
    rawText = extractJsonText(bytes);
  } else {
    rawText = decodeBytes(bytes);
  }

  const cleanText = normalizeText(rawText);
  if (!cleanText) {
    throw new ExtractionError(
      "No readable text found in this file (scanned image PDFs without OCR have no text layer)."
    );
  }

  const chunks = chunkForSpeech(cleanText);
  const stats = buildStats(cleanText, chunks);

  return {
    filename: getBaseName(filename),
    format: ext,
    format_label: SUPPORTED_FORMATS[ext],
    text: cleanText,
    chunks,
    stats,
    metadata,
  };
}
