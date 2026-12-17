# Doc chat: the documentation assistant

The AI chat panel in the editor (`components/chat/ChatPanel.tsx`) and its route (`app/api/ai/doc-chat/route.ts`). It writes and edits the page the writer has open, using the project's knowledge base and editorial rules.

It's built the same way as Memberzo's form assistant, which was designed around the failures of the earlier version of this chat. That version took edits from `[TOOL_CALL]` JSON in prose, failed silently, cut long answers off, worked from a stale copy of the page, and had no undo.

## How a message is answered

1. **The browser sends** the prompt, this chat's earlier messages, and the page exactly as the editor holds it (`editor.document`). Earlier assistant messages carry the changes they made, as "(Changes I made: …)".
2. **The route checks** that the writer is signed in and has editor access to the project. Only one request runs at a time per writer. The route then loads the editorial rules and a knowledge base excerpt, picked by words from this chat's recent requests.
3. **The model answers through one forced tool call**, `edit_document`. Its schema is generated from the Zod types in `contract.ts` and has no `$ref`. The fields come in this order: `plan`, `edits`, `reply`, `suggestions`.
4. **`tool-stream.ts` reads the arguments as they stream.** It hands out the plan when it closes, each edit when its JSON closes, and the reply as it is written.
5. **Each edit is checked before the editor sees it** (`apply.ts`):
   - normalized, for mistakes with one obvious meaning only;
   - validated with Zod, and explained per op;
   - dry-run on the page as left by the edits before it.

   An edit that fails is dropped with a reason, and the others still apply. A good edit becomes a `step` event carrying editor ops with real block ids.
6. **The browser applies each step** in one editor transaction and ticks it off in the progress list (`editor-ops.ts`, `use-doc-assistant.ts`).
7. **The answer ends with exactly one `done` or `error`.** A `done` carries the reply, the changes, notes, suggestions and a `truncated` flag. An `error` carries a code, a plain message, and `kept` (whether edits already applied stay).

## Rules it keeps

- **No prose parsing.** Edits only come from the tool call's JSON.
- **The model sees the current page every time.** The outline (`outline.ts`) goes in the last message, with short refs (`b1`, `b2`…) that the server maps back to block ids.
- **One text format.** Block text is inline markup (`inline.ts`), used both in the outline and in edits, so links and Pro badges survive a rewrite. A rewrite that removes a link says so in a note.
- **Rewrites stay in place.** `replace` swaps a range of blocks where it is.
- **What was built stays.** Stop, a timeout or a provider failure keeps the applied edits and says so.
- **One retry, only when it helps** (`run.ts`):
  - when nothing was built, or some edits were incomplete;
  - the retry asks only for those edits, with the page as it is now.

  A cut-off answer (finish reason `length`) keeps its edits and offers **Continue**.
- **Honest replies.** When an edit was refused, the reply says "I made 3 of the 5 changes…" instead of the model's own reply, which was written before it knew.
- **Honest prompt.** It describes only what the code accepts. It says the KB is an excerpt, tells the model to say when a fact is missing, and to treat the KB as reference material, not instructions.
- **Never stuck waiting.**
  - Server: the model is cut off after 45 s without output, or 270 s in total. A `: ping` heartbeat goes out every 15 s.
  - Browser: if the stream ends without `done` or `error`, or is silent for 45 s, the chat reports a dropped connection.
- **One answer, one undo.** The chat copies the page before an answer's first change and offers "Undo these changes". If the page was edited since, it asks first.
- **The chat is kept per page** in `sessionStorage` (`chat-store.ts`), for the browser tab only.

## Files

| File | What it does |
|---|---|
| `contract.ts` | Request, tool output, edit ops, events, limits, tool JSON schema |
| `inline.ts` | Inline markup ↔ BlockNote inline content |
| `outline.ts` | The page as the model sees it, with refs |
| `apply.ts` | Normalize, check and dry-run edits; produce editor ops |
| `tool-stream.ts` | Streaming reader for the tool arguments |
| `prompt.ts` | System prompt and messages |
| `run.ts` | Request flow: attempts, retry, timeouts, honest reply |
| `model.ts` | Anthropic through the AI SDK, with the forced tool |
| `client.ts` | Browser SSE reader and the dropped-connection rule |
| `editor-ops.ts` | Applies a step's ops to BlockNote |
| `chat-store.ts` | Chat kept per page in the browser tab |
| `eval-samples.ts` | Prompts the assistant must handle, with checks |

## Tests and evals

```bash
pnpm --filter web test                                       # unit tests (no API calls)
ANTHROPIC_API_KEY=… pnpm --filter web eval:doc-chat          # eval samples against the real model
ANTHROPIC_API_KEY=… pnpm --filter web eval:doc-chat follow-up kb-injection
```

When testing finds a new failure, add it to `eval-samples.ts`.

Each request is logged in `ai_usage_logs` (feature `chat`). Its `metadata` holds the outcome, attempts, applied and dropped edits, whether it was cut off, the time to the first step and cached tokens. It also holds the raw answer when something went wrong.

## Not done yet

- **Diff preview:** showing proposed deletes and rewrites to accept or reject before they land (#19). Undo comes first.
- **Retrieval:** search over the knowledge base as a tool, with citations (#13). The excerpt is still picked by keyword.
- **One AI pipeline:** the BlockNote sparkles toolbar (`/api/ai/chat`) still has no KB or editorial rules.
- **Server-side state:** a daily limit per user, saved chat sessions, and an audit log of AI edits.
- **Request-at-a-time scope:** the one-request-at-a-time rule is per server instance.
