import assert from "node:assert/strict";
import test from "node:test";
import {
	assertActorScope,
	deleteRedirectList,
	DomainError,
	findRedirectLoop,
	findSection,
	insertDocument,
	normalizeNavigation,
	prepareRedirects,
	RedirectValidationError,
	removeDocument,
	replaceRedirects,
	resolveDotSegments,
	safeSlugSegment,
	sectionPrefix,
	sectionStateFingerprint,
	upsertRedirectList,
	validateBlocks,
} from "../src/index.js";
import type { Block } from "../src/index.js";

test("inserts documents at exact beginning, middle, and end", () => {
	const nav = normalizeNavigation({
		title: "Docs",
		version: "1",
		routes: [
			{
				title: "A",
				slug: "a",
				children: [
					{ id: "1", title: "One" },
					{ id: "3", title: "Three" },
				],
			},
		],
	});
	const section = nav.routes[0];
	assert.equal(
		insertDocument(
			nav,
			section,
			{ id: "0", title: "Zero" },
			{ position: 0 },
		),
		0,
	);
	assert.equal(
		insertDocument(
			nav,
			section,
			{ id: "2", title: "Two" },
			{ beforeDocumentId: "3" },
		),
		2,
	);
	assert.equal(insertDocument(nav, section, { id: "4", title: "Four" }), 4);
	assert.deepEqual(
		section.children?.map((c) => c.id),
		["0", "1", "2", "3", "4"],
	);
	assert.deepEqual(
		section.children?.map((c) => c.orderIndex),
		[0, 1, 2, 3, 4],
	);
});

test("removes by stable id and collapses redirect chains", () => {
	const nav = normalizeNavigation({
		routes: [
			{ title: "A", children: [{ id: "x", title: "X", slug: "a/x" }] },
		],
	});
	removeDocument(nav, "x");
	assert.deepEqual(nav.routes[0].children, []);
	assert.deepEqual(
		replaceRedirects(
			[{ from: "/old", to: "/a/x" }],
			[{ oldSlug: "a/x", newSlug: "b/x" }],
		),
		[
			{ from: "/old", to: "/b/x" },
			{ from: "/a/x", to: "/b/x" },
		],
	);
});

test("scope policy fails closed except trusted in-process web actors", () => {
	assert.throws(
		() =>
			assertActorScope(
				{ userId: "u", transport: "stdio", scopes: [] },
				"docs:read",
			),
		DomainError,
	);
	assert.throws(
		() =>
			assertActorScope({ userId: "u", transport: "stdio" }, "docs:read"),
		DomainError,
	);
	assert.doesNotThrow(() =>
		assertActorScope({ userId: "u", transport: "web" }, "docs:read"),
	);
});

test("canonical slugs reject traversal, whitespace, case and repeated separators", () => {
	assert.equal(safeSlugSegment("safe-topic-2"), "safe-topic-2");
	for (const unsafe of [
		"../topic",
		"Bad-Slug",
		"bad slug",
		"bad--slug",
		"topic/child",
	])
		assert.throws(() => safeSlugSegment(unsafe));
});

test("category sections derive authority from child ids and slug prefixes", () => {
	const nav = normalizeNavigation({
		routes: [
			{
				id: "category",
				title: "Category",
				children: [
					{ id: "doc", title: "Doc", slug: "actual-prefix/topic" },
				],
			},
		],
	});
	const section = findSection(nav, "actual-prefix");
	assert.equal(section?.id, "category");
	assert.equal(sectionPrefix(section!), "actual-prefix");
});

test("confirmation state changes with navigation or affected document set", () => {
	const nav = { routes: [{ id: "s", children: [{ id: "a" }] }] };
	const first = sectionStateFingerprint(nav, [{ id: "a", slug: "s/a" }]);
	assert.notEqual(
		first,
		sectionStateFingerprint(
			{ routes: [{ id: "s", children: [{ id: "a" }, { id: "b" }] }] },
			[{ id: "a", slug: "s/a" }],
		),
	);
	assert.notEqual(
		first,
		sectionStateFingerprint(nav, [
			{ id: "a", slug: "s/a" },
			{ id: "b", slug: "s/b" },
		]),
	);
});

test("BlockNote input enforces count, nesting and serialized-size bounds", () => {
	assert.doesNotThrow(() =>
		validateBlocks([
			{
				id: "a",
				type: "paragraph",
				content: [{ type: "text", text: "ok" }],
			},
		]),
	);
	assert.throws(() =>
		validateBlocks(
			Array.from({ length: 501 }, (_, i) => ({
				id: String(i),
				type: "paragraph",
			})),
		),
	);
	let nested: Block = { id: "leaf", type: "paragraph" };
	for (let i = 0; i < 11; i++)
		nested = { id: String(i), type: "paragraph", children: [nested] };
	assert.throws(() => validateBlocks([nested]));
});

