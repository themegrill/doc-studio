/**
 * Inline markup: the one text format the doc chat model reads and writes.
 *
 * The page outline shows each block's text in this markup, and the model
 * writes new text in it, so a link or a Pro badge it was shown comes back
 * when it rewrites the block. The prompt used to say "plain text only", which
 * stripped links and formatting from every block the assistant touched.
 *
 *   **bold**  *italic*  `code`  ~~strike~~  <u>underline</u>
 *   [link text](https://example.com)   {{pro}} (the editor's Pro badge)
 *   \* \` \[ \~ \{ \< \\  a literal character
 *
 * Parsing never throws: an unclosed delimiter is kept as literal text.
 * Pure functions (no DOM), so the server can check edits before the editor
 * sees them.
 */

export type TextStyles = {
  bold?: true;
  italic?: true;
  underline?: true;
  strike?: true;
  code?: true;
  textColor?: string;
  backgroundColor?: string;
};

export interface StyledText {
  type: "text";
  text: string;
  styles: TextStyles;
}
export interface LinkNode {
  type: "link";
  href: string;
  content: StyledText[];
}
export interface ProBadgeNode {
  type: "proBadge";
  props: Record<string, never>;
}
export type InlineNode = StyledText | LinkNode | ProBadgeNode;

const PRO = "{{pro}}";
const ESCAPABLE = new Set(["\\", "*", "`", "[", "]", "~", "{", "<"]);

/** Markup → BlockNote inline content. */
export function parseInline(markup: string): InlineNode[] {
  return merge(parseRange(markup, {}, false));
}

/** Code block text: kept exactly as written. */
export function plainInline(text: string): StyledText[] {
  return text ? [{ type: "text", text, styles: {} }] : [];
}

