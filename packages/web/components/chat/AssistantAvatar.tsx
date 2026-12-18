import { Sparkles } from "lucide-react";

/** The assistant's mark beside its messages and in the panel header. */
export default function AssistantAvatar() {
  return (
    <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-blue-600 text-white">
      <Sparkles className="size-3.5" aria-hidden />
    </span>
  );
}
