import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import AssistantAvatar from "./AssistantAvatar";

interface ChatHeaderProps {
  onClose: () => void;
}

export default function ChatHeader({ onClose }: ChatHeaderProps) {
  return (
    <div className="flex h-12 flex-none items-center justify-between border-b border-gray-200 px-4">
      <div className="flex items-center gap-2">
        <AssistantAvatar />
        <h3 className="text-sm font-semibold text-gray-900">AI Assistant</h3>
      </div>
      <Button onClick={onClose} variant="ghost" size="icon" className="h-8 w-8" aria-label="Close the assistant">
        <X className="h-4 w-4" />
      </Button>
    </div>
  );
}
