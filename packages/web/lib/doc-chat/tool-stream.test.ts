import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ToolOutputStream, type ToolStreamItem } from "./tool-stream";

const answer = {
  plan: ["Added Installation", "Rewrote Usage"],
  edits: [
    {
      op: "insert",
      description: "Added Installation",
      position: "end",
      blocks: [{ type: "paragraph", text: 'Say "hi" {not a brace} [x] \\ done' }],
    },
    { op: "replace", description: "Rewrote Usage", from: "b4", blocks: [{ type: "heading", level: 2, text: "Use" }] },
  ],
  reply: "Done. I added a section and rewrote \"Usage\" — café ✓.",
  suggestions: ["Add screenshots"],
};

function feed(text: string, size: number): ToolStreamItem[] {
  const s = new ToolOutputStream();
  const items: ToolStreamItem[] = [];
  for (let i = 0; i < text.length; i += size) items.push(...s.push(text.slice(i, i + size)));
  return items;
}

const nonReply = (items: ToolStreamItem[]) => items.filter((i) => i.kind !== "reply");

describe("ToolOutputStream", () => {
  it("hands out the plan, then each edit, whatever the chunk sizes", () => {
    const text = JSON.stringify(answer, null, 1);
    for (const size of [1, 2, 3, 7, 50, text.length]) {
      assert.deepEqual(
        nonReply(feed(text, size)),
        [
          { kind: "plan", value: answer.plan },
          { kind: "edit", index: 0, value: answer.edits[0] },
          { kind: "edit", index: 1, value: answer.edits[1] },
        ],
        `chunk size ${size}`,
      );
    }
  });

  it("streams the reply as it is written, ending with the whole of it", () => {
    const replies = feed(JSON.stringify(answer), 4)
      .filter((i): i is Extract<ToolStreamItem, { kind: "reply" }> => i.kind === "reply")
      .map((i) => i.text);
    assert.ok(replies.length > 5);
    assert.equal(replies.at(-1), answer.reply);
    for (const r of replies) assert.ok(answer.reply.startsWith(r), r);
  });

  it("doesn't mistake a key or value named reply inside an edit for the reply", () => {
    const text = JSON.stringify({ edits: [{ op: "insert", description: "reply", reply: "no" }], reply: "yes" });
    const replies = feed(text, 1).filter((i) => i.kind === "reply");
    assert.deepEqual(replies.at(-1), { kind: "reply", text: "yes" });
  });

  it("reports a malformed edit on its own and keeps the rest", () => {
    const text = '{"plan":["a","b"],"edits":[{"op":"insert",,},{"op":"delete","description":"b","from":"b1"}],"reply":"x"}';
    assert.deepEqual(nonReply(feed(text, 5)), [
      { kind: "plan", value: ["a", "b"] },
      { kind: "invalid", part: "edit", index: 0, text: '{"op":"insert",,}' },
      { kind: "edit", index: 1, value: { op: "delete", description: "b", from: "b1" } },
    ]);
  });

  it("keeps everything for the final parse, even when cut off", () => {
    const whole = JSON.stringify(answer);
    const text = whole.slice(0, whole.indexOf('{"op":"replace"') + 20);
    const s = new ToolOutputStream();
    const items = s.push(text);
    assert.equal(s.raw, text);
    assert.deepEqual(nonReply(items).map((i) => i.kind), ["plan", "edit"]);
  });
});