function parseRange(s: string, styles: TextStyles, inLink: boolean): InlineNode[] {
  const out: InlineNode[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ type: "text", text: buf, styles: { ...styles } });
    buf = "";
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length && ESCAPABLE.has(s[i + 1])) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    if (!inLink && s.startsWith(PRO, i)) {
      flush();
      out.push({ type: "proBadge", props: {} });
      i += PRO.length;
      continue;
    }
    if (c === "`") {
      const end = s.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        out.push({ type: "text", text: s.slice(i + 1, end), styles: { ...styles, code: true } });
        i = end + 1;
        continue;
      }
    }
    if (s.startsWith("**", i)) {
      const end = closingBold(s, i + 2);
      if (end > i + 2) {
        flush();
        out.push(...parseRange(s.slice(i + 2, end), { ...styles, bold: true }, inLink));
        i = end + 2;
        continue;
      }
    }
    if (s.startsWith("~~", i)) {
      const end = closing(s, "~~", i + 2);
      if (end > i + 2) {
        flush();
        out.push(...parseRange(s.slice(i + 2, end), { ...styles, strike: true }, inLink));
        i = end + 2;
        continue;
      }
    }
    if (s.startsWith("<u>", i)) {
      const end = closing(s, "</u>", i + 3);
      if (end > i + 3) {
        flush();
        out.push(...parseRange(s.slice(i + 3, end), { ...styles, underline: true }, inLink));
        i = end + 4;
        continue;
      }
    }
    if (c === "*") {
      const end = closingItalic(s, i + 1);
      if (end > i + 1) {
        flush();
        out.push(...parseRange(s.slice(i + 1, end), { ...styles, italic: true }, inLink));
        i = end + 1;
        continue;
      }
    }
    if (c === "[" && !inLink) {
      const link = readLink(s, i);
      if (link) {
        flush();
        const content = parseRange(link.text, styles, true).filter(
          (n): n is StyledText => n.type === "text",
        );
        out.push({ type: "link", href: link.href, content: mergeText(content) });
        i = link.end;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

/** Index of the next unescaped `delim` at or after `from` (outside code spans), or -1. */
function closing(s: string, delim: string, from: number): number {
  for (let j = from; j < s.length; j++) {
    if (s[j] === "\\" && ESCAPABLE.has(s[j + 1] ?? "")) {
      j++;
      continue;
    }
    if (s.startsWith(delim, j)) return j;
    if (s[j] === "`") {
      const end = s.indexOf("`", j + 1);
      if (end > j) j = end;
    }
  }
  return -1;
}

/** Length of the run of `*` starting at j. */
function starRun(s: string, j: number): number {
  let n = 0;
  while (s[j + n] === "*") n++;
  return n;
}

/**
 * Where a bold that opened before `from` closes. A run of three stars closes
 * the bold and an italic opened inside it ("**a *b***") or closes the bold and
 * opens an italic ("**a***b*"); an odd number of single stars since `from`
 * tells which.
 */
function closingBold(s: string, from: number): number {
  let singles = 0;
  for (let j = from; j < s.length; j++) {
    if (s[j] === "\\" && ESCAPABLE.has(s[j + 1] ?? "")) {
      j++;
      continue;
    }
    if (s[j] === "`") {
      const end = s.indexOf("`", j + 1);
      if (end > j) j = end;
      continue;
    }
    if (s[j] !== "*") continue;
    const run = starRun(s, j);
    if (run === 1) singles++;
    else if (run === 2) return j;
    else return singles % 2 === 1 ? j + 1 : j;
    j += run - 1;
  }
  return -1;
}

/** Where an italic that opened before `from` closes (mirror of closingBold). */
function closingItalic(s: string, from: number): number {
  let doubles = 0;
  for (let j = from; j < s.length; j++) {
    if (s[j] === "\\" && ESCAPABLE.has(s[j + 1] ?? "")) {
      j++;
      continue;
    }
    if (s[j] === "`") {
      const end = s.indexOf("`", j + 1);
      if (end > j) j = end;
      continue;
    }
    if (s[j] !== "*") continue;
    const run = starRun(s, j);
    if (run === 1) return j;
    if (run === 2) doubles++;
    else return doubles % 2 === 1 ? j + 2 : j;
    j += run - 1;
  }
  return -1;
}

function readLink(s: string, start: number): { text: string; href: string; end: number } | null {
  const close = closing(s, "]", start + 1);
  if (close < 0 || s[close + 1] !== "(") return null;
  const urlEnd = s.indexOf(")", close + 2);
  if (urlEnd < 0) return null;
  const href = s.slice(close + 2, urlEnd).trim();
  if (!isSafeHref(href)) return null;
  return { text: s.slice(start + 1, close), href, end: urlEnd + 1 };
}

/** Links the editor may hold: web, mail, site-relative and in-page anchors. */
export function isSafeHref(href: string): boolean {
  if (!href || /\s/.test(href)) return false;
  if (href.startsWith("/") || href.startsWith("#")) return true;
  return /^(https?:\/\/|mailto:)/i.test(href);
}

function sameStyles(a: TextStyles, b: TextStyles): boolean {
  const ka = Object.keys(a).filter((k) => a[k as keyof TextStyles] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k as keyof TextStyles] !== undefined);
  return ka.length === kb.length && ka.every((k) => a[k as keyof TextStyles] === b[k as keyof TextStyles]);
}

function mergeText(nodes: StyledText[]): StyledText[] {
  const out: StyledText[] = [];
  for (const n of nodes) {
    if (!n.text) continue;
    const last = out[out.length - 1];
    if (last && sameStyles(last.styles, n.styles)) last.text += n.text;
    else out.push({ ...n, styles: { ...n.styles } });
  }
  return out;
}

function merge(nodes: InlineNode[]): InlineNode[] {
  const out: InlineNode[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (n.type === "text") {
      if (!n.text) continue;
      if (last?.type === "text" && sameStyles(last.styles, n.styles)) {
        last.text += n.text;
        continue;
      }
      out.push({ ...n, styles: { ...n.styles } });
    } else out.push(n);
  }
  return out;
}

// ── Editor content → markup ──────────────────────────────────────────────────

/**
 * Reads whatever BlockNote holds in a block's `content` (inline array, or a
 * legacy plain string) into InlineNodes, dropping anything unknown.
 */
export function toInlineNodes(content: unknown): InlineNode[] {
  if (typeof content === "string") return plainInline(content);
  if (!Array.isArray(content)) return [];
  const out: InlineNode[] = [];
  for (const item of content) {
    if (typeof item === "string") {
      if (item) out.push({ type: "text", text: item, styles: {} });
    } else if (item && typeof item === "object") {
      const o = item as Record<string, unknown>;
      if (o.type === "text" && typeof o.text === "string") {
        out.push({ type: "text", text: o.text, styles: readStyles(o.styles) });
      } else if (o.type === "link" && typeof o.href === "string") {
        const inner = toInlineNodes(o.content).filter((n): n is StyledText => n.type === "text");
        out.push({ type: "link", href: o.href, content: inner });
      } else if (o.type === "proBadge") {
        out.push({ type: "proBadge", props: {} });
      }
    }
  }
  return out;
}

function readStyles(v: unknown): TextStyles {
  if (!v || typeof v !== "object") return {};
  const s = v as Record<string, unknown>;
  const out: TextStyles = {};
  for (const k of ["bold", "italic", "underline", "strike", "code"] as const) if (s[k] === true) out[k] = true;
  if (typeof s.textColor === "string" && s.textColor !== "default") out.textColor = s.textColor;
  if (typeof s.backgroundColor === "string" && s.backgroundColor !== "default")
    out.backgroundColor = s.backgroundColor;
  return out;
}

/**
 * Escapes what would read as markup. A run's first or last character may sit
 * next to a delimiter, so a backslash or tilde there is escaped too.
 */
function escapeText(t: string): string {
  let out = "";
  const last = t.length - 1;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    const next = t[i + 1] ?? "";
    const prev = t[i - 1] ?? "";
    if (c === "\\" && (ESCAPABLE.has(next) || i === last)) out += "\\\\";
    else if (c === "*" || c === "`") out += `\\${c}`;
    else if (c === "~" && (next === "~" || prev === "~" || i === 0 || i === last)) out += "\\~";
    else if (c === "{" && t.startsWith(PRO, i)) out += "\\{";
    else if (c === "<" && /^<\/?u>/i.test(t.slice(i))) out += "\\<";
    else if (c === "[" && t.slice(i).includes("](")) out += "\\[";
    else out += c;
  }
  return out;
}

