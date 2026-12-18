import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyUpload, safeFolderName, unsafeSvgReason } from "./upload-rules";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

const png = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0, 0, 0, 13], "IHDR", [0, 0, 4, 0, 0, 0, 2, 0]);
const svg = (body: string) => bytes(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`);

describe("classifyUpload", () => {
  it("takes an image's type and extension from its bytes, not the browser", () => {
    assert.deepEqual(classifyUpload("application/octet-stream", png), { ok: true, kind: "image", mime: "image/png", ext: "png" });
    assert.deepEqual(classifyUpload("image/gif", png), { ok: true, kind: "image", mime: "image/png", ext: "png" });
    assert.deepEqual(classifyUpload("", svg("<path d='M0 0'/>")), { ok: true, kind: "image", mime: "image/svg+xml", ext: "svg" });
  });

  it("recognises an SVG with a long Illustrator prolog, and accepts its namespace entities", () => {
    const prolog =
      '<?xml version="1.0" encoding="utf-8"?>\n<!-- Generator: Adobe Illustrator 16.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->\n' +
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [\n' +
      '\t<!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">\n\t<!ENTITY ns_ai "http://ns.adobe.com/AdobeIllustrator/10.0/">\n' +
      '\t<!ENTITY ns_graphs "http://ns.adobe.com/Graphs/1.0/">\n\t<!ENTITY ns_vars "http://ns.adobe.com/Variables/1.0/">\n' +
      '\t<!ENTITY ns_imrep "http://ns.adobe.com/ImageReplacement/1.0/">\n\t<!ENTITY ns_sfw "http://ns.adobe.com/SaveForWeb/1.0/">\n]>\n';
    const text = `${prolog}<svg version="1.1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><path d="M0 0h10v10z"/></svg>`;
    assert.ok(prolog.length > 512);
    assert.deepEqual(classifyUpload("image/svg+xml", bytes(text)), { ok: true, kind: "image", mime: "image/svg+xml", ext: "svg" });
    assert.equal(unsafeSvgReason(text), null);
  });

  it("refuses a page dressed up as an image", () => {
    const r = classifyUpload("image/png", bytes("<!doctype html><html><script>alert(1)</script></html>"));
    assert.equal(r.ok, false);
  });

  it("accepts real videos and refuses impostors", () => {
    assert.deepEqual(classifyUpload("video/mp4", bytes([0, 0, 0, 24], "ftypisom", [0, 0, 0, 0])), {
      ok: true,
      kind: "video",
      mime: "video/mp4",
      ext: "mp4",
    });
    assert.equal(classifyUpload("video/webm", bytes([0x1a, 0x45, 0xdf, 0xa3], "xxxxxxxxxx")).ok, true);
    assert.equal(classifyUpload("video/quicktime", bytes([0, 0, 0, 8], "wide", "xxxxxxxx")).ok, true);
    assert.equal(classifyUpload("video/mp4", bytes("<html><body>not a video</body></html>")).ok, false);
  });

  it("refuses everything else", () => {
    assert.equal(classifyUpload("text/html", bytes("<html>hello there</html>")).ok, false);
    assert.equal(classifyUpload("application/pdf", bytes("%PDF-1.7 xxxxxxxx")).ok, false);
  });
});

describe("unsafeSvgReason", () => {
  it("accepts plain drawings, internal links and web links", () => {
    assert.equal(unsafeSvgReason('<svg><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/></svg>'), null);
    assert.equal(unsafeSvgReason('<svg><a href="https://example.com"><text>Hi &amp; bye</text></a></svg>'), null);
    assert.equal(unsafeSvgReason('<svg><image xlink:href="data:image/png;base64,AAAA"/></svg>'), null);
  });

  it("refuses anything that can run script", () => {
    for (const bad of [
      "<svg><script>alert(1)</script></svg>",
      '<svg onload="alert(1)"></svg>',
      "<svg><image href=x onerror=alert(1)></svg>",
      '<svg><a href="javascript:alert(1)">x</a></svg>',
      '<svg><a xlink:href="jav&#x61;script:alert(1)">x</a></svg>',
      '<svg><animate attributeName="href" values="javascript:alert(1)"/></svg>',
      "<svg><foreignObject><iframe src=x></iframe></foreignObject></svg>",
      '<!DOCTYPE svg [<!ENTITY x "y">]><svg/>',
      '<svg><a href="data:text/html,<script>alert(1)</script>">x</a></svg>',
    ])
      assert.ok(unsafeSvgReason(bad), bad);
  });
});

describe("safeFolderName", () => {
  it("keeps upload folders inside the uploads directory", () => {
    assert.equal(safeFolderName("jane.doe"), "jane.doe");
    assert.equal(safeFolderName("../../etc"), "etc");
    assert.equal(safeFolderName("A B/C"), "a-b-c");
    assert.equal(safeFolderName(""), "user");
  });
});
