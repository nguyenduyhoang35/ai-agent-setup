// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.ts.app-error 1.0.0
import { AppError, withErrorBoundary } from './app-error';

const users = new Map([['u1', { id: 'u1', name: 'Ada' }]]);

function getUser(id: string): Promise<{ id: string; name: string }> {
  const user = users.get(id);
  return user ? Promise.resolve(user) : Promise.reject(AppError.notFound('User'));
}

/** A handler behind the boundary: a known error keeps its code, a bug becomes a generic 500. */
export async function runExample() {
  const found = await withErrorBoundary(() => getUser('u1'), 'req-1');
  const missing = await withErrorBoundary(() => getUser('nope'), 'req-2');
  const bug = await withErrorBoundary(() => Promise.reject(new Error('column "pwd" does not exist')), 'req-3');
  return { found, missing, bug };
}
