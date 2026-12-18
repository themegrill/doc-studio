import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkCreateUser, checkDeleteUser, checkUpdateUser } from "./user-admin-rules";

const admin = { id: "a", role: "admin" };
const superAdmin = { id: "s", role: "super_admin" };
const user = { id: "u", role: "user" };
const otherSuper = { id: "s2", role: "super_admin" };

describe("user admin rules", () => {
  it("lets only super admins create accounts with a system role", () => {
    assert.deepEqual(checkCreateUser("admin", undefined), { ok: true });
    assert.deepEqual(checkCreateUser("admin", "user"), { ok: true });
    assert.equal(checkCreateUser("admin", "admin").ok, false);
    assert.equal(checkCreateUser("admin", "super_admin").ok, false);
    assert.deepEqual(checkCreateUser("super_admin", "super_admin"), { ok: true });
  });

  it("stops an admin promoting anyone, themselves included", () => {
    const r = checkUpdateUser(admin, user, "super_admin");
    assert.deepEqual(r, { ok: false, status: 403, error: "Only a super admin can change system roles." });
    assert.equal(checkUpdateUser(admin, admin, "super_admin").ok, false);
  });

  it("lets an admin edit ordinary accounts, sending the unchanged role or none", () => {
    assert.deepEqual(checkUpdateUser(admin, user, undefined), { ok: true });
    assert.deepEqual(checkUpdateUser(admin, user, "user"), { ok: true });
  });

  it("protects super admin accounts from admins", () => {
    assert.equal(checkUpdateUser(admin, superAdmin, undefined).ok, false);
    assert.equal(checkDeleteUser("admin", superAdmin).ok, false);
    assert.deepEqual(checkDeleteUser("super_admin", otherSuper), { ok: true });
    assert.deepEqual(checkDeleteUser("admin", user), { ok: true });
  });

  it("lets super admins manage roles, but not their own", () => {
    assert.deepEqual(checkUpdateUser(superAdmin, user, "admin"), { ok: true });
    assert.deepEqual(checkUpdateUser(superAdmin, otherSuper, "admin"), { ok: true });
    assert.deepEqual(checkUpdateUser(superAdmin, superAdmin, "super_admin"), { ok: true });
    assert.deepEqual(checkUpdateUser(superAdmin, superAdmin, "user"), {
      ok: false,
      status: 400,
      error: "You can't change your own system role.",
    });
  });
});
