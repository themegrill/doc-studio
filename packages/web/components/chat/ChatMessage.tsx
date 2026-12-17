import { AlertCircle, CheckCircle, Info } from "lucide-react";
import type { ChatEntry } from "./use-doc-assistant";

interface ChatMessageProps {
  message: ChatEntry;
  /** Sends a suggestion (or Continue) as the next message; absent while the assistant is busy. */
  onSuggestion?: (text: string) => void;
}

export const CONTINUE_PROMPT = "Continue where you stopped.";

export default function ChatMessage({ message, onSuggestion }: ChatMessageProps) {
  if (message.notice)
    return <div className="text-center text-xs text-gray-500 py-1">{message.text}</div>;

  if (message.role === "user")
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-lg px-4 py-2 bg-blue-600 text-white">
          <p className="text-sm whitespace-pre-wrap break-words">{message.text}</p>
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
        <p className="text-sm whitespace-pre-wrap break-words">
          {message.error && <AlertCircle size={14} className="inline mr-1 -mt-0.5 text-red-600" />}
          {message.text}
        </p>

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
