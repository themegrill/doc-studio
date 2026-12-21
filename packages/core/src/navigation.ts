import type { NavRoute, Navigation, Placement } from "./types.js";

export const cleanSlug = (value: string) =>
	value.trim().replace(/^\/+|\/+$/g, "");
const slugSegmentPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function safeSlugSegment(value: string) {
	const slug = cleanSlug(value);
	if (!slugSegmentPattern.test(slug))
		throw new Error(
			"Slug must contain lowercase letters, numbers, and single hyphens only",
		);
	return slug;
}
export const routeSlug = (route: NavRoute) =>
	cleanSlug(route.slug ?? route.path?.replace(/^\/docs\//, "") ?? "");
export const sectionSlug = (route: NavRoute) => routeSlug(route).split("/")[0];

export function sectionPrefix(route: NavRoute) {
	const direct = sectionSlug(route);
	if (direct) return safeSlugSegment(direct);
	const prefixes = new Set(
		(route.children ?? [])
			.map(routeSlug)
			.filter(Boolean)
			.map((slug) => slug.split("/")[0]),
	);
	if (prefixes.size !== 1)
		throw new Error("Section has no unambiguous document slug prefix");
	return safeSlugSegment([...prefixes][0]);
}

export function normalizeNavigation(value: unknown): Navigation {
	let parsed = value;
	if (typeof parsed === "string") parsed = JSON.parse(parsed);
	if (!parsed || typeof parsed !== "object")
		return { title: "Documentation", version: "1.0", routes: [] };
	const nav = parsed as Partial<Navigation>;
	return {
		title: nav.title ?? "Documentation",
		version: nav.version ?? "1.0",
		routes: Array.isArray(nav.routes) ? nav.routes : [],
	};
}

export function findSection(nav: Navigation, slugOrId: string) {
	const ref = cleanSlug(slugOrId);
	return nav.routes.find(
		(route) =>
			route.id === slugOrId ||
			sectionSlug(route) === ref ||
			(route.children ?? []).some(
				(child) => routeSlug(child).split("/")[0] === ref,
			),
	);
}

export function sectionDocumentRefs(route: NavRoute) {
	return (route.children ?? [])
		.map((child) => ({ id: child.id, slug: routeSlug(child) }))
		.filter((ref) => ref.id || ref.slug);
}

export function removeDocument(
	nav: Navigation,
	documentId: string,
	slug?: string,
) {
	const needle = slug ? cleanSlug(slug) : undefined;
	for (const route of nav.routes) {
		route.children = (route.children ?? []).filter(
			(child) =>
				child.id !== documentId &&
				(!needle || routeSlug(child) !== needle),
		);
	}
}

export function insertDocument(
	nav: Navigation,
	section: NavRoute,
	node: NavRoute,
	placement: Placement = {},
) {
	const children = section.children ?? (section.children = []);
	let index = children.length;
	const modes = [
		placement.position !== undefined,
		!!placement.beforeDocumentId,
		!!placement.afterDocumentId,
	].filter(Boolean).length;
	if (modes > 1) throw new Error("Provide only one placement selector");
	if (placement.position !== undefined)
		index = Math.max(0, Math.min(placement.position, children.length));
	if (placement.beforeDocumentId) {
		index = children.findIndex((c) => c.id === placement.beforeDocumentId);
		if (index < 0) throw new Error("beforeDocumentId is not a sibling");
	}
	if (placement.afterDocumentId) {
		index = children.findIndex((c) => c.id === placement.afterDocumentId);
		if (index < 0) throw new Error("afterDocumentId is not a sibling");
		index += 1;
	}
	children.splice(index, 0, node);
	children.forEach((child, i) => {
		child.orderIndex = i;
	});
	return index;
}

export function replaceRedirects(
	existing: unknown,
	changes: Array<{ oldSlug: string; newSlug: string }>,
) {
	const redirects = Array.isArray(existing) ? existing : [];
	const byFrom = new Map<string, string>();
	for (const item of redirects)
		if (
			item &&
			typeof item.from === "string" &&
			typeof item.to === "string"
		)
			byFrom.set(item.from, item.to);
	for (const change of changes) {
		const from = `/${cleanSlug(change.oldSlug)}`;
		const to = `/${cleanSlug(change.newSlug)}`;
		for (const [key, value] of byFrom)
			if (value === from) byFrom.set(key, to);
		byFrom.set(from, to);
	}
	return [...byFrom]
		.filter(([from, to]) => from !== to)
		.map(([from, to]) => ({ from, to }));
}

export interface Redirect {
	from: string;
	to: string;
}

export class RedirectValidationError extends Error {
	constructor(
		message: string,
		public details?: unknown,
	) {
		super(message);
	}
}

const MAX_REDIRECT_PATH = 2_048;

/** Pathname only: drops ?query and #hash. */
const stripQueryAndHash = (value: string) => value.split("?")[0].split("#")[0];

const singleDot = new Set([".", "%2e"]);
const doubleDot = new Set(["..", ".%2e", "%2e.", "%2e%2e"]);

/**
 * Resolve "." and ".." segments (including percent-encoded ones like %2e)
 * the way browsers and `new URL()` do, so "/b/../a" becomes "/a". Like the
 * URL parser, "\\" is treated as a path separator. Expects a pathname with
 * no ?query or #hash.
 */
export function resolveDotSegments(pathname: string) {
	const segments = pathname.replace(/^[/\\]/, "").split(/[/\\]/);
	const output: string[] = [];
	segments.forEach((segment, i) => {
		const last = i === segments.length - 1;
		const lower = segment.toLowerCase();
		if (doubleDot.has(lower)) {
			output.pop();
			if (last) output.push("");
		} else if (singleDot.has(lower)) {
			if (last) output.push("");
		} else output.push(segment);
	});
	return `/${output.join("/")}`;
}

/** True for "//host…" style targets, which browsers send to another site. */
const isOffSite = (path: string) => /^[/\\]{2}/.test(path.trim());

/**
 * Key used to compare paths the way the public site resolves them:
 * query/hash ignored, dot segments resolved, and "/a" treated the same
 * as "/a/".
 */
export const redirectKey = (path: string) => {
	const pathname = resolveDotSegments(stripQueryAndHash(path.trim()));
	return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
};

function checkPath(value: unknown, field: "from" | "to", label: string) {
	if (typeof value !== "string")
		throw new RedirectValidationError(`${label}: "${field}" must be a string`);
	const path = value.trim();
	if (!path.startsWith("/"))
		throw new RedirectValidationError(
			`${label}: "${field}" must start with "/"`,
		);
	if (path.length > MAX_REDIRECT_PATH)
		throw new RedirectValidationError(
			`${label}: "${field}" is longer than ${MAX_REDIRECT_PATH} characters`,
		);
	return path;
}

/** Read stored redirects leniently, skipping malformed entries. */
export function normalizeRedirects(existing: unknown): Redirect[] {
	if (!Array.isArray(existing)) return [];
	return existing
		.filter(
			(item) =>
				item &&
				typeof item.from === "string" &&
				typeof item.to === "string",
		)
		.map((item) => ({ from: item.from as string, to: item.to as string }));
}

/**
 * Returns the first redirect loop found (e.g. ["/a", "/b", "/a"]) or null.
 * A redirect to itself counts as a loop.
 */
export function findRedirectLoop(redirects: Redirect[]): string[] | null {
	const next = new Map<string, string>();
	for (const r of redirects) {
		// A "//host" target leaves the site, so it can't be part of a loop.
		if (isOffSite(r.to)) continue;
		next.set(redirectKey(r.from), redirectKey(r.to));
	}
	const settled = new Set<string>();
	for (const start of next.keys()) {
		if (settled.has(start)) continue;
		const path: string[] = [];
		const onPath = new Map<string, number>();
		let current: string | undefined = start;
		while (current !== undefined && !settled.has(current)) {
			if (onPath.has(current))
				return [...path.slice(onPath.get(current)), current];
			onPath.set(current, path.length);
			path.push(current);
			current = next.get(current);
		}
		for (const node of path) settled.add(node);
	}
	return null;
}

/**
 * Validate and normalize a full redirect list: paths must be site-relative,
 * "from" loses any ?query/#hash and has dot segments resolved, duplicates (by redirectKey) keep the last
 * entry, and loops are rejected.
 */
export function prepareRedirects(entries: unknown[]): Redirect[] {
	const byKey = new Map<string, Redirect>();
	entries.forEach((entry, i) => {
		const label = `Entry ${i + 1}`;
		const r = (entry ?? {}) as Record<string, unknown>;
		// Store "from" the way requests arrive: no ?query/#hash and with dot
		// segments resolved, otherwise it could never match.
		const from = resolveDotSegments(
			stripQueryAndHash(checkPath(r.from, "from", label)),
		);
		const to = checkPath(r.to, "to", label);
		const key = redirectKey(from);
		byKey.delete(key); // keep insertion order of the latest write
		byKey.set(key, { from, to });
	});
	const redirects = [...byKey.values()];
	const loop = findRedirectLoop(redirects);
	if (loop)
		throw new RedirectValidationError(
			`Redirect loop: ${loop.join(" → ")}`,
			{ loop },
		);
	return redirects;
}

/** Add or replace redirects (matched by "from") and validate the result. */
export function upsertRedirectList(existing: unknown, entries: unknown[]) {
	const current = normalizeRedirects(existing);
	// Only the caller's entries are strictly validated; stored entries are
	// kept as they are so one bad legacy row doesn't block every change.
	const incoming = prepareRedirects(entries);
	const merged = new Map(current.map((r) => [redirectKey(r.from), r]));
	const currentKeys = new Set(merged.keys());
	for (const r of incoming) {
		const key = redirectKey(r.from);
		merged.delete(key);
		merged.set(key, r);
	}
	const redirects = [...merged.values()];
	const loop = findRedirectLoop(redirects);
	if (loop)
		throw new RedirectValidationError(
			`Redirect loop: ${loop.join(" → ")}`,
			{ loop },
		);
	return {
		redirects,
		added: incoming.filter((r) => !currentKeys.has(redirectKey(r.from))),
		updated: incoming.filter((r) => currentKeys.has(redirectKey(r.from))),
	};
}

/** Remove redirects whose "from" matches any of the given paths. */
export function deleteRedirectList(existing: unknown, froms: string[]) {
	const current = normalizeRedirects(existing);
	const wanted = new Set(froms.map(redirectKey));
	const found = new Set<string>();
	const redirects = current.filter((r) => {
		const key = redirectKey(r.from);
		if (!wanted.has(key)) return true;
		found.add(key);
		return false;
	});
	return {
		redirects,
		removed: current.filter((r) => found.has(redirectKey(r.from))),
		notFound: froms.filter((f) => !found.has(redirectKey(f))),
	};
}
