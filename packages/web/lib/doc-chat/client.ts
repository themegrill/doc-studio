import {
  DocChatEventSchema,
  type DocChatErrorCode,
  type DocChatEvent,
  type DocChatRequest,
} from "./contract";

/**
 * The browser side of the doc chat stream. POST /api/ai/doc-chat answers
 * Server-Sent Events, one DocChatEvent per `data:` line; aborting `signal`
 * is Stop.
 *
 * Every answer ends with `done` or `error`. A stream that ends without one,
 * or goes silent (no event and no heartbeat) for 45 s, is reported as a
 * dropped connection, so the chat never waits forever or ends on nothing.
 */

const errorEvent = (code: DocChatErrorCode, message: string, kept = false): DocChatEvent => ({
  type: "error",
  code,
  message,
  kept,
});

/** A non-2xx answer (the route's JSON error) as an error event. */
async function httpError(res: Response): Promise<DocChatEvent> {
  const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
  const message = typeof body.error === "string" ? body.error : undefined;
  if (res.status === 401) return errorEvent("unauthorized", "Sign in again to use the assistant.");
  if (res.status === 403) return errorEvent(body.code === "ai_disabled" ? "ai_disabled" : "forbidden", message ?? "You can't use the assistant here.");
  if (res.status === 429) return errorEvent("busy", message ?? "The assistant is still working on your last request.");
  if (res.status === 400) return errorEvent("invalid_request", message ?? "That request can't be sent.");
  return errorEvent("ai_unavailable", message ?? "The assistant is unavailable right now. Try again in a minute.");
}

/**
 * Reads `data:` lines from an SSE body, one event per blank-line block.
 * Comment lines (the `: ping` heartbeat) and anything that isn't a valid
 * event are skipped, never fatal. Resolves true when the stream carried its
 * terminal event (`done` or `error`).
 */
export async function readEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: DocChatEvent) => void,
  onBytes?: () => void,
): Promise<boolean> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminal = false;
  const handle = (block: string) => {
    const data = block
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data) return;
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    const parsed = DocChatEventSchema.safeParse(json);
    if (!parsed.success) return;
    const event = json as DocChatEvent;
    if (event.type === "done" || event.type === "error") terminal = true;
    onEvent(event);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (!done) onBytes?.();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, "\n");
    let end = buffer.indexOf("\n\n");
    while (end >= 0) {
      handle(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      end = buffer.indexOf("\n\n");
    }
    if (done) {
      if (buffer.trim()) handle(buffer);
      return terminal;
    }
  }
}

/** No bytes at all (not even the server's 15 s heartbeat) for this long = the connection is gone. */
export const STREAM_SILENCE_MS = 45_000;

/** Sends one message and reports every event; always ends with done or error unless stopped. */
export async function sendDocChat(
  request: DocChatRequest,
  onEvent: (event: DocChatEvent) => void,
  signal: AbortSignal,
  endpoint = "/api/ai/doc-chat",
): Promise<void> {
  // Our own controller, so a silent connection can be cut without it looking like Stop.
  const conn = new AbortController();
  const stopOn = () => conn.abort();
  signal.addEventListener("abort", stopOn, { once: true });
  let silent = false;
  let kept = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      silent = true;
      conn.abort();
    }, STREAM_SILENCE_MS);
  };
  const dropped = () =>
    errorEvent(
      "ai_unavailable",
      kept
        ? "The connection to the assistant dropped before it finished. What was changed so far stays on the page; try again for the rest."
        : "The connection to the assistant dropped before it answered. Try again.",
      kept,
    );
  const track = (event: DocChatEvent) => {
    if (event.type === "step") kept = true;
    onEvent(event);
  };
  try {
    alive();
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify(request),
        signal: conn.signal,
      });
    } catch {
      if (signal.aborted) return;
      if (silent) return onEvent(dropped());
      return onEvent(errorEvent("ai_unavailable", "Can't reach the assistant. Check your connection and try again."));
    }
    if (!res.ok || !res.body) return onEvent(await httpError(res));
    let ended = false;
    try {
      ended = await readEvents(res.body, track, alive);
    } catch {
      // A network error mid-stream: reported below like any other early end.
    }
    if (!ended && !signal.aborted) onEvent(dropped());
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stopOn);
  }
}
