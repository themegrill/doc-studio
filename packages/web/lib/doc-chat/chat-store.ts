import { DOC_CHAT_LIMITS, type DocChatNote } from "./contract";

/**
 * The doc chat for one page, kept in this browser tab (sessionStorage), so
 * leaving the page, a reload or closing the panel doesn't wipe it. It never
 * leaves the browser and ends with the tab. (A server-side history, linked
 * to an audit log of AI edits, is a later step.)
 *
 * Restored messages keep their text, changes and notes but not their Undo:
 * the page may have changed since, and the copy Undo needs isn't stored.
 */

export interface ChatEntry {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Assistant: the edits it made, one line each. */
  changes?: string[];
  /** Assistant: what it couldn't do, and anything worth knowing about what it did. */
  notes?: DocChatNote[];
  suggestions?: string[];
  /** Assistant: the answer was cut off; the chat offers Continue. */
  truncated?: boolean;
  error?: boolean;
  /** A line from the chat itself (Stopped…), never sent to the model. */
  notice?: boolean;
  /**
   * The page before and after this answer's changes, for "Undo these
   * changes". Only the latest answer that changed the page has one: undoing
   * an older one would also throw away the answers after it.
   */
  undo?: { before: unknown[]; after: string };
  undone?: boolean;
}

/** Enough for context and scrolling back; older messages drop off. */
export const CHAT_KEEP = 40;

const PREFIX = "doc-chat:";

export function chatKey(projectSlug: string | null | undefined, page: string): string {
  return `${PREFIX}${projectSlug || "-"}:${page}`;
}

function sessionStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null; // storage blocked (privacy settings, sandboxed frames)
  }
}

const isString = (v: unknown): v is string => typeof v === "string";

/** One stored message, or null if it isn't one (old format, edited by hand). */
function toEntry(v: unknown): ChatEntry | null {
  if (!v || typeof v !== "object") return null;
  const m = v as Record<string, unknown>;
  if (!isString(m.id) || !isString(m.text)) return null;
  if (m.role !== "user" && m.role !== "assistant") return null;
  const out: ChatEntry = { id: m.id, role: m.role, text: m.text.slice(0, DOC_CHAT_LIMITS.historyMessageMax) };
  if (Array.isArray(m.changes)) out.changes = m.changes.filter(isString).slice(0, DOC_CHAT_LIMITS.maxEditsPerMessage);
  if (Array.isArray(m.notes))
    out.notes = m.notes
      .filter((n): n is DocChatNote => !!n && isString((n as DocChatNote).about) && isString((n as DocChatNote).message))
      .slice(0, 20);
  if (Array.isArray(m.suggestions)) out.suggestions = m.suggestions.filter(isString).slice(0, DOC_CHAT_LIMITS.suggestionsMax);
  if (m.truncated === true) out.truncated = true;
  if (m.error === true) out.error = true;
  if (m.notice === true) out.notice = true;
  if (m.undone === true) out.undone = true;
  // `undo` is left out on purpose: no Undo on restored messages.
  return out;
}

/** The chat to show when the panel opens on this page. */
export function loadChat(key: string, storage: Storage | null = sessionStore()): ChatEntry[] {
  if (!storage) return [];
  let stored: unknown;
  try {
    stored = JSON.parse(storage.getItem(key) ?? "null");
  } catch {
    return [];
  }
  const raw = stored && typeof stored === "object" ? (stored as { v?: unknown; messages?: unknown }) : null;
  if (!raw || raw.v !== 1 || !Array.isArray(raw.messages)) return [];
  const messages = raw.messages.flatMap((m) => toEntry(m) ?? []);
  // The page was left (or reloaded) while the assistant was answering.
  if (messages.at(-1)?.role === "user")
    messages.push({
      id: `left-${messages.length}`,
      role: "assistant",
      notice: true,
      text: "No answer: the page was closed while the assistant was working. Ask again if you still need it.",
    });
  return messages;
}

/** Keeps the chat as it is now (called after every change to it). */
export function saveChat(key: string, messages: ChatEntry[], storage: Storage | null = sessionStore()): void {
  if (!storage) return;
  const kept = messages
    .filter((m) => !m.notice)
    .slice(-CHAT_KEEP)
    // JSON drops `undefined`: the page copies Undo needs aren't stored.
    .map((m) => ({ ...m, undo: undefined }));
  try {
    if (kept.length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify({ v: 1, messages: kept }));
  } catch {
    // Quota or blocked storage: the chat still works, it just won't be restored.
  }
}
