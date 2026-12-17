import {
  EDIT_OPS,
  EditSchema,
  TEXT_BLOCK_TYPES,
  type BlockInput,
  type BlockInputLeaf,
  type Edit,
  type EditorBlockJson,
  type EditorOp,
} from "./contract";
import {
  inlineFeatures,
  parseInline,
  plainInline,
  replaceInInline,
  toInlineNodes,
  toMarkup,
  toPlainText,
  type InlineNode,
} from "./inline";
import { cellContent, isTableContent, walk, type DocBlock } from "./outline";

/**
 * Every edit the model writes is checked here before the editor sees it:
 *  1. normalizeEdit: repairs mistakes with one obvious meaning (a `list`
 *     block, `content` for `text`, props nested under `props`, "B12" for b12,
 *     an old tool name for an op). Nothing else is guessed.
 *  2. checkEdit: Zod validation of the edit on its own, explained per op
 *     instead of Zod's "Invalid input".
 *  3. applyEdit: a dry run on the page as left by the edits before it. Refs
 *     must exist, ranges must be siblings, custom blocks (images, videos)
 *     can't be overwritten, text the model never saw in full can't be
 *     rewritten. The result is the editor ops the browser runs.
 * A refused edit is dropped with a reason; the others still apply.
 */

export class EditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EditError";
  }
}

export interface EditContext {
  /** Outline refs (b1…) → editor block ids, for the page as the model was shown it. */
  refToId: Map<string, string>;
  /** Blocks whose text the model saw shortened. */
  shortened: Set<string>;
  newId: () => string;
}

export interface AppliedEdit {
  description: string;
  ops: EditorOp[];
  /** Things the writer should know about an edit that did apply (a link it removed). */
  notes: string[];
}

const TEXT_TYPES = new Set<string>(TEXT_BLOCK_TYPES);
const LIST_TYPES = new Set(["bulletListItem", "numberedListItem", "checkListItem"]);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// ── 1. Normalize ─────────────────────────────────────────────────────────────

const OP_ALIASES: Record<string, Edit["op"]> = {
  insert_blocks: "insert",
  add: "insert",
  update_block: "update",
  delete_blocks: "delete",
  remove: "delete",
  replace_range: "replace",
  replace_blocks: "replace",
  find_replace: "replace_text",
};

const TYPE_ALIASES: Record<string, string> = {
  bullet: "bulletListItem",
  listItem: "bulletListItem",
  numbered: "numberedListItem",
  code: "codeBlock",
  callout: "quote",
  blockquote: "quote",
  text: "paragraph",
  hr: "divider",
};

const LIST_ALIASES = new Set(["list", "bulletList", "numberedList", "orderedList"]);

function dropNulls(v: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null));
}

function fixRef(v: unknown): unknown {
  if (typeof v === "number" && Number.isInteger(v)) return `b${v}`;
  if (typeof v === "string") {
    const m = /^\s*[bB]?(\d+)\s*$/.exec(v);
    if (m) return `b${m[1]}`;
  }
  return v;
}

function normalizeFields(raw: Record<string, unknown>): Record<string, unknown> {
  const x = dropNulls(raw);
  if (x.text === undefined && typeof x.content === "string") {
    x.text = x.content;
    delete x.content;
  } else if (x.text === undefined && Array.isArray(x.content)) {
    // BlockNote inline content written out: same meaning in markup.
    x.text = toMarkup(x.content);
    delete x.content;
  }
  if (isRecord(x.props)) {
    const p = x.props;
    for (const k of ["level", "checked", "language", "calloutType", "url", "label"])
      if (x[k] === undefined && p[k] !== undefined) x[k] = p[k];
    if (x.calloutType === undefined && typeof p.quoteType === "string") x.calloutType = p.quoteType;
    delete x.props;
  }
  if (x.calloutType === undefined && typeof x.quoteType === "string") {
    x.calloutType = x.quoteType;
    delete x.quoteType;
  }
  if (typeof x.type === "string") {
    const h = /^h([1-6])$/.exec(x.type);
    if (h) {
      x.type = "heading";
      if (x.level === undefined) x.level = Number(h[1]);
    } else if (TYPE_ALIASES[x.type]) x.type = TYPE_ALIASES[x.type];
  }
  if (typeof x.level === "string" && /^\d$/.test(x.level)) x.level = Number(x.level);
  if (typeof x.level === "number" && x.level > 3) x.level = 3;
  return x;
}

