import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { editorSchema } from "@/lib/blocknote-schema";
import { DocContextProvider } from "@/contexts/DocContext";
import type { Block } from "@/lib/api";

export async function renderDocToHTML(
	blocks: Block[],
	projectSlug?: string,
): Promise<string> {
	if (!blocks?.length) return "";

	const editor = ServerBlockNoteEditor.create({ schema: editorSchema });

	const html = await editor.withReactContext(
		({ children }: { children: React.ReactNode }) => (
			<DocContextProvider projectSlug={projectSlug}>
				{children}
			</DocContextProvider>
		),
		() => editor.blocksToFullHTML(blocks as any),
	);

	return demoteBodyH1(html.replace(/href="doc:([^"]+)"/g, 'href="/$1"'));
}

/**
 * The page template already renders the doc title as the page's only <h1>.
 * A level-1 heading block inside the body (common on section overview docs,
 * which often repeat the section name) would make a second <h1>, so render
 * body headings at level 2 or below.
 */
export function demoteBodyH1(html: string): string {
	return html.replace(/<h1(?=[\s>])/g, "<h2").replace(/<\/h1>/g, "</h2>");
}
