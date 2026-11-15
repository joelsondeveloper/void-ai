/** One source the research agent saw in a turn, numbered by the code, never by the model. */
export interface ResearchSource {
  readonly n: number;
  readonly title: string;
  readonly url: string;
  /** YYYY-MM-DD the page was read or the search result seen. */
  readonly accessed: string;
  readonly published?: string;
  /** true when the page itself was opened; false when only its search snippet was seen. */
  readonly read: boolean;
}

/** What the research agent actually did, so the conversation can stay honest about it. */
export interface ResearchReport {
  readonly searches: number;
  readonly pagesRead: number;
  readonly searchAvailable: boolean;
  /** The sources listed under "Fontes" in the agent's answer. */
  readonly sources: readonly ResearchSource[];
  /** Heading of that list when it is not "Fontes:" (for example when nothing related was found). */
  readonly heading?: string;
  /** The specialist's full answer, kept by the host for when the conversation's reply carries no content. */
  readonly answer?: string;
  /** What the network guard refused, as the user must read it ("Recusei por segurança: …"). */
  readonly refusals?: readonly string[];
}

export function isResearchReport(value: unknown): value is ResearchReport {
  if (!value || typeof value !== "object") return false;
  const report = value as Record<string, unknown>;
  return Number.isSafeInteger(report.searches) && Number.isSafeInteger(report.pagesRead) && typeof report.searchAvailable === "boolean" &&
    Array.isArray(report.sources) && report.sources.every((source: unknown) => !!source && typeof source === "object" &&
      typeof (source as ResearchSource).url === "string" && typeof (source as ResearchSource).title === "string" &&
      Number.isSafeInteger((source as ResearchSource).n));
}
