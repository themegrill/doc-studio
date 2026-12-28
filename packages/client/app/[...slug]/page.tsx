import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import DocRenderer from "@/components/docs/DocRenderer";
import SectionPage from "@/components/docs/SectionPage";
import { getDoc, getNavigation, getOrganization, getProject, PROJECT_SLUG } from "@/lib/api";
import type { DocContent, Navigation, Organization, Project } from "@/lib/api";
import { stripTitleHTML } from "@/lib/parse-title-badges";
import type { BreadcrumbItem } from "@/components/docs/Breadcrumb";
import { buildDocJsonLd } from "@/lib/json-ld";
import { getRelatedDocs } from "@/lib/related-docs";
import RelatedDocs from "@/components/docs/RelatedDocs";
import {
  buildCanonicalUrl,
  buildRobotsContent,
  buildSocialImage,
  getSectionTitle,
  stripHtml,
  toAbsoluteUrl,
  toIsoDate,
  applyTitleSuffix,
} from "@/lib/seo/doc-metadata";

async function getBaseUrl(): Promise<string> {
  const h = await headers();
  const host = h.get("host");
  const protocol = h.get("x-forwarded-proto") || "http";
  return `${protocol}://${host}`;
}

function JsonLd({
  organization,
  project,
  doc,
  slug,
  breadcrumbs,
  baseUrl,
}: {
  organization: Organization | null;
  project: Project | null;
  doc: DocContent;
  slug: string;
  breadcrumbs: BreadcrumbItem[];
  baseUrl: string;
}) {
  const jsonLd = buildDocJsonLd({ baseUrl, organization, project, doc, slug, breadcrumbs });
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
    />
  );
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}): Promise<Metadata> {
  const resolvedParams = await params;
  const slug = resolvedParams.slug.join("/");

  const [doc, project, organization, navigation, baseUrl] = await Promise.all([
    getDoc(slug),
    getProject(),
    getOrganization(),
    getNavigation(),
    getBaseUrl(),
  ]);

  if (!doc) return {};

  const seo = doc.seo || {};
  const title = stripHtml(seo.metaTitle || doc.title);
  const description =
    stripHtml(seo.metaDescription || doc.description || project?.description) || undefined;
  const canonicalUrl =
    toAbsoluteUrl(seo.canonicalUrl, baseUrl) || buildCanonicalUrl(baseUrl, slug);
  const sectionTitle = getSectionTitle(navigation?.routes, slug);
  const image = buildSocialImage(seo, project, organization, title, baseUrl);
  const publishedTime = toIsoDate(doc.createdAt);
  const modifiedTime = toIsoDate(doc.updatedAt);

  // The site-name suffix the guideline calls a "smart tag" (DOCSTUDIO-45 §4.4).
  // Applied to the document title only — Open Graph carries the site name
  // separately via `siteName`, so appending it there too would duplicate it.
  const titleSuffix =
    project?.settings?.editorialGuidelines?.metaTitle?.suffix;

  return {
    title: applyTitleSuffix(title, titleSuffix),
    description,
    robots: buildRobotsContent(seo),
    alternates: { canonical: canonicalUrl },
    openGraph: {
      title: stripHtml(seo.ogTitle || title),
      description: stripHtml(seo.ogDescription || description),
      type: "article",
      url: canonicalUrl,
      locale: "en_US",
      siteName: stripHtml(project?.name),
      ...(sectionTitle && { section: sectionTitle }),
      ...(publishedTime && { publishedTime }),
      ...(modifiedTime && { modifiedTime }),
      ...(image && { images: [image] }),
    },
    twitter: {
      card: seo.twitterCard || (image ? "summary_large_image" : "summary"),
      title: stripHtml(seo.ogTitle || title),
      description: stripHtml(seo.ogDescription || description),
      ...(image && { images: [image.url] }),
    },
  };
}

