import assert from "node:assert/strict";
import { test } from "node:test";
import { followOwnSiteLinks, getOwnHosts } from "./own-site-links";

const REL = "noopener noreferrer nofollow";
const link = (href: string, rel = REL) =>
	`<a target="_blank" rel="${rel}" href="${href}">x</a>`;
const SITE = getOwnHosts(null, ["https://www.example.com/"]);

test("works out the project's site from the docs address alone", () => {
	for (const [docsHost, expected] of [
		["docs.example.com", ["example.com"]],
		["help.example.co.uk", ["example.co.uk"]],
		["docs.example.com:443", ["example.com"]],
		["my-docs.vercel.app", ["my-docs.vercel.app"]],
		["localhost:3001", []],
		["127.0.0.1:3001", []],
		[null, []],
	] as const) {
		assert.deepEqual(getOwnHosts(docsHost), expected, String(docsHost));
	}
});

test("adds site links from project settings and skips missing or invalid ones", () => {
	assert.deepEqual(
		getOwnHosts("docs.example.com", [
			"https://www.example.com/",
			undefined,
			"",
			"example",
			"https://product.test/pricing/",
		]),
		["example.com", "product.test"],
	);
});

test("cleans links to the project's own domain and subdomains", () => {
	for (const href of [
		"https://example.com/features/a/?x=1&amp;y=2",
		"http://example.com",
		"https://www.example.com/",
		"https://docs.example.com/a/",
		"/getting-started/",
		"#section",
	]) {
		assert.equal(
			followOwnSiteLinks(link(href), SITE),
			link(href, "noopener"),
			href,
		);
	}
});

test("leaves other sites untouched, including lookalike domains", () => {
	for (const href of [
		"https://cloudflare.com/",
		"https://notexample.com/",
		"https://example.com.evil.test/",
		"https://evil.test/?u=https://example.com/",
		"//cloudflare.com/",
		"mailto:hi@example.com",
		"",
	]) {
		assert.equal(followOwnSiteLinks(link(href), SITE), link(href), href);
	}
});

test("only cleans docs links when no own site is known", () => {
	const own = link("https://example.com/");
	assert.equal(followOwnSiteLinks(own, []), own);
	assert.equal(followOwnSiteLinks(link("/a/"), []), link("/a/", "noopener"));
});

test("handles several links and leaves the surrounding HTML alone", () => {
	const other = link("https://other.test/");
	const code = "<code>&lt;a rel=\"nofollow\" href=\"/a/\"&gt;</code>";
	assert.equal(
		followOwnSiteLinks(
			`<p>${link("https://example.com/")}${other}</p>${code}<abbr rel="nofollow">y</abbr>`,
			SITE,
		),
		`<p>${link("https://example.com/", "noopener")}${other}</p>${code}<abbr rel="nofollow">y</abbr>`,
	);
});
