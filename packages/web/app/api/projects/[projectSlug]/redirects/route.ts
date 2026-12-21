import { auth } from "@/lib/auth";
import { getDb } from "@/lib/db/postgres";
import { NextRequest } from "next/server";
import { prepareRedirects, RedirectValidationError } from "@doc-studio/core";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ projectSlug: string }> }
) {
  const { projectSlug } = await params;
  const sql = getDb();

  const [project] = await sql`
    SELECT redirects FROM projects WHERE slug = ${projectSlug} LIMIT 1
  `;

  if (!project) {
    return Response.json({ error: "Project not found" }, { status: 404 });
  }

  return Response.json({ redirects: project.redirects ?? [] });
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ projectSlug: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { projectSlug } = await params;
  const { redirects } = await request.json();

  if (!Array.isArray(redirects)) {
    return Response.json({ error: "redirects must be an array" }, { status: 400 });
  }

  // Validate (site-relative paths), normalize "from" (strip ?query/#hash),
  // dedupe by "from" (last write wins) and reject redirect loops.
  let deduped;
  try {
    deduped = prepareRedirects(redirects);
  } catch (error) {
    if (error instanceof RedirectValidationError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }

  const sql = getDb();

  const [userData] = await sql`
    SELECT role FROM users WHERE id = ${session.user.id}
  `;
  const isSuperAdmin = userData?.role === "super_admin" || userData?.role === "admin";

  const [project] = await sql`
    SELECT id FROM projects WHERE slug = ${projectSlug} LIMIT 1
  `;

  if (!project) {
    return Response.json({ error: "Project not found" }, { status: 404 });
  }

  if (!isSuperAdmin) {
    const [membership] = await sql`
      SELECT role FROM project_members
      WHERE project_id = ${project.id} AND user_id = ${session.user.id}
    `;
    if (!membership || !["owner", "admin"].includes(membership.role)) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  await sql`
    UPDATE projects
    SET redirects = ${sql.json(deduped as never)}, updated_at = NOW()
    WHERE id = ${project.id}
  `;

  return Response.json({ success: true, count: deduped.length });
}
