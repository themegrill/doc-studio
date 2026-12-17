import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyEdit, checkEdit, EditError, normalizeEdit, type EditContext } from "./apply";
import type { Edit } from "./contract";
import { parseInline } from "./inline";
import { buildOutline, toDocBlocks, type DocBlock } from "./outline";

const p = (id: string, markup: string, children: DocBlock[] = []): DocBlock => ({
  id,
  type: "paragraph",
  props: {},
  content: parseInline(markup),
  children,
});
const h = (id: string, level: number, text: string): DocBlock => ({
  id,
  type: "heading",
  props: { level },
  content: parseInline(text),
  children: [],
});

/** A page with an intro, an Installation section and a Usage section. */
function page(): DocBlock[] {
  return [
    p("intro", "Welcome to **Forms**."),
    h("inst", 2, "Installation"),
    p("i1", "Go to [Plugins](/wp-admin/plugins.php)."),
    p("i2", "Click *Activate*."),
    h("use", 2, "Usage"),
    {
      id: "list1",
      type: "bulletListItem",
      props: {},
      content: parseInline("Create a form"),
      children: [{ id: "list1a", type: "bulletListItem", props: {}, content: parseInline("Name it"), children: [] }],
    },
    { id: "img", type: "image", props: { url: "https://x/y.webp", caption: "Screen" }, children: [] },
  ];
}

function ctxFor(doc: DocBlock[], shortened: string[] = []): EditContext {
  const o = buildOutline(doc);
  let n = 0;
  return { refToId: o.refToId, shortened: new Set(shortened), newId: () => `new${++n}` };
}

const ref = (doc: DocBlock[], id: string) => buildOutline(doc).idToRef.get(id) as string;
const ids = (doc: DocBlock[]) => doc.map((b) => b.id);
const edit = (e: unknown) => {
  const c = checkEdit(e, 0);
  assert.ok(c.ok, c.ok ? "" : c.detail);
  return c.edit as Edit;
};

describe("outline", () => {
  it("numbers blocks depth first and shows markup, props and read-only blocks", () => {
    const o = buildOutline(page());
    assert.equal(
      o.text,
      [
        "b1 paragraph: Welcome to **Forms**.",
        "b2 heading2: Installation",
        "b3 paragraph: Go to [Plugins](/wp-admin/plugins.php).",
        "b4 paragraph: Click *Activate*.",
        "b5 heading2: Usage",
        "b6 bulletListItem: Create a form",
        "  b7 bulletListItem: Name it",
        'b8 image: url="https://x/y.webp" caption="Screen" (read-only)',
      ].join("\n"),
    );
    assert.equal(o.refToId.get("b7"), "list1a");
  });

  it("fences code and lists table rows", () => {
    const o = buildOutline([
      { id: "c", type: "codeBlock", props: { language: "bash" }, content: [{ type: "text", text: "a\nb", styles: {} }], children: [] },
      {
        id: "t",
        type: "table",
        props: {},
        content: { type: "tableContent", headerRows: 1, rows: [{ cells: [parseInline("Plan"), parseInline("**Seats**")] }] },
        children: [],
      },
    ]);
    assert.equal(o.text, ["b1 codeBlock(bash):", "    ```", "    a", "    b", "    ```", "b2 table: (first row is the header)", "    | Plan | **Seats** |"].join("\n"));
  });

  it("shortens the longest blocks to fit the budget and remembers which", () => {
    const doc = [p("long", "x".repeat(5000)), p("short", "hello")];
    const o = buildOutline(doc, 1000);
    assert.ok(o.text.length < 1100, String(o.text.length));
    assert.ok(o.shortened.has("long"));
    assert.ok(!o.shortened.has("short"));
  });

  it("drops malformed blocks from the browser", () => {
    assert.deepEqual(ids(toDocBlocks([{ id: "a", type: "paragraph" }, { type: "x" }, null, { id: 3, type: "p" }])), ["a"]);
  });
});

