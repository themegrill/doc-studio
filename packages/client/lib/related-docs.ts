import type { NavRoute } from "@/lib/api";
import { stripTitleHTML } from "@/lib/parse-title-badges";

export interface RelatedDoc {
  slug: string;
  title: string;
}

export const MAX_RELATED_DOCS = 6;

function routeSlug(route: NavRoute): string {
  return (
    route.path?.replace(/^\/docs\//, "").replace(/^\/+|\/+$/g, "") ||
    route.slug?.replace(/^\/+|\/+$/g, "") ||
    ""
  );
}

/** Finds the nav entry whose children include `slug`, searching the whole tree. */
function findParent(routes: NavRoute[], slug: string): NavRoute | undefined {
  for (const route of routes) {
    const children = route.children ?? [];
    if (children.some((child) => routeSlug(child) === slug)) return route;
    const nested = findParent(children, slug);
    if (nested) return nested;
  }
  return undefined;
}

/**
 * Other docs in the same section as `slug`, starting with the ones that follow
 * it in the sidebar order and wrapping around to the start of the section. This
 * gives every article a set of in-content links to its neighbours, rather than
 * relying on the sidebar alone.
 */
export function getRelatedDocs(
  routes: NavRoute[] | undefined,
  slug: string,
  limit = MAX_RELATED_DOCS
): RelatedDoc[] {
  const target = slug.replace(/^\/+|\/+$/g, "");
  const parent = findParent(routes ?? [], target);
  if (!parent?.children?.length) return [];

  const siblings = parent.children
    .map((child) => ({ slug: routeSlug(child), title: stripTitleHTML(child.title).trim() }))
    .filter((doc) => doc.slug && doc.title);

  const index = siblings.findIndex((doc) => doc.slug === target);
  const ordered = index >= 0
    ? [...siblings.slice(index + 1), ...siblings.slice(0, index)]
    : siblings;

  const seen = new Set<string>([target]);
  const related: RelatedDoc[] = [];
  for (const doc of ordered) {
    if (seen.has(doc.slug)) continue;
    seen.add(doc.slug);
    related.push(doc);
    if (related.length >= limit) break;
  }
  return related;
}
