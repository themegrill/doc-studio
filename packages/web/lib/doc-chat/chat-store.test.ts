import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHAT_KEEP, chatKey, loadChat, saveChat, type ChatEntry } from "./chat-store";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

const key = chatKey("forms", "getting-started/install");

describe("chat store", () => {
  it("keys chats by project and page", () => {
    assert.equal(key, "doc-chat:forms:getting-started/install");
    assert.equal(chatKey(null, "x"), "doc-chat:-:x");
  });

  it("keeps messages, changes and notes, but not notices or Undo", () => {
    const s = memoryStorage();
    const messages: ChatEntry[] = [
      { id: "1", role: "user", text: "Add a FAQ" },
      {
        id: "2",
        role: "assistant",
        text: "Added it.",
        changes: ["Added FAQ"],
        notes: [{ about: "Added FAQ", message: "Removed a link." }],
        suggestions: ["Add more"],
        undo: { before: [], after: "[]" },
      },
      { id: "3", role: "assistant", text: "Stopped.", notice: true },
    ];
    saveChat(key, messages, s);
    assert.deepEqual(loadChat(key, s), [
      { id: "1", role: "user", text: "Add a FAQ" },
      {
        id: "2",
        role: "assistant",
        text: "Added it.",
        changes: ["Added FAQ"],
        notes: [{ about: "Added FAQ", message: "Removed a link." }],
        suggestions: ["Add more"],
      },
    ]);
  });

  it("says so when the page was left while the assistant was answering", () => {
    const s = memoryStorage();
    saveChat(key, [{ id: "1", role: "user", text: "Rewrite it" }], s);
    const loaded = loadChat(key, s);
    assert.equal(loaded.length, 2);
    assert.match(loaded[1].text, /^No answer: the page was closed/);
    assert.equal(loaded[1].notice, true);
  });

  it("keeps only the latest messages, and ignores junk", () => {
    const s = memoryStorage();
    const many = Array.from({ length: CHAT_KEEP + 5 }, (_, i): ChatEntry => ({
      id: String(i),
      role: i % 2 ? "assistant" : "user",
      text: `m${i}`,
    }));
    saveChat(key, many, s);
    assert.equal(loadChat(key, s)[0].id, "5");
    s.setItem(key, "{not json");
    assert.deepEqual(loadChat(key, s), []);
    s.setItem(key, JSON.stringify({ v: 1, messages: [{ id: 1 }, { id: "a", role: "assistant", text: "ok" }] }));
    assert.deepEqual(loadChat(key, s), [{ id: "a", role: "assistant", text: "ok" }]);
  });

  it("does nothing without storage", () => {
    assert.deepEqual(loadChat(key, null), []);
    saveChat(key, [{ id: "1", role: "user", text: "x" }], null);
  });
});
