import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  inlineFeatures,
  isSafeHref,
  parseInline,
  replaceInInline,
  toMarkup,
  toPlainText,
} from "./inline";

const t = (text: string, styles = {}) => ({ type: "text", text, styles });

describe("parseInline", () => {
  it("reads plain text as one run", () => {
    assert.deepEqual(parseInline("Go to Settings."), [t("Go to Settings.")]);
  });

  it("reads bold, italic, code, strike and underline", () => {
    assert.deepEqual(parseInline("**Save** then *wait* for `wp cron` ~~now~~ <u>here</u>"), [
      t("Save", { bold: true }),
      t(" then "),
      t("wait", { italic: true }),
      t(" for "),
      t("wp cron", { code: true }),
      t(" "),
      t("now", { strike: true }),
      t(" "),
      t("here", { underline: true }),
    ]);
  });

  it("reads links with formatted text and Pro badges", () => {
    assert.deepEqual(parseInline("See [the **Forms** page](/docs/forms) {{pro}}"), [
      t("See "),
      {
        type: "link",
        href: "/docs/forms",
        content: [t("the "), t("Forms", { bold: true }), t(" page")],
      },
      t(" "),
      { type: "proBadge", props: {} },
    ]);
  });

  it("tells bold-with-italic from bold-then-italic", () => {
    assert.deepEqual(parseInline("**a *b***"), [t("a ", { bold: true }), t("b", { bold: true, italic: true })]);
    assert.deepEqual(parseInline("**a***b*"), [t("a", { bold: true }), t("b", { italic: true })]);
    assert.deepEqual(parseInline("***x***"), [t("x", { bold: true, italic: true })]);
  });

  it("keeps unclosed delimiters and unsafe links as text", () => {
    assert.deepEqual(parseInline("Fields marked * are required"), [t("Fields marked * are required")]);
    assert.deepEqual(parseInline("**half"), [t("**half")]);
    assert.deepEqual(parseInline("[x](javascript:alert(1))"), [t("[x](javascript:alert(1))")]);
    assert.deepEqual(parseInline("[optional] value"), [t("[optional] value")]);
  });

  it("reads escapes as literal characters", () => {
    assert.deepEqual(parseInline("2 \\* 3 and \\`x\\` and \\{{pro}}"), [t("2 * 3 and `x` and {{pro}}")]);
    assert.deepEqual(parseInline("C:\\Program Files"), [t("C:\\Program Files")]);
  });
});

describe("toMarkup", () => {
  const roundTrip = (markup: string) => assert.equal(toMarkup(parseInline(markup)), markup);

  it("round-trips what parseInline reads", () => {
    roundTrip("Go to **Settings** → *General* and set `timeout` to 30.");
    roundTrip("See [the **Forms** page](https://example.com/forms) {{pro}}");
    roundTrip("**a *b***");
    roundTrip("~~old~~ <u>new</u>");
    roundTrip("**a***b*");
    roundTrip("*a***b**");
  });

  it("round-trips random runs, including text that looks like markup", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const words = ["a", "b c", "x*", "q`", "~~", "~", "[k](/l)", "\\", " ", "{{pro}}", "<u>", "a\\"];
    const keys = ["bold", "italic", "strike", "underline", "code"] as const;
    const perChar = (nodes: ReturnType<typeof parseInline>) =>
      nodes.flatMap((n) =>
        n.type === "text" ? [...n.text].map((c) => c + Object.keys(n.styles).sort().join()) : [n.type],
      );
    for (let n = 0; n < 3000; n++) {
      const runs = Array.from({ length: 1 + Math.floor(rand() * 4) }, () => {
        const styles: Record<string, true> = {};
        for (const k of keys) if (rand() < 0.3) styles[k] = true;
        let text = words[Math.floor(rand() * words.length)];
        // Code can't hold a backtick in this markup; such runs lose the code style by design.
        if (styles.code) text = text.replace(/`/g, "") || "z";
        return { type: "text" as const, text, styles };
      });
      const markup = toMarkup(runs);
      assert.deepEqual(perChar(parseInline(markup)), perChar(runs), markup);
    }
  });

  it("keeps the meaning of any styled runs", () => {
    const runs = [t("a", { bold: true }), t("b", { bold: true, italic: true }), t("c", { italic: true }), t("d", { code: true, bold: true }), t("e*", { bold: true })];
    assert.deepEqual(parseInline(toMarkup(runs)), runs);
  });

  it("escapes characters that would read as markup", () => {
    const content = [t("2 * 3 = 6, use `npm` and {{pro}} literally")];
    const markup = toMarkup(content);
    assert.equal(markup, "2 \\* 3 = 6, use \\`npm\\` and \\{{pro}} literally");
    assert.deepEqual(parseInline(markup), content);
  });

  it("reads legacy string content and drops unknown inline nodes", () => {
    assert.equal(toMarkup("plain"), "plain");
    assert.equal(toMarkup([{ type: "mention", user: "x" }, t("ok")]), "ok");
  });

  it("drops BlockNote's default colours", () => {
    assert.equal(toMarkup([t("x", { textColor: "default", bold: true })]), "**x**");
  });
});

describe("helpers", () => {
  it("plain text shows badges as Pro", () => {
    assert.equal(toPlainText(parseInline("Teams {{pro}} and [docs](/d)")), "Teams Pro and docs");
  });

  it("lists links, badges and colours", () => {
    const f = inlineFeatures([
      ...parseInline("[a](/a) {{pro}}"),
      { type: "text", text: "red", styles: { textColor: "red" } },
    ]);
    assert.deepEqual(f, { links: ["/a"], badges: 1, colored: true });
  });

  it("replaces text inside runs and keeps their formatting", () => {
    const { nodes, count } = replaceInInline(parseInline("Use **User Registration** in [User Registration](/ur)"), "User Registration", "URM");
    assert.equal(count, 2);
    assert.equal(toMarkup(nodes), "Use **URM** in [URM](/ur)");
  });

  it("accepts only safe links", () => {
    assert.ok(isSafeHref("https://a.b"));
    assert.ok(isSafeHref("/docs/x"));
    assert.ok(isSafeHref("#setup"));
    assert.ok(isSafeHref("mailto:a@b.c"));
    assert.ok(!isSafeHref("javascript:alert(1)"));
    assert.ok(!isSafeHref("data:text/html,x"));
  });
});
