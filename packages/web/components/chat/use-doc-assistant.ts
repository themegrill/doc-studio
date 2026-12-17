"use client";

import type { BlockNoteEditor, PartialBlock } from "@blocknote/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadChat, saveChat, type ChatEntry } from "@/lib/doc-chat/chat-store";
import { sendDocChat } from "@/lib/doc-chat/client";
import { DOC_CHAT_LIMITS, type DocChatEvent, type DocChatNote } from "@/lib/doc-chat/contract";
import { applyEditorOps } from "@/lib/doc-chat/editor-ops";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyEditor = BlockNoteEditor<any, any, any>;

export type { ChatEntry };

export interface BuildStep {
  id: string;
  label: string;
  done: boolean;
}

let seq = 0;
/** Unique across reloads too. */
const nextId = () => `m${Date.now().toString(36)}${++seq}`;

/**
 * What the model sees of an earlier message. Assistant turns carry the edits
 * they made, so a follow-up like "make that shorter" has something to point
 * at (the page alone doesn't say which part the assistant wrote), and say
 * when they were cut off.
 */
export function historyText(m: ChatEntry): string {
  if (m.role === "user") return m.text.slice(0, DOC_CHAT_LIMITS.historyMessageMax);
  const extra = [
    m.changes?.length ? `(Changes I made: ${m.changes.join("; ")})` : "",
    // So "Continue" knows there is more to do, and where it stopped.
    m.truncated ? "(My answer was cut off before I finished the request.)" : "",
  ].filter(Boolean);
  return [m.text, ...extra].join("\n").slice(0, DOC_CHAT_LIMITS.historyMessageMax);
}

/**
 * The progress list after a plan or step event: a plan replaces the list
 * (lines already ticked keep their tick); a step ticks its line, or is added
 * at the end when the plan didn't list it.
 */
export function nextProgress(
  steps: BuildStep[],
  event: Extract<DocChatEvent, { type: "plan" | "step" }>,
): BuildStep[] {
  if (event.type === "plan") {
    const done = new Set(steps.filter((s) => s.done).map((s) => s.id));
    return event.steps.map((s) => ({ ...s, done: done.has(s.id) }));
  }
  return steps.some((s) => s.id === event.stepId)
    ? steps.map((s) => (s.id === event.stepId ? { ...s, done: true } : s))
    : [...steps, { id: event.stepId, label: event.description, done: true }];
}

const pageJson = (editor: AnyEditor) => JSON.stringify(editor.document);

/**
 * The doc chat for one page. Each message sends the prompt, this chat's
 * earlier messages and the page as the editor holds it right now; each step
 * is applied to the editor as it streams in.
 */