test("prepareRedirects normalizes, dedupes and rejects unsafe paths", () => {
	assert.deepEqual(
		prepareRedirects([
			{ from: " /old?x=1#top ", to: "/new#section" },
			{ from: "/a", to: "/b" },
			{ from: "/a/", to: "/c" },
		]),
		[
			{ from: "/old", to: "/new#section" },
			{ from: "/a/", to: "/c" },
		],
	);
	assert.throws(
		() => prepareRedirects([{ from: "old", to: "/new" }]),
		RedirectValidationError,
	);
	assert.throws(() => prepareRedirects([{ from: "/old" }]), /"to"/);
});

test("findRedirectLoop detects self, direct and indirect loops", () => {
	assert.equal(
		findRedirectLoop([
			{ from: "/a", to: "/b" },
			{ from: "/b", to: "/c" },
		]),
		null,
	);
	assert.deepEqual(findRedirectLoop([{ from: "/a", to: "/a/?q#h" }]), [
		"/a",
		"/a",
	]);
	assert.deepEqual(
		findRedirectLoop([
			{ from: "/x", to: "/a" },
			{ from: "/a", to: "/b" },
			{ from: "/b", to: "/c" },
			{ from: "/c/", to: "/a" },
		]),
		["/a", "/b", "/c", "/a"],
	);
	assert.throws(
		() =>
			prepareRedirects([
				{ from: "/a", to: "/b" },
				{ from: "/b", to: "/a" },
			]),
		(error: unknown) =>
			error instanceof RedirectValidationError &&
			/loop: \/a → \/b → \/a/.test(error.message),
	);
});

test("upsertRedirectList merges by from and blocks loops against stored data", () => {
	const stored = [
		{ from: "/one", to: "/uno" },
		{ from: "/two", to: "/dos" },
	];
	const result = upsertRedirectList(stored, [
		{ from: "/two/", to: "/zwei" },
		{ from: "/three", to: "/tres" },
	]);
	assert.deepEqual(result.redirects, [
		{ from: "/one", to: "/uno" },
		{ from: "/two/", to: "/zwei" },
		{ from: "/three", to: "/tres" },
	]);
	assert.deepEqual(result.added, [{ from: "/three", to: "/tres" }]);
	assert.deepEqual(result.updated, [{ from: "/two/", to: "/zwei" }]);
	assert.throws(
		() => upsertRedirectList(stored, [{ from: "/uno", to: "/one" }]),
		/loop/,
	);
	// A malformed legacy row does not block unrelated changes.
	assert.equal(
		upsertRedirectList([{ from: "legacy", to: "/x" }], [
			{ from: "/y", to: "/z" },
		]).redirects.length,
		2,
	);
});

test("deleteRedirectList removes matches and reports missing paths", () => {
	const result = deleteRedirectList(
		[
			{ from: "/a", to: "/b" },
			{ from: "/c", to: "/d" },
		],
		["/a/", "/missing"],
	);
	assert.deepEqual(result.redirects, [{ from: "/c", to: "/d" }]);
	assert.deepEqual(result.removed, [{ from: "/a", to: "/b" }]);
	assert.deepEqual(result.notFound, ["/missing"]);
});

test("resolveDotSegments matches browser URL resolution", () => {
	for (const [input, expected] of [
		["/b/../a", "/a"],
		["/b/%2e%2e/a", "/a"],
		["/b/.%2E/a", "/a"],
		["/b/%2E./a", "/a"],
		["/a/./b", "/a/b"],
		["/a/%2e/", "/a/"],
		["/a/.", "/a/"],
		["/a/..", "/"],
		["/../../a", "/a"],
		["/b\\..\\a", "/a"],
		["/a/.../b", "/a/.../b"],
		["/plain/path/", "/plain/path/"],
	]) {
		assert.equal(resolveDotSegments(input), expected, input);
		assert.equal(new URL(input, "http://x.invalid").pathname, expected);
	}
});

test("loop detection resolves dot segments and ignores off-site targets", () => {
	for (const to of ["/b/../a", "/b/%2e%2e/a", "/x/./../a/", "/b\\..\\a"])
		assert.throws(
			() => prepareRedirects([{ from: "/a", to }]),
			/loop/,
			to,
		);
	assert.throws(
		() =>
			prepareRedirects([
				{ from: "/a", to: "/c/../b" },
				{ from: "/b", to: "/a/./" },
			]),
		/loop/,
	);
	// "//host" leaves the site, so it is never part of a loop.
	assert.deepEqual(
		prepareRedirects([
			{ from: "/a", to: "//a" },
			{ from: "/b", to: "//b/../b" },
		]),
		[
			{ from: "/a", to: "//a" },
			{ from: "/b", to: "//b/../b" },
		],
	);
});

test("stored from has dot segments resolved so it can match requests", () => {
	assert.deepEqual(
		prepareRedirects([
			{ from: "/old/../moved?x=1", to: "/new/../kept#h" },
			{ from: "/x/%2e%2e/moved/", to: "/latest" },
		]),
		[{ from: "/moved/", to: "/latest" }],
	);
	assert.deepEqual(
		prepareRedirects([{ from: "/old/../moved", to: "/new/../kept#h" }]),
		[{ from: "/moved", to: "/new/../kept#h" }],
	);
	assert.deepEqual(
		deleteRedirectList([{ from: "/moved", to: "/x" }], ["/a/../moved"])
			.removed,
		[{ from: "/moved", to: "/x" }],
	);
});
