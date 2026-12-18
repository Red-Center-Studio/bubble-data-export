/**
 * Typed errors. Every failure the tool reports has one of these codes, so the next step is clear without parsing prose.
 * Messages never include tokens, keys or record values.
 */
export const ERROR_CODES = [
  "SOURCE_AUTH",
  "SOURCE_RATE_LIMIT",
  "SOURCE_UNREACHABLE",
  "TYPE_NOT_EXPOSED",
  "CF_AUTH",
  "CF_RATE_LIMIT",
  "CF_ERROR",
  "INVALID_INPUT",
  "INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** What to do about each code. */
export const ERROR_HINTS: Record<ErrorCode, string> = {
  SOURCE_AUTH: "Check the Data API token (BUBBLE_API_TOKEN) in the app's Settings, API tab, then run the command again.",
  SOURCE_RATE_LIMIT: "The app is limiting requests. Wait a minute and run the command again.",
  SOURCE_UNREACHABLE: "Check the app address (for example https://yourapp.bubbleapps.io) and that the app is online.",
  TYPE_NOT_EXPOSED: "Expose the data type in the app's Settings, API tab, Data API section, then run the command again.",
  CF_AUTH: "Check CLOUDFLARE_ACCOUNT_ID, D1_DATABASE_ID and that the API token has the D1 Edit permission.",
  CF_RATE_LIMIT: "Cloudflare's API limit for this token was reached. Wait a few minutes and run the command again; the load is safe to repeat.",
  CF_ERROR: "Cloudflare refused a statement. The load is safe to repeat once the cause is fixed.",
  INVALID_INPUT: "Fix the input named in the message and try again.",
  INTERNAL: "Something unexpected went wrong. Run the command again; if it repeats, open an issue without any token or record values in it.",
};

export class ExportError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "ExportError";
    this.code = code;
  }
}

export const isExportError = (e: unknown): e is ExportError => e instanceof ExportError;
