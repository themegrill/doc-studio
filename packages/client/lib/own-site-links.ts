import { getDomain } from "tldts";

/** Tokens that stop search engines counting a link, or hide where a visit came from. */
const DROPPED_REL_TOKENS = new Set(["nofollow", "noreferrer"]);

function parseHost(url: string | undefined): string | null {
	if (!url) return null;
	try {
		const { protocol, hostname } = new URL(url);
		if (protocol !== "http:" && protocol !== "https:") return null;
		return hostname.replace(/^www\./, "");
	} catch {
		return null;
	}
}

/**
 * Domains that count as the project's own site. The docs address is enough for
 * most projects (docs.example.com -> example.com), so nothing has to be set up.
 * `siteLinks` covers docs that live on a different domain from the main site.
 *
 * Private suffixes are on so that a shared host such as my-docs.vercel.app
 * resolves to itself, not to every site on vercel.app.
 */
export function getOwnHosts(
	docsHost: string | null | undefined,
	siteLinks: (string | undefined)[] = [],
): string[] {
	const docsDomain = docsHost
		? getDomain(docsHost, { allowPrivateDomains: true })
		: null;
	const hosts = [docsDomain, ...siteLinks.map(parseHost)];
	return [...new Set(hosts.filter((host): host is string => !!host))];
}

/**
 * Tiptap's Link mark, which BlockNote uses, puts `nofollow noreferrer` on every
 * link by default. That is right for other sites but not for the project's own
 * pages, so remove both from links to `ownHosts` and their subdomains, and from
 * links within the docs. All other links are left untouched.
 */
export function followOwnSiteLinks(html: string, ownHosts: string[]): string {
	return html.replace(/<a\s(?:"[^"]*"|'[^']*'|[^"'>])*>/g, (tag) => {
		const href = /\shref="([^"]*)"/.exec(tag)?.[1];
		if (!href) return tag;

		const isDocsPath = /^(?:#|\/(?!\/))/.test(href);
		const host = parseHost(href);
		const isOwnSite =
			!!host &&
			ownHosts.some((own) => host === own || host.endsWith(`.${own}`));
		if (!isDocsPath && !isOwnSite) return tag;

		return tag.replace(/\srel="([^"]*)"/, (_match, rel: string) => {
			const kept = rel
				.split(/\s+/)
				.filter((token) => token && !DROPPED_REL_TOKENS.has(token));
			return kept.length ? ` rel="${kept.join(" ")}"` : "";
		});
	});
}
