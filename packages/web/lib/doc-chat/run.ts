import { applyEdit, checkEdit, EditError, issuesOf, type AppliedEdit, type EditContext } from "./apply";
import {
  DOC_CHAT_LIMITS,
  DocChatToolOutputSchema,
  TOOL_NAME,
  type DocChatEvent,
  type DocChatNote,
  type DocChatRequest,
  type DocChatToolOutput,
} from "./contract";
import { buildOutline, toDocBlocks, type DocBlock, type Outline } from "./outline";
import { buildMessages, currentDocumentText, type ChatMessage, type Reference } from "./prompt";
import { ToolOutputStream, type ToolStreamItem } from "./tool-stream";

/** What the model adapter streams: pieces of the tool call's arguments, then one `end`. */
export type ModelPart =
  /** The edit_document tool's JSON arguments, a piece at a time. */
  | { type: "delta"; text: string }
  /** Plain text written outside the tool (models that can't be forced to use it). */
  | { type: "text"; text: string }
  /** The model is thinking: nothing to show, but it isn't idle. */
  | { type: "thinking" }
  | {
      type: "end";
      /** "length" = the answer was cut off at the output limit. */
      finishReason: string;
      inputTokens?: number;
      outputTokens?: number;
      cachedInputTokens?: number;
    };

export interface ModelInput {
  system: string;
  messages: ChatMessage[];
  signal: AbortSignal;
}

export interface DocChatDeps {
  streamModel: (input: ModelInput) => AsyncIterable<ModelPart>;
  /** Whole request, all attempts. */
  timeoutMs?: number;
  /** Longest wait for the next piece of the answer (and for the first one). */
  idleTimeoutMs?: number;
  newId?: () => string;
}

export interface DocChatLog {
  attempts: number;
  applied: string[];
  dropped: { description: string; reason: string }[];
  outcome: "ok" | "stopped" | "timeout" | "unavailable" | "invalid_output" | "error";
  truncated: boolean;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  firstStepMs?: number;
  latencyMs: number;
  error?: string;
  /** The model's last answer (capped), for working out what went wrong. */
  output?: string;
}

export type Emit = (event: DocChatEvent) => Promise<void> | void;

/** One more model call is allowed when the answer can't be used and asking again can help. */
const MAX_ATTEMPTS = 2;

/** Raised (as an abort reason) when the model goes quiet for too long. */
class IdleTimeout extends Error {
  constructor() {
    super("The AI stopped sending its answer.");
    this.name = "IdleTimeout";
  }
}

/**
 * The doc chat, from request to events:
 *  1. the model answers through one forced tool call (system prompt, this
 *     chat's history, the current page as an outline). Its arguments stream:
 *     `plan` first, then each edit, then the reply;
 *  2. when the plan closes → `plan` event; when an edit closes → normalize,
 *     validate on its own (Zod), dry-run on the page so far → `step` event
 *     with the editor ops. An edit that can't apply is dropped with a reason;
 *     the rest still apply;
 *  3. the whole answer is validated at the end → `done` (honest reply, notes,
 *     suggestions, truncated).
 *
 * Reliability rules (the old chat's failures were silent and left the UI
 * guessing):
 *  - every answer ends with exactly one `done` or `error` (or nothing, when
 *    the writer pressed Stop and the stream is already closed);
 *  - what was built stays: a failure after some steps says so and keeps them;
 *  - the model is asked again once, only when that can help, and never to
 *    repeat edits already applied;
 *  - a cut-off answer is detected from the finish reason, not from a missing
 *    closing tag, and offers to continue;
 *  - the reply never claims an edit that didn't happen;
 *  - a silent model is cut off (idle timeout), not waited on until the route's
 *    maxDuration.
 */
