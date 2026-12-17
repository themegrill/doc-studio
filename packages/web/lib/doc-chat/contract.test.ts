import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DocChatToolOutputSchema, EDIT_OPS, docChatToolJsonSchema } from "./contract";

describe("edit_document tool schema", () => {
  it("is written out in full, with no $ref or $defs", () => {
    const text = JSON.stringify(docChatToolJsonSchema());
    assert.ok(!text.includes("$ref"), "schema has a $ref");
    assert.ok(!text.includes("$defs"), "schema has $defs");
    assert.ok(!text.includes("$schema"));
  });

  it("lists plan, edits, reply, suggestions in that order", () => {
    const schema = docChatToolJsonSchema() as { properties: Record<string, unknown>; required?: string[] };
    assert.deepEqual(Object.keys(schema.properties), ["plan", "edits", "reply", "suggestions"]);
    assert.deepEqual(schema.required, ["reply"]);
  });

  it("offers every edit op", () => {
    const text = JSON.stringify(docChatToolJsonSchema());
    for (const op of EDIT_OPS) assert.ok(text.includes(`"const":"${op}"`), op);
  });

  it("accepts a typical answer and fills defaults", () => {
    const parsed = DocChatToolOutputSchema.parse({
      edits: [
        {
          op: "insert",
          description: "Added Installation",
          position: "end",
          blocks: [
            { type: "heading", level: 2, text: "Installation" },
            { type: "bulletListItem", text: "Go to **Plugins**", children: [{ type: "bulletListItem", text: "Search" }] },
          ],
        },
      ],
      reply: "Added an Installation section.",
    });
    assert.deepEqual(parsed.plan, []);
    assert.deepEqual(parsed.suggestions, []);
  });

  it("rejects nested children deeper than one level", () => {
    const r = DocChatToolOutputSchema.safeParse({
      edits: [
        {
          op: "insert",
          description: "x",
          position: "end",
          blocks: [{ type: "bulletListItem", text: "a", children: [{ type: "bulletListItem", text: "b", children: [] }] }],
        },
      ],
      reply: "x",
    });
    assert.equal(r.success, false);
  });
});
