/**
 * Secrets kept in global settings (the Anthropic API key, the GitHub token)
 * are write-only from the browser. Settings pages only learn whether one is
 * saved and its last four characters, and a save with the field left blank
 * keeps the saved one. They used to be sent back to the page in full, which
 * also meant the AI settings page showed the server's ANTHROPIC_API_KEY and
 * copied it into the database on every save.
 */

export interface SecretHint {
  saved: boolean;
  /** The last 4 characters, so a writer can tell keys apart; "" when none is saved. */
  last4: string;
}

export function secretHint(value: unknown): SecretHint {
  const v = typeof value === "string" ? value.trim() : "";
  return { saved: v.length > 0, last4: v.length >= 12 ? v.slice(-4) : "" };
}

/**
 * The secret to store after a save: a new value replaces the saved one, a
 * blank or missing one keeps it, and `clear` removes it.
 */
export function nextSecret(saved: unknown, sent: unknown, clear: boolean): string {
  if (clear) return "";
  const next = typeof sent === "string" ? sent.trim() : "";
  if (next) return next;
  return typeof saved === "string" ? saved : "";
}