export async function runDocChat(
  request: DocChatRequest,
  prompt: { system: string; reference: Reference },
  deps: DocChatDeps,
  emit: Emit,
  signal: AbortSignal,
): Promise<DocChatLog> {
  const started = Date.now();
  const record: DocChatLog = {
    attempts: 0,
    applied: [],
    dropped: [],
    outcome: "error",
    truncated: false,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    latencyMs: 0,
  };
  let ended = false;
  const finish = (outcome: DocChatLog["outcome"]) => {
    record.outcome = outcome;
    record.latencyMs = Date.now() - started;
    return record;
  };
  const fail = async (code: "ai_timeout" | "ai_unavailable" | "ai_invalid_output", message: string, kept: boolean, outcome: DocChatLog["outcome"]) => {
    ended = true;
    await emit({ type: "error", code, message, kept });
    return finish(outcome);
  };

  const build = new Build(toDocBlocks(request.document.blocks), emit, request.canEdit, deps.newId ?? (() => crypto.randomUUID()), () => {
    record.firstStepMs ??= Date.now() - started;
  });
  const total = AbortSignal.timeout(deps.timeoutMs ?? DOC_CHAT_LIMITS.timeoutMs);
  const idleMs = deps.idleTimeoutMs ?? DOC_CHAT_LIMITS.idleTimeoutMs;
  const messages = buildMessages(request, build.outline.text, prompt.reference);

  let output: DocChatToolOutput | null = null;
  const extraNotes: DocChatNote[] = [];
  let streamedReply = "";
  let idle: AbortController | null = null;

  try {
    try {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        record.attempts = attempt;
        idle = new AbortController();
        const reader = new ToolOutputStream();
        let plainText = "";
        let truncated = false;
        let timer = setTimeout(() => idle?.abort(new IdleTimeout()), idleMs);
        try {
          const parts = deps.streamModel({
            system: prompt.system,
            messages: [...messages],
            signal: AbortSignal.any([signal, total, idle.signal]),
          });
          for await (const part of parts) {
            clearTimeout(timer);
            timer = setTimeout(() => idle?.abort(new IdleTimeout()), idleMs);
            if (signal.aborted || total.aborted || idle.signal.aborted) throw new Error("aborted");
            if (part.type === "delta") {
              for (const item of reader.push(part.text)) {
                if (item.kind === "reply") streamedReply = item.text;
                await build.take(item);
              }
            } else if (part.type === "text") {
              plainText += part.text;
            } else if (part.type === "end") {
              truncated = part.finishReason === "length";
              record.inputTokens += part.inputTokens ?? 0;
              record.outputTokens += part.outputTokens ?? 0;
              record.cachedInputTokens += part.cachedInputTokens ?? 0;
            }
          }
        } finally {
          clearTimeout(timer);
        }

        // A model that can't be forced to call the tool sometimes answers in
        // plain text. Ask once more for the tool; after that, the text is the reply.
        if (!reader.raw.trim() && plainText.trim()) {
          record.output = plainText.slice(0, 20_000);
          record.truncated = truncated;
          if (attempt < MAX_ATTEMPTS) {
            messages.push(
              { role: "assistant", content: plainText.slice(0, 20_000) },
              {
                role: "user",
                content: `Answer by calling ${TOOL_NAME}, not in plain text: make any changes to the page with edits, and put your message in reply.`,
              },
            );
            build.nextAttempt();
            continue;
          }
          output = plainTextAnswer(plainText);
          break;
        }

        const whole = parseWhole(reader.raw);
        record.output = reader.raw.slice(0, 20_000);
        record.truncated = truncated;
        const parsed = DocChatToolOutputSchema.safeParse(whole);
        if (parsed.success) {
          // Anything the incremental reader didn't hand out (it shouldn't happen) applies now.
          for (const [i, edit] of parsed.data.edits.entries()) if (!build.handled.has(i)) await build.applyEdit(i, edit);
          output = parsed.data;
          break;
        }
        // Ask again when it can help: edits the model described incompletely (they can
        // be corrected without repeating the ones applied), or an answer with nothing built.
        const repairable = build.invalid.length > 0;
        if (attempt < MAX_ATTEMPTS && (repairable || !build.anythingBuilt)) {
          const retry =
            repairable && build.applied.length > 0
              ? build.repairRequest(request.document)
              : truncated
                ? `Your answer was cut off before it finished. Call ${TOOL_NAME} again: split the content into several smaller edits (one insert per section) and keep the reply short.`
                : `That answer can't be used: ${issuesOf(parsed.error.issues)}. Call ${TOOL_NAME} again with a corrected answer.`;
          messages.push(
            { role: "assistant", content: reader.raw.slice(0, 20_000) || "(no answer)" },
            { role: "user", content: retry },
          );
          build.nextAttempt();
          continue;
        }
        if (build.anythingBuilt || build.invalid.length > 0) {
          // Keep what was built; take what we can from the rest of the answer.
          output = salvage(whole, streamedReply);
          if (truncated)
            extraNotes.push({
              about: "Your request",
              message: "I ran out of room before finishing. Ask me to continue and I'll pick up from here.",
            });
        }
        break;
      }
      build.settle();
    } catch (e) {
      const kept = build.applied.length > 0;
      record.applied = build.applied.map((a) => a.description);
      record.dropped = build.dropped.map(({ description, reason }) => ({ description, reason }));
      if (signal.aborted) return finish("stopped");
      const keptText = kept ? " What was changed so far stays on the page." : "";
      if (total.aborted || idle?.signal.aborted)
        return fail("ai_timeout", `The assistant took too long.${keptText} Try again, or ask for less at once.`, kept, "timeout");
      record.error = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 500) : String(e).slice(0, 500);
      return fail(
        "ai_unavailable",
        kept
          ? `The assistant stopped partway.${keptText} Try again for the rest.`
          : `The assistant couldn't answer: ${providerMessage(e)}`,
        kept,
        "unavailable",
      );
    }

    record.applied = build.applied.map((a) => a.description);
    record.dropped = build.dropped.map(({ description, reason }) => ({ description, reason }));
    if (!output)
      return fail("ai_invalid_output", "The assistant's answer couldn't be used. Try rephrasing your request.", false, "invalid_output");
    if (signal.aborted) return finish("stopped");

    const notes: DocChatNote[] = [
      ...build.applied.flatMap((a) => a.notes.map((message) => ({ about: a.description, message }))),
      ...droppedNotes(build.dropped),
      ...extraNotes,
    ];
    ended = true;
    await emit({
      type: "done",
      reply: honestReply(output.reply, build.applied.length, build.dropped.length),
      changes: build.applied.map((a) => a.description),
      notes,
      suggestions: output.suggestions,
      truncated: record.truncated && extraNotes.length > 0,
    });
    return finish("ok");
  } catch (e) {
    // Never leave the chat waiting: whatever went wrong, end with an error event.
    if (!ended && !signal.aborted) {
      await Promise.resolve(
        emit({
          type: "error",
          code: "ai_unavailable",
          message: "Something went wrong in the assistant. Try again.",
          kept: build.applied.length > 0,
        }),
      ).catch(() => {});
    }
    record.error = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 500) : String(e).slice(0, 500);
    return finish("error");
  }
}

