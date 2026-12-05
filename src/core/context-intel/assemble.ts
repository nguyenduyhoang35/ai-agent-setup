import { CONTEXT_CATEGORIES, type ContextCandidate, type ContextCategory } from './model';
import { qualityOf, type Quality } from './quality';

/**
 * Context Assembler: chooses what goes to the planner or the agent for one task, within a byte
 * budget. Each category first gets its share of the budget, best-scored items first; the bytes a
 * category leaves unused go to the best remaining items of any category. Stale items stay out unless
 * asked for, and everything left out is listed with the command that fetches it.
 */
export const DEFAULT_PACK_BUDGET = 16 * 1024;
export const MIN_PACK_BUDGET = 1024;
export const MAX_PACK_BUDGET = 1024 * 1024;

/** Share of the budget each category is guaranteed before the rest is shared out by score. */
export const DEFAULT_SHARES: Readonly<Record<ContextCategory, number>> = { task: 0.15, source: 0.2, graph: 0.15, decision: 0.15, foundation: 0.05, memory: 0.1, session: 0.1, output: 0.1, evidence: 0.05 };

export interface PackedItem extends ContextCandidate {
  bytes: number;
  quality: Quality;
}

export interface DroppedItem {
  category: ContextCategory;
  id: string;
  reason: 'budget' | 'stale';
  retrieve?: string;
}

export interface ContextPack {
  schemaVersion: 'context-pack/v1';
  task: string;
  budgetBytes: number;
  bytes: number;
  items: PackedItem[];
  dropped: DroppedItem[];
  warnings: string[];
  categories: Record<ContextCategory, { budget: number; used: number; items: number; dropped: number }>;
}

export interface AssembleOptions {
  budgetBytes?: number;
  shares?: Partial<Record<ContextCategory, number>>;
  /** Keep stale items (marked low confidence) instead of leaving them out. */
  includeStale?: boolean;
}

export const itemBytes = (item: Pick<ContextCandidate, 'id' | 'text' | 'source'>) => Buffer.byteLength(item.id) + Buffer.byteLength(item.text) + Buffer.byteLength(item.source) + 16;

function sharesOf(options: AssembleOptions): Record<ContextCategory, number> {
  const shares = { ...DEFAULT_SHARES, ...options.shares };
  const total = CONTEXT_CATEGORIES.reduce((sum, category) => sum + Math.max(0, shares[category]), 0);
  if (!(total > 0)) throw new Error('the category shares must add up to more than 0');
  return Object.fromEntries(CONTEXT_CATEGORIES.map((category) => [category, Math.max(0, shares[category]) / total])) as Record<ContextCategory, number>;
}

const byScore = (a: PackedItem, b: PackedItem) => b.quality.score - a.quality.score || CONTEXT_CATEGORIES.indexOf(a.category) - CONTEXT_CATEGORIES.indexOf(b.category) || a.id.localeCompare(b.id);

export function assembleContext(task: string, candidates: readonly ContextCandidate[], options: AssembleOptions = {}): ContextPack {
  const budgetBytes = options.budgetBytes ?? DEFAULT_PACK_BUDGET;
  if (!Number.isInteger(budgetBytes) || budgetBytes < MIN_PACK_BUDGET || budgetBytes > MAX_PACK_BUDGET) throw new Error(`the budget must be a whole number of bytes from ${MIN_PACK_BUDGET} to ${MAX_PACK_BUDGET}`);
  const shares = sharesOf(options);
  const warnings: string[] = [];
  const dropped: DroppedItem[] = [];

  // One entry per id: the best-scored one.
  const unique = new Map<string, PackedItem>();
  for (const candidate of candidates) {
    const item: PackedItem = { ...candidate, bytes: itemBytes(candidate), quality: qualityOf(candidate) };
    const key = `${item.category}\0${item.id}`;
    const known = unique.get(key);
    if (!known || byScore(item, known) < 0) unique.set(key, item);
  }
  const all = [...unique.values()].sort(byScore);

  for (const item of all.filter((entry) => entry.contradicts?.length)) warnings.push(`${item.id} contradicts ${item.contradicts!.join(', ')}: check which one holds before acting on either`);
  const stale = all.filter((item) => item.freshness === 'stale' && !item.pinned);
  if (stale.length) warnings.push(`${stale.length} item(s) were built from content that changed since${options.includeStale ? ' (kept, low confidence)' : ' and are left out; refresh their source (repo index, memory evidence) to use them'}`);

  const chosen: PackedItem[] = [];
  let used = 0;
  const usedBy = Object.fromEntries(CONTEXT_CATEGORIES.map((category) => [category, 0])) as Record<ContextCategory, number>;
  const take = (item: PackedItem) => {
    chosen.push(item);
    used += item.bytes;
    usedBy[item.category] += item.bytes;
  };

  let rest: PackedItem[] = [];
  for (const item of all) {
    if (item.pinned) take(item);
    else if (item.freshness === 'stale' && !options.includeStale) dropped.push({ category: item.category, id: item.id, reason: 'stale', ...(item.retrieve ? { retrieve: item.retrieve } : {}) });
    else rest.push(item);
  }
  if (used > budgetBytes) warnings.push(`the task items alone take ${used} bytes, more than the budget of ${budgetBytes}`);

  // Pass 1: each category up to its share.
  const budgetOf = Object.fromEntries(CONTEXT_CATEGORIES.map((category) => [category, Math.floor(shares[category] * budgetBytes)])) as Record<ContextCategory, number>;
  const later: PackedItem[] = [];
  for (const item of rest) {
    if (usedBy[item.category] + item.bytes <= budgetOf[item.category] && used + item.bytes <= budgetBytes) take(item);
    else later.push(item);
  }
  // Pass 2: what is left of the budget, best score first, whatever the category.
  rest = [];
  for (const item of later.sort(byScore)) {
    if (used + item.bytes <= budgetBytes) take(item);
    else rest.push(item);
  }
  for (const item of rest) dropped.push({ category: item.category, id: item.id, reason: 'budget', ...(item.retrieve ? { retrieve: item.retrieve } : {}) });

  const items = chosen.sort((a, b) => CONTEXT_CATEGORIES.indexOf(a.category) - CONTEXT_CATEGORIES.indexOf(b.category) || byScore(a, b));
  const categories = Object.fromEntries(
    CONTEXT_CATEGORIES.map((category) => [category, { budget: budgetOf[category], used: usedBy[category], items: items.filter((item) => item.category === category).length, dropped: dropped.filter((item) => item.category === category).length }]),
  ) as ContextPack['categories'];
  return { schemaVersion: 'context-pack/v1', task, budgetBytes, bytes: used, items, dropped, warnings, categories };
}
