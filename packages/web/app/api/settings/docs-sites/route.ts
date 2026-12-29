import { auth } from "@/lib/auth";
import { getDb } from "@/lib/db/postgres";
import { canDeployDomain, readLatestDeployment, type DocsSite } from "@/lib/docs-sites";
import { isVercelConfigured, listLatestProductionDeployment } from "@/lib/vercel-client";
import { NextResponse } from "next/server";

/**
 * GET /api/settings/docs-sites
 * Every project with a docs domain, and its newest production deployment.
 * Read-only: deploying goes through POST /api/projects/[projectSlug]/domain/deploy.
 */
export async function GET() {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sql = getDb();
  const [user] = await sql`SELECT role FROM users WHERE id = ${session.user.id}`;
  if (!user || !["admin", "super_admin"].includes(user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const projects = await sql`
    SELECT p.slug, p.name, p.domain,
           p.settings->'deploy'->>'status' AS status,
           COALESCE(g.value->>'projectId', p.settings->'deploy'->>'vercelProjectId') AS vercel_project_id
    FROM projects p
    LEFT JOIN global_settings g ON g.key = 'vercel.project.' || p.slug
    WHERE p.domain IS NOT NULL AND p.domain <> ''
    ORDER BY p.name
  `;

  const configured = isVercelConfigured();
  const sites: DocsSite[] = await Promise.all(
    projects.map(async (p) => {
      // One site Vercel can't report on must not hide the others.
      const listed =
        configured && p.vercel_project_id
          ? await listLatestProductionDeployment(p.vercel_project_id).catch(() => undefined)
          : undefined;
      return {
        slug: p.slug,
        name: p.name,
        domain: p.domain,
        canDeploy: canDeployDomain(p.status),
        ...readLatestDeployment(listed, process.env.VERCEL_GIT_COMMIT_SHA),
      };
    }),
  );

  return NextResponse.json({ configured, sites });
}
