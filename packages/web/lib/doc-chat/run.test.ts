import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DocChatRequestSchema, type DocChatEvent } from "./contract";
import { parseInline } from "./inline";
import { buildMessages, buildSystemPrompt, type ChatMessage } from "./prompt";
import { runDocChat, type DocChatDeps, type ModelInput, type ModelPart } from "./run";

const blocks = [
  { id: "intro", type: "paragraph", props: {}, content: parseInline("Welcome."), children: [] },
  { id: "inst", type: "heading", props: { level: 2 }, content: parseInline("Installation"), children: [] },
  { id: "i1", type: "paragraph", props: {}, content: parseInline("Old step."), children: [] },
];

const request = (over: Record<string, unknown> = {}) =>
  DocChatRequestSchema.parse({
    prompt: "Rewrite the installation section",
    history: [],
    document: { title: "Forms", description: "", blocks },
    ...over,
  });

const prompt = { system: "SYSTEM", reference: {} };

interface Script {
  text: string;
  finishReason?: string;
  /** Throw after sending the text. */
  fail?: Error;
  /** Send nothing and wait to be aborted. */
  hang?: boolean;
  /** Plain text sent outside the tool. */
  plain?: string;
  /** Think this many times, 300ms apart, before answering. */
  think?: number;
}

/** A model that streams prepared answers in small pieces, one per call. */
function scripted(scripts: Script[]) {
  const calls: ModelInput[] = [];
  const streamModel: DocChatDeps["streamModel"] = async function* (input): AsyncGenerator<ModelPart> {
    calls.push({ ...input, messages: structuredClone(input.messages) });
    const s = scripts[calls.length - 1];
    if (!s) throw new Error("no script left");
    if (s.hang)
      await new Promise((_, reject) => input.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    for (let i = 0; i < (s.think ?? 0); i++) {
      await new Promise((r) => setTimeout(r, 300));
      yield { type: "thinking" };
    }
    if (s.plain) yield { type: "text", text: s.plain };
    for (let i = 0; i < s.text.length; i += 9) yield { type: "delta", text: s.text.slice(i, i + 9) };
    if (s.fail) throw s.fail;
    yield { type: "end", finishReason: s.finishReason ?? "tool-calls", inputTokens: 10, outputTokens: 5 };
  };
  let n = 0;
  return { calls, deps: { streamModel, newId: () => `n${++n}`, idleTimeoutMs: 1000 } satisfies DocChatDeps };
}

async function run(scripts: Script[], req = request(), signal = new AbortController().signal, over: Partial<DocChatDeps> = {}) {
  const { calls, deps } = scripted(scripts);
  const events: DocChatEvent[] = [];
  const log = await runDocChat(req, prompt, { ...deps, ...over }, (e) => void events.push(e), signal);
  const terminal = events.filter((e) => e.type === "done" || e.type === "error");
  return { calls, events, log, terminal, last: events.at(-1) };
}

const rewrite = {
  op: "replace",
  description: "Rewrote Installation",
  from: "b2",
  to: "b3",
  blocks: [
    { type: "heading", level: 2, text: "Install" },
    { type: "numberedListItem", text: "Open **Plugins**" },
  ],
};
const answer = (edits: unknown[], reply = "Rewrote it.", plan = edits.map((e) => (e as { description: string }).description)) =>
  JSON.stringify({ plan, edits, reply, suggestions: ["Add a screenshot"] });

describe("runDocChat", () => {
  it("streams plan, steps and the reply, then ends with done", async () => {
    const r = await run([{ text: answer([rewrite]) }]);
    const kinds = r.events.map((e) => e.type).filter((t, i, a) => t !== a[i - 1]);
    assert.deepEqual(kinds, ["plan", "step", "reply", "done"]);
    assert.equal(r.terminal.length, 1);
    const step = r.events.find((e) => e.type === "step");
    assert.deepEqual(step && step.type === "step" && step.ops.map((o) => o.kind), ["replace"]);
    assert.deepEqual(r.last, {
      type: "done",
      reply: "Rewrote it.",
      changes: ["Rewrote Installation"],
      notes: [],
      suggestions: ["Add a screenshot"],
      truncated: false,
    });
    assert.equal(r.log.outcome, "ok");
    assert.equal(r.log.attempts, 1);
  });

  it("drops an edit that can't apply, keeps the rest and says so honestly", async () => {
    const bad = { op: "update", description: "Fixed step 9", ref: "b9", text: "x" };
    const r = await run([{ text: answer([rewrite, bad], "All done!") }]);
    assert.equal(r.calls.length, 1, "a refused edit isn't asked for again");
    assert.ok(r.last?.type === "done");
    if (r.last?.type !== "done") return;
    assert.equal(r.last.reply, "I made 1 of the 2 changes. The notes below say what I couldn't do.");
    assert.deepEqual(r.last.notes, [{ about: "Fixed step 9", message: "Couldn't do “Fixed step 9”: there's no block b9 on the page." }]);
  });

  it("asks again once when nothing was built and the answer can't be used", async () => {
    const r = await run([{ text: '{"plan":[],"edits":[],"reply":' }, { text: answer([rewrite]) }]);
    assert.equal(r.calls.length, 2);
    const retry = r.calls[1].messages.at(-1) as ChatMessage;
    assert.match(String(retry.content), /can't be used/);
    assert.equal(r.last?.type, "done");
    assert.equal(r.log.attempts, 2);
  });

  it("asks for the tool once when a model answers in plain text, then uses the tool answer", async () => {
    const r = await run([{ text: "", plain: "Here is the new section: ..." }, { text: answer([rewrite]) }]);
    assert.equal(r.calls.length, 2);
    assert.match(String(r.calls[1].messages.at(-1)?.content), /not in plain text/);
    assert.ok(r.last?.type === "done" && r.last.changes.length === 1);
  });

  it("uses a second plain-text answer as the reply, with no edits", async () => {
    const r = await run([{ text: "", plain: "First." }, { text: "", plain: " It covers installation. " }]);
    assert.equal(r.calls.length, 2);
    assert.ok(r.last?.type === "done");
    if (r.last?.type !== "done") return;
    assert.equal(r.last.reply, "It covers installation.");
    assert.deepEqual(r.last.changes, []);
    assert.equal(r.log.outcome, "ok");
  });

  it("ignores plain text written alongside a tool answer", async () => {
    const r = await run([{ text: answer([rewrite]), plain: "Sure, updating the page." }]);
    assert.equal(r.calls.length, 1);
    assert.ok(r.last?.type === "done" && r.last.reply === "Rewrote it.");
  });

  it("doesn't time out while the model is thinking", async () => {
    const r = await run([{ text: answer([rewrite]), think: 5 }]);
    assert.equal(r.last?.type, "done", "1.5s of thinking with a 1s idle limit");
  });

  it("says when the chosen model can't be used, and when the key is refused", async () => {
    const model = await run([{ text: "", fail: new Error('tool_choice: type "tool" and "any" are not supported for this model.') }]);
    assert.ok(model.last?.type === "error" && /model chosen in AI settings/.test(model.last.message), JSON.stringify(model.last));
    const key = await run([{ text: "", fail: new Error("invalid x-api-key") }]);
    assert.ok(key.last?.type === "error" && /API key/.test(key.last.message));
  });

  it("keeps what was built when the answer is cut off, and offers to continue", async () => {
    const second = { op: "insert", description: "Added Usage", position: "end", blocks: [{ type: "paragraph", text: "Use it." }] };
    const text = answer([rewrite, second]);
    const cut = text.slice(0, text.indexOf('"Added Usage",') + 20);
    const r = await run([{ text: cut, finishReason: "length" }]);
    assert.equal(r.calls.length, 1, "no retry: something was built");
    assert.ok(r.last?.type === "done");
    if (r.last?.type !== "done") return;
    assert.deepEqual(r.last.changes, ["Rewrote Installation"]);
    assert.equal(r.last.truncated, true);
    assert.match(r.last.notes.at(-1)?.message ?? "", /ran out of room/);
  });

  it("asks for smaller edits when a cut-off answer built nothing", async () => {
    const r = await run([{ text: answer([rewrite]).slice(0, 60), finishReason: "length" }, { text: answer([rewrite]) }]);
    assert.match(String(r.calls[1].messages.at(-1)?.content), /cut off[\s\S]*smaller edits/);
    assert.equal(r.last?.type, "done");
  });

  it("asks only for corrected versions of incomplete edits, with the page as it is now", async () => {
    const incomplete = { op: "insert", description: "Added FAQ", position: "end", blocks: [{ type: "faq" }] };
    const fixed = { op: "insert", description: "Added FAQ", position: "end", blocks: [{ type: "heading", level: 2, text: "FAQ" }] };
    const r = await run([{ text: answer([rewrite, incomplete]) }, { text: answer([fixed], "Done.") }]);
    const retry = String(r.calls[1].messages.at(-1)?.content);
    assert.match(retry, /already applied: "Rewrote Installation"/);
    assert.match(retry, /couldn't be used: "Added FAQ"/);
    assert.match(retry, /b2 heading2: Install/, "the retry shows the page after the first edit");
    const steps = r.events.filter((e) => e.type === "step").map((e) => e.type === "step" && e.stepId);
    assert.deepEqual(steps, ["s1", "s3"], "step ids continue across attempts");
    assert.ok(r.last?.type === "done" && r.last.changes.length === 2 && r.last.notes.length === 0);
  });

  it("reports a provider failure after some edits as an error that keeps them", async () => {
    const text = answer([rewrite]);
    const r = await run([{ text: text.slice(0, text.indexOf('"reply"')), fail: new Error("socket hang up") }]);
    assert.deepEqual(r.last, {
      type: "error",
      code: "ai_unavailable",
      message: "The assistant stopped partway. What was changed so far stays on the page. Try again for the rest.",
      kept: true,
    });
    assert.equal(r.terminal.length, 1);
  });

  it("explains a provider failure before anything was built", async () => {
    const r = await run([{ text: "", fail: new Error("429 rate limit") }]);
    assert.deepEqual(r.last, {
      type: "error",
      code: "ai_unavailable",
      message: "The assistant couldn't answer: the AI provider is busy or rate-limited. Try again in a minute.",
      kept: false,
    });
  });

  it("cuts off a silent model", async () => {
    const r = await run([{ text: "", hang: true }], request(), new AbortController().signal, { idleTimeoutMs: 30 });
    assert.equal(r.last?.type, "error");
    assert.equal(r.last?.type === "error" && r.last.code, "ai_timeout");
    assert.equal(r.log.outcome, "timeout");
  });

  it("sends nothing more after Stop", async () => {
    const stop = new AbortController();
    const r = run([{ text: "", hang: true }], request(), stop.signal);
    setTimeout(() => stop.abort(), 10);
    const done = await r;
    assert.equal(done.terminal.length, 0);
    assert.equal(done.log.outcome, "stopped");
  });

  it("makes no edits when editing is off", async () => {
    const r = await run([{ text: answer([rewrite]) }], request({ canEdit: false }));
    assert.ok(r.last?.type === "done");
    assert.equal(r.events.filter((e) => e.type === "step" || e.type === "plan").length, 0);
    assert.equal(r.last?.type === "done" && r.last.reply, "I couldn't make that change. The note below says why.");
  });
});

describe("prompt", () => {
  it("puts the current page in the last message and reference material in the first", () => {
    const req = request({ history: [{ role: "assistant", content: "Hi!" }, { role: "user", content: "Add a FAQ" }, { role: "assistant", content: "Added it.\n(Changes I made: Added FAQ)" }] });
    const msgs = buildMessages(req, "b1 paragraph: Welcome.", { knowledgeBase: "KB TEXT" });
    assert.deepEqual(msgs.map((m) => m.role), ["user", "assistant", "user"]);
    const first = msgs[0].content as { text: string; cache?: boolean }[];
    assert.match(first[0].text, /<knowledge_base>\nKB TEXT/);
    assert.equal(first[0].cache, true);
    assert.match(first[1].text, /^\(Earlier, you said:\) Hi!\n\nAdd a FAQ$/);
    assert.match(String(msgs[2].content), /^CURRENT DOCUMENT\nTitle: Forms[\s\S]*b1 paragraph: Welcome\.\n\nREQUEST:\nRewrite the installation section$/);
  });

  it("is honest about the knowledge base and says when editing is off", () => {
    const withKb = buildSystemPrompt({ canEdit: true, hasProjectGuideline: false, hasKnowledgeBase: true });
    assert.match(withKb, /NOT the whole knowledge base/);
    assert.doesNotMatch(withKb, /fully loaded|search_blocks|plain text only/i);
    const off = buildSystemPrompt({ canEdit: false, hasProjectGuideline: false, hasKnowledgeBase: false });
    assert.match(off, /EDITING IS OFF/);
  });
});
