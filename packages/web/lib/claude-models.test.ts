import assert from "node:assert/strict";
import test from "node:test";
import {
	acceptsForcedToolChoice,
	CLAUDE_MODEL_OPTIONS,
	outputLimit,
	THINKING_ROOM,
	currentClaudeModel,
	DEFAULT_CLAUDE_MODEL,
	estimateClaudeCost,
} from "./claude-models";

test("retired models saved in settings are swapped for their replacements", () => {
	const cases: Record<string, string> = {
		"claude-sonnet-4-5": "claude-sonnet-5-5",
		"claude-sonnet-4-5-20250929": "claude-sonnet-5-5",
		"claude-sonnet-4": "claude-sonnet-5-5",
		"claude-sonnet-4-20250514": "claude-sonnet-5-5",
		"claude-opus-4": "claude-opus-5-5",
		"claude-opus-4-1-20250805": "claude-opus-5-5",
		"claude-opus-4-5": "claude-opus-5-5",
		"claude-haiku-4": "claude-haiku-5-5",
		"claude-3-5-sonnet-20241022": "claude-sonnet-5-5",
		"claude-3-opus-20240229": "claude-opus-5-5",
		"claude-3-5-haiku-20241022": "claude-haiku-5-5",
		"claude-2.1": "claude-sonnet-5-5",
		"claude-instant-1.2": "claude-haiku-5-5",
	};
	for (const [saved, expected] of Object.entries(cases))
		assert.equal(currentClaudeModel(saved), expected, saved);
});

test("active models and blanks", () => {
	for (const id of [
		"claude-sonnet-5-5",
		"claude-opus-5-5",
		"claude-haiku-5-5",
		"claude-sonnet-4-6",
		"claude-opus-4-6",
		"claude-haiku-4-5",
		"claude-haiku-4-5-20251001",
		"claude-fable-5-2",
	])
		assert.equal(currentClaudeModel(id), id);
	assert.equal(currentClaudeModel(""), DEFAULT_CLAUDE_MODEL);
	assert.equal(currentClaudeModel(undefined), DEFAULT_CLAUDE_MODEL);
	assert.equal(currentClaudeModel("  claude-opus-5-5 "), "claude-opus-5-5");
});

test("every option on the settings page is a current model", () => {
	for (const { id } of CLAUDE_MODEL_OPTIONS) assert.equal(currentClaudeModel(id), id);
	assert.ok(CLAUDE_MODEL_OPTIONS.some((o) => o.id === DEFAULT_CLAUDE_MODEL));
});

test("only models known to accept it get a forced tool choice", () => {
	for (const id of ["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2", "claude-mythos-5-1", "claude-some-future-model"])
		assert.equal(acceptsForcedToolChoice(id), false, id);
	for (const id of ["claude-haiku-5-5", "claude-haiku-4-5-20251001", "claude-sonnet-4-6", "claude-sonnet-5", "claude-opus-5", "claude-opus-4-8"])
		assert.equal(acceptsForcedToolChoice(id), true, id);
});

test("short answers get room to think first", () => {
	assert.equal(outputLimit(100), 100 + THINKING_ROOM);
	assert.ok(THINKING_ROOM >= 1024);
});

test("cost estimates use current prices, including Haiku 5.5's long-prompt tier", () => {
	const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
	close(estimateClaudeCost("claude-sonnet-5-5", 1_000_000, 1_000_000), 12);
	close(estimateClaudeCost("claude-opus-5-5", 1_000_000, 0), 4);
	close(estimateClaudeCost("claude-haiku-5-5", 100_000, 10_000), 0.01 + 0.005);
	close(estimateClaudeCost("claude-haiku-5-5", 100_001, 10_000), 0.0500005 + 0.025);
	close(estimateClaudeCost("claude-haiku-4-5-20251001", 1_000_000, 0), 1);
	// Retired or unknown models are priced as what would actually run.
	close(estimateClaudeCost("claude-sonnet-4-5", 1_000_000, 0), 2);
	close(estimateClaudeCost("some-future-model", 1_000_000, 0), 2);
});
