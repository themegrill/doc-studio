import type { NavRoute, Organization, Project, SeoData } from "@/lib/api";
import { stripTitleHTML } from "@/lib/parse-title-badges";

export type SocialImage = {
  url: string;
  secureUrl: string;
  width: number;
  height: number;
  alt: string;
  type: string;
};

export function stripHtml(value?: string | null): string {
  if (!value) return "";
  return stripTitleHTML(value).replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}

export function toIsoDate(value?: string | Date | null): string | undefined {
  if (!value) return undefined;
  if (value instanceof Date) return value.toISOString();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function toAbsoluteUrl(url: string | undefined, baseUrl: string): string | undefined {
  if (!url?.trim()) return undefined;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return new URL(trimmed.startsWith("/") ? trimmed : `/${trimmed}`, baseUrl).toString();
}

/**
 * Absolute URL for a doc slug, with the trailing slash the site serves
 * (`trailingSlash: true` in next.config). Canonicals, the sitemap and internal
 * links must all use this form; the slash-less URL only 308-redirects to it.
 */
export function buildDocUrl(baseUrl: string, slug: string): string {
  const clean = slug.replace(/^\/+|\/+$/g, "");
  return new URL(clean ? `/${clean}/` : "/", baseUrl).toString();
}

export function buildCanonicalUrl(baseUrl: string, slug: string): string {
  return buildDocUrl(baseUrl, slug);
}

function inferImageType(url: string): string {
  const cleanUrl = url.split("?")[0].toLowerCase();
  if (cleanUrl.endsWith(".png")) return "image/png";
  if (cleanUrl.endsWith(".webp")) return "image/webp";
  if (cleanUrl.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

export function buildSocialImage(
  seo: SeoData,
  project: Project | null,
  organization: Organization | null,
  title: string,
  baseUrl: string
): SocialImage | undefined {
  const metadata = project?.metadata || {};
  const rawImage =
    seo.ogImage ||
    (typeof metadata.ogImage === "string" ? metadata.ogImage : undefined) ||
    (typeof metadata.logo === "string" ? metadata.logo : undefined) ||
    metadata.organization?.logo ||
    organization?.logo;
  const url = toAbsoluteUrl(rawImage, baseUrl);
  if (!url) return undefined;

  return {
    url,
    secureUrl: url.replace(/^http:\/\//i, "https://"),
    width: Number(metadata.ogImageWidth) || 1200,
    height: Number(metadata.ogImageHeight) || 630,
    alt: stripHtml(seo.ogImageAlt) || title,
    type: inferImageType(url),
  };
}

export function buildRobotsContent(seo: SeoData): string {
  const robots = seo.robots || {};
  return [
    robots.index === false ? "noindex" : "index",
    robots.follow === false ? "nofollow" : "follow",
    `max-snippet:${robots.maxSnippet ?? -1}`,
    `max-video-preview:${robots.maxVideoPreview ?? -1}`,
    `max-image-preview:${robots.maxImagePreview ?? "large"}`,
  ].join(", ");
}

function findSectionTitle(
  routes: NavRoute[],
  slug: string,
  parentTitle?: string
): string | undefined {
  for (const route of routes) {
    const routeSlug = route.slug || route.path?.replace(/^\/docs\//, "");
    if (routeSlug === slug) {
      return parentTitle ? stripHtml(parentTitle) : undefined;
    }
    if (route.children?.length) {
      const childMatch = findSectionTitle(route.children, slug, route.title);
      if (childMatch !== undefined) return childMatch;
    }
  }
  return undefined;
}

export function getSectionTitle(routes: NavRoute[] | undefined, slug: string): string | undefined {
  return findSectionTitle(routes || [], slug);
}

/**
 * Append the site-name suffix to a page title (DOCSTUDIO-45 §4.4).
 *
 * The guideline describes the suffix as "added automatically via smart tag".
 * Nothing in DocStudio actually did that — the editor told writers it was being
 * appended while `generateMetadata` shipped the bare title — so this is that
 * smart tag. Configured per project, because the site name is product-specific.
 *
 * Idempotent: a writer who types the suffix anyway (the editor warns them) gets
 * it once, not twice.
 */
export function applyTitleSuffix(title: string, suffix?: string | null): string {
  const clean = (title ?? "").trim();
  const tag = (suffix ?? "").trim();
  if (!clean || !tag) return clean;
  return clean.toLowerCase().endsWith(tag.toLowerCase())
    ? clean
    : `${clean}${suffix}`;
}

/**
 * Meta description for the docs home page. Uses the project description when
 * one is set; otherwise builds one from the section names, so the home page
 * never ships the bare "Documentation" fallback from the root layout.
 */
export function buildHomeDescription(projectName: string, sections: NavRoute[]): string {
  const names = sections.map((s) => stripHtml(s.title)).filter(Boolean);
  const listed = names.slice(0, 4);
  const topics =
    listed.length === 0
      ? ""
      : ` Guides for ${listed.join(", ")}${names.length > listed.length ? ", and more" : ""}.`;
  return `Official ${projectName} documentation: setup, configuration and troubleshooting.${topics}`;
}
