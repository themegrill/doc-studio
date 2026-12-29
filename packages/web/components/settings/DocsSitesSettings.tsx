"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Loader2, Rocket } from "lucide-react";
import {
  isInProgress,
  sitesToDeploy,
  type DocsSite,
  type SiteDeployment,
} from "@/lib/docs-sites";

const POLL_MS = 5000;

const BADGES = {
  gray: "bg-gray-50 text-gray-600 border-gray-200",
  yellow: "bg-yellow-50 text-yellow-700 border-yellow-200",
  green: "bg-green-50 text-green-700 border-green-200",
  red: "bg-red-50 text-red-700 border-red-200",
};

function siteStatus(site: DocsSite, isStarting: boolean): { label: string; color: keyof typeof BADGES } {
  if (isStarting) return { label: "Starting", color: "yellow" };
  if (!site.canDeploy) return { label: "Waiting for DNS", color: "gray" };
  switch (site.deployment?.state) {
    case undefined:
      return { label: "No deployment found", color: "gray" };
    case "QUEUED":
    case "INITIALIZING":
      return { label: "Queued", color: "yellow" };
    case "BUILDING":
      return { label: "Building", color: "yellow" };
    case "READY":
      return site.isLatestCode === false
        ? { label: "Older code", color: "yellow" }
        : { label: site.isLatestCode ? "Up to date" : "Deployed", color: "green" };
    case "ERROR":
      return { label: "Failed", color: "red" };
    case "CANCELED":
      return { label: "Canceled", color: "gray" };
    default:
      return { label: "Unknown", color: "gray" };
  }
}

export function DocsSitesSettings() {
  const [sites, setSites] = useState<DocsSite[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [starting, setStarting] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});

  const load = useCallback(
    () =>
      fetch("/api/settings/docs-sites")
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((data: { configured: boolean; sites: DocsSite[] }) => {
          setConfigured(data.configured);
          setSites(data.sites);
          setLoadFailed(false);
        })
        .catch(() => setLoadFailed(true)),
    [],
  );

  useEffect(() => {
    load();
  }, [load]);

  const setDeployment = (slug: string, deployment: SiteDeployment) =>
    setSites(
      (prev) =>
        prev?.map((s) => (s.slug === slug ? { ...s, deployment, isLatestCode: null } : s)) ?? null,
    );

  // While anything is building, ask about those deployments until they finish.
  useEffect(() => {
    const building = sites?.filter((s) => isInProgress(s.deployment)) ?? [];
    if (building.length === 0) return;

    const timer = setTimeout(async () => {
      const updates = await Promise.all(
        building.map(async (s) => {
          const latest: SiteDeployment | null = await fetch(
            `/api/projects/${s.slug}/domain/deploy?id=${s.deployment!.id}`,
          )
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null);
          return { slug: s.slug, id: s.deployment!.id, state: latest?.state };
        }),
      );
      // A new array every time, so a failed check is retried on the next tick.
      setSites(
        (prev) =>
          prev?.map((s) => {
            const u = updates.find((x) => x.slug === s.slug && x.id === s.deployment?.id);
            return u?.state ? { ...s, deployment: { ...s.deployment!, state: u.state } } : s;
          }) ?? null,
      );
      if (updates.every((u) => u.state && !isInProgress({ state: u.state } as SiteDeployment))) {
        load();
      }
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [sites, load]);

  const deploy = async (slugs: string[]) => {
    setStarting((prev) => new Set([...prev, ...slugs]));
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([s]) => !slugs.includes(s))));

    // Each site is its own request, so one failure doesn't stop the rest.
    await Promise.all(
      slugs.map(async (slug) => {
        try {
          const res = await fetch(`/api/projects/${slug}/domain/deploy`, { method: "POST" });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error ?? "Failed to start the deployment");
          setDeployment(slug, data.deployment);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Failed to start the deployment";
          setErrors((prev) => ({ ...prev, [slug]: message }));
        } finally {
          setStarting((prev) => new Set([...prev].filter((s) => s !== slug)));
        }
      }),
    );
  };

  const ready = sitesToDeploy(sites ?? []).filter((s) => !starting.has(s.slug));
  const isBusy = starting.size > 0 || !!sites?.some((s) => isInProgress(s.deployment));

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2">
            <Rocket className="h-5 w-5" />
            Deploy docs sites
          </CardTitle>
          <CardDescription>
            Merging code to main updates DocStudio only. Deploy the docs sites here to give them the
            same code. Article and settings changes don&apos;t need a deploy.
          </CardDescription>
        </div>

        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button className="shrink-0" disabled={!configured || ready.length === 0}>
              {isBusy ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <Rocket className="h-4 w-4 mr-2" />
              )}
              Deploy all
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Deploy {ready.length} docs {ready.length === 1 ? "site" : "sites"}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                This puts the latest code live on {ready.map((s) => s.name).join(", ")}. Each site
                stays online while it builds.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => deploy(ready.map((s) => s.slug))}>
                Deploy all
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardHeader>

      <CardContent>
        {!configured && (
          <div className="text-sm text-red-700 mb-4">
            Vercel isn&apos;t connected on this server, so docs sites can&apos;t be deployed. Set
            VERCEL_API_TOKEN to connect it.
          </div>
        )}
        {loadFailed && (
          <div className="flex items-center gap-3 text-sm text-red-700">
            Couldn&apos;t load the docs sites.
            <Button variant="outline" size="sm" onClick={load}>
              Try again
            </Button>
          </div>
        )}
        {!sites && !loadFailed && <Loader2 className="h-5 w-5 animate-spin text-gray-400" />}
        {sites?.length === 0 && (
          <p className="text-sm text-gray-600">
            No project has a docs domain yet. Add one in a project&apos;s settings, on the Deploy tab.
          </p>
        )}

        {!!sites?.length && (
          <ul className="divide-y">
            {sites.map((site) => {
              const isStarting = starting.has(site.slug);
              const isWorking = isStarting || isInProgress(site.deployment);
              const status = siteStatus(site, isStarting);
              return (
                <li key={site.slug} className="flex items-center justify-between gap-4 py-3">
                  <div className="min-w-0">
                    <Link
                      href={`/projects/${site.slug}/settings`}
                      className="font-medium text-gray-900 hover:underline"
                    >
                      {site.name}
                    </Link>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {site.domain}
                      {site.deployment &&
                        ` · Last deploy ${new Date(site.deployment.createdAt).toLocaleString([], {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}`}
                    </p>
                    {errors[site.slug] && (
                      <div role="alert" className="text-xs text-red-700 mt-1">
                        {errors[site.slug]}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      className={`px-2 py-0.5 rounded-full border text-xs font-medium ${BADGES[status.color]}`}
                    >
                      {status.label}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Deploy ${site.name}`}
                      disabled={!configured || !site.canDeploy || isWorking}
                      onClick={() => deploy([site.slug])}
                    >
                      {isWorking ? <Loader2 className="h-4 w-4 animate-spin" /> : "Deploy"}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