/** Outermost first; code is always innermost and wraps the text itself. */
const WRAPPERS = ["underline", "bold", "italic", "strike"] as const;
type Wrapper = (typeof WRAPPERS)[number];
const OPEN: Record<Wrapper, string> = { underline: "<u>", bold: "**", italic: "*", strike: "~~" };
const CLOSE: Record<Wrapper, string> = { underline: "</u>", bold: "**", italic: "*", strike: "~~" };

/**
 * Consecutive runs share their delimiters ("**a *b***", not "**a *****b***"):
 * a style stays open while the next run keeps it.
 */
function runsToMarkup(runs: StyledText[]): string {
  let out = "";
  const open: Wrapper[] = [];
  for (const r of mergeText(runs)) {
    const want = WRAPPERS.filter((w) => r.styles[w]);
    let keep = 0;
    while (keep < open.length && want.includes(open[keep])) keep++;
    while (open.length > keep) out += CLOSE[open.pop() as Wrapper];
    for (const w of want)
      if (!open.includes(w)) {
        out += OPEN[w];
        open.push(w);
      }
    out += r.styles.code && !r.text.includes("`") ? `\`${r.text}\`` : escapeText(r.text);
  }
  while (open.length) out += CLOSE[open.pop() as Wrapper];
  return out;
}

/** BlockNote inline content → markup (what the model is shown). */
export function toMarkup(content: unknown): string {
  let out = "";
  let runs: StyledText[] = [];
  const flush = () => {
    out += runsToMarkup(runs);
    runs = [];
  };
  for (const n of toInlineNodes(content)) {
    if (n.type === "text") {
      runs.push(n);
      continue;
    }
    flush();
    out += n.type === "proBadge" ? PRO : `[${runsToMarkup(n.content)}](${n.href})`;
  }
  flush();
  return out;
}

/** The text a reader sees (badges as "Pro"). */
export function toPlainText(content: unknown): string {
  return toInlineNodes(content)
    .map((n) => (n.type === "text" ? n.text : n.type === "proBadge" ? "Pro" : n.content.map((c) => c.text).join("")))
    .join("");
}

/** Links and Pro badges in some content, for "did this edit drop them?" checks. */
export function inlineFeatures(nodes: InlineNode[]): { links: string[]; badges: number; colored: boolean } {
  const links: string[] = [];
  let badges = 0;
  let colored = false;
  for (const n of nodes) {
    if (n.type === "link") links.push(n.href);
    else if (n.type === "proBadge") badges++;
    else if (n.styles.textColor || n.styles.backgroundColor) colored = true;
    if (n.type === "link" && n.content.some((c) => c.styles.textColor || c.styles.backgroundColor)) colored = true;
  }
  return { links, badges, colored };
}

/**
 * Replaces `find` inside each text run, keeping its formatting. Text that
 * crosses two differently formatted runs isn't matched (counted in
 * `missed` when the plain text contains it).
 */
export function replaceInInline(
  nodes: InlineNode[],
  find: string,
  replace: string,
): { nodes: InlineNode[]; count: number } {
  let count = 0;
  const swap = (t: StyledText): StyledText => {
    const parts = t.text.split(find);
    if (parts.length === 1) return t;
    count += parts.length - 1;
    return { ...t, text: parts.join(replace) };
  };
  const out = nodes.map((n) => {
    if (n.type === "text") return swap(n);
    if (n.type === "link") return { ...n, content: n.content.map(swap) };
    return n;
  });
  return { nodes: merge(out), count };
}