function buildBreadcrumbs(
  slug: string,
  navigation: Navigation | null,
  docTitle: string
): BreadcrumbItem[] {
  const crumbs: BreadcrumbItem[] = [{ title: "Home", href: "/" }];

  if (navigation && slug.includes("/")) {
    const sectionSlug = slug.split("/")[0];
    const sectionPath = `/docs/${sectionSlug}`;

    const section = navigation.routes.find((route) => {
      if (route.path === sectionPath || route.slug === sectionSlug) return true;
      if (
        route.children?.some((c) => {
          const childSlug = c.path?.replace(/^\/docs\//, "") ?? c.slug ?? "";
          return childSlug.startsWith(sectionSlug + "/") || childSlug === sectionSlug;
        })
      )
        return true;
      const titleSlug = route.title
        .toLowerCase()
        .replace(/<[^>]*>/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      return titleSlug === sectionSlug;
    });

    if (section) {
      crumbs.push({
        title: stripTitleHTML(section.title),
        href: `/${sectionSlug}`,
      });
    }
  }

  crumbs.push({ title: stripTitleHTML(docTitle) }); // active — no href
  return crumbs;
}

export default async function DocPage({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}) {
  const resolvedParams = await params;
  const slug = resolvedParams.slug.join("/");

  // Always fetch navigation — needed for section check and breadcrumbs
  const [navigation, project, organization, baseUrl] = await Promise.all([
    getNavigation(),
    getProject(),
    getOrganization(),
    getBaseUrl(),
  ]);

  // For single-segment slugs, check if it matches a navigation section first.
  // Section pages take priority over documents with the same slug.
  if (!slug.includes("/")) {
    const sectionPath = `/docs/${slug}`;

    const section = navigation?.routes?.find((route) => {
      if (route.path === sectionPath) return true;
      if (route.children && route.children.length > 0) {
        if (route.children.some((c) => c.path?.startsWith(`/docs/${slug}/`))) return true;
        const firstChildPath = route.children[0].path;
        if (firstChildPath === sectionPath) return true;
      }
      const titleSlug = route.title
        .toLowerCase()
        .replace(/<[^>]*>/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      return titleSlug === slug;
    });

    if (section) {
      const rawChildren = section.children ?? [];
      const [sectionDoc, ...childDocResults] = await Promise.all([
        getDoc(slug),
        ...rawChildren.map(async (child) => {
          const childSlug = child.path?.replace(/^\/docs\//, "") ?? child.slug ?? "";
          const doc = childSlug ? await getDoc(childSlug) : null;
          if (!doc) return null;
          return {
            id: child.id ?? child.slug ?? child.path ?? "",
            title: child.title,
            slug: childSlug,
            description: doc.description,
          };
        }),
      ]);

      const publishedChildren = childDocResults.filter((d) => d !== null);

      return (
        <>
          {sectionDoc && (
            <>
              <JsonLd
                organization={organization}
                project={project}
                doc={sectionDoc}
                slug={slug}
                breadcrumbs={buildBreadcrumbs(slug, navigation, sectionDoc.title)}
                baseUrl={baseUrl}
              />
              <DocRenderer
                doc={sectionDoc}
                slug={slug}
                projectSlug={PROJECT_SLUG}
                project={project}
                breadcrumbs={buildBreadcrumbs(slug, navigation, sectionDoc.title)}
              />
            </>
          )}
          <SectionPage
            projectSlug={PROJECT_SLUG}
            sectionSlug={slug}
            sectionTitle={section.title}
            hideTitle={!!sectionDoc}
            childDocs={publishedChildren}
          />
        </>
      );
    }
  }

  // Fall back to document rendering
  const doc = await getDoc(slug);

  if (doc) {
    return (
      <>
        <JsonLd
          organization={organization}
          project={project}
          doc={doc}
          slug={slug}
          breadcrumbs={buildBreadcrumbs(slug, navigation, doc.title)}
          baseUrl={baseUrl}
        />
        <DocRenderer
          doc={doc}
          slug={slug}
          projectSlug={PROJECT_SLUG}
          project={project}
          breadcrumbs={buildBreadcrumbs(slug, navigation, doc.title)}
        />
        <RelatedDocs docs={getRelatedDocs(navigation?.routes, slug)} />
      </>
    );
  }

  notFound();
}

export const dynamic = "force-dynamic";