/** A block as written; a legacy `list` block becomes one list item per entry. */
function normalizeBlock(raw: unknown): unknown[] {
  if (!isRecord(raw)) return [raw];
  const x = normalizeFields(raw);
  if (typeof x.type === "string" && LIST_ALIASES.has(x.type)) {
    const ordered = x.type === "numberedList" || x.type === "orderedList" || x.ordered === true;
    const itemType = ordered ? "numberedListItem" : "bulletListItem";
    const items = Array.isArray(x.items) ? x.items : Array.isArray(x.children) ? x.children : null;
    if (items && items.length > 0)
      return items.map((it) =>
        typeof it === "string" ? { type: itemType, text: it } : { ...normalizeFields(isRecord(it) ? it : {}), type: itemType },
      );
    x.type = itemType;
  }
  delete x.ordered;
  delete x.items;
  delete x.id;
  if (Array.isArray(x.children)) {
    x.children = x.children.flatMap(normalizeBlock);
    if ((x.children as unknown[]).length === 0) delete x.children;
  }
  return [x];
}

export function normalizeEdit(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const e = dropNulls(raw);
  if (typeof e.op === "string" && OP_ALIASES[e.op]) e.op = OP_ALIASES[e.op];
  for (const k of ["ref", "from", "to"]) if (k in e) e[k] = fixRef(e[k]);
  if (Array.isArray(e.refs)) e.refs = e.refs.map(fixRef);
  if (e.op === "insert" && e.position === undefined) e.position = e.ref ? "after" : "end";
  if (Array.isArray(e.blocks)) e.blocks = e.blocks.flatMap(normalizeBlock);
  if (e.op === "update") return { ...normalizeFields(e), op: "update" };
  return e;
}

// ── 2. Check ─────────────────────────────────────────────────────────────────

export const issuesOf = (issues: { path: PropertyKey[]; message: string }[]) =>
  issues
    .slice(0, 6)
    .map((i) => `${i.path.map(String).join(".") || "(edit)"}: ${i.message}`)
    .join("; ");

export type CheckedEdit =
  | { ok: true; edit: Edit }
  | { ok: false; description: string; detail: string };

/** Normalizes and validates one edit as the model wrote it. */
export function checkEdit(raw: unknown, index: number): CheckedEdit {
  const value = normalizeEdit(raw);
  const parsed = EditSchema.safeParse(value);
  if (parsed.success) return { ok: true, edit: parsed.data };
  const description =
    isRecord(value) && typeof value.description === "string" && value.description.trim()
      ? value.description.slice(0, 160)
      : `Edit ${index + 1}`;
  const op = isRecord(value) ? value.op : undefined;
  const known = (EDIT_OPS as readonly unknown[]).includes(op);
  const detail = known
    ? issuesOf(parsed.error.issues)
    : typeof op === "string"
      ? `unknown op "${op}"; use one of: ${EDIT_OPS.join(", ")}`
      : `missing \`op\`; use one of: ${EDIT_OPS.join(", ")}`;
  return { ok: false, description, detail };
}

// ── 3. Apply ─────────────────────────────────────────────────────────────────

interface Located {
  list: DocBlock[];
  index: number;
  block: DocBlock;
}

function locate(blocks: DocBlock[], id: string): Located | null {
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].id === id) return { list: blocks, index: i, block: blocks[i] };
    const inner = locate(blocks[i].children, id);
    if (inner) return inner;
  }
  return null;
}

function hasInlineContent(b: DocBlock): boolean {
  return Array.isArray(b.content) || typeof b.content === "string";
}

function isEmptyParagraph(b: DocBlock): boolean {
  return b.type === "paragraph" && b.children.length === 0 && !toPlainText(b.content).trim();
}

