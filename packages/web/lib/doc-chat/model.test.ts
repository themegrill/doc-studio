import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { TOOL_NAME } from "./contract";
import { docChatModel } from "./model";
import type { ModelPart } from "./run";

type StreamPart = Record<string, unknown>;

function mock(deltas: string[], finish: "tool-calls" | "length") {
  const calls: Record<string, unknown>[] = [];
  const model = new MockLanguageModelV3({
    doStream: async (options) => {
      calls.push(options as unknown as Record<string, unknown>);
      const chunks: StreamPart[] = [
        { type: "stream-start", warnings: [] },
        { type: "tool-input-start", id: "t1", toolName: TOOL_NAME },
        ...deltas.map((delta) => ({ type: "tool-input-delta", id: "t1", delta })),
        { type: "tool-input-end", id: "t1" },
        { type: "tool-call", toolCallId: "t1", toolName: TOOL_NAME, input: deltas.join("") },
        {
          type: "finish",
          finishReason: { unified: finish, raw: finish === "length" ? "max_tokens" : "tool_use" },
          usage: {
            inputTokens: { total: 100, noCache: 40, cacheRead: 60, cacheWrite: 0 },
            outputTokens: { total: 20, text: 20, reasoning: 0 },
          },
        },
      ];
      return { stream: simulateReadableStream({ chunks: chunks as never[] }) };
    },
  });
  return { model, calls };
}

async function collect(it: AsyncIterable<ModelPart>) {
  const out: ModelPart[] = [];
  for await (const p of it) out.push(p);
  return out;
}

describe("docChatModel", () => {
  it("forces the edit_document tool and streams its arguments", async () => {
    const { model, calls } = mock(['{"reply":', '"Hi"}'], "tool-calls");
    const parts = await collect(
      docChatModel({ model })({
        system: "S",
        messages: [{ role: "user", content: [{ text: "KB", cache: true }, { text: "Q" }] }],
        signal: new AbortController().signal,
      }),
    );
    assert.deepEqual(parts, [
      { type: "delta", text: '{"reply":' },
      { type: "delta", text: '"Hi"}' },
      { type: "end", finishReason: "tool-calls", inputTokens: 100, outputTokens: 20, cachedInputTokens: 60 },
    ]);
    const call = calls[0] as { toolChoice: unknown; tools: { name: string }[]; prompt: { role: string; content: { providerOptions?: unknown }[] }[] };
    assert.deepEqual(call.toolChoice, { type: "tool", toolName: TOOL_NAME });
    assert.deepEqual(call.tools.map((t) => t.name), [TOOL_NAME]);
    const user = call.prompt.find((m) => m.role === "user");
    assert.deepEqual(user?.content[0].providerOptions, { anthropic: { cacheControl: { type: "ephemeral" } } });
  });

  it("reports a cut-off answer through the finish reason, without throwing on its broken JSON", async () => {
    const { model } = mock(['{"edits":[{"op":"ins'], "length");
    const parts = await collect(docChatModel({ model })({ system: "S", messages: [{ role: "user", content: "Q" }], signal: new AbortController().signal }));
    assert.equal(parts.at(-1)?.type === "end" && parts.at(-1)?.type, "end");
    assert.equal((parts.at(-1) as { finishReason: string }).finishReason, "length");
  });
});
