"use client";

import { useEffect, useRef, useState } from "react";
import type { BlockNoteEditor } from "@blocknote/core";
import { Edit3, Loader2 } from "lucide-react";
import AssistantAvatar from "./AssistantAvatar";
import ChatHeader from "./ChatHeader";
import ChatMessage, { CONTINUE_PROMPT } from "./ChatMessage";
import ChatInput from "./ChatInput";
import { chatKey } from "@/lib/doc-chat/chat-store";
import { useDocAssistant, type BuildStep } from "./use-doc-assistant";

interface ChatPanelProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  editor?: BlockNoteEditor<any, any, any>;
  title: string;
  description: string;
  projectSlug?: string | null;
  /** Identifies the page, so its chat is kept for this browser tab. */
  pageKey?: string;
  onClose: () => void;
  /** Turns on edit mode, so the assistant can change the page. */
  onRequestEdit?: () => void;
}

/**
 * The documentation assistant, as a full-height sheet on the right of the
 * page (laid out like Memberzo's AI Builder panel). Each message is answered
 * by one streamed tool call on the server (app/api/ai/doc-chat): the plan
 * shows first as a progress list, each edit is applied to the page as soon as
 * it is written, and the answer ends with the reply (or an error that says
 * what happened). See lib/doc-chat.
 */
export default function ChatPanel({ editor, title, description, projectSlug, pageKey, onClose, onRequestEdit }: ChatPanelProps) {
  const { messages, steps, reply, busy, send, stop, undo } = useDocAssistant({
    editor,
    title,
    description,
    projectSlug,
    storageKey: pageKey ? chatKey(projectSlug, pageKey) : undefined,
  });
  const [input, setInput] = useState("");
  /** The answer whose undo is waiting for "Undo anyway" (the page changed since). */
  const [confirmUndo, setConfirmUndo] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const editable = !!editor?.isEditable;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, steps, reply, busy]);

  const submit = (text = input) => {
    if (!text.trim() || busy) return;
    if (text === input) setInput("");
    void send(text);
  };

  // Follow-ups belong to the latest answer only, and sit above the input.
  const latest = messages.at(-1);
  const suggestions =
    latest?.role === "assistant" && !latest.notice
      ? [...(latest.truncated ? [CONTINUE_PROMPT] : []), ...(latest.suggestions ?? [])]
      : [];

  return (
    <section
      aria-label="AI assistant"
      className="fixed right-4 top-20 bottom-4 z-40 flex w-[400px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl animate-in slide-in-from-right fade-in duration-200"
    >
      <ChatHeader onClose={onClose} />

      {!editor && (
        <div className="mx-4 mt-3 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900">
          I can answer questions here, but this page has no content for me to change.
        </div>
      )}
      {editor && !editable && (
        <div className="mx-4 mt-3 flex items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900">
          <span className="flex-1">Editing is off. I can answer questions, but I can&apos;t change the page.</span>
          {onRequestEdit && (
            <button
              type="button"
              onClick={onRequestEdit}
              className="flex items-center gap-1 font-medium text-blue-700 hover:underline"
            >
              <Edit3 size={12} /> Turn on editing
            </button>
          )}
        </div>
      )}

      <div className="flex-1 space-y-4 overflow-y-auto p-4" aria-live="polite">
        {messages.length === 0 && !busy && (
          <div className="flex items-start gap-2 text-sm">
            <AssistantAvatar />
            <div className="text-gray-500">
              Ask me to write, rewrite or tidy up this page, or ask me about it, e.g. &ldquo;add a troubleshooting
              section&rdquo;. You&apos;ll see each change as I make it, and you can undo a whole answer in one step.
            </div>
          </div>
        )}
        {messages.map((m) => (
          <ChatMessage
            key={m.id}
            message={m}
            onUndo={
              busy
                ? undefined
                : () => setConfirmUndo(undo(m.id, confirmUndo === m.id) === "changed" ? m.id : null)
            }
            confirmUndo={confirmUndo === m.id}
            onCancelUndo={() => setConfirmUndo(null)}
          />
        ))}
        {busy && <Progress steps={steps} reply={reply} />}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <ChatInput
          value={input}
          onChange={setInput}
          onSubmit={() => submit()}
          busy={busy}
          onStop={stop}
          suggestions={suggestions}
          onSuggestion={(s) => submit(s)}
        />
      </form>
    </section>
  );
}

/**
 * While the assistant works: its plan as a checklist (done, working on,
 * still to do), then the reply as it streams in. A question with no edits
 * shows the reply on its own.
 */
function Progress({ steps, reply }: { steps: BuildStep[]; reply: string }) {
  if (steps.length === 0 && reply)
    return (
      <div className="flex items-start gap-2 text-sm">
        <AssistantAvatar />
        <div className="min-w-0 flex-1 whitespace-pre-wrap break-words text-gray-900">{reply}</div>
      </div>
    );

  const all = [{ id: "read", label: "Read your request", done: steps.length > 0 }, ...steps];
  const done = all.filter((s) => s.done).length;
  const active = all.findIndex((s) => !s.done);
  return (
    <div className="flex items-start gap-2 text-sm">
      <AssistantAvatar />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="rounded-xl border border-gray-200 p-3">
          <div className="mb-2 flex items-center justify-between text-sm font-medium text-gray-900">
            {steps.length > 0 ? "Updating your page…" : "Working on it…"}
            {steps.length > 0 && (
              <span className="text-xs tabular-nums text-gray-500">
                {done} / {all.length}
              </span>
            )}
          </div>
          <ul className="space-y-1.5">
            {all.map((s, i) => (
              <li
                key={s.id}
                className={`flex items-start gap-2 text-xs ${!s.done && i !== active ? "text-gray-400" : "text-gray-700"}`}
              >
                {s.done ? (
                  <span className="mt-0.5 size-3 shrink-0 rounded-full bg-blue-600" aria-hidden />
                ) : i === active ? (
                  <Loader2 className="mt-0.5 size-3 shrink-0 animate-spin text-blue-600" aria-hidden />
                ) : (
                  <span className="mt-0.5 size-3 shrink-0 rounded-full border border-gray-300" aria-hidden />
                )}
                <span className="sr-only">{s.done ? "Done: " : i === active ? "Working on: " : "To do: "}</span>
                <span>{s.label}</span>
              </li>
            ))}
          </ul>
        </div>
        {reply && <div className="whitespace-pre-wrap break-words text-gray-900">{reply}</div>}
      </div>
    </div>
  );
}
