import { describe, expect, it, vi } from 'vitest';
import { createCategories, createSearch, type Api } from './example';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => ((resolve = ok), (reject = fail)));
  return { promise, resolve, reject };
}

describe('example', () => {
  it('should show only the latest search and fetch categories once', async () => {
    const slow = deferred<string[]>();
    const categoriesFetch = vi.fn(() => Promise.resolve(['x']));
    const api: Api = { search: (term) => (term === 'a' ? slow.promise : Promise.resolve([`${term}!`])), categories: categoriesFetch };
    const shown: string[][] = [];
    const search = createSearch(api, (rows) => shown.push(rows));
    const first = search('a');
    await search('ab');
    slow.resolve(['stale']);
    await first;
    expect(shown).toEqual([['ab!']]);
    const categories = createCategories(api);
    await Promise.all([categories(undefined), categories(undefined)]);
    expect(categoriesFetch).toHaveBeenCalledTimes(1);
  });
});
