import type { Project } from "./project-helpers";

/**
 * Who may call an AI route (wired to auth and the database in ai-access.ts;
 * kept apart so the rules can be tested). Every AI route spends the
 * organisation's API key and reads a project's knowledge base and editorial
 * settings, so the caller must be signed in and a member of the project the
 * request is about. (Each route used to call auth() and ignore the result, and
 * proxy.ts blocks nothing, so they were open to anyone on the internet.)
 *
 *  - "editor" for helpers that write content into a page;
 *  - "viewer" for read-only helpers (the editorial review).
 *
 * System admins can use any project, as elsewhere in the app. A request that
 * names no project is accepted from system admins only: every page in the
 * editor sends its project.
 */
export type AIAccessRole = "viewer" | "editor";

export type AIAccess =
  | {
      ok: true;
      userId: string;
      project: Project | null;
      /** The request's JSON body (already read: it names the project). */
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: any;
    }
  | { ok: false; response: Response };

export interface AIAccessDeps {
  currentUserId: () => Promise<string | null | undefined>;
  isSystemAdmin: (userId: string) => Promise<boolean>;
  findProject: (slug: string) => Promise<Project | null>;
  hasProjectRole: (userId: string, projectId: string, role: AIAccessRole) => Promise<boolean>;
}

function deny(status: number, code: string, error: string): { ok: false; response: Response } {
  return {
    ok: false,
    response: new Response(JSON.stringify({ code, error }), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  };
}

/** Checks the caller and reads the body. Return `access.response` when `ok` is false. */
export async function checkAIAccess(req: Request, role: AIAccessRole, deps: AIAccessDeps): Promise<AIAccess> {
  const userId = await deps.currentUserId();
  if (!userId) return deny(401, "unauthorized", "Sign in to use AI features.");

  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body))
    return deny(400, "invalid_request", "The request body must be a JSON object.");

  const slug = (body as { projectSlug?: unknown }).projectSlug;
  if (slug === undefined || slug === null || slug === "") {
    if (await deps.isSystemAdmin(userId)) return { ok: true, userId, project: null, body };
    return deny(403, "forbidden", "Open a page in a project to use AI features.");
  }
  if (typeof slug !== "string") return deny(400, "invalid_request", "projectSlug must be a string.");

  // Unknown project and no access get the same answer, so the check doesn't reveal which projects exist.
  const project = await deps.findProject(slug);
  if (!project || !(await deps.hasProjectRole(userId, project.id, role)))
    return deny(
      403,
      "forbidden",
      role === "editor"
        ? "You need editor access to this project to use AI features."
        : "You need access to this project to use AI features.",
    );
  return { ok: true, userId, project, body };
}
