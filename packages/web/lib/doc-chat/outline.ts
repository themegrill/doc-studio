import { DOC_CHAT_LIMITS } from "./contract";
import { toMarkup } from "./inline";

/**
 * The page as the model sees it: one line per block with a short ref (b1,
 * b2…), its type and its text in inline markup. The browser sends the
 * editor's live document with every message, and the outline goes in the
 * last message, so the model always works from the page as it is now,
 * including manual edits and its own earlier changes. (It used to get a
 * memoized, plain-text, 2,000-character preview with no block ids.)
 *
 * Short refs instead of BlockNote's UUIDs: fewer tokens and fewer copying
 * mistakes. The server maps them back to real ids before anything reaches
 * the editor.
 */

/** One block of BlockNote's editor.document, as JSON. */
export interface DocBlock {
  id: string;
  type: string;
  props: Record<string, unknown>;
  content?: unknown;
  children: DocBlock[];
}

/** Keeps only well-formed blocks from what the browser sent (ids and types are strings). */
export function toDocBlocks(raw: unknown): DocBlock[] {
  if (!Array.isArray(raw)) return [];
  const out: DocBlock[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const b = item as Record<string, unknown>;
    if (typeof b.id !== "string" || !b.id || typeof b.type !== "string" || !b.type) continue;
    out.push({
      id: b.id,
      type: b.type,
      props: b.props && typeof b.props === "object" ? { ...(b.props as Record<string, unknown>) } : {},
      ...(b.content !== undefined ? { content: b.content } : {}),
      children: toDocBlocks(b.children),
    });
  }
  return out;
}

export interface Outline {
  text: string;
  refToId: Map<string, string>;
  idToRef: Map<string, string>;
  /** Blocks whose text was shortened to fit the budget: they can't be rewritten from the outline. */
  shortened: Set<string>;
  blockCount: number;
}

/** Depth-first, in page order: the order refs are numbered in. */
export function* walk(blocks: DocBlock[], depth = 0): Generator<{ block: DocBlock; depth: number }> {
  for (const block of blocks) {
    yield { block, depth };
    yield* walk(block.children, depth + 1);
  }
}

export function isTableContent(content: unknown): content is { type: "tableContent"; rows: { cells: unknown[] }[]; headerRows?: number } {
  return (
    !!content &&
    typeof content === "object" &&
    (content as { type?: unknown }).type === "tableContent" &&
    Array.isArray((content as { rows?: unknown }).rows)
  );
}

/** A table cell's inline content: a plain inline array, or a `tableCell` object. */
export function cellContent(cell: unknown): unknown {
  if (cell && typeof cell === "object" && !Array.isArray(cell) && (cell as { type?: unknown }).type === "tableCell")
    return (cell as { content?: unknown }).content;
  return cell;
}

const quoted = (s: unknown) => JSON.stringify(typeof s === "string" ? s : "");

/** The label part of a line: type and the props that matter to a writer. */
function label(b: DocBlock): string {
  const p = b.props;
  switch (b.type) {
    case "heading":
      return `heading${typeof p.level === "number" ? p.level : 1}`;
    case "checkListItem":
      return `checkListItem [${p.checked === true ? "x" : " "}]`;
    case "quote":
      return `quote(${typeof p.quoteType === "string" ? p.quoteType : "default"})`;
    case "codeBlock":
      return `codeBlock(${typeof p.language === "string" && p.language ? p.language : "text"})`;
    default:
      return b.type;
  }
}

/**
 * What follows the label: `inline` text on the same line, or `lines` below it
 * (code blocks, fenced; tables, one row per line).
 */
interface Body {
  inline?: string;
  head?: string;
  lines?: string[];
  fence?: boolean;
}

function body(b: DocBlock): Body {
  const p = b.props;
  if (b.type === "codeBlock") return { lines: toPlain(b.content).split("\n"), fence: true };
  if (isTableContent(b.content)) {
    return {
      head: (b.content.headerRows ?? 0) > 0 ? " (first row is the header)" : "",
      lines: b.content.rows.map(
        (r) => `| ${(Array.isArray(r.cells) ? r.cells : []).map((c) => toMarkup(cellContent(c))).join(" | ")} |`,
      ),
    };
  }
  switch (b.type) {
    case "image":
      return { inline: `url=${quoted(p.url)} caption=${quoted(p.caption)} (read-only)` };
    case "videoEmbed":
    case "video":
    case "audio":
    case "file":
      return { inline: `url=${quoted(p.url)} (read-only)` };
    case "linkCard": {
      const url = p.linkType === "internal" && p.docSlug ? `/docs/${String(p.docSlug)}` : p.url;
      return { inline: `label=${quoted(p.label)} url=${quoted(url)}` };
    }
  }
  if (Array.isArray(b.content) || typeof b.content === "string")
    return { inline: toMarkup(b.content).replace(/\n/g, "\\n") };
  return {};
}

function toPlain(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) =>
      c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : "",
    )
    .join("");
}

const more = (n: number) => `… [${n} more characters not shown]`;

/** Builds the outline, shortening the longest blocks first until it fits the budget. */
export function buildOutline(blocks: DocBlock[], budget: number = DOC_CHAT_LIMITS.documentCharBudget): Outline {
  const refToId = new Map<string, string>();
  const idToRef = new Map<string, string>();
  const items = [...walk(blocks)].map(({ block, depth }, i) => {
    const ref = `b${i + 1}`;
    refToId.set(ref, block.id);
    idToRef.set(block.id, ref);
    return { ref, block, depth, label: label(block), ...body(block) };
  });

  const render = (cap: number) => {
    const shortened = new Set<string>();
    const lines: string[] = [];
    for (const it of items) {
      const indent = "  ".repeat(it.depth);
      const head = `${indent}${it.ref} ${it.label}`;
      if (it.lines) {
        lines.push(`${head}:${it.head ?? ""}`);
        if (it.fence) lines.push(`${indent}    \`\`\``);
        let used = 0;
        for (const [i, l] of it.lines.entries()) {
          if (used + l.length > cap) {
            const left = it.lines.slice(i).join("\n").length;
            lines.push(`${indent}    ${more(left)}`);
            shortened.add(it.block.id);
            break;
          }
          used += l.length + 1;
          lines.push(`${indent}    ${l}`);
        }
        if (it.fence) lines.push(`${indent}    \`\`\``);
      } else if (it.inline) {
        let text = it.inline;
        if (text.length > cap) {
          text = `${text.slice(0, cap)}${more(text.length - cap)}`;
          shortened.add(it.block.id);
        }
        lines.push(`${head}: ${text}`);
      } else lines.push(head);
    }
    return { text: lines.join("\n"), shortened };
  };

  let out = render(Number.POSITIVE_INFINITY);
  for (const cap of [2000, 600, 200, 80]) {
    if (out.text.length <= budget) break;
    out = render(cap);
  }
  return {
    text: items.length ? out.text : "(The page is empty.)",
    refToId,
    idToRef,
    shortened: out.shortened,
    blockCount: items.length,
  };
}