/** A plain-text answer as a reply with no edits. */
function plainTextAnswer(text: string): DocChatToolOutput {
  return { plan: [], edits: [], reply: text.trim().slice(0, DOC_CHAT_LIMITS.replyMax), suggestions: [] };
}

function parseWhole(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** A short, safe description of a provider failure (no keys or stack traces). */
function providerMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/rate.?limit|429|overloaded|529/i.test(msg)) return "the AI provider is busy or rate-limited. Try again in a minute.";
  if (/not supported for this model|not_found|model:/i.test(msg))
    return "the model chosen in AI settings can't be used for this. Choose another model there.";
  if (/x-api-key|api.?key|\b401\b|\b403\b|authentication|permission/i.test(msg))
    return "the AI provider refused the request. Check the API key in AI settings.";
  if (/credit|billing|quota/i.test(msg)) return "the AI account is out of credit or over its quota.";
  return "the AI provider is unavailable right now. Try again in a minute.";
}

/** The usable parts of an answer that failed validation, after some edits were already built. */
function salvage(whole: unknown, streamedReply: string): DocChatToolOutput {
  const o = (whole && typeof whole === "object" ? whole : {}) as Record<string, unknown>;
  const candidate = typeof o.reply === "string" ? o.reply : streamedReply;
  const reply =
    candidate.trim() && candidate.length <= DOC_CHAT_LIMITS.replyMax ? candidate : "Done. The changes are on the page.";
  const suggestions = Array.isArray(o.suggestions)
    ? o.suggestions
        .filter((s): s is string => typeof s === "string" && s.length > 0 && s.length <= 100)
        .slice(0, DOC_CHAT_LIMITS.suggestionsMax)
    : [];
  return { plan: [], edits: [], reply, suggestions };
}

