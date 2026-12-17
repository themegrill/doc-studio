import { z } from "zod";

/**
 * The doc chat assistant's contract: what the browser sends, what the model
 * must answer through its tool, and the events the browser reads back.
 *
 * POST /api/ai/doc-chat
 *   body: DocChatRequest (the prompt, this chat's earlier messages and the
 *   page as the editor holds it right now).
 *   response: Server-Sent Events, one DocChatEvent per `data:` line:
 *   plan → step… → done, or error. Every answer ends with exactly one
 *   `done` or `error`. Closing the stream is Stop.
 *
 * The model answers through one forced tool call (`edit_document`) whose
 * schema is generated from DocChatToolOutputSchema below, so the shape the
 * model writes and the validator that checks it can't drift apart. Nothing is
 * parsed out of prose.
 */

export const DOC_CHAT_LIMITS = {
  promptMax: 4000,
  /** Earlier messages sent with each request (kept in the browser tab only). */
  historyMax: 20,
  historyMessageMax: 6000,
  replyMax: 4000,
  descriptionMax: 160,
  maxEditsPerMessage: 30,
  maxBlocksPerEdit: 200,
  suggestionsMax: 2,
  /** Output tokens for one answer. A full page of edits needs far more than 4,096. */
  maxOutputTokens: 16_000,
  /** Characters of page content shown to the model before blocks are shortened. */
  documentCharBudget: 120_000,
  /** Whole request, all attempts (route maxDuration is 300 s). */
  timeoutMs: 270_000,
  /** Longest wait for the next piece of the answer, including the first. */
  idleTimeoutMs: 45_000,
} as const;

// ── Blocks the model can write ───────────────────────────────────────────────

/** Block types with text the model writes in inline markup (see inline.ts). */
export const TEXT_BLOCK_TYPES = [
  "paragraph",
  "heading",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "quote",
  "codeBlock",
] as const;

/** Block types the model can create but that hold no inline text. */
export const SPECIAL_BLOCK_TYPES = ["table", "linkCard", "divider"] as const;

export const WRITABLE_BLOCK_TYPES = [...TEXT_BLOCK_TYPES, ...SPECIAL_BLOCK_TYPES] as const;
export type WritableBlockType = (typeof WRITABLE_BLOCK_TYPES)[number];

/** The editor's callout styles (QuoteBlock's `quoteType`). */
export const CALLOUT_TYPES = ["default", "information", "warning", "tips", "note", "important"] as const;

const BlockTypeSchema = z
  .enum(WRITABLE_BLOCK_TYPES)
  .describe(
    "Block type. List items are one block each (bulletListItem / numberedListItem / checkListItem), never a 'list'. quote is a callout box.",
  );

/** Properties a block can have; which ones apply depends on its type (checked in apply.ts). */
const blockProperties = () => ({
  text: z
    .string()
    .max(20_000)
    .optional()
    .describe(
      "The block's text in inline markup: **bold**, *italic*, `code`, ~~strike~~, [link text](https://url), {{pro}} for a Pro badge. For codeBlock: the code itself, as plain text.",
    ),
  level: z.number().int().min(1).max(3).optional().describe("heading only: 1, 2 or 3."),
  checked: z.boolean().optional().describe("checkListItem only."),
  language: z.string().max(40).optional().describe("codeBlock only, e.g. bash, php, javascript."),
  calloutType: z
    .enum(CALLOUT_TYPES)
    .optional()
    .describe("quote only: the callout style."),
  rows: z
    .array(z.array(z.string().max(2000)).max(12))
    .max(100)
    .optional()
    .describe("table only: rows of cells, each cell in inline markup. The first row is the header when headerRow is true."),
  headerRow: z.boolean().optional().describe("table only."),
  url: z.string().max(2000).optional().describe("linkCard only: the page it links to."),
  label: z.string().max(200).optional().describe("linkCard only: the text shown on the card."),
});

const blockFields = () => ({ type: BlockTypeSchema, ...blockProperties() });

/** A nested block (list items under a list item). One level deep, so the schema has no cycles. */
export const BlockInputLeafSchema = z.object(blockFields()).strict();