function toDocBlock(b: EditorBlockJson): DocBlock {
  return {
    id: b.id as string,
    type: b.type,
    props: { ...(b.props ?? {}) },
    ...(b.content !== undefined ? { content: b.content } : {}),
    children: (b.children ?? []).map(toDocBlock),
  };
}

function tableContent(rows: string[][], headerRow: boolean | undefined) {
  const width = Math.max(1, ...rows.map((r) => r.length));
  return {
    type: "tableContent",
    ...(headerRow ? { headerRows: 1 } : {}),
    rows: rows.map((r) => ({
      cells: Array.from({ length: width }, (_, i) => parseInline(r[i] ?? "")),
    })),
  };
}

function linkCardProps(url: string | undefined, label: string | undefined) {
  const u = url?.trim() ?? "";
  if (!u) throw new EditError("a link card needs a url");
  if (u.startsWith("/docs/") && u.length > 6)
    return { url: "", label: label ?? "", linkType: "internal", docSlug: u.slice(6), cachedTitle: "" };
  if (/^https?:\/\/\S+$/i.test(u)) return { url: u, label: label ?? "", linkType: "external", docSlug: "", cachedTitle: "" };
  throw new EditError(`a link card's url must start with https:// or /docs/ (got "${u.slice(0, 60)}")`);
}

/** A block the model wrote → a block for the editor, with a new id. Null for an empty paragraph. */
function toEditorBlock(b: BlockInput | BlockInputLeaf, ctx: EditContext): EditorBlockJson | null {
  const props: Record<string, unknown> = {};
  let content: unknown;
  switch (b.type) {
    case "heading":
      props.level = b.level ?? 2;
      content = parseInline(b.text ?? "");
      break;
    case "checkListItem":
      props.checked = b.checked === true;
      content = parseInline(b.text ?? "");
      break;
    case "quote":
      props.quoteType = b.calloutType ?? "default";
      content = parseInline(b.text ?? "");
      break;
    case "codeBlock":
      props.language = b.language?.trim() || "text";
      content = plainInline(b.text ?? "");
      break;
    case "table":
      if (!b.rows?.length) throw new EditError("a table needs at least one row");
      content = tableContent(b.rows, b.headerRow);
      break;
    case "linkCard":
      Object.assign(props, linkCardProps(b.url, b.label ?? b.text));
      break;
    case "divider":
      break;
    default:
      content = parseInline(b.text ?? "");
  }
  if (b.type === "paragraph" && (content as InlineNode[]).length === 0) return null;
  const children = "children" in b && b.children?.length ? b.children : [];
  if (children.length && !LIST_TYPES.has(b.type))
    throw new EditError(`only list items can have nested items, not a ${b.type}`);
  const kids = children.map((c) => toEditorBlock(c, ctx)).filter((c): c is EditorBlockJson => !!c);
  return {
    id: ctx.newId(),
    type: b.type,
    props,
    ...(content !== undefined ? { content } : {}),
    ...(kids.length ? { children: kids } : {}),
  };
}

function convertBlocks(blocks: BlockInput[], ctx: EditContext): EditorBlockJson[] {
  const out = blocks.map((b) => toEditorBlock(b, ctx)).filter((b): b is EditorBlockJson => !!b);
  if (out.length === 0) throw new EditError("there was nothing to add (only empty paragraphs)");
  return out;
}

const preview = (b: DocBlock) => {
  const t = toPlainText(b.content).trim();
  return t ? `“${t.length > 40 ? `${t.slice(0, 39)}…` : t}”` : `the ${b.type}`;
};

/**
 * Applies one checked edit to a copy of the page. Throws EditError (with a
 * reason for the writer and the model) when the edit can't apply.
 */