/**
 * The model writes its reply before it knows which edits the page accepted,
 * so whenever some were refused the reply is ours: it never claims an edit
 * that isn't on the page.
 */
export function honestReply(reply: string, applied: number, dropped: number): string {
  if (dropped === 0) return reply;
  if (applied === 0)
    return dropped === 1
      ? "I couldn't make that change. The note below says why."
      : `I couldn't make any of those ${dropped} changes. The notes below say why.`;
  return `I made ${applied} of the ${applied + dropped} changes. The notes below say what I couldn't do.`;
}

const quote = (s: string) => `“${s.length > 60 ? `${s.slice(0, 57)}…` : s}”`;

type Dropped = { description: string; reason: string; detail?: string };

/**
 * One note per refused edit, naming it. Edits the model never described
 * completely share one note when there are several.
 */
function droppedNotes(dropped: Dropped[]): DocChatNote[] {
  const incomplete = dropped.filter((d) => d.detail !== undefined);
  const refused = dropped.filter((d) => d.detail === undefined);
  const notes: DocChatNote[] = refused.map((d) => ({
    about: d.description,
    message: `Couldn't do ${quote(d.description)}: ${d.reason}.`,
  }));
  if (incomplete.length === 1)
    notes.push({
      about: incomplete[0].description,
      message: `Couldn't do ${quote(incomplete[0].description)}: the assistant couldn't describe it completely. Try asking again.`,
    });
  else if (incomplete.length > 1)
    notes.push({
      about: `${incomplete.length} changes`,
      message: `Couldn't make ${incomplete.length} changes (${incomplete
        .map((d) => d.description)
        .join(", ")
        .slice(0, 120)}): the assistant couldn't describe them completely. Ask for fewer at once.`,
    });
  return notes;
}

/**
 * The page as it will look, edit by edit, and the events that got it there.
 * Step ids are the edit's position (s1, s2…), so they match the plan's lines,
 * and continue across attempts.
 */
class Build {
  doc: DocBlock[];
  outline: Outline;
  private ctx: EditContext;
  readonly applied: AppliedEdit[] = [];
  readonly dropped: Dropped[] = [];
  /** This attempt's edits the model described incompletely (Zod failed): worth asking again. */
  invalid: { description: string; detail: string }[] = [];
  /** Last attempt's incomplete edits, being asked for again. */
  private pending: { description: string; detail: string }[] = [];
  /** Edit positions already handled in the current attempt. */
  handled = new Set<number>();
  private offset = 0;
  private nextId = 0;
  private appliedBefore = 0;
  private planSent = false;

  constructor(
    doc: DocBlock[],
    private readonly emit: Emit,
    private readonly canEdit: boolean,
    newId: () => string,
    private readonly onFirstStep: () => void,
  ) {
    this.doc = doc;
    this.outline = buildOutline(doc);
    this.ctx = { refToId: this.outline.refToId, shortened: this.outline.shortened, newId };
  }

  /** A step was shown, or an edit was refused (so asking again would repeat work). */
  get anythingBuilt(): boolean {
    return this.applied.length > 0 || this.dropped.length > 0;
  }

