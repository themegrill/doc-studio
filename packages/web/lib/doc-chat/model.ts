import { createAnthropic } from "@ai-sdk/anthropic";
import { jsonSchema, streamText, tool, type LanguageModel, type ModelMessage } from "ai";
import { DOC_CHAT_LIMITS, TOOL_NAME, docChatToolJsonSchema } from "./contract";
import type { ChatMessage } from "./prompt";
import type { ModelInput, ModelPart } from "./run";
import { acceptsForcedToolChoice } from "../claude-models";

/** The doc chat on Anthropic, with the project's configured key and model. */
export function anthropicDocChatModel(opts: {
  apiKey: string;
  model: string;
  maxOutputTokens?: number;
}): (input: ModelInput) => AsyncIterable<ModelPart> {
  const anthropic = createAnthropic({ apiKey: opts.apiKey });
  return docChatModel({
    ...opts,
    model: anthropic(opts.model),
    forceTool: acceptsForcedToolChoice(opts.model),
  });
}

/**
 * The doc chat's model call through the AI SDK, with edit_document as a real
 * tool, so the answer is the tool's JSON arguments (streamed as tool-input
 * deltas), never prose with markers in it. tool_choice forces the tool where
 * the model allows it; Claude Opus 5.5 and Sonnet 5.5 reject a forced choice,
 * so they get "auto" and the prompt asks for the tool. Plain text they write
 * instead comes through as text parts, and thinking as thinking parts (which
 * keep the idle timer from firing while the model thinks). The cut-off signal
 * comes from the finish reason ("length").
 */
export function docChatModel(opts: {
  model: LanguageModel;
  maxOutputTokens?: number;
  /** Force the tool (the default). Pass false for models that reject a forced choice. */
  forceTool?: boolean;
}): (input: ModelInput) => AsyncIterable<ModelPart> {
  const tools = {
    [TOOL_NAME]: tool({
      description: "Change the page the writer is editing (or not), and reply to them.",
      inputSchema: jsonSchema<Record<string, unknown>>(docChatToolJsonSchema()),
    }),
  };

  return async function* stream(input: ModelInput): AsyncGenerator<ModelPart> {
    const result = streamText({
      model: opts.model,
      system: input.system,
      messages: toModelMessages(input.messages),
      tools,
      toolChoice: opts.forceTool === false ? "auto" : { type: "tool", toolName: TOOL_NAME },
      maxOutputTokens: opts.maxOutputTokens ?? DOC_CHAT_LIMITS.maxOutputTokens,
      abortSignal: input.signal,
      // Errors arrive as `error` parts below and are thrown from here.
      onError: () => {},
    });
    for await (const part of result.fullStream) {
      switch (part.type) {
        case "tool-input-delta":
          yield { type: "delta", text: part.delta };
          break;
        case "text-delta":
          yield { type: "text", text: part.text };
          break;
        case "reasoning-delta":
          yield { type: "thinking" };
          break;
        case "finish":
          yield {
            type: "end",
            finishReason: part.finishReason,
            inputTokens: part.totalUsage.inputTokens,
            outputTokens: part.totalUsage.outputTokens,
            cachedInputTokens: part.totalUsage.inputTokenDetails?.cacheReadTokens,
          };
          break;
        case "error":
          throw part.error instanceof Error ? part.error : new Error(String(part.error));
        case "abort":
          throw new Error("The request was stopped.");
      }
    }
  };
}

const CACHE = { anthropic: { cacheControl: { type: "ephemeral" as const } } };

function toModelMessages(messages: ChatMessage[]): ModelMessage[] {
  return messages.map((m): ModelMessage => {
    if (typeof m.content === "string") return { role: m.role, content: m.content } as ModelMessage;
    const parts = m.content.map((p) => ({
      type: "text" as const,
      text: p.text,
      ...(p.cache ? { providerOptions: CACHE } : {}),
    }));
    return (m.role === "user" ? { role: "user", content: parts } : { role: "assistant", content: parts }) as ModelMessage;
  });
}
