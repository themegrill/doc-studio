import { Send, Square } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";

interface ChatInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** The assistant is answering: the box is locked and Send becomes Stop. */
  busy: boolean;
  onStop: () => void;
}

export default function ChatInput({ value, onChange, onSubmit, busy, onStop }: ChatInputProps) {
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (value.trim() && !busy) onSubmit();
    }
  };

  return (
    <div className="border-t border-gray-200 p-4 bg-white rounded-b-lg">
      <div className="flex items-end space-x-2">
        <Textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask me to write, rewrite or check this page..."
          disabled={busy}
          className="flex-1 resize-none min-h-[60px] max-h-[120px]"
          rows={2}
        />
        {busy ? (
          <Button
            type="button"
            onClick={onStop}
            size="icon"
            variant="outline"
            className="h-10 w-10 shrink-0"
            title="Stop. What's already changed stays on the page."
          >
            <Square className="h-4 w-4" />
          </Button>
        ) : (
          <Button type="button" onClick={onSubmit} disabled={!value.trim()} size="icon" className="h-10 w-10 shrink-0">
            <Send className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  );
}
