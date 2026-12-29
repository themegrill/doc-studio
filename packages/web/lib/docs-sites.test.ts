import assert from "node:assert/strict";
import test from "node:test";
import {
  canDeployDomain,
  isInProgress,
  readLatestDeployment,
  sitesToDeploy,
  type DocsSite,
} from "./docs-sites";

const site = (slug: string, over: Partial<DocsSite> = {}): DocsSite => ({
  slug,
  name: slug,
  domain: `docs.${slug}.test`,
  canDeploy: true,
  deployment: null,
  isLatestCode: null,
  ...over,
});
const deployment = (state: string) => ({
  id: "dpl_1",
  url: null,
  state,
  createdAt: "2026-12-29T00:00:00.000Z",
});

test("a domain can be deployed only once its DNS is verified", () => {
  assert.equal(canDeployDomain("verified"), true);
  assert.equal(canDeployDomain("active"), true);
  assert.equal(canDeployDomain("pending_dns"), false);
  assert.equal(canDeployDomain(undefined), false);
});

test("Deploy all skips sites that aren't ready or are already building", () => {
  const picked = sitesToDeploy([
    site("never-deployed"),
    site("live", { deployment: deployment("READY") }),
    site("failed", { deployment: deployment("ERROR") }),
    site("no-dns", { canDeploy: false }),
    site("queued", { deployment: deployment("QUEUED") }),
    site("building", { deployment: deployment("BUILDING") }),
  ]);
  assert.deepEqual(
    picked.map((s) => s.slug),
    ["never-deployed", "live", "failed"],
  );
});

test("only unfinished states count as in progress", () => {
  for (const state of ["QUEUED", "INITIALIZING", "BUILDING"])
    assert.equal(isInProgress(deployment(state)), true, state);
  for (const state of ["READY", "ERROR", "CANCELED", "UNKNOWN"])
    assert.equal(isInProgress(deployment(state)), false, state);
  assert.equal(isInProgress(null), false);
});

test("reads Vercel's newest deployment and compares its commit", () => {
  const listed = {
    uid: "dpl_1",
    url: "doc-x.vercel.app",
    readyState: "READY",
    created: 1798470000000,
    meta: { githubCommitSha: "abc" },
  };
  assert.deepEqual(readLatestDeployment(listed, "abc"), {
    deployment: {
      id: "dpl_1",
      url: "https://doc-x.vercel.app",
      state: "READY",
      createdAt: new Date(1798470000000).toISOString(),
    },
    isLatestCode: true,
  });
  assert.equal(readLatestDeployment(listed, "def").isLatestCode, false);
});

test("doesn't guess about the code when it can't tell", () => {
  const listed = { uid: "d", readyState: "READY", created: 0 };
  assert.equal(readLatestDeployment(listed, "abc").isLatestCode, null);
  const failed = {
    ...listed,
    readyState: "ERROR",
    meta: { githubCommitSha: "abc" },
  };
  assert.equal(readLatestDeployment(failed, "abc").isLatestCode, null);
  assert.equal(
    readLatestDeployment({ ...failed, readyState: "READY" }, undefined)
      .isLatestCode,
    null,
  );
  assert.deepEqual(readLatestDeployment(undefined, "abc"), {
    deployment: null,
    isLatestCode: null,
  });
});
