/**
 * Reads the model's tool-call arguments while they stream and hands out what
 * can be used before the answer is complete:
 *  - `plan`: the whole `plan` array, as soon as it closes;
 *  - `edit`: each element of `edits`, as soon as its object closes;
 *  - `reply`: the reply so far, while it is being written.
 *
 * It tracks only enough JSON to find those boundaries (strings and escapes,
 * nesting depth, top-level keys) and JSON.parses each finished slice, so a
 * malformed element is reported on its own and never breaks the rest. The
 * full text is kept for the final parse of the whole answer.
 *
 * This replaces the old chat's regex over `[TOOL_CALL]…[/TOOL_CALL]` text:
 * an edit is used once its JSON closes, so a long page is inserted section by
 * section, and raw JSON never shows in the chat. (Ported from Memberzo's form
 * assistant, which was itself written to avoid doc-studio's old chat.)
 */
export type ToolStreamItem =
  | { kind: "plan"; value: unknown }
  | { kind: "edit"; index: number; value: unknown }
  | { kind: "reply"; text: string }
  | { kind: "invalid"; part: "plan" | "edit"; index: number; text: string };

const WATCHED = new Set(["plan", "edits"]);

export class ToolOutputStream {
  private text = "";
  private pos = 0;
  private depth = 0;
  private inString = false;
  private escaped = false;
  private stringStart = -1;
  private lastString = "";
  private key: string | null = null;
  /** At depth 1, after a ':' and before the value starts. */
  private expectValue = false;
  /** The top-level key whose array we are inside (depth ≥ 2), if watched. */
  private arrayKey: string | null = null;
  private arrayStart = -1;
  private elementStart = -1;
  private elementIndex = 0;
  /** Start of the `reply` string's opening quote, while it is being written. */
  private replyStart = -1;
  private replySent = "";

  /** Everything received so far. */
  get raw(): string {
    return this.text;
  }

  /** Feed the next piece of the arguments; returns what became complete. */
  push(chunk: string): ToolStreamItem[] {
    this.text += chunk;
    const out: ToolStreamItem[] = [];
    const t = this.text;
    for (; this.pos < t.length; this.pos++) {
      const c = t[this.pos];
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (c === "\\") this.escaped = true;
        else if (c === '"') {
          this.inString = false;
          if (this.depth === 1) this.lastString = t.slice(this.stringStart + 1, this.pos);
          if (this.replyStart >= 0) {
            this.sendReply(out, t.slice(this.replyStart + 1, this.pos));
            this.replyStart = -1;
          }
        }
        continue;
      }
      if (this.depth === 1 && this.expectValue && !/\s/.test(c)) {
        this.expectValue = false;
        if (c === '"' && this.key === "reply") this.replyStart = this.pos;
      }
      switch (c) {
        case '"':
          this.inString = true;
          this.stringStart = this.pos;
          break;
        case ":":
          if (this.depth === 1) {
            this.key = this.lastString;
            this.expectValue = true;
          }
          break;
        case "{":
        case "[":
          this.depth++;
          if (this.depth === 2 && c === "[" && this.key && WATCHED.has(this.key)) {
            this.arrayKey = this.key;
            this.arrayStart = this.pos;
            this.elementIndex = 0;
          } else if (this.depth === 3 && this.arrayKey === "edits" && c === "{") {
            this.elementStart = this.pos;
          }
          break;
        case "}":
        case "]":
          if (this.depth === 3 && this.arrayKey === "edits" && c === "}" && this.elementStart >= 0) {
            out.push(this.parse(t.slice(this.elementStart, this.pos + 1), "edit", this.elementIndex));
            this.elementIndex++;
            this.elementStart = -1;
          }
          if (this.depth === 2 && c === "]" && this.arrayKey) {
            if (this.arrayKey === "plan") out.push(this.parse(t.slice(this.arrayStart, this.pos + 1), "plan", 0));
            this.arrayKey = null;
          }
          this.depth--;
          if (this.depth === 1) this.key = null;
          break;
      }
    }
    // The reply is still being written: hand out what's readable so far.
    if (this.inString && this.replyStart >= 0) this.sendReply(out, t.slice(this.replyStart + 1));
    return out;
  }

  private sendReply(out: ToolStreamItem[], body: string) {
    const text = decodePartial(body);
    if (text === null || text === this.replySent) return;
    this.replySent = text;
    out.push({ kind: "reply", text });
  }

  private parse(slice: string, part: "plan" | "edit", index: number): ToolStreamItem {
    try {
      const value: unknown = JSON.parse(slice);
      return part === "plan" ? { kind: "plan", value } : { kind: "edit", index, value };
    } catch {
      return { kind: "invalid", part, index, text: slice.slice(0, 2000) };
    }
  }
}

/** Decodes a JSON string body that may stop partway through an escape. */
function decodePartial(body: string): string | null {
  let s = body;
  const unicode = /\\u[0-9a-fA-F]{0,3}$/.exec(s);
  if (unicode) s = s.slice(0, unicode.index);
  const slashes = /\\+$/.exec(s);
  if (slashes && slashes[0].length % 2 === 1) s = s.slice(0, -1);
  try {
    return JSON.parse(`"${s}"`) as string;
  } catch {
    return null;
  }
}
