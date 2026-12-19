import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

import {
  ExtractionError,
  UnsupportedFormatError,
  buildStats,
  chunkForSpeech,
  extractDocument,
  preparePastedText,
} from "../assets/extractor.js";

const require = createRequire(import.meta.url);
const JSZip = require("../vendor/jszip.min.js");

/**
 * Lightweight XML/HTML DOM shim for Node unit tests (matches DOMParser APIs used by extractor.js).
 */
function parseMiniDom(markup) {
  const cleaned = String(markup || "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  function makeNode(tagName, attrs = {}) {
    const node = {
      nodeType: 1,
      nodeName: tagName,
      tagName: tagName.toUpperCase(),
      localName: tagName.includes(":") ? tagName.split(":").pop() : tagName,
      attributes: attrs,
      childNodes: [],
      parentNode: null,
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name)
          ? this.attributes[name]
          : null;
      },
      get textContent() {
        return this.childNodes
          .map((c) => (c.nodeType === 3 ? c.data : c.textContent))
          .join("");
      },
      remove() {
        if (!this.parentNode) return;
        this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this);
        this.parentNode = null;
      },
      getElementsByTagName(name) {
        const target = name.toLowerCase();
        const out = [];
        const walk = (n) => {
          for (const c of n.childNodes) {
            if (c.nodeType === 1) {
              if (target === "*" || c.nodeName.toLowerCase() === target) out.push(c);
              walk(c);
            }
          }
        };
        walk(this);
        return out;
      },
      getElementsByTagNameNS(_ns, local) {
        const target = local.toLowerCase();
        const out = [];
        const walk = (n) => {
          for (const c of n.childNodes) {
            if (c.nodeType === 1) {
              if (target === "*" || c.localName.toLowerCase() === target) out.push(c);
              walk(c);
            }
          }
        };
        walk(this);
        return out;
      },
      querySelectorAll(selector) {
        const tags = new Set(
          selector.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
        );
        const out = [];
        const walk = (n) => {
          for (const c of n.childNodes) {
            if (c.nodeType === 1) {
              if (tags.has(c.localName.toLowerCase())) out.push(c);
              walk(c);
            }
          }
        };
        walk(this);
        return out;
      },
    };
    return node;
  }

  const root = makeNode("#root");
  const stack = [root];
  const tokenRe = /<\/?([a-zA-Z0-9:_-]+)([^>]*)>|([^<]+)/g;
  let match;

  while ((match = tokenRe.exec(cleaned)) !== null) {
    if (match[3] !== undefined) {
      stack[stack.length - 1].childNodes.push({ nodeType: 3, data: match[3] });
      continue;
    }
    const full = match[0];
    const tag = match[1];
    const attrStr = match[2] || "";
    const isClose = full.startsWith("</");
    const isSelfClose = full.endsWith("/>");

    if (isClose) {
      for (let idx = stack.length - 1; idx > 0; idx -= 1) {
        if (stack[idx].nodeName.toLowerCase() === tag.toLowerCase()) {
          stack.length = idx;
          break;
        }
      }
      continue;
    }

    const attrs = {};
    const attrRe = /([a-zA-Z0-9:_-]+)\s*=\s*"([^"]*)"/g;
    let am;
    while ((am = attrRe.exec(attrStr)) !== null) {
      attrs[am[1]] = am[2];
    }
    const el = makeNode(tag, attrs);
    const parent = stack[stack.length - 1];
    el.parentNode = parent;
    parent.childNodes.push(el);
    if (!isSelfClose) stack.push(el);
  }

  const body = root.querySelectorAll("body")[0] || null;
  return {
    documentElement: root.childNodes.find((n) => n.nodeType === 1) || root,
    body,
    getElementsByTagName: (name) => root.getElementsByTagName(name),
    getElementsByTagNameNS: (ns, local) => root.getElementsByTagNameNS(ns, local),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
  };
}

const enc = (str) => new TextEncoder().encode(str);
const deps = {
  JSZip,
  parseXml: parseMiniDom,
  parseHtml: parseMiniDom,
};

test("extracts txt and markdown cleanly", async () => {
  const txt = await extractDocument("story.txt", enc("Line one.\nLine two."), deps);
  assert.deepEqual(txt.chunks, ["Line one.", "Line two."]);

  const md = await extractDocument(
    "notes.md",
    enc("# Title\n\nRead **this** [important link](https://example.com) now."),
    deps
  );
  assert.ok(!md.text.includes("#"));
  assert.ok(!md.text.includes("https://example.com"));
  assert.ok(md.text.includes("Read this important link now."));
});

