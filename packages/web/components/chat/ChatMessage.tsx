import { Check, TriangleAlert, Undo2 } from "lucide-react";
import AssistantAvatar from "./AssistantAvatar";
import type { ChatEntry } from "./use-doc-assistant";

// Text here is in divs, never p: globals.css colours every p outside
// Tailwind's layers, which beats the colours set on these elements.

interface ChatMessageProps {
  message: ChatEntry;
  /** Undoes this answer's changes; absent while the assistant is busy. */
  onUndo?: () => void;
  /** The page changed since this answer: ask before undoing. */
  confirmUndo?: boolean;
  onCancelUndo?: () => void;
}

export const CONTINUE_PROMPT = "Continue where you stopped.";

function UndoButton({ onUndo }: { onUndo: () => void }) {
  return (
    <button
      type="button"
      onClick={onUndo}
      className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
      title="Put the page back as it was before this answer"
    >
      <Undo2 className="size-3" aria-hidden /> Undo
    </button>
  );
}

function UndoConfirm({ onUndo, onCancel }: { onUndo: () => void; onCancel?: () => void }) {
  return (
    <div className="space-y-1 text-xs text-gray-700">
      <div>The page has changed since this answer. Undoing will also remove those later changes.</div>
      <div className="flex gap-3">
        <button type="button" onClick={onUndo} className="font-medium text-red-700 hover:underline">
          Undo anyway
        </button>
        <button type="button" onClick={onCancel} className="text-gray-600 hover:underline">
          Keep everything
        </button>
      </div>
    </div>
  );
}

export default function ChatMessage({ message, onUndo, confirmUndo, onCancelUndo }: ChatMessageProps) {
  const undo = message.undo && onUndo ? onUndo : undefined;
  const changes = message.changes ?? [];
  const undoControl = undo ? (
    confirmUndo ? <UndoConfirm onUndo={undo} onCancel={onCancelUndo} /> : <UndoButton onUndo={undo} />
  ) : null;

  if (message.notice)
    return (
      <div className="space-y-1 border-y border-gray-100 py-2 text-center text-xs text-gray-500">
        <div>{message.text}</div>
        {undoControl}
      </div>
    );

  if (message.role === "user")
    return (
      <div className="ml-8 rounded-xl bg-gray-900 px-3 py-2 text-sm text-white whitespace-pre-wrap break-words">
        {message.text}
      </div>
    );

  return (
    <div className="flex items-start gap-2 text-sm">
      <AssistantAvatar />
      <div className="min-w-0 flex-1 space-y-2">
        <div className={`whitespace-pre-wrap break-words ${message.error ? "text-red-700" : "text-gray-900"}`}>
          {message.text}
        </div>

        {changes.length > 0 && (
          <div className="rounded-lg border border-gray-200 p-2">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-gray-500">
                {changes.length} change{changes.length > 1 ? "s" : ""}
              </span>
              {undo && !confirmUndo && <UndoButton onUndo={undo} />}
            </div>
            <ul className="space-y-0.5 text-xs text-gray-700">
              {changes.map((c, i) => (
                <li key={i} className="flex gap-1.5">
                  <Check className="mt-0.5 size-3 shrink-0 text-blue-600" aria-hidden />
                  <span>{c}</span>
                </li>
              ))}
            </ul>
            {undo && confirmUndo && (
              <div className="mt-2 border-t border-gray-100 pt-2">
                <UndoConfirm onUndo={undo} onCancel={onCancelUndo} />
              </div>
            )}
          </div>
        )}
        {changes.length === 0 && undoControl}

        {message.notes?.map((n, i) => (
          <div key={i} className="flex gap-1.5 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
            <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span>{n.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
