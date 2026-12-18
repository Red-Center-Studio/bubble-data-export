export interface SourcePage {
  results: Record<string, unknown>[];
  /** Offset of the next page, or null when this was the last one. */
  nextCursor: number | null;
  /** Records in this type, as the source reports it (this page's end plus the remaining count). */
  total: number;
}

/** A source adapter reads one app. It only reads: nothing is ever written to or deleted in the source. */
export interface SourceReader {
  readonly platform: "bubble";
  /** Type names the source's data API exposes, or null if it cannot list them. */
  exposedTypes(): Promise<{ types: string[] | null }>;
  /** One page of records of a type. cursor is an offset. */
  page(apiType: string, opts: { cursor: number; limit: number }): Promise<SourcePage>;
  /** Requests made so far. */
  readonly requestsMade: number;
}
