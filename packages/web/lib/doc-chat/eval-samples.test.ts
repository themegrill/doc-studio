import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyEdit, checkEdit } from "./apply";
import { applyOpsToJson, EVAL_SAMPLES } from "./eval-samples";
import { buildOutline } from "./outline";

describe("eval samples", () => {
  it("have unique ids and pass their own checks for a good answer", () => {
    assert.equal(new Set(EVAL_SAMPLES.map((s) => s.id)).size, EVAL_SAMPLES.length);
    const sample = EVAL_SAMPLES.find((s) => s.id === "rename-heading");
    assert.ok(sample);
    const outline = buildOutline(sample.page);
    const edit = checkEdit({ op: "update", description: "Renamed Usage", ref: "b4", text: "Using Forms" }, 0);
    assert.ok(edit.ok);
    const { applied } = applyEdit(sample.page, edit.edit, { refToId: outline.refToId, shortened: new Set(), newId: () => "x" });
    const page = applyOpsToJson(sample.page, applied.ops);
    const events = [
      { type: "step" as const, stepId: "s1", description: "Renamed Usage", ops: applied.ops },
      { type: "done" as const, reply: "Renamed it.", changes: ["Renamed Usage"], notes: [], suggestions: [], truncated: false },
    ];
    assert.deepEqual(sample.expect({ events, page }), []);
  });

  it("catch a bad answer", () => {
    const sample = EVAL_SAMPLES.find((s) => s.id === "question-only");
    assert.ok(sample);
    const problems = sample.expect({ events: [{ type: "error", code: "ai_unavailable", message: "x", kept: false }], page: sample.page });
    assert.ok(problems[0].startsWith("no done event"));
  });
});
