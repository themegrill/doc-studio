/** Rules for the Docs Sites section in Settings. No I/O here, so they can be tested. */

export interface SiteDeployment {
  id: string;
  url: string | null;
  state: string;
  createdAt: string;
}

export interface DocsSite {
  slug: string;
  name: string;
  domain: string;
  /** False until the domain's DNS is verified: the site can't be deployed yet. */
  canDeploy: boolean;
  /** Newest production deployment. Null if there is none, or Vercel couldn't be read. */
  deployment: SiteDeployment | null;
  /** Whether that deployment runs the same commit as this app. Null when unknown. */
  isLatestCode: boolean | null;
}

const IN_PROGRESS = new Set(["QUEUED", "INITIALIZING", "BUILDING"]);

export function isInProgress(deployment: SiteDeployment | null): boolean {
  return !!deployment && IN_PROGRESS.has(deployment.state);
}

/** Same rule as the Deploy button on a project's own Deploy tab. */
export function canDeployDomain(status: string | undefined): boolean {
  return status === "verified" || status === "active";
}

/** Sites that "Deploy all" starts: ready ones that aren't already building. */
export function sitesToDeploy(sites: DocsSite[]): DocsSite[] {
  return sites.filter((s) => s.canDeploy && !isInProgress(s.deployment));
}

interface VercelListedDeployment {
  uid: string;
  url?: string | null;
  state?: string;
  readyState?: string;
  created: number;
  meta?: { githubCommitSha?: string };
}

/** Reads the newest item of Vercel's deployment list for one project. */
export function readLatestDeployment(
  listed: VercelListedDeployment | undefined,
  currentCommit: string | undefined,
): Pick<DocsSite, "deployment" | "isLatestCode"> {
  if (!listed) return { deployment: null, isLatestCode: null };

  const deployment = {
    id: listed.uid,
    url: listed.url ? `https://${listed.url}` : null,
    state: listed.readyState ?? listed.state ?? "UNKNOWN",
    createdAt: new Date(listed.created).toISOString(),
  };
  const commit = listed.meta?.githubCommitSha;
  const isLatestCode =
    deployment.state === "READY" && commit && currentCommit
      ? commit === currentCommit
      : null;
  return { deployment, isLatestCode };
}