test("extracts rtf, html, csv, and json", async () => {
  const rtf = await extractDocument(
    "memo.rtf",
    enc("{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hello \\b bold\\b0  world!\\par Second line.}"),
    deps
  );
  assert.ok(!rtf.text.includes("Arial"));
  assert.ok(rtf.text.includes("Hello bold world!"));
  assert.ok(rtf.text.includes("Second line."));

  const html = await extractDocument(
    "page.html",
    enc("<html><script>bad()</script><body><p>Clean voice text.</p></body></html>"),
    deps
  );
  assert.ok(!html.text.includes("bad()"));
  assert.ok(html.text.includes("Clean voice text."));

  const csv = await extractDocument("data.csv", enc("Name,Age\nMaya,29\n"), deps);
  assert.ok(csv.text.includes("Row 1: Name is Maya, Age is 29."));

  const json = await extractDocument(
    "info.json",
    enc('{"title":"Reader","items":["a","b"]}'),
    deps
  );
  assert.ok(json.text.includes("title: Reader."));
  assert.ok(json.text.includes("items item 1: a."));
});

test("extracts docx, odt, and epub via JSZip", async () => {
  const docxZip = new JSZip();
  docxZip.file(
    "word/document.xml",
    `<?xml version="1.0"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:r><w:t>First DOCX paragraph.</w:t></w:r></w:p>
        <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Ava</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Narrator</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      </w:body>
    </w:document>`
  );
  const docxBytes = await docxZip.generateAsync({ type: "uint8array" });
  const docxDoc = await extractDocument("sample.docx", docxBytes, deps);
  assert.ok(docxDoc.text.includes("First DOCX paragraph."));
  assert.ok(docxDoc.text.includes("Ava. Narrator."));

  const odtZip = new JSZip();
  odtZip.file(
    "content.xml",
    `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
      <office:body><office:text><text:p>Writer sentence one.</text:p></office:text></office:body>
    </office:document-content>`
  );
  const odtBytes = await odtZip.generateAsync({ type: "uint8array" });
  const odtDoc = await extractDocument("sample.odt", odtBytes, deps);
  assert.ok(odtDoc.text.includes("Writer sentence one."));

  const epubZip = new JSZip();
  epubZip.file(
    "META-INF/container.xml",
    `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`
  );
  epubZip.file(
    "OEBPS/content.opf",
    `<package><manifest><item id="c1" href="ch1.xhtml"/></manifest><spine><itemref idref="c1"/></spine></package>`
  );
  epubZip.file("OEBPS/ch1.xhtml", "<html><body><h1>Chapter One</h1><p>Opening scene.</p></body></html>");
  const epubBytes = await epubZip.generateAsync({ type: "uint8array" });
  const epubDoc = await extractDocument("book.epub", epubBytes, deps);
  assert.equal(epubDoc.metadata.chapters, 1);
  assert.ok(epubDoc.text.includes("Chapter One"));
  assert.ok(epubDoc.text.includes("Opening scene."));
});

test("extracts pdf using PDF.js loader", async () => {
  const fakePdfBytes = enc("%PDF-1.4 fake");
  const pdfDoc = await extractDocument("doc.pdf", fakePdfBytes, {
    ...deps,
    loadPdfJs: async () => ({
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({
            getTextContent: async () => ({
              items: [
                { str: "Hello", hasEOL: false },
                { str: "from PDF.", hasEOL: true },
              ],
            }),
          }),
        }),
      }),
    }),
  });
  assert.equal(pdfDoc.format, ".pdf");
  assert.equal(pdfDoc.metadata.pages, 1);
  assert.equal(pdfDoc.text, "Hello from PDF.");
});

test("chunking, stats <=300 preview, paste helper, and error cases", async () => {
  const chunks = chunkForSpeech(
    "Dr. Smith earned 3.14 points today. Next sentence starts now! " + "word ".repeat(60),
    120
  );
  assert.equal(chunks[0], "Dr. Smith earned 3.14 points today.");
  assert.equal(chunks[1], "Next sentence starts now!");
  assert.ok(chunks.every((c) => c.length <= 120));

  const longText = "Sentence number one is fairly detailed. ".repeat(20);
  const stats = buildStats(longText, chunkForSpeech(longText));
  assert.ok(stats.preview_300.length <= 300);

  const pasted = preparePastedText("First line. Second line!", "Quick");
  assert.equal(pasted.filename, "Quick");
  assert.deepEqual(pasted.chunks, ["First line.", "Second line!"]);

  await assert.rejects(() => extractDocument("bad.exe", enc("x"), deps), UnsupportedFormatError);
  await assert.rejects(() => extractDocument("empty.txt", new Uint8Array(0), deps), ExtractionError);
});
