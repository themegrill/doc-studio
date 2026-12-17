import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readEvents, sendDocChat } from "./client";
import { DocChatRequestSchema, type DocChatEvent } from "./contract";

const stream = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch));
      c.close();
    },
  });

const sse = (e: DocChatEvent) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
const done: DocChatEvent = { type: "done", reply: "Ok.", changes: [], notes: [], suggestions: [], truncated: false };
const step: DocChatEvent = { type: "step", stepId: "s1", description: "Added a section", ops: [{ kind: "remove", ids: ["a"] }] };

const request = DocChatRequestSchema.parse({ prompt: "Hi", document: { blocks: [] } });

function withFetch(body: string[] | null, status = 200) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(body ? stream(body) : JSON.stringify({ code: "busy", error: "Still working." }), { status })) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

describe("readEvents", () => {
  it("reads events split anywhere, skips heartbeats and junk, and reports the terminal event", async () => {
    const text = `: ping\n\n${sse(step)}data: not json\n\n${sse({ type: "plan", bogus: 1 } as unknown as DocChatEvent)}${sse(done)}`;
    const chunks = text.match(/[\s\S]{1,7}/g) ?? [];
    const events: DocChatEvent[] = [];
    const terminal = await readEvents(stream(chunks), (e) => events.push(e));
    assert.equal(terminal, true);
    assert.deepEqual(events, [step, done]);
  });

  it("says when the stream ended without done or error", async () => {
    assert.equal(await readEvents(stream([sse(step)]), () => {}), false);
  });
});

describe("sendDocChat", () => {
  it("reports a dropped connection, and that what was changed stays", async () => {
    const restore = withFetch([sse(step)]);
    try {
      const events: DocChatEvent[] = [];
      await sendDocChat(request, (e) => events.push(e), new AbortController().signal);
      assert.deepEqual(events.at(-1), {
        type: "error",
        code: "ai_unavailable",
        message:
          "The connection to the assistant dropped before it finished. What was changed so far stays on the page; try again for the rest.",
        kept: true,
      });
    } finally {
      restore();
    }
  });

  it("turns an HTTP error into an error event with the route's message", async () => {
    const restore = withFetch(null, 429);
    try {
      const events: DocChatEvent[] = [];
      await sendDocChat(request, (e) => events.push(e), new AbortController().signal);
      assert.deepEqual(events, [{ type: "error", code: "busy", message: "Still working.", kept: false }]);
    } finally {
      restore();
    }
  });
});