  /** Before asking again: new step ids, a fresh outline (refs renumbered), and what's still wrong remembered. */
  nextAttempt() {
    this.pending = [...this.pending, ...this.invalid];
    this.invalid = [];
    this.handled = new Set();
    this.offset = this.nextId;
    this.appliedBefore = this.applied.length;
    this.outline = buildOutline(this.doc);
    this.ctx = { ...this.ctx, refToId: this.outline.refToId, shortened: this.outline.shortened };
  }

  /** After the last attempt: anything still not corrected is reported as not done. */
  settle() {
    // The second attempt's leftovers are the same edits asked for again, so they replace
    // the first attempt's; if it sent none and fixed none, the first's stand.
    const fixed = this.applied.length > this.appliedBefore;
    const unresolved = fixed || this.invalid.length > 0 ? this.invalid : this.pending;
    for (const c of unresolved)
      this.dropped.push({ description: c.description, reason: "the assistant couldn't describe it completely", detail: c.detail });
    this.pending = [];
    this.invalid = [];
  }

  repairRequest(doc: { title: string; description: string }): string {
    return [
      `These edits are already applied: ${this.applied.map((a) => `"${a.description}"`).join(", ")}.`,
      `These couldn't be used: ${this.invalid.map((c) => `"${c.description}" (${c.detail})`).join("; ")}.`,
      `Call ${TOOL_NAME} again with ONLY corrected versions of the edits that couldn't be used (the plan lists just those), and a reply that covers the whole request. The refs have changed: use the document below.`,
      "",
      currentDocumentText(doc, buildOutline(this.doc).text),
    ].join("\n");
  }

  async take(item: ToolStreamItem) {
    if (item.kind === "plan") return this.sendPlan(item.value);
    if (item.kind === "edit") return this.applyEdit(item.index, item.value);
    if (item.kind === "reply") return this.emit({ type: "reply", text: item.text });
    if (item.part === "edit") {
      this.handled.add(item.index);
      this.nextId = Math.max(this.nextId, this.offset + item.index + 1);
      this.invalid.push({ description: `Edit ${item.index + 1}`, detail: "its JSON was garbled" });
    }
  }

  private async sendPlan(value: unknown) {
    // The plan arrives before any step; once a step is shown, a late plan is ignored.
    if (this.applied.length > 0 || !this.canEdit) return;
    const lines = Array.isArray(value)
      ? value
          .filter((l): l is string => typeof l === "string" && l.trim().length > 0)
          .slice(0, DOC_CHAT_LIMITS.maxEditsPerMessage)
          .map((l) => l.trim().slice(0, DOC_CHAT_LIMITS.descriptionMax))
      : [];
    if (lines.length === 0) return;
    this.planSent = true;
    await this.emit({ type: "plan", steps: lines.map((label, i) => ({ id: `s${this.offset + i + 1}`, label })) });
  }

  async applyEdit(index: number, raw: unknown) {
    this.handled.add(index);
    const id = `s${this.offset + index + 1}`;
    this.nextId = Math.max(this.nextId, this.offset + index + 1);
    const checked = checkEdit(raw, index);
    if (!checked.ok) {
      this.invalid.push({ description: checked.description, detail: checked.detail });
      return;
    }
    const { edit } = checked;
    if (!this.canEdit) {
      this.dropped.push({ description: edit.description, reason: "editing is off for this page, so nothing was changed" });
      return;
    }
    if (this.applied.length + this.dropped.length >= DOC_CHAT_LIMITS.maxEditsPerMessage) {
      this.dropped.push({ description: edit.description, reason: "too many edits in one message" });
      return;
    }
    try {
      const r = applyEdit(this.doc, edit, this.ctx);
      this.doc = r.doc;
      this.applied.push(r.applied);
      if (!this.planSent) {
        // The model skipped its plan: show this step as the first line; later ones append.
        this.planSent = true;
        await this.emit({ type: "plan", steps: [{ id, label: edit.description }] });
      }
      this.onFirstStep();
      await this.emit({ type: "step", stepId: id, description: edit.description, ops: r.applied.ops });
    } catch (e) {
      if (!(e instanceof EditError)) throw e;
      this.dropped.push({ description: edit.description, reason: e.message });
    }
  }
}
