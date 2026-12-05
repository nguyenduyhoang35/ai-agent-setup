// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.frontend.ts.request-control 1.0.0
import { dedupe, isSuperseded, latestOnly } from './request-control';

export interface Api {
  search(term: string, signal: AbortSignal): Promise<string[]>;
  categories(): Promise<string[]>;
}

/** A search box: type fast, see only the answer to what is typed now. */
export function createSearch(api: Api, show: (rows: string[]) => void) {
  const search = latestOnly((signal, term: string) => api.search(term, signal));
  return async (term: string) => {
    try {
      show(await search(term));
    } catch (error) {
      if (!isSuperseded(error)) throw error;
    }
  };
}

/** Categories asked for by several form fields at once: one request. */
export const createCategories = (api: Api) => dedupe(() => api.categories(), () => 'categories');
