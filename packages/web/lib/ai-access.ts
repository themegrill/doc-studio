import { auth } from "@/lib/auth";
import { checkAIAccess, type AIAccess, type AIAccessRole } from "@/lib/ai-access-rules";
import { getDb } from "@/lib/db/postgres";
import { checkProjectAccess, getProjectBySlug } from "@/lib/project-helpers";

export type { AIAccess, AIAccessRole };

/**
 * The access check every AI route runs first (rules in ai-access-rules.ts):
 * signed in, and editor (or, for read-only helpers, viewer) access to the
 * project named in the body. Reads the body; use `access.body` afterwards.
 */
export function requireAIAccess(req: Request, role: AIAccessRole): Promise<AIAccess> {
  return checkAIAccess(req, role, {
    currentUserId: async () => (await auth())?.user?.id,
    isSystemAdmin: async (userId) => {
      const [user] = await getDb()<{ role: string }[]>`SELECT role FROM users WHERE id = ${userId} LIMIT 1`;
      return user?.role === "admin" || user?.role === "super_admin";
    },
    findProject: getProjectBySlug,
    hasProjectRole: checkProjectAccess,
  });
}