export const BlockInputSchema = z
  .object({
    ...blockFields(),
    children: z
      .array(BlockInputLeafSchema)
      .max(100)
      .optional()
      .describe("Nested list items under this list item (one level)."),
  })
  .strict();

export type BlockInput = z.infer<typeof BlockInputSchema>;
export type BlockInputLeaf = z.infer<typeof BlockInputLeafSchema>;

// ── Edits ────────────────────────────────────────────────────────────────────

const description = () =>
  z
    .string()
    .min(1)
    .max(DOC_CHAT_LIMITS.descriptionMax)
    .describe("One short line for the changes list, e.g. 'Rewrote the Installation section'. Same text as its plan line.");

const ref = () =>
  z
    .string()
    .regex(/^b\d+$/)
    .describe("A block ref from the CURRENT DOCUMENT outline, e.g. b12.");

const blocks = () => z.array(BlockInputSchema).min(1).max(DOC_CHAT_LIMITS.maxBlocksPerEdit);

export const InsertEditSchema = z
  .object({
    op: z.literal("insert"),
    description: description(),
    position: z
      .enum(["start", "end", "before", "after"])
      .describe("Where the new blocks go: start or end of the page, or before/after the block `ref`."),
    ref: ref().optional().describe("Required with before/after."),
    blocks: blocks(),
  })
  .strict();

export const UpdateEditSchema = z
  .object({
    op: z.literal("update"),
    description: description(),
    ref: ref(),
    type: BlockTypeSchema.optional().describe("Only to turn a text block into another text block type."),
    ...blockProperties(),
  })
  .strict();

export const ReplaceEditSchema = z
  .object({
    op: z.literal("replace"),
    description: description(),
    from: ref().describe("First block of the range to replace."),
    to: ref().optional().describe("Last block of the range (same level as `from`). Leave out for one block."),
    blocks: blocks(),
  })
  .strict();

export const DeleteEditSchema = z
  .object({
    op: z.literal("delete"),
    description: description(),
    from: ref(),
    to: ref().optional().describe("Last block of the range (same level as `from`). Leave out for one block."),
  })
  .strict();

export const ReplaceTextEditSchema = z
  .object({
    op: z.literal("replace_text"),
    description: description(),
    find: z.string().min(1).max(500).describe("Exact text to find (case-sensitive, not a pattern)."),
    replace: z.string().max(500),
    refs: z.array(ref()).max(500).optional().describe("Only in these blocks. Leave out for the whole page."),
  })
  .strict();

export const EditSchema = z.discriminatedUnion("op", [
  InsertEditSchema,
  UpdateEditSchema,
  ReplaceEditSchema,
  DeleteEditSchema,
  ReplaceTextEditSchema,
]);
export type Edit = z.infer<typeof EditSchema>;
export const EDIT_OPS = ["insert", "update", "replace", "delete", "replace_text"] as const;

/**
 * What the model must return (the tool call's arguments). Key order matters:
 * the answer streams, so `plan` comes first (the progress list appears at
 * once), then each edit (applied as soon as its JSON closes), then the reply.
 */
export const DocChatToolOutputSchema = z.object({
  plan: z
    .array(z.string().min(1).max(DOC_CHAT_LIMITS.descriptionMax))
    .max(DOC_CHAT_LIMITS.maxEditsPerMessage)
    .default([])
    .describe(
      "Write this first: one short line per edit you are about to make, in order, the same text as each edit's description. Empty when making no edits.",
    ),
  edits: z
    .array(EditSchema)
    .max(DOC_CHAT_LIMITS.maxEditsPerMessage)
    .default([])
    .describe("The edits, in order. Each applies to the page as left by the ones before it."),
  reply: z
    .string()
    .min(1)
    .max(DOC_CHAT_LIMITS.replyMax)
    .describe("Your chat reply. When you made edits, one or two sentences; don't list the edits again."),
  suggestions: z
    .array(z.string().min(1).max(100))
    .max(DOC_CHAT_LIMITS.suggestionsMax)
    .default([])
    .describe("Up to 2 short follow-up requests the writer might send next."),
});
export type DocChatToolOutput = z.infer<typeof DocChatToolOutputSchema>;

