/**
 * Whether an SVG is a plain drawing that's safe to put into the page as
 * markup. Logos are inlined so CSS can colour them; anything that could run
 * script is shown as an <img> instead, where it can't. (The logo used to be
 * inlined after removing <script> elements and quoted on… attributes, which
 * left unquoted handlers, script links and animated links working.)
 *
 * Same rules as uploads in packages/web/lib/upload-rules.ts.
 */
export function isPlainSvg(svg: string): boolean {
  if (!/<svg[\s>]/i.test(svg)) return false;
  // Entities can smuggle markup; Illustrator's namespace-URL entities are fine.
  const entities = svg.match(/<!ENTITY[^>]*>/gi) ?? [];
  if (entities.some((e) => !/^<!ENTITY\s+[\w.:-]+\s+(["'])https?:\/\/[^"'<>&%]*\1\s*>$/i.test(e))) return false;
  return ![
    /<script\b/i,
    /<(foreignObject|iframe|embed|object)\b/i,
    /\son[a-z]+\s*=/i,
    /(javascript|vbscript)\s*:|data:\s*text\/html/i,
    /<(animate|set)\b[^>]*attributeName\s*=\s*["']?(xlink:)?href/i,
    /(?:^|[\s"'])(?:xlink:)?href\s*=\s*(?!["']\s*(?:#|https?:\/\/|data:image\/))/i,
  ].some((pattern) => pattern.test(svg));
}