export function applyEdit(
  doc: DocBlock[],
  edit: Edit,
  ctx: EditContext,
): { doc: DocBlock[]; applied: AppliedEdit } {
  const next = structuredClone(doc);
  const ops: EditorOp[] = [];
  const notes: string[] = [];

  const resolve = (ref: string): Located => {
    const id = ctx.refToId.get(ref);
    if (!id) throw new EditError(`there's no block ${ref} on the page`);
    const loc = locate(next, id);
    if (!loc) throw new EditError(`block ${ref} was already removed by an earlier edit`);
    return loc;
  };

  const range = (from: string, to: string | undefined) => {
    const a = resolve(from);
    const b = to && to !== from ? resolve(to) : a;
    if (a.list !== b.list) throw new EditError(`${from} and ${to} aren't at the same level, so they don't form a range`);
    if (b.index < a.index) throw new EditError(`${to} comes before ${from}`);
    return { list: a.list, start: a.index, blocks: a.list.slice(a.index, b.index + 1) };
  };

  const unseen = (blocks: DocBlock[]) =>
    blocks.flatMap((b) => [...walk([b])]).find(({ block }) => ctx.shortened.has(block.id));

  switch (edit.op) {
    case "insert": {
      const blocks = convertBlocks(edit.blocks, ctx);
      const asDoc = blocks.map(toDocBlock);
      if (edit.position === "before" || edit.position === "after") {
        if (!edit.ref) throw new EditError(`position "${edit.position}" needs a block ref`);
        const loc = resolve(edit.ref);
        loc.list.splice(edit.position === "before" ? loc.index : loc.index + 1, 0, ...asDoc);
        ops.push({ kind: "insert", referenceId: loc.block.id, placement: edit.position, blocks });
        break;
      }
      if (next.length === 0) {
        next.push(...asDoc);
        ops.push({ kind: "insert", referenceId: null, placement: "after", blocks });
      } else if (next.length === 1 && isEmptyParagraph(next[0])) {
        // A new page holds one empty paragraph: write over it rather than around it.
        ops.push({ kind: "replace", ids: [next[0].id], blocks });
        next.splice(0, 1, ...asDoc);
      } else if (edit.position === "start") {
        ops.push({ kind: "insert", referenceId: next[0].id, placement: "before", blocks });
        next.unshift(...asDoc);
      } else {
        const last = next[next.length - 1];
        if (isEmptyParagraph(last)) {
          ops.push({ kind: "replace", ids: [last.id], blocks });
          next.splice(next.length - 1, 1, ...asDoc);
        } else {
          ops.push({ kind: "insert", referenceId: last.id, placement: "after", blocks });
          next.push(...asDoc);
        }
      }
      break;
    }

    case "replace": {
      const r = range(edit.from, edit.to);
      const hidden = unseen(r.blocks);
      if (hidden)
        throw new EditError(
          `${preview(hidden.block)} is too long to show in full, so it can't be rewritten here. Ask about that part on its own`,
        );
      const blocks = convertBlocks(edit.blocks, ctx);
      r.list.splice(r.start, r.blocks.length, ...blocks.map(toDocBlock));
      ops.push({ kind: "replace", ids: r.blocks.map((b) => b.id), blocks });
      break;
    }

    case "delete": {
      const r = range(edit.from, edit.to);
      r.list.splice(r.start, r.blocks.length);
      if (next.length === 0) {
        // The editor always holds at least one block.
        const empty: EditorBlockJson = { id: ctx.newId(), type: "paragraph", props: {}, content: [] };
        next.push(toDocBlock(empty));
        ops.push({ kind: "replace", ids: r.blocks.map((b) => b.id), blocks: [empty] });
      } else ops.push({ kind: "remove", ids: r.blocks.map((b) => b.id) });
      break;
    }

    case "update": {
      const loc = resolve(edit.ref);
      const b = loc.block;
      const target = edit.type ?? b.type;
      const block: Omit<EditorBlockJson, "id" | "children"> = { type: target };
      const props: Record<string, unknown> = {};

      if (b.type === "table" || b.type === "linkCard") {
        if (target !== b.type) throw new EditError(`${edit.ref} is a ${b.type}; use replace to turn it into something else`);
        if (b.type === "table") {
          if (!edit.rows) throw new EditError(`to change the table ${edit.ref}, give all its rows in \`rows\``);
          if (ctx.shortened.has(b.id)) throw new EditError(`the table ${edit.ref} is too long to show in full, so it can't be rewritten here`);
          block.content = tableContent(edit.rows, edit.headerRow ?? (isTableContent(b.content) && (b.content.headerRows ?? 0) > 0));
        } else {
          Object.assign(
            props,
            linkCardProps(
              edit.url ?? (b.props.linkType === "internal" ? `/docs/${String(b.props.docSlug)}` : String(b.props.url ?? "")),
              edit.label ?? (typeof b.props.label === "string" ? b.props.label : ""),
            ),
          );
        }
      } else {
        if (!TEXT_TYPES.has(b.type) || !hasInlineContent(b))
          throw new EditError(`${edit.ref} is a ${b.type}, which the assistant can't change; delete it or leave it as it is`);
        if (!TEXT_TYPES.has(target)) throw new EditError(`use replace to turn ${edit.ref} into a ${target}`);
        if (edit.text !== undefined && ctx.shortened.has(b.id))
          throw new EditError(`${preview(b)} is too long to show in full, so it can't be rewritten here`);

        if (target === "heading" && (edit.level !== undefined || b.type !== "heading")) props.level = edit.level ?? 2;
        if (target === "checkListItem" && (edit.checked !== undefined || b.type !== "checkListItem"))
          props.checked = edit.checked === true;
        if (target === "quote" && (edit.calloutType !== undefined || b.type !== "quote"))
          props.quoteType = edit.calloutType ?? "default";
        if (target === "codeBlock" && (edit.language !== undefined || b.type !== "codeBlock"))
          props.language = edit.language?.trim() || "text";

        const toCode = target === "codeBlock";
        if (edit.text !== undefined) {
          block.content = toCode ? plainInline(edit.text) : parseInline(edit.text);
          if (!toCode) {
            const before = inlineFeatures(toInlineNodes(b.content));
            const after = inlineFeatures(block.content as InlineNode[]);
            const lost = before.links.filter((h) => !after.links.includes(h));
            if (lost.length) notes.push(`Removed the link${lost.length > 1 ? "s" : ""} to ${lost.join(", ")} from ${preview(b)}.`);
            if (after.badges < before.badges) notes.push(`Removed a Pro badge from ${preview(b)}.`);
            if (before.colored && !after.colored) notes.push(`Text colours in ${preview(b)} were removed.`);
          }
        } else if (toCode !== (b.type === "codeBlock")) {
          // Into a code block: the text without formatting. Out of one: the code as plain text.
          block.content = plainInline(toPlainText(b.content));
        }
        if (target === b.type && edit.text === undefined && Object.keys(props).length === 0)
          throw new EditError("the edit didn't say what to change");
      }

      if (Object.keys(props).length) block.props = props;
      b.type = target;
      b.props = { ...b.props, ...props };
      if (block.content !== undefined) b.content = block.content;
      ops.push({ kind: "update", id: b.id, block });
      break;
    }

    case "replace_text": {
      const scope = edit.refs ? edit.refs.map((r) => resolve(r).block) : [...walk(next)].map((w) => w.block);
      let total = 0;
      let missed = 0;
      for (const b of scope) {
        if (hasInlineContent(b)) {
          const { nodes, count } = replaceInInline(toInlineNodes(b.content), edit.find, edit.replace);
          if (count) {
            total += count;
            b.content = nodes;
            ops.push({ kind: "update", id: b.id, block: { type: b.type, content: nodes } });
          } else if (toPlainText(b.content).includes(edit.find)) missed++;
        } else if (isTableContent(b.content)) {
          let count = 0;
          const rows = b.content.rows.map((r) => ({
            ...r,
            cells: (Array.isArray(r.cells) ? r.cells : []).map((c) => {
              const res = replaceInInline(toInlineNodes(cellContent(c)), edit.find, edit.replace);
              count += res.count;
              return res.count ? res.nodes : c;
            }),
          }));
          if (count) {
            total += count;
            b.content = { ...b.content, rows };
            ops.push({ kind: "update", id: b.id, block: { type: b.type, content: b.content } });
          }
        }
      }
      if (total === 0)
        throw new EditError(
          missed
            ? `“${edit.find}” runs across differently formatted text, so it wasn't replaced`
            : `“${edit.find}” isn't on the page`,
        );
      if (missed) notes.push(`Some “${edit.find}” crossed formatting changes and was left as it is.`);
      break;
    }
  }

  return { doc: next, applied: { description: edit.description, ops, notes } };
}
