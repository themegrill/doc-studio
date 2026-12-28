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
 * Tiptap's Link mark, which BlockNote uses, puts `nofollow noreferrer` on every
 * link by default. That is right for other sites but not for the project's own
 * pages, so remove both from links to `websiteLink`'s domain and its subdomains,
 * and from links within the docs. All other links are left untouched.
 */
export function followOwnSiteLinks(html: string, websiteLink?: string): string {
	const ownHost = parseHost(websiteLink);

	return html.replace(/<a\s(?:"[^"]*"|'[^']*'|[^"'>])*>/g, (tag) => {
		const href = /\shref="([^"]*)"/.exec(tag)?.[1];
		if (!href) return tag;

		const isDocsPath = /^(?:#|\/(?!\/))/.test(href);
		const host = parseHost(href);
		const isOwnSite =
			!!ownHost &&
			!!host &&
			(host === ownHost || host.endsWith(`.${ownHost}`));
		if (!isDocsPath && !isOwnSite) return tag;

		return tag.replace(/\srel="([^"]*)"/, (_match, rel: string) => {
			const kept = rel
				.split(/\s+/)
				.filter((token) => token && !DROPPED_REL_TOKENS.has(token));
			return kept.length ? ` rel="${kept.join(" ")}"` : "";
		});
	});
}
