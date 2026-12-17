import type { BlockNoteEditor, PartialBlock } from "@blocknote/core";
import type { EditorOp } from "./contract";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyEditor = BlockNoteEditor<any, any, any>;

/**
 * Runs one step's editor ops (already checked against the page on the
 * server) in a single editor transaction. Throws when the page changed under
 * the step in a way that stops it (the writer deleted the block meanwhile);
 * the chat reports that as a note instead of failing silently.
 */
export function applyEditorOps(editor: AnyEditor, ops: EditorOp[]): void {
  editor.transact(() => {
    for (const op of ops) applyOp(editor, op);
  });
}

function requireBlocks(editor: AnyEditor, ids: string[]) {
  const missing = ids.filter((id) => !editor.getBlock(id));
  if (missing.length) throw new Error("part of the page it changes was removed while the assistant was working");
}

function isEmptyParagraph(block: { type: string; content?: unknown; children?: unknown[] }): boolean {
  return (
    block.type === "paragraph" &&
    (!block.children || block.children.length === 0) &&
    (!Array.isArray(block.content) || block.content.length === 0)
  );
}

function applyOp(editor: AnyEditor, op: EditorOp) {
  switch (op.kind) {
    case "insert": {
      const blocks = op.blocks as PartialBlock[];
      if (op.referenceId) {
        requireBlocks(editor, [op.referenceId]);
        editor.insertBlocks(blocks, op.referenceId, op.placement);
        return;
      }
      const doc = editor.document;
      const last = doc[doc.length - 1];
      if (!last || (doc.length === 1 && isEmptyParagraph(last))) editor.replaceBlocks(doc, blocks);
      else editor.insertBlocks(blocks, last.id, "after");
      return;
    }
    case "update":
      requireBlocks(editor, [op.id]);
      editor.updateBlock(op.id, op.block as PartialBlock);
      return;
    case "replace":
      requireBlocks(editor, op.ids);
      editor.replaceBlocks(op.ids, op.blocks as PartialBlock[]);
      return;
    case "remove": {
      // Already gone is fine: the result is the same.
      const present = op.ids.filter((id) => editor.getBlock(id));
      if (present.length) editor.removeBlocks(present);
      return;
    }
  }
}
