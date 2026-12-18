import { Button } from "@/components/ui/button";
import { CONTINUE_PROMPT } from "./ChatMessage";

interface ChatInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** The assistant is answering: the box is locked and Send becomes Stop. */
  busy: boolean;
  onStop: () => void;
  /** Follow-ups offered by the latest answer (Continue first if it was cut off). */
  suggestions?: string[];
  onSuggestion?: (text: string) => void;
}

export default function ChatInput({ value, onChange, onSubmit, busy, onStop, suggestions = [], onSuggestion }: ChatInputProps) {
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (value.trim() && !busy) onSubmit();
    }
  };

  return (
    <div className="flex-none space-y-2 border-t border-gray-200 p-3">
      {!busy && onSuggestion && suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onSuggestion(s)}
              className="rounded-full border border-gray-200 px-2.5 py-1 text-xs text-gray-700 hover:bg-gray-50"
            >
              {s === CONTINUE_PROMPT ? "Continue" : s}
            </button>
          ))}
        </div>
      )}

      <div
        className={`flex items-end gap-2 rounded-lg border p-2 transition-colors ${
          busy ? "border-gray-200 bg-gray-50" : "border-gray-300 focus-within:border-blue-500"
        }`}
      >
        <textarea
          aria-label="Ask the assistant"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={busy ? "You can ask for more once I've finished" : "Ask me to write, rewrite or check this page…"}
          disabled={busy}
          rows={2}
          className="max-h-40 min-h-10 flex-1 resize-none bg-transparent text-sm text-gray-900 outline-none placeholder:text-gray-400 disabled:cursor-not-allowed"
        />
        {busy ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onStop}
            className="text-red-600"
            title="Stop. What's already changed stays on the page."
          >
            Stop
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            onClick={onSubmit}
            disabled={!value.trim()}
            className="bg-blue-600 text-white hover:bg-blue-700"
          >
            Send
          </Button>
        )}
      </div>

      <div className="text-xs text-gray-500">
        Changes appear on the page as I make them. Nothing is saved until you save or publish.
      </div>
    </div>
  );
}
