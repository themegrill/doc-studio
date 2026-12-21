import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test, { before, after } from "node:test";
import postgres from "postgres";
import {
	DocumentService,
	DomainError,
	type ActorContext,
} from "../src/index.js";

// Deliberately opt-in. Never migrate, truncate, or reset a development database.
const databaseUrl = process.env.DOC_STUDIO_TEST_DATABASE_URL;
if (!databaseUrl)
	throw new Error(
		"DOC_STUDIO_TEST_DATABASE_URL is required for integration tests",
	);
const target = new URL(databaseUrl);
if (!/(?:^|_)test(?:_|$)/.test(target.pathname.slice(1))) {
	throw new Error(
		"Integration database name must contain a separate 'test' component",
	);
}
const sql = postgres(databaseUrl, { max: 8, onnotice: () => {} });
const service = new DocumentService(sql, "integration-fixture-secret");
const ownedProjects: string[] = [];
const ownedUsers: string[] = [];
before(async () => {
	for (const name of [
		"01-init.sql",
		"10-seo-fields.sql",
		"11-project-redirects.sql",
		"12-soft-delete.sql",
		"14-document-revisions.sql",
	])
		await sql.unsafe(
			await readFile(
				new URL(`../../web/db/${name}`, import.meta.url),
				"utf8",
			),
		);
});
after(async () => {
	try {
		for (const id of ownedProjects)
			await sql`DELETE FROM projects WHERE id=${id}`;
		for (const id of ownedUsers)
			await sql`DELETE FROM users WHERE id=${id}`;
	} finally {
		await sql.end();
	}
});
async function user(): Promise<ActorContext> {
	const id = randomUUID();
	ownedUsers.push(id);
	await sql`INSERT INTO users(id,email,role) VALUES(${id},${id + "@redirects.test"},'user')`;
	return { userId: id, transport: "web" };
}
async function fixture() {
	const admin = await user();
	const editor = await user();
	const projectId = randomUUID(),
		documentId = randomUUID(),
		projectSlug = `redirects-${randomUUID()}`;
	ownedProjects.push(projectId);
	await sql`INSERT INTO projects(id,name,slug) VALUES(${projectId},'Redirect fixture',${projectSlug})`;
	await sql`INSERT INTO project_members(project_id,user_id,role) VALUES(${projectId},${admin.userId},'admin'),(${projectId},${editor.userId},'editor')`;
	await sql`INSERT INTO documents(id,project_id,slug,title,blocks,published) VALUES(${documentId},${projectId},'guide/page','Page','[]'::jsonb,true)`;
	await sql`INSERT INTO navigation(project_id,structure) VALUES(${projectId},${sql.json({ title: "Docs", version: "1", routes: [{ title: "Guide", slug: "guide", children: [{ id: documentId, title: "Page", slug: "guide/page", path: "/docs/guide/page" }] }] })})`;
	return { admin, editor, projectId, projectSlug, documentId };
}
async function rejectsCode(run: Promise<unknown>, code: string) {
	await assert.rejects(
		run,
		(error: unknown) => error instanceof DomainError && error.code === code,
	);
}

test("admins add, update, list and delete redirects; loops are rejected", async () => {
	const f = await fixture();
	const added = await service.upsertRedirects(f.admin, f.projectSlug, [
		{ from: "/old?utm=x", to: "/guide/page" },
		{ from: "/legacy", to: "/old" },
	]);
	assert.equal(added.added.length, 2);
	assert.equal(added.count, 2);

	const updated = await service.upsertRedirects(f.admin, f.projectSlug, [
		{ from: "/legacy/", to: "/guide/page#intro" },
	]);
	assert.deepEqual(updated.updated, [
		{ from: "/legacy/", to: "/guide/page#intro" },
	]);

	await rejectsCode(
		service.upsertRedirects(f.admin, f.projectSlug, [
			{ from: "/guide/page", to: "/old" },
		]),
		"INVALID_INPUT",
	);

	const listed = await service.listRedirects(f.editor, f.projectSlug);
	assert.deepEqual(listed.redirects, [
		{ from: "/old", to: "/guide/page" },
		{ from: "/legacy/", to: "/guide/page#intro" },
	]);

	const deleted = await service.deleteRedirects(f.admin, f.projectSlug, [
		"/old/",
		"/nope",
	]);
	assert.deepEqual(deleted.removed, [{ from: "/old", to: "/guide/page" }]);
	assert.deepEqual(deleted.notFound, ["/nope"]);
	assert.equal(deleted.count, 1);
});

test("editors and tokens without docs:write cannot change redirects", async () => {
	const f = await fixture();
	await rejectsCode(
		service.upsertRedirects(f.editor, f.projectSlug, [
			{ from: "/a", to: "/b" },
		]),
		"FORBIDDEN",
	);
	await rejectsCode(
		service.deleteRedirects(f.editor, f.projectSlug, ["/a"]),
		"FORBIDDEN",
	);
	await rejectsCode(
		service.upsertRedirects(
			{ ...f.admin, transport: "stdio", scopes: ["docs:read"] },
			f.projectSlug,
			[{ from: "/a", to: "/b" }],
		),
		"FORBIDDEN",
	);
});

test("renaming keeps manual redirects and repoints them at the new URL", async () => {
	const f = await fixture();
	await service.upsertRedirects(f.admin, f.projectSlug, [
		{ from: "/very-old", to: "/guide/page" },
	]);
	await service.renameDocument(f.admin, f.projectSlug, f.documentId, "renamed");
	const { redirects } = await service.listRedirects(f.admin, f.projectSlug);
	assert.deepEqual(redirects, [
		{ from: "/very-old", to: "/guide/renamed" },
		{ from: "/guide/page", to: "/guide/renamed" },
	]);
});

test("dot-segment loops are rejected and from is stored resolved", async () => {
	const f = await fixture();
	await rejectsCode(
		service.upsertRedirects(f.admin, f.projectSlug, [
			{ from: "/a", to: "/b/%2e%2e/a" },
		]),
		"INVALID_INPUT",
	);
	const result = await service.upsertRedirects(f.admin, f.projectSlug, [
		{ from: "/x/../moved", to: "//cdn.example/file" },
	]);
	assert.deepEqual(result.added, [
		{ from: "/moved", to: "//cdn.example/file" },
	]);
});
