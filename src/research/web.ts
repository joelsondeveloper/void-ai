import { logGeneration } from "../models/generationTrace.js";
import { PageFetcher, type PageReader } from "./pageFetcher.js";
import type { ResearchLimits, ResearchTraceEvent, SearchCallEvent } from "./researchTools.js";
import type { ResearchVault } from "./ResearchVault.js";
import { selectSearchProvider, type SearchProvider, type SearchSelection } from "./searchProviders.js";

/** What the research agent needs to reach the web. Without it the agent only synthesizes what the task brings. */
export interface ResearchWeb {
  readonly search?: SearchProvider | undefined;
  /** Why there is no search, when there is none. */
  readonly searchUnavailable?: Exclude<SearchSelection, { provider: SearchProvider }>["reason"];
  readonly pages: PageReader;
  readonly limits?: Partial<ResearchLimits>;
  readonly trace?: (event: ResearchTraceEvent) => void;
  readonly onSearchCall?: (event: SearchCallEvent) => void;
  readonly now?: () => Date;
  /** VOID_DEBUG_RESEARCH=1: one summary line per task on stderr (queries, domains, counts; never keys). */
  readonly debug?: boolean;
  /** Where each research is stored before its summary is handed back. Without it nothing is kept. */
  readonly vault?: ResearchVault | undefined;
}

/**
 * Builds the research web from the environment. VOID_WEB_RESEARCH=off returns undefined: the agent loses its web
 * tools and goes back to synthesis of supplied evidence. Search needs VOID_SEARCH_PROVIDER/TAVILY_API_KEY/BRAVE_API_KEY;
 * without a key, page reading still works for URLs written in the task.
 */
export function researchWebFromEnv(env: NodeJS.ProcessEnv, options: { onSearchCall?: (event: SearchCallEvent) => void; pages?: PageReader;
  fetcher?: typeof fetch } = {}): ResearchWeb | undefined {
  const switchValue = env.VOID_WEB_RESEARCH?.trim().toLowerCase();
  if (switchValue === "off" || switchValue === "0" || switchValue === "false") return undefined;
  const selection = selectSearchProvider(env, options.fetcher);
  return {
    ...(selection.provider ? { search: selection.provider } : { searchUnavailable: selection.reason }),
    pages: options.pages ?? new PageFetcher(),
    ...(options.onSearchCall ? { onSearchCall: options.onSearchCall } : {}),
    trace: (event) => logGeneration("research", event),
    debug: env.VOID_DEBUG_RESEARCH === "1",
  };
}
