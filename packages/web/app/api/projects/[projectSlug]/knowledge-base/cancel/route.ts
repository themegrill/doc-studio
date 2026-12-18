import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db/postgres";
import { auth } from "@/lib/auth";
import { getProjectForUser } from "@/lib/project-helpers";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ projectSlug: string }> }
) {
  // Cancelling a crawl is part of the project's settings, where the knowledge base is
  // managed: project owners and admins, and system admins.
  const authSession = await auth();
  if (!authSession?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { projectSlug } = await params;
  if (!(await getProjectForUser(authSession.user.id, projectSlug, "admin"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const sql = getDb();

  const [session] = await sql<{ status: string }[]>`
    SELECT status FROM crawl_sessions WHERE project_slug = ${projectSlug}
  `;

  if (!session) {
    return NextResponse.json({ error: "No running crawl found" }, { status: 404 });
  }

  if (["done", "error", "cancelled"].includes(session.status)) {
    return NextResponse.json({ error: "No active crawl to cancel" }, { status: 400 });
  }

  await sql`
    UPDATE crawl_sessions SET
      status       = 'cancelled',
      message      = 'Crawl cancelled by user.',
      error        = 'Cancelled',
      completed_at = NOW(),
      updated_at   = NOW()
    WHERE project_slug = ${projectSlug}
  `;

  return NextResponse.json({ message: "Crawl cancelled" });
}
