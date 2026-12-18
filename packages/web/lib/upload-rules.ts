import { readImageInfo } from "./editorial/image-dimensions";

/**
 * What an upload really is, decided from its bytes. The upload route used to
 * trust the browser: any file whose claimed type was an image was accepted,
 * even when its bytes were something else, and it was stored with the
 * claimed content type and the original file extension. A file named
 * `x.html` sent as `image/png` was stored as `.html` (served as a page when
 * uploads are written to /public), and SVGs skipped every check, scripts
 * included.
 *
 * Now the format is sniffed from the bytes, the extension and content type
 * come from it, and SVGs with active content are refused.
 */

export type UploadKind =
  | { ok: true; kind: "image" | "video"; mime: string; ext: string }
  | { ok: false; error: string };

const IMAGES: Record<string, { mime: string; ext: string }> = {
  png: { mime: "image/png", ext: "png" },
  jpeg: { mime: "image/jpeg", ext: "jpg" },
  gif: { mime: "image/gif", ext: "gif" },
  webp: { mime: "image/webp", ext: "webp" },
  svg: { mime: "image/svg+xml", ext: "svg" },
};

const VIDEOS: Record<string, string> = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/ogg": "ogv",
  "video/quicktime": "mov",
  "video/x-msvideo": "avi",
};

const ascii = (b: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...b.subarray(start, start + length));

/** Does the header look like the claimed video container? */
function looksLikeVideo(mime: string, b: Uint8Array): boolean {
  if (b.length < 12) return false;
  const box = ascii(b, 4, 4);
  switch (mime) {
    case "video/mp4":
      return box === "ftyp";
    case "video/quicktime":
      // QuickTime files start with an atom: ftyp on recent ones, moov/mdat/wide/free/skip on older ones.
      return ["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"].includes(box);
    case "video/webm":
      return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
    case "video/ogg":
      return ascii(b, 0, 4) === "OggS";
    case "video/x-msvideo":
      return ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "AVI ";
    default:
      return false;
  }
}

/**
 * An SVG whose prolog (XML declaration, comments, a DOCTYPE with entity
 * declarations, as older Illustrator exports have) pushes `<svg` past the
 * first 512 bytes the image reader looks at.
 */
function looksLikeLongSvg(header: Uint8Array): boolean {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(header).replace(/^\uFEFF/, "").trimStart();
  return text.startsWith("<") && /<svg[\s>]/i.test(text);
}

/** Decides what a file is from its first bytes (images) or claimed type plus header (videos). */
export function classifyUpload(claimedType: string, header: Uint8Array): UploadKind {
  const sniffed = readImageInfo(header);
  const info = sniffed.format === "unknown" && looksLikeLongSvg(header) ? { format: "svg" as const } : sniffed;
  if (info.format !== "unknown") {
    const image = IMAGES[info.format];
    return { ok: true, kind: "image", mime: image.mime, ext: image.ext };
  }
  const videoExt = VIDEOS[claimedType];
  if (videoExt) {
    if (!looksLikeVideo(claimedType, header))
      return { ok: false, error: `This file isn't a valid ${videoExt.toUpperCase()} video.` };
    return { ok: true, kind: "video", mime: claimedType, ext: videoExt };
  }
  if (claimedType.startsWith("image/"))
    return { ok: false, error: "This file isn't a PNG, JPEG, GIF, WebP or SVG image, whatever its name says." };
  return {
    ok: false,
    error: `Unsupported file type${claimedType ? ` "${claimedType}"` : ""}. Only images and videos are allowed.`,
  };
}

/**
 * Why an SVG can't be accepted, or null when it's a plain drawing. Logos and
 * icons exported from design tools contain none of this; anything with script
 * in it is refused rather than cleaned, because cleaning SVG by pattern is
 * easy to get wrong.
 */
export function unsafeSvgReason(svg: string): string | null {
  // Entities can smuggle markup past these checks. Illustrator declares some
  // that only name a namespace URL; those are fine, anything else isn't.
  const entities = svg.match(/<!ENTITY[^>]*>/gi) ?? [];
  if (entities.some((e) => !/^<!ENTITY\s+[\w.:-]+\s+(["'])https?:\/\/[^"'<>&%]*\1\s*>$/i.test(e)))
    return "This SVG contains entity declarations, so it can't be uploaded.";
  const checks: [RegExp, string][] = [
    [/<script\b/i, "a script"],
    [/<(foreignObject|iframe|embed|object)\b/i, "embedded HTML or objects"],
    [/\son[a-z]+\s*=/i, "event handlers (on… attributes)"],
    [/(javascript|vbscript)\s*:|data:\s*text\/html/i, "a script link"],
    [/<(animate|set)\b[^>]*attributeName\s*=\s*["']?(xlink:)?href/i, "an animated link"],
    // Links may only point inside the drawing, to a web address, or to an embedded image.
    [/(?:^|[\s"'])(?:xlink:)?href\s*=\s*(?!["']\s*(?:#|https?:\/\/|data:image\/))/i, "a link that isn't to #, http(s) or an image"],
  ];
  for (const [pattern, what] of checks) if (pattern.test(svg)) return `This SVG contains ${what}, so it can't be uploaded.`;
  return null;
}

/** A folder name from the uploader's email, safe to use in a path. */
export function safeFolderName(name: string): string {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/^[.-]+/, "");
  return cleaned.slice(0, 64) || "user";
}
