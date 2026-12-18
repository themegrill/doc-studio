import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nextSecret, secretHint } from "./secret-settings";

describe("secret settings", () => {
  it("tells the page whether a secret is saved, never the secret", () => {
    assert.deepEqual(secretHint("sk-ant-api03-abcdefghijkl-WXYZ"), { saved: true, last4: "WXYZ" });
    assert.deepEqual(secretHint(""), { saved: false, last4: "" });
    assert.deepEqual(secretHint(undefined), { saved: false, last4: "" });
    // Too short to show any of it safely.
    assert.deepEqual(secretHint("short"), { saved: true, last4: "" });
  });

  it("keeps the saved secret when the field is left blank", () => {
    assert.equal(nextSecret("old", "", false), "old");
    assert.equal(nextSecret("old", undefined, false), "old");
    assert.equal(nextSecret("old", "   ", false), "old");
    assert.equal(nextSecret(undefined, "", false), "");
  });

  it("replaces it with a new one, or removes it when asked", () => {
    assert.equal(nextSecret("old", " new ", false), "new");
    assert.equal(nextSecret("old", "new", true), "");
  });
});
