import assert from "node:assert/strict";
import { test } from "node:test";
import { followOwnSiteLinks } from "./own-site-links";

const REL = "noopener noreferrer nofollow";
const link = (href: string, rel = REL) =>
	`<a target="_blank" rel="${rel}" href="${href}">x</a>`;
const SITE = "https://www.example.com/";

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

test("only cleans docs links when the website link is missing or invalid", () => {
	const own = link("https://example.com/");
	for (const site of [undefined, "", "example"]) {
		assert.equal(followOwnSiteLinks(own, site), own);
		assert.equal(
			followOwnSiteLinks(link("/a/"), site),
			link("/a/", "noopener"),
		);
	}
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
