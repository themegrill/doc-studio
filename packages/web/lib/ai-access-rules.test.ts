import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkAIAccess, type AIAccessDeps } from "./ai-access-rules";

const project = { id: "p1", name: "Forms", slug: "forms", domain: null };

/** Ann edits "forms"; Vic can only view it; Ada is a system admin. */
function deps(userId: string | null): AIAccessDeps {
  return {
    currentUserId: async () => userId,
    isSystemAdmin: async (id) => id === "ada",
    findProject: async (slug) => (slug === "forms" ? project : null),
    hasProjectRole: async (id, projectId, role) =>
      id === "ada" || (projectId === "p1" && (id === "ann" || (id === "vic" && role === "viewer"))),
  };
}

const post = (body: unknown) =>
  new Request("http://x/api/ai/x", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

async function status(userId: string | null, body: unknown, role: "viewer" | "editor" = "editor") {
  const r = await checkAIAccess(post(body), role, deps(userId));
  return r.ok ? 200 : r.response.status;
}

describe("checkAIAccess", () => {
  it("turns away anyone who isn't signed in, before reading anything", async () => {
    assert.equal(await status(null, { projectSlug: "forms" }), 401);
    const r = await checkAIAccess(post({}), "editor", deps(null));
    assert.ok(!r.ok && (await r.response.json()).code === "unauthorized");
  });

  it("lets project editors in and hands back the body", async () => {
    const r = await checkAIAccess(post({ projectSlug: "forms", text: "hi" }), "editor", deps("ann"));
    assert.ok(r.ok);
    assert.equal(r.ok && r.body.text, "hi");
    assert.equal(r.ok && r.project?.id, "p1");
  });

  it("needs editor for writing helpers and viewer for read-only ones", async () => {
    assert.equal(await status("vic", { projectSlug: "forms" }, "editor"), 403);
    assert.equal(await status("vic", { projectSlug: "forms" }, "viewer"), 200);
    assert.equal(await status("eve", { projectSlug: "forms" }, "viewer"), 403);
  });

  it("answers an unknown project like one without access", async () => {
    const a = await checkAIAccess(post({ projectSlug: "nope" }), "editor", deps("ann"));
    const b = await checkAIAccess(post({ projectSlug: "forms" }), "editor", deps("eve"));
    assert.ok(!a.ok && !b.ok);
    if (a.ok || b.ok) return;
    assert.equal(a.response.status, 403);
    assert.deepEqual(await a.response.json(), await b.response.json());
  });

  it("accepts a request without a project from system admins only", async () => {
    assert.equal(await status("ann", { text: "x" }), 403);
    assert.equal(await status("ada", { text: "x" }), 200);
    assert.equal(await status("ada", { projectSlug: "forms" }), 200);
  });

  it("rejects bodies that aren't JSON objects", async () => {
    assert.equal(await status("ann", "{not json"), 400);
    assert.equal(await status("ann", [1, 2]), 400);
    assert.equal(await status("ann", { projectSlug: 7 }), 400);
  });
});