export function useDocAssistant(opts: {
  editor?: AnyEditor;
  title: string;
  description: string;
  projectSlug?: string | null;
  /** Where this page's chat is kept in the browser tab (see chat-store.ts). */
  storageKey?: string;
}) {
  const [messages, setMessages] = useState<ChatEntry[]>([]);
  const [steps, setSteps] = useState<BuildStep[]>([]);
  /** The reply while it is being written. */
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const live = useRef(opts);
  useEffect(() => {
    live.current = opts;
  });

  // The chat survives leaving the page, reloads and closing the panel (this tab only).
  // Loaded after mount, not during render, so the server-rendered page and the browser
  // agree; merged by id, so a message sent before it ran stays and nothing duplicates.
  const { storageKey } = opts;
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  useEffect(() => {
    if (!storageKey) return;
    const saved = loadChat(storageKey);
    /* eslint-disable react-hooks/set-state-in-effect -- browser storage can only be read after mount */
    setMessages((ms) => {
      const ids = new Set(saved.map((m) => m.id));
      return [...saved, ...ms.filter((m) => !ids.has(m.id))];
    });
    setRestoredKey(storageKey);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [storageKey]);
  useEffect(() => {
    if (storageKey && restoredKey === storageKey) saveChat(storageKey, messages);
  }, [storageKey, restoredKey, messages]);

  const send = useCallback(
    async (prompt: string) => {
      const text = prompt.trim();
      if (!text || controller.current) return;
      const { editor, title, description, projectSlug } = live.current;
      const history = messages
        .filter((m) => !m.error && !m.notice)
        .slice(-DOC_CHAT_LIMITS.historyMax)
        .map((m) => ({ role: m.role, content: historyText(m) }));
      setMessages((ms) => [...ms, { id: nextId(), role: "user", text }]);
      setSteps([]);
      setReply("");
      setBusy(true);
      const abort = new AbortController();
      controller.current = abort;
      let applied = 0;
      let answered = false;
      const failed: DocChatNote[] = [];
      /** The page just before this answer's first change. */
      let before: unknown[] | null = null;
      /** The undo for the message that ends this answer, once it changed the page. */
      const undoFor = (): Pick<ChatEntry, "undo"> =>
        editor && before && applied > 0 ? { undo: { before, after: pageJson(editor) } } : {};
      /** Adds this answer's last message; a new undo replaces the older ones. */
      const finish = (entry: Omit<ChatEntry, "id">) => {
        const withUndo = { id: nextId(), ...entry, ...undoFor() };
        setMessages((ms) => [...(withUndo.undo ? ms.map((m) => (m.undo ? { ...m, undo: undefined } : m)) : ms), withUndo]);
      };

      const onEvent = (event: DocChatEvent) => {
        switch (event.type) {
          case "plan":
            setSteps((s) => nextProgress(s, event));
            return;
          case "step":
            try {
              if (!editor) throw new Error("the editor isn't open");
              before ??= JSON.parse(pageJson(editor)) as unknown[];
              applyEditorOps(editor, event.ops);
              applied++;
            } catch (e) {
              failed.push({
                about: event.description,
                message: `Couldn't apply “${event.description}”: ${e instanceof Error ? e.message : "the editor refused it"}.`,
              });
            }
            setSteps((s) => nextProgress(s, event));
            return;
          case "reply":
            setReply(event.text);
            return;
          case "done": {
            answered = true;
            const failedNames = new Set(failed.map((f) => f.about));
            const changes = event.changes.filter((c) => !failedNames.has(c));
            finish({
              role: "assistant",
              // Never claim an edit the editor didn't take.
              text: failed.length
                ? applied === 0
                  ? "The page changed while I was working, so I couldn't apply my changes. The notes below say what."
                  : `I made ${applied} of the ${event.changes.length} changes. The notes below say what I couldn't do.`
                : event.reply,
              changes,
              notes: [...event.notes, ...failed],
              suggestions: event.suggestions,
              truncated: event.truncated,
            });
            return;
          }
          case "error":
            answered = true;
            finish({ role: "assistant", text: event.message, error: true, notes: failed.length ? failed : undefined });
            return;
        }
      };

      try {
        await sendDocChat(
          {
            prompt: text,
            history,
            document: { title, description, blocks: editor ? editor.document : [] },
            projectSlug: projectSlug ?? null,
            canEdit: !!editor?.isEditable,
          },
          onEvent,
          abort.signal,
        );
      } finally {
        if (abort.signal.aborted && !answered)
          finish({
            role: "assistant",
            notice: true,
            text: applied > 0 ? "Stopped. What was changed so far stays on the page." : "Stopped.",
          });
        controller.current = null;
        setBusy(false);
        setSteps([]);
        setReply("");
      }
    },
    [messages],
  );

  const stop = useCallback(() => controller.current?.abort(), []);

  /**
   * Puts the page back as it was before an answer's changes, in one step.
   * Returns "changed" (and does nothing) when the page was edited since that
   * answer, unless `force`: undoing then would also drop those later edits.
   */
  const undo = useCallback(
    (id: string, force = false): "done" | "changed" | "unavailable" => {
      const editor = live.current.editor;
      const entry = messages.find((m) => m.id === id);
      if (!editor || !entry?.undo || controller.current) return "unavailable";
      if (!force && pageJson(editor) !== entry.undo.after) return "changed";
      editor.replaceBlocks(editor.document, entry.undo.before as PartialBlock[]);
      setMessages((ms) => [
        ...ms.map((m) => (m.id === id ? { ...m, undo: undefined, undone: true } : m)),
        { id: nextId(), role: "assistant", notice: true, text: "Undid the changes from that answer." },
      ]);
      return "done";
    },
    [messages],
  );

  // Leaving the page mid-answer stops it, so the server frees the one-at-a-time slot.
  // Deferred one tick: React's dev-mode double mount unmounts and remounts at once.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      setTimeout(() => {
        if (!mounted.current) controller.current?.abort();
      }, 0);
    };
  }, []);

  return { messages, steps, reply, busy, send, stop, undo };
}