describe("normalizeEdit", () => {
  it("repairs mistakes with one obvious meaning", () => {
    assert.deepEqual(
      normalizeEdit({
        op: "insert_blocks",
        description: "x",
        blocks: [
          { type: "list", items: ["one", "two"] },
          { type: "h2", content: "Title", props: null },
          { type: "callout", props: { quoteType: "warning" }, text: "Careful" },
        ],
      }),
      {
        op: "insert",
        description: "x",
        position: "end",
        blocks: [
          { type: "bulletListItem", text: "one" },
          { type: "bulletListItem", text: "two" },
          { type: "heading", level: 2, text: "Title" },
          { type: "quote", calloutType: "warning", text: "Careful" },
        ],
      },
    );
    assert.deepEqual(normalizeEdit({ op: "delete", description: "x", from: "B12", to: 14 }), {
      op: "delete",
      description: "x",
      from: "b12",
      to: "b14",
    });
  });

  it("explains an unknown op instead of Zod's union message", () => {
    const c = checkEdit({ op: "set", description: "Rename", path: "x" }, 2);
    assert.equal(c.ok, false);
    assert.ok(!c.ok && c.detail.startsWith('unknown op "set"; use one of: insert, update'), !c.ok ? c.detail : "");
    assert.ok(!c.ok && c.description === "Rename");
  });
});

