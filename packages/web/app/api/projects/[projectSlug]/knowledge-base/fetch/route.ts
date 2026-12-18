import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db/postgres";
import { normalizeUrl } from "@/lib/crawl-engine";
import { auth } from "@/lib/auth";
import { getProjectBySlug } from "@/lib/project-helpers";
import { assertPublicHttpUrl, BlockedUrlError } from "@/lib/public-url-guard";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ projectSlug: string }> }
) {
  // Starting a crawl fetches pages from the server and replaces the project's
  // website knowledge base, which every AI prompt for the project reads:
  // system admins only, as for every other knowledge-base change.
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const sql = getDb();
  const [userData] = await sql<{ role: string }[]>`SELECT role FROM users WHERE id = ${session.user.id}`;
  if (!userData || !["admin", "super_admin"].includes(userData.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { projectSlug } = await params;
  if (!(await getProjectBySlug(projectSlug))) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  const body = await request.json().catch(() => ({}));
  const { websiteUrl } = body;

  if (!websiteUrl) {
    return NextResponse.json({ error: "websiteUrl is required" }, { status: 400 });
  }

  const normalized = normalizeUrl(websiteUrl);
  if (!normalized) {
    return NextResponse.json({ error: "Invalid URL" }, { status: 400 });
  }

  // Public http(s) sites only: never internal services or the cloud metadata address.
  try {
    await assertPublicHttpUrl(normalized);
  } catch (error) {
    if (error instanceof BlockedUrlError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }

  await sql`
    INSERT INTO crawl_sessions (
      project_slug, start_url, status,
      queue_urls, visited_urls, raw_pages, refined_batches,
      visited_count, raw_pages_count,
      current_refine_batch, total_refine_batches,
      progress, message, error, started_at, updated_at, completed_at
    )
    VALUES (
      ${projectSlug}, ${normalized}, 'crawling',
      ${sql.json([normalized])}, ${sql.json([])}, ${sql.json([])}, ${sql.json([])},
      0, 0, 0, 0,
      0, 'Starting crawl...', null, NOW(), NOW(), null
    )
    ON CONFLICT (project_slug) DO UPDATE SET
      start_url             = EXCLUDED.start_url,
      status                = 'crawling',
      queue_urls            = EXCLUDED.queue_urls,
      visited_urls          = '[]',
      raw_pages             = '[]',
      refined_batches       = '[]',
      visited_count         = 0,
      raw_pages_count       = 0,
      current_refine_batch  = 0,
      total_refine_batches  = 0,
      progress              = 0,
      message               = 'Starting crawl...',
      error                 = null,
      started_at            = NOW(),
      updated_at            = NOW(),
      completed_at          = null
  `;

  return NextResponse.json({ message: "Knowledge base fetch started" }, { status: 200 });
}
