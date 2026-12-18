/**
 * The Claude models DocStudio offers, what replaces the retired ones, and what
 * each costs. Safe to import from client components.
 *
 * When Anthropic retires a model, its requests fail with 404 not_found_error.
 * Check https://platform.claude.com/docs/en/about-claude/model-deprecations
 * when updating this file.
 */

export const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5-5";

/** The choices on the AI settings page. */
export const CLAUDE_MODEL_OPTIONS = [
	{ id: "claude-opus-5-5", label: "Claude Opus 5.5 (Most capable)" },
	{ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (Balanced - Recommended)" },
	{ id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (Fast & cost-effective)" },
] as const;

/**
 * Models DocStudio has used or offered that are retired (or retiring soon),
 * with the current model that takes over. Dated IDs are covered too.
 * claude-haiku-4 was never a real model ID but was on the settings page.
 */
const REPLACEMENTS: Record<string, string> = {
	"claude-sonnet-4-5": "claude-sonnet-5-5", // retired Nov 30, 2026
	"claude-sonnet-4": "claude-sonnet-5-5", // retired Jun 15, 2026
	"claude-opus-4-5": "claude-opus-5-5", // retiring Jan 22, 2027
	"claude-opus-4-1": "claude-opus-5-5", // retired Aug 5, 2026
	"claude-opus-4": "claude-opus-5-5", // retired Jun 15, 2026
	"claude-haiku-4": "claude-haiku-5-5",
};

/** Claude 1, 2 and 3.x are all retired: map by family. */
const RETIRED_GENERATION = /^claude-(instant|[123])([.-]|$)/;

function familyReplacement(model: string) {
	if (model.includes("opus")) return "claude-opus-5-5";
	if (model.includes("haiku") || model.includes("instant")) return "claude-haiku-5-5";
	return "claude-sonnet-5-5";
}

/**
 * The model to actually call: a saved or configured model that has been
 * retired is swapped for its replacement, so an old setting can't break every
 * AI feature. Active models are returned unchanged.
 */
export function currentClaudeModel(model: string | null | undefined): string {
	const id = (model ?? "").trim();
	if (!id) return DEFAULT_CLAUDE_MODEL;
	const undated = id.replace(/-\d{8}$/, "");
	if (REPLACEMENTS[undated]) return REPLACEMENTS[undated];
	if (RETIRED_GENERATION.test(id)) return familyReplacement(id);
	return id;
}

/**
 * Models known to accept a forced tool choice (tool_choice "tool" or "any").
 * Claude Opus 5.5, Sonnet 5.5, Fable 5.1+ and Mythos 5.1+ reject it with a
 * 400, so any model not listed here gets "auto" instead: when unsure, not
 * forcing still works, while forcing a model that refuses it fails.
 */
const FORCED_TOOL_MODELS =
	/^claude-(haiku-5-5|haiku-4-5|sonnet-5|sonnet-4-6|opus-5|opus-4-[5-8])(-\d{8})?$/;

export function acceptsForcedToolChoice(model: string): boolean {
	return FORCED_TOOL_MODELS.test(model.trim());
}

/**
 * Current Claude models think before answering unless told not to, and the
 * thinking counts toward the output limit: a small limit can run out before
 * any answer is written. Short answers get this much extra room. Only the
 * tokens actually used are billed.
 */
export const THINKING_ROOM = 2_048;

/** An output limit for an answer of about `answerTokens`, with room to think first. */
export function outputLimit(answerTokens: number): number {
	return answerTokens + THINKING_ROOM;
}

/** US dollars per million tokens. */
interface Price {
	input: number;
	output: number;
	/** Some models charge more for long prompts (over `overTokens` input tokens). */
	longPrompt?: { overTokens: number; input: number; output: number };
}

// https://platform.claude.com/docs/en/about-claude/pricing (December 2026)
const PRICES: Record<string, Price> = {
	"claude-fable-5-2": { input: 8, output: 40 },
	"claude-opus-5-5": { input: 4, output: 20 },
	"claude-sonnet-5-5": { input: 2, output: 10 },
	"claude-haiku-5-5": {
		input: 0.1,
		output: 0.5,
		longPrompt: { overTokens: 100_000, input: 0.5, output: 2.5 },
	},
	"claude-opus-4-6": { input: 5, output: 25 },
	"claude-sonnet-4-6": { input: 3, output: 15 },
	"claude-haiku-4-5": { input: 1, output: 5 },
};

/** Estimated cost in US dollars of one request. Unknown models are priced as the default model. */
export function estimateClaudeCost(
	model: string,
	promptTokens: number,
	completionTokens: number,
): number {
	const price =
		PRICES[model.replace(/-\d{8}$/, "")] ??
		PRICES[currentClaudeModel(model)] ??
		PRICES[DEFAULT_CLAUDE_MODEL];
	const rate =
		price.longPrompt && promptTokens > price.longPrompt.overTokens
			? price.longPrompt
			: price;
	return (promptTokens / 1_000_000) * rate.input + (completionTokens / 1_000_000) * rate.output;
}
