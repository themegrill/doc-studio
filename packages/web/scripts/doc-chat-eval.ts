/**
 * Runs the doc chat eval samples (lib/doc-chat/eval-samples.ts) against the
 * real model and reports what each answer got wrong.
 *
 *   ANTHROPIC_API_KEY=… pnpm --filter web eval:doc-chat [sample-id…]
 *   DOC_CHAT_MODEL=claude-sonnet-4-5 (default) picks the model.
 *
 * It costs real tokens: about one page of output per sample.
 */
import { DocChatRequestSchema, type DocChatEvent } from "../lib/doc-chat/contract";
import { applyOpsToJson, EVAL_SAMPLES } from "../lib/doc-chat/eval-samples";
import { anthropicDocChatModel } from "../lib/doc-chat/model";
import { buildSystemPrompt } from "../lib/doc-chat/prompt";
import { runDocChat } from "../lib/doc-chat/run";

async function main() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error("Set ANTHROPIC_API_KEY to run the doc chat evals.");
    process.exit(2);
  }
  const model = process.env.DOC_CHAT_MODEL || "claude-sonnet-4-5";
  const only = process.argv.slice(2);
  const samples = only.length ? EVAL_SAMPLES.filter((s) => only.includes(s.id)) : EVAL_SAMPLES;
  const streamModel = anthropicDocChatModel({ apiKey, model, temperature: 0.1 });

  let failed = 0;
  for (const sample of samples) {
    const request = DocChatRequestSchema.parse({
      prompt: sample.prompt,
      history: sample.history ?? [],
      document: { title: "Eval page", description: "", blocks: sample.page },
      canEdit: true,
    });
    const system = buildSystemPrompt({ canEdit: true, hasProjectGuideline: false, hasKnowledgeBase: !!sample.knowledgeBase });
    const events: DocChatEvent[] = [];
    let page = sample.page;
    const log = await runDocChat(
      request,
      { system, reference: sample.knowledgeBase ? { knowledgeBase: sample.knowledgeBase } : {} },
      { streamModel },
      (e) => {
        events.push(e);
        if (e.type === "step") page = applyOpsToJson(page, e.ops);
      },
      new AbortController().signal,
    );
    const problems = sample.expect({ events, page });
    if (problems.length) failed++;
    console.log(
      `${problems.length ? "FAIL" : "ok  "} ${sample.id.padEnd(18)} ${sample.checks}  ` +
        `(${log.attempts} attempt${log.attempts > 1 ? "s" : ""}, ${log.applied.length} applied, ${log.dropped.length} dropped, ${(log.latencyMs / 1000).toFixed(1)} s, ${log.outputTokens} out)`,
    );
    for (const p of problems) console.log(`       - ${p}`);
    for (const d of log.dropped) console.log(`       · dropped “${d.description}”: ${d.reason}`);
  }
  console.log(`\n${samples.length - failed}/${samples.length} passed with ${model}.`);
  process.exit(failed ? 1 : 0);
}

void main();
