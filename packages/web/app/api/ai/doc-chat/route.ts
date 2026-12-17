import { auth } from "@/lib/auth";
import { getAIConfig, validateAIFeature } from "@/lib/ai-config";
import { logAIUsage } from "@/lib/ai-usage-tracker";
import { DocChatRequestSchema, type DocChatErrorCode, type DocChatEvent } from "@/lib/doc-chat/contract";
import { anthropicDocChatModel } from "@/lib/doc-chat/model";
import { buildSystemPrompt } from "@/lib/doc-chat/prompt";
import { runDocChat, type DocChatLog } from "@/lib/doc-chat/run";
import { loadGuidelineMarkdown } from "@/lib/editorial/guideline-doc";
import { getGuidelines } from "@/lib/editorial/config";
import { renderGuidelinesPrompt } from "@/lib/editorial/prompt";
import { getKnowledgeBasePromptAsync } from "@/lib/knowledge-base-loader";
import { checkProjectAccess, getProjectBySlug } from "@/lib/project-helpers";

export const maxDuration = 300;

const HEARTBEAT_MS = 15_000;
/** Words the knowledge base excerpt is picked by: this chat's recent requests, not just the last one. */
const KB_TOPIC_MESSAGES = 6;

/**
 * One request at a time per writer, so a second tab or a double submit
 * doesn't run two answers against the same page. Per server instance: it
 * stops the common case, not a determined script.
 */
const inFlight = new Set<string>();

function jsonError(status: number, code: DocChatErrorCode, error: string) {
  return new Response(JSON.stringify({ code, error }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * POST /api/ai/doc-chat: the documentation assistant.
 *
 * Body: DocChatRequest (lib/doc-chat/contract.ts). Answers Server-Sent
 * Events, one DocChatEvent per `data:` line: plan → step… → done, or error.
 * Every answer ends with exactly one `done` or `error`; closing the stream
 * (the chat's Stop button) stops the model. A `: ping` comment every 15 s
 * keeps proxies from closing the connection while the model thinks.
 */
export async function POST(req: Request) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return jsonError(401, "unauthorized", "Sign in to use the assistant.");

  const body = await req.json().catch(() => null);
  const parsed = DocChatRequestSchema.safeParse(body);
  if (!parsed.success)
    return jsonError(400, "invalid_request", parsed.error.issues[0]?.message ?? "Invalid request.");
  const request = parsed.data;

  const disabled = await validateAIFeature("chat");
  if (disabled) return jsonError(disabled.status === 403 ? 403 : 503, "ai_disabled", disabled.error);

  // The assistant reads the project's knowledge base and edits its pages: editors only.
  const projectSlug = request.projectSlug ?? null;
  const project = projectSlug ? await getProjectBySlug(projectSlug) : null;
  if (projectSlug && !project) return jsonError(403, "forbidden", "This project doesn't exist or you can't use it.");
  if (project && !(await checkProjectAccess(userId, project.id, "editor")))
    return jsonError(403, "forbidden", "You need editor access to this project to use the assistant.");

  if (inFlight.has(userId))
    return jsonError(
      429,
      "busy",
      "The assistant is still working on your last request. Wait for it to finish, or stop it, then try again.",
    );
  inFlight.add(userId);

  const started = Date.now();
  let config: Awaited<ReturnType<typeof getAIConfig>>;
  let system: string;
  let reference: { projectGuideline?: string; knowledgeBase?: string };
  try {
    config = await getAIConfig();
    // The prose style guide (global, or the project's own) and the checkable
    // editorial rules, shared with the one-shot AI routes so every AI feature
    // gives the same advice.
    const guidelines = loadGuidelineMarkdown(projectSlug);
    const editorialRules = renderGuidelinesPrompt(await getGuidelines(projectSlug), "review");
    const topic = [...request.history.filter((m) => m.role === "user").map((m) => m.content), request.prompt]
      .slice(-KB_TOPIC_MESSAGES)
      .join("\n");
    const knowledgeBase = projectSlug ? await getKnowledgeBasePromptAsync(projectSlug, topic) : "";
    system = buildSystemPrompt({
      canEdit: request.canEdit,
      globalGuideline: guidelines.global || undefined,
      hasProjectGuideline: !!guidelines.project,
      editorialStandards: guidelines.standards || undefined,
      editorialRules,
      hasKnowledgeBase: knowledgeBase.length > 0,
    });
    reference = {
      ...(guidelines.project ? { projectGuideline: guidelines.project } : {}),
      ...(knowledgeBase ? { knowledgeBase } : {}),
    };
  } catch (error) {
    inFlight.delete(userId);
    console.error("[doc-chat] Failed to prepare the request:", error);
    return jsonError(500, "ai_unavailable", "The assistant couldn't load this project's settings. Try again.");
  }

  const encoder = new TextEncoder();
  const stopped = new AbortController();
  req.signal.addEventListener("abort", () => stopped.abort(), { once: true });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (text: string) => {
        if (stopped.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stopped.abort();
        }
      };
      const heartbeat = setInterval(() => write(": ping\n\n"), HEARTBEAT_MS);
      const emit = (event: DocChatEvent) => write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);

      let log: DocChatLog | null = null;
      try {
        log = await runDocChat(
          request,
          { system, reference },
          {
            streamModel: anthropicDocChatModel({
              apiKey: config.apiKey,
              model: config.defaultModel,
              // Accuracy over creativity for documentation.
              temperature: 0.1,
            }),
          },
          emit,
          stopped.signal,
        );
      } catch (error) {
        // runDocChat ends the stream with an error event itself; this is a last resort.
        console.error("[doc-chat] Request failed:", error);
      } finally {
        clearInterval(heartbeat);
        inFlight.delete(userId);
        try {
          controller.close();
        } catch {
          // Already closed by the browser.
        }
      }
      await logRequest(log, { userId, projectId: project?.id, projectSlug, model: config.defaultModel, started });
    },
    cancel() {
      // The browser closed the stream: Stop, or the writer left the page.
      stopped.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // Proxies (nginx, Vercel, Cloudflare) must pass events through as they come.
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      Connection: "keep-alive",
    },
  });
}

/** One usage row per request: tokens, plus what happened (outcome, attempts, applied and dropped edits). */
async function logRequest(
  log: DocChatLog | null,
  ctx: { userId: string; projectId?: string; projectSlug: string | null; model: string; started: number },
) {
  const failed = !log || (log.outcome !== "ok" && log.outcome !== "stopped");
  try {
    await logAIUsage({
      userId: ctx.userId,
      feature: "chat",
      model: ctx.model,
      promptTokens: log?.inputTokens ?? 0,
      completionTokens: log?.outputTokens ?? 0,
      durationMs: Date.now() - ctx.started,
      success: !failed,
      errorMessage: failed ? (log?.error ?? log?.outcome ?? "error") : undefined,
      projectId: ctx.projectId,
      metadata: {
        projectSlug: ctx.projectSlug,
        outcome: log?.outcome ?? "error",
        attempts: log?.attempts ?? 0,
        applied: log?.applied ?? [],
        dropped: log?.dropped ?? [],
        truncated: log?.truncated ?? false,
        firstStepMs: log?.firstStepMs,
        cachedInputTokens: log?.cachedInputTokens ?? 0,
        // The raw answer only when something went wrong, to see why.
        ...(failed && log?.output ? { output: log.output } : {}),
      },
    });
  } catch (error) {
    console.error("[doc-chat] Failed to log usage:", error);
  }
}
