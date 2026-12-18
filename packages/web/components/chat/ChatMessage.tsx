import { AlertCircle, CheckCircle, Info, Undo2 } from "lucide-react";
import type { ChatEntry } from "./use-doc-assistant";

interface ChatMessageProps {
  message: ChatEntry;
  /** Sends a suggestion (or Continue) as the next message; absent while the assistant is busy. */
  onSuggestion?: (text: string) => void;
  /** Undoes this answer's changes; absent while the assistant is busy. */
  onUndo?: () => void;
  /** The page changed since this answer: ask before undoing. */
  confirmUndo?: boolean;
  onCancelUndo?: () => void;
}

export const CONTINUE_PROMPT = "Continue where you stopped.";

function UndoControl({ onUndo, confirm, onCancel }: { onUndo: () => void; confirm?: boolean; onCancel?: () => void }) {
  if (confirm)
    return (
      <div className="text-xs text-gray-700 space-y-1">
        <p>The page has changed since this answer. Undoing will also remove those later changes.</p>
        <div className="flex gap-2">
          <button type="button" onClick={onUndo} className="font-medium text-red-700 hover:underline">
            Undo anyway
          </button>
          <button type="button" onClick={onCancel} className="text-gray-600 hover:underline">
            Keep everything
          </button>
        </div>
      </div>
    );
  return (
    <button
      type="button"
      onClick={onUndo}
      className="flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
      title="Put the page back as it was before this answer"
    >
      <Undo2 size={12} /> Undo these changes
    </button>
  );
}

export default function ChatMessage({ message, onSuggestion, onUndo, confirmUndo, onCancelUndo }: ChatMessageProps) {
  const undo = message.undo && onUndo ? <UndoControl onUndo={onUndo} confirm={confirmUndo} onCancel={onCancelUndo} /> : null;

  if (message.notice)
    return (
      <div className="flex flex-col items-center gap-1 py-1">
        <span className="text-xs text-gray-500">{message.text}</span>
        {undo}
      </div>
    );

  if (message.role === "user")
    return (
      <div className="flex justify-end">
        {/* Message text is a div, not a p: globals.css colours every p
            (unlayered, so it beats Tailwind classes), which made this
            text grey on blue. A div takes the bubble's colour. */}
        <div className="max-w-[85%] rounded-lg px-4 py-2 bg-blue-600 text-white">
          <div className="text-sm whitespace-pre-wrap break-words">{message.text}</div>
        </div>
      </div>
    );

  const chips = [
    ...(message.truncated ? [CONTINUE_PROMPT] : []),
    ...(message.suggestions ?? []),
  ];

  return (
    <div className="flex justify-start">
      <div
        className={`max-w-[90%] rounded-lg px-4 py-2 space-y-2 ${
          message.error ? "bg-red-50 border border-red-200 text-red-900" : "bg-gray-100 text-gray-900"
        }`}
      >
        <div className="text-sm whitespace-pre-wrap break-words">
          {message.error && <AlertCircle size={14} className="inline mr-1 -mt-0.5 text-red-600" />}
          {message.text}
        </div>

        {message.changes && message.changes.length > 0 && (
          <ul className="text-xs text-gray-700 space-y-0.5">
            {message.changes.map((c, i) => (
              <li key={i} className="flex gap-1.5">
                <CheckCircle size={12} className="mt-0.5 shrink-0 text-green-600" />
                <span>{c}</span>
              </li>
            ))}
          </ul>
        )}

        {message.notes && message.notes.length > 0 && (
          <ul className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded p-2 space-y-1">
            {message.notes.map((n, i) => (
              <li key={i} className="flex gap-1.5">
                <Info size={12} className="mt-0.5 shrink-0" />
                <span>{n.message}</span>
              </li>
            ))}
          </ul>
        )}

        {undo}

        {onSuggestion && chips.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {chips.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => onSuggestion(s)}
                className="text-xs px-2 py-1 rounded-full border border-blue-200 bg-white text-blue-700 hover:bg-blue-50"
              >
                {s === CONTINUE_PROMPT ? "Continue" : s}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