describe("applyEdit", () => {
  it("rewrites a section in place with replace", () => {
    const doc = page();
    const ctx = ctxFor(doc);
    const { doc: next, applied } = applyEdit(
      doc,
      edit({
        op: "replace",
        description: "Rewrote Installation",
        from: ref(doc, "inst"),
        to: ref(doc, "i2"),
        blocks: [
          { type: "heading", level: 2, text: "Install the plugin" },
          { type: "numberedListItem", text: "Open **Plugins**" },
        ],
      }),
      ctx,
    );
    assert.deepEqual(ids(next), ["intro", "new1", "new2", "use", "list1", "img"]);
    assert.deepEqual(applied.ops[0].kind, "replace");
    assert.deepEqual((applied.ops[0] as { ids: string[] }).ids, ["inst", "i1", "i2"]);
  });

  it("inserts after a block, and later edits can still find blocks by ref", () => {
    const doc = page();
    const ctx = ctxFor(doc);
    let cur = applyEdit(doc, edit({ op: "insert", description: "a", position: "after", ref: ref(doc, "intro"), blocks: [{ type: "paragraph", text: "New" }] }), ctx).doc;
    cur = applyEdit(cur, edit({ op: "update", description: "b", ref: ref(doc, "i2"), text: "Click **Activate**." }), ctx).doc;
    assert.deepEqual(ids(cur).slice(0, 3), ["intro", "new1", "inst"]);
    assert.deepEqual(cur[4].content, parseInline("Click **Activate**."));
  });

  it("writes over a new page's lone empty paragraph", () => {
    const doc = [{ id: "e", type: "paragraph", props: {}, content: [], children: [] }];
    const r = applyEdit(doc, edit({ op: "insert", description: "a", position: "end", blocks: [{ type: "heading", level: 2, text: "Hi" }] }), ctxFor(doc));
    assert.equal(r.applied.ops[0].kind, "replace");
    assert.deepEqual(ids(r.doc), ["new1"]);
  });

  it("refuses refs that don't exist or were removed earlier", () => {
    const doc = page();
    const ctx = ctxFor(doc);
    assert.throws(() => applyEdit(doc, edit({ op: "delete", description: "x", from: "b99" }), ctx), /no block b99/);
    const after = applyEdit(doc, edit({ op: "delete", description: "x", from: ref(doc, "i1") }), ctx).doc;
    assert.throws(() => applyEdit(after, edit({ op: "update", description: "y", ref: ref(doc, "i1"), text: "z" }), ctx), /already removed/);
  });

  it("refuses a range across levels", () => {
    const doc = page();
    assert.throws(
      () => applyEdit(doc, edit({ op: "delete", description: "x", from: ref(doc, "use"), to: ref(doc, "list1a") }), ctxFor(doc)),
      (e: unknown) => e instanceof EditError && /same level/.test(e.message),
    );
  });

  it("refuses to overwrite an image or rewrite text it never saw in full", () => {
    const doc = page();
    assert.throws(() => applyEdit(doc, edit({ op: "update", description: "x", ref: ref(doc, "img"), text: "y" }), ctxFor(doc)), /image/);
    assert.throws(
      () => applyEdit(doc, edit({ op: "update", description: "x", ref: ref(doc, "intro"), text: "y" }), ctxFor(doc, ["intro"])),
      /too long/,
    );
  });

  it("notes a link the rewrite removed", () => {
    const doc = page();
    const r = applyEdit(doc, edit({ op: "update", description: "x", ref: ref(doc, "i1"), text: "Go to Plugins." }), ctxFor(doc));
    assert.deepEqual(r.applied.notes, ["Removed the link to /wp-admin/plugins.php from “Go to Plugins.”."]);
  });

  it("changes a block's type and keeps its text", () => {
    const doc = page();
    const r = applyEdit(doc, edit({ op: "update", description: "x", ref: ref(doc, "i2"), type: "quote", calloutType: "tips" }), ctxFor(doc));
    assert.deepEqual(r.applied.ops, [{ kind: "update", id: "i2", block: { type: "quote", props: { quoteType: "tips" } } }]);
    assert.deepEqual(r.doc[3].content, parseInline("Click *Activate*."));
  });

  it("replaces text inside formatted runs and links", () => {
    const doc = page();
    const r = applyEdit(doc, edit({ op: "replace_text", description: "x", find: "Plugins", replace: "Add-ons" }), ctxFor(doc));
    assert.deepEqual(r.doc[2].content, parseInline("Go to [Add-ons](/wp-admin/plugins.php)."));
    assert.throws(() => applyEdit(doc, edit({ op: "replace_text", description: "x", find: "Nope", replace: "y" }), ctxFor(doc)), /isn't on the page/);
  });

  it("builds tables, callouts, code and link cards for the editor", () => {
    const doc = page();
    const r = applyEdit(
      doc,
      edit({
        op: "insert",
        description: "x",
        position: "end",
        blocks: [
          { type: "table", headerRow: true, rows: [["Plan", "Seats"], ["Free"]] },
          { type: "quote", calloutType: "warning", text: "Back up **first**." },
          { type: "codeBlock", language: "bash", text: "wp plugin install *x*" },
          { type: "linkCard", url: "/docs/getting-started", label: "Start" },
        ],
      }),
      ctxFor(doc),
    );
    const blocks = (r.applied.ops[0] as { blocks: { type: string; props: Record<string, unknown>; content?: unknown }[] }).blocks;
    assert.deepEqual(blocks[0].content, {
      type: "tableContent",
      headerRows: 1,
      rows: [{ cells: [parseInline("Plan"), parseInline("Seats")] }, { cells: [parseInline("Free"), []] }],
    });
    assert.deepEqual(blocks[1].props, { quoteType: "warning" });
    assert.deepEqual(blocks[2].content, [{ type: "text", text: "wp plugin install *x*", styles: {} }]);
    assert.deepEqual(blocks[3].props, { url: "", label: "Start", linkType: "internal", docSlug: "getting-started", cachedTitle: "" });
  });

  it("keeps the editor's one block when everything is deleted", () => {
    const doc = [p("a", "x"), p("b", "y")];
    const r = applyEdit(doc, edit({ op: "delete", description: "x", from: "b1", to: "b2" }), ctxFor(doc));
    assert.equal(r.applied.ops[0].kind, "replace");
    assert.deepEqual(ids(r.doc), ["new1"]);
  });

  it("doesn't change the page it was given", () => {
    const doc = page();
    const before = JSON.stringify(doc);
    applyEdit(doc, edit({ op: "delete", description: "x", from: "b1" }), ctxFor(doc));
    assert.equal(JSON.stringify(doc), before);
  });
});
