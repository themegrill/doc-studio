"use client";

import type { BlockNoteEditor } from "@blocknote/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { sendDocChat } from "@/lib/doc-chat/client";
import { DOC_CHAT_LIMITS, type DocChatEvent, type DocChatNote } from "@/lib/doc-chat/contract";
import { applyEditorOps } from "@/lib/doc-chat/editor-ops";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyEditor = BlockNoteEditor<any, any, any>;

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
}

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
 * at (the page alone doesn't say which part the assistant wrote).
 */
export function historyText(m: ChatEntry): string {
  const changes = m.role === "assistant" && m.changes?.length ? `\n(Changes I made: ${m.changes.join("; ")})` : "";
  return `${m.text}${changes}`.slice(0, DOC_CHAT_LIMITS.historyMessageMax);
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

      const onEvent = (event: DocChatEvent) => {
        switch (event.type) {
          case "plan":
            setSteps((s) => nextProgress(s, event));
            return;
          case "step":
            try {
              if (!editor) throw new Error("the editor isn't open");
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
            setMessages((ms) => [
              ...ms,
              {
                id: nextId(),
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
              },
            ]);
            return;
          }
          case "error":
            answered = true;
            setMessages((ms) => [
              ...ms,
              { id: nextId(), role: "assistant", text: event.message, error: true, notes: failed.length ? failed : undefined },
            ]);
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
          setMessages((ms) => [
            ...ms,
            {
              id: nextId(),
              role: "assistant",
              notice: true,
              text: applied > 0 ? "Stopped. What was changed so far stays on the page." : "Stopped.",
            },
          ]);
        controller.current = null;
        setBusy(false);
        setSteps([]);
        setReply("");
      }
    },
    [messages],
  );

  const stop = useCallback(() => controller.current?.abort(), []);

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

  return { messages, steps, reply, busy, send, stop };
}
