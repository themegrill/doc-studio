"use client";

import { useEffect, useRef, useState } from "react";
import type { BlockNoteEditor } from "@blocknote/core";
import { CheckCircle, Edit3, Loader2 } from "lucide-react";
import ChatHeader from "./ChatHeader";
import ChatMessage from "./ChatMessage";
import ChatInput from "./ChatInput";
import TypingIndicator from "./TypingIndicator";
import { chatKey } from "@/lib/doc-chat/chat-store";
import { useDocAssistant } from "./use-doc-assistant";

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
 * The documentation assistant. Each message is answered by one streamed
 * tool call on the server (app/api/ai/doc-chat): the plan shows first, each
 * edit is applied to the page as soon as it is written, and the answer ends
 * with the reply (or an error that says what happened). See lib/doc-chat.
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
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, steps, reply]);

  const submit = (text = input) => {
    if (!text.trim() || busy) return;
    if (text === input) setInput("");
    void send(text);
  };

  return (
    <div className="fixed bottom-6 right-6 w-[400px] h-[600px] bg-white shadow-2xl border border-gray-200 rounded-lg z-40 flex flex-col animate-in slide-in-from-bottom fade-in duration-300">
      <ChatHeader onClose={onClose} />

      {!editor && (
        <div className="px-4 py-2 bg-blue-50 border-b border-blue-100 text-xs text-blue-900">
          I can answer questions here, but this page has no content for me to change.
        </div>
      )}
      {editor && !editable && (
        <div className="px-4 py-2 bg-blue-50 border-b border-blue-100 text-xs text-blue-900 flex items-center gap-2">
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

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {messages.length === 0 && (
          <ChatMessage
            message={{
              id: "welcome",
              role: "assistant",
              text: "Hi! Ask me to write, rewrite or tidy up this page, or ask me about it. I change the page directly, you'll see each change as I make it, and you can undo a whole answer in one step.",
            }}
          />
        )}
        {messages.map((m) => (
          <ChatMessage
            key={m.id}
            message={m}
            onSuggestion={busy ? undefined : (s) => submit(s)}
            onUndo={
              busy
                ? undefined
                : () => setConfirmUndo(undo(m.id, confirmUndo === m.id) === "changed" ? m.id : null)
            }
            confirmUndo={confirmUndo === m.id}
            onCancelUndo={() => setConfirmUndo(null)}
          />
        ))}

        {busy && (
          <div className="space-y-2">
            {steps.length > 0 ? (
              <ul className="ml-1 text-xs text-gray-700 space-y-1">
                {steps.map((s) => (
                  <li key={s.id} className="flex items-center gap-2">
                    {s.done ? (
                      <CheckCircle size={13} className="text-green-600 shrink-0" />
                    ) : (
                      <Loader2 size={13} className="animate-spin text-blue-600 shrink-0" />
                    )}
                    <span className={s.done ? "" : "text-gray-500"}>{s.label}</span>
                  </li>
                ))}
              </ul>
            ) : (
              !reply && <TypingIndicator />
            )}
            {reply && (
              <div className="max-w-[90%] rounded-lg px-4 py-2 bg-gray-100 text-gray-900">
                <div className="text-sm whitespace-pre-wrap break-words">{reply}</div>
              </div>
            )}
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <ChatInput value={input} onChange={setInput} onSubmit={() => submit()} busy={busy} onStop={stop} />
      </form>
    </div>
  );
}
