import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { AISettings } from "@/components/settings/AISettings";
import { DocsSitesSettings } from "@/components/settings/DocsSitesSettings";
import { GitHubSettings } from "@/components/settings/GitHubSettings";
import { EditorialGuidelinesSettings } from "@/components/settings/EditorialGuidelinesSettings";
import { OrganizationSettings } from "@/components/settings/OrganizationSettings";
import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/db/postgres";

export default async function SettingsPage() {
  const session = await auth();

  if (!session?.user) {
    redirect("/login");
  }

  const sql = getDb();

  // Check if user is admin
  const [user] = await sql`
    SELECT role FROM users WHERE id = ${session.user.id}
  `;

  if (!user || !["admin", "super_admin"].includes(user.role)) {
    redirect("/projects");
  }

  return (
    <DashboardLayout>
      <div className="p-8 max-w-6xl mx-auto">
        <div className="mb-8">
          <h1 className="text-4xl font-bold text-gray-900">Settings</h1>
          <p className="text-gray-600 mt-2">
            Manage global application settings
          </p>
        </div>

        <div className="space-y-8">
          <div id="organization">
            <h2 className="text-2xl font-semibold mb-4">Organization</h2>
            <OrganizationSettings />
          </div>

          <div id="docs-sites">
            <h2 className="text-2xl font-semibold mb-4">Docs Sites</h2>
            <DocsSitesSettings />
          </div>

          <div>
            <h2 className="text-2xl font-semibold mb-4">AI Configuration</h2>
            <AISettings />
          </div>

          <div id="editorial">
            <h2 className="text-2xl font-semibold mb-4">
              Documentation Guidelines
            </h2>
            <EditorialGuidelinesSettings />
          </div>

          <div id="github">
            <h2 className="text-2xl font-semibold mb-4">GitHub Integration</h2>
            <GitHubSettings />
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
}

export const dynamic = "force-dynamic";
