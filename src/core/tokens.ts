/**
 * Shared credential sanitization and redaction helpers. Strips stray copy-paste artifacts
 * (whitespace, newlines, zero-width chars, quotes, optional "Bearer " prefixes) and guarantees
 * raw token values never leak into surfaced error messages.
 */

const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
const LINE_BREAKS = /[\r\n]/g;

export function cleanSecretValue(raw: string, opts: { stripBearer?: boolean } = {}): string {
  let s = String(raw ?? "")
    .replace(ZERO_WIDTH, "")
    .replace(LINE_BREAKS, "")
    .trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (opts.stripBearer) {
    s = s.replace(/^Bearer\s+/i, "").trim();
  }
  return s;
}

/**
 * A Bubble data key as pasted: line breaks, spaces, quotes, an "Authorization:" label and a "Bearer " prefix are all dropped.
 * A key never contains whitespace, so any left inside is a paste accident.
 */
export function cleanBubbleKey(raw: string): string {
  let s = cleanSecretValue(raw, { stripBearer: true }).replace(/^authorization\s*:\s*/i, "").replace(/^Bearer\s+/i, "");
  s = s.replace(/^[\s"'`]+|[\s"'`]+$/g, "").replace(/^Bearer\s+/i, "");
  return s.replace(/\s+/g, "");
}

export function cleanIdValue(raw: string): string {
  return String(raw ?? "")
    .replace(ZERO_WIDTH, "")
    .replace(/\s+/g, "")
    .trim();
}

export function scrubSecrets(text: string, values: ReadonlyArray<string | undefined | null>, replacement = "[redacted]"): string {
  let out = String(text ?? "");
  for (const raw of values) {
    if (!raw || raw.length < 4) continue;
    if (out.includes(raw)) out = out.split(raw).join(replacement);
  }
  return out;
}
