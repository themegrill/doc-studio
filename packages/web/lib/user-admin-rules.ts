/**
 * Who may create, change or delete which user accounts. The users API let any
 * `admin` create a `super_admin`, promote anyone (themselves included) to
 * `super_admin`, and edit or delete a super admin's account, password
 * included. The UI already showed the role picker to super admins only; this
 * makes the server agree:
 *  - only a super admin sets a system role other than "user", or changes one;
 *  - only a super admin edits or deletes a super admin's account;
 *  - nobody changes their own role (so the last super admin can't lock
 *    everyone out by mistake).
 * Admins can still create, edit and delete ordinary accounts and other admins.
 */
export type SystemRole = "user" | "admin" | "super_admin";

export const SYSTEM_ROLES: readonly SystemRole[] = ["user", "admin", "super_admin"];

export type UserAdminCheck = { ok: true } | { ok: false; status: 400 | 403; error: string };

const ok: UserAdminCheck = { ok: true };
const forbidden = (error: string): UserAdminCheck => ({ ok: false, status: 403, error });

/** Creating an account with `role` (undefined = the default, "user"). */
export function checkCreateUser(actorRole: string, role: string | undefined): UserAdminCheck {
  if (role !== undefined && role !== null && role !== "user" && actorRole !== "super_admin")
    return forbidden("Only a super admin can give a new user a system role.");
  return ok;
}

/** Changing `target`'s account; `newRole` is the role sent, if any. */
export function checkUpdateUser(
  actor: { id: string; role: string },
  target: { id: string; role: string },
  newRole: string | undefined | null,
): UserAdminCheck {
  if (target.role === "super_admin" && actor.role !== "super_admin")
    return forbidden("Only a super admin can change a super admin's account.");
  const changingRole = newRole !== undefined && newRole !== null && newRole !== target.role;
  if (changingRole && actor.role !== "super_admin") return forbidden("Only a super admin can change system roles.");
  if (changingRole && actor.id === target.id)
    return { ok: false, status: 400, error: "You can't change your own system role." };
  return ok;
}

/** Deleting `target`'s account. */
export function checkDeleteUser(actorRole: string, target: { role: string }): UserAdminCheck {
  if (target.role === "super_admin" && actorRole !== "super_admin")
    return forbidden("Only a super admin can delete a super admin's account.");
  return ok;
}