export const TOOL_NAME = "edit_document";

/**
 * The tool's JSON schema, written out in full. Memberzo's form assistant
 * stopped following its schema (and invented operations) when shared shapes
 * were moved under $defs, so nothing here may produce a $ref.
 */
export function docChatToolJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(DocChatToolOutputSchema, {
    io: "input",
    reused: "inline",
  }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

// ── Request ──────────────────────────────────────────────────────────────────

export const DocChatHistoryMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(DOC_CHAT_LIMITS.historyMessageMax),
});
export type DocChatHistoryMessage = z.infer<typeof DocChatHistoryMessageSchema>;

export const DocChatRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(DOC_CHAT_LIMITS.promptMax),
  /** This chat's earlier messages, oldest first. */
  history: z.array(DocChatHistoryMessageSchema).max(DOC_CHAT_LIMITS.historyMax).default([]),
  /** The page as the editor holds it at send time, including manual edits. */
  document: z.object({
    title: z.string().max(500).default(""),
    description: z.string().max(2000).default(""),
    /** BlockNote's editor.document; checked block by block in outline.ts. */
    blocks: z.array(z.unknown()).max(5000),
  }),
  projectSlug: z.string().max(200).nullish(),
  /** False when the editor can't be changed: the model may only answer, not edit. */
  canEdit: z.boolean().default(true),
});
export type DocChatRequest = z.infer<typeof DocChatRequestSchema>;

// ── Events ───────────────────────────────────────────────────────────────────

/** A block ready for BlockNote (props and inline content already converted). */
export interface EditorBlockJson {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: EditorBlockJson[];
}

/**
 * What the browser does to the editor for one step, in order. Block ids are
 * the editor's real ids; new blocks carry the id the server gave them, so a
 * later step in the same answer can point at them.
 */
export type EditorOp =
  | { kind: "insert"; referenceId: string | null; placement: "before" | "after"; blocks: EditorBlockJson[] }
  | { kind: "update"; id: string; block: Omit<EditorBlockJson, "id" | "children"> }
  | { kind: "replace"; ids: string[]; blocks: EditorBlockJson[] }
  | { kind: "remove"; ids: string[] };

export interface DocChatNote {
  /** What the note is about (an edit's description, or "Your request"). */
  about: string;
  message: string;
}

export type DocChatErrorCode =
  | "invalid_request"
  | "unauthorized"
  | "forbidden"
  | "busy"
  | "ai_disabled"
  | "ai_unavailable"
  | "ai_timeout"
  | "ai_invalid_output";

export type DocChatEvent =
  | { type: "plan"; steps: { id: string; label: string }[] }
  | { type: "step"; stepId: string; description: string; ops: EditorOp[] }
  | { type: "reply"; text: string }
  | {
      type: "done";
      reply: string;
      /** Descriptions of the edits that were applied, in order. */
      changes: string[];
      notes: DocChatNote[];
      suggestions: string[];
      /** The answer was cut off; what was applied stays. The chat offers Continue. */
      truncated: boolean;
    }
  | {
      type: "error";
      code: DocChatErrorCode;
      message: string;
      /** Some edits were applied before the error, and they stay on the page. */
      kept: boolean;
    };

const EditorOpShape = z.looseObject({ kind: z.enum(["insert", "update", "replace", "remove"]) });

/** Checks the shape of an event read from the stream (the browser skips anything else). */
export const DocChatEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("plan"),
    steps: z.array(z.object({ id: z.string(), label: z.string() })),
  }),
  z.object({
    type: z.literal("step"),
    stepId: z.string(),
    description: z.string(),
    ops: z.array(EditorOpShape),
  }),
  z.object({ type: z.literal("reply"), text: z.string() }),
  z.object({
    type: z.literal("done"),
    reply: z.string(),
    changes: z.array(z.string()),
    notes: z.array(z.object({ about: z.string(), message: z.string() })),
    suggestions: z.array(z.string()),
    truncated: z.boolean(),
  }),
  z.object({
    type: z.literal("error"),
    code: z.string(),
    message: z.string(),
    kept: z.boolean(),
  }),
]);
