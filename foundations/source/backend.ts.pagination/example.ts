// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.ts.pagination 1.0.0
import { pageResult, parsePage } from './pagination';

const orders = Array.from({ length: 45 }, (_, index) => ({ id: index + 1 }));

/** A repository that pages in the store (here an array; in SQL, LIMIT/OFFSET plus a separate COUNT). */
function findOrders(offset: number, size: number) {
  return { rows: orders.slice(offset, offset + size), total: orders.length };
}

export function listOrders(query: Record<string, unknown>) {
  const page = parsePage(query, { defaultSize: 20, maxSize: 50 });
  const { rows, total } = findOrders(page.offset, page.size);
  return pageResult(rows, page, total);
}
