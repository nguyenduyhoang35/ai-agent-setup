import { journalNames, readJournal, restoreJournal, saveJournal, type Journal } from './transaction';

export interface RollbackResult {
  transactionId: string;
  restored: string[];
  removed: string[];
}

/** Newest first; older journals are not read once one is found, so an unreadable old one does not block. */
function latestToRollBack(root: string): Journal | null {
  for (const name of journalNames(root)) {
    const journal = readJournal(root, name);
    if (journal.status !== 'rolled-back') return journal;
  }
  return null;
}

/**
 * Rolls back the most recent transaction that is not yet rolled back (docs/v2/05 §11.4). Call
 * again to step further back. Refuses, unless `force`, when files changed after the transaction.
 */
export function rollback(root: string, { force = false }: { force?: boolean } = {}): RollbackResult {
  const journal = latestToRollBack(root);
  if (!journal) throw new Error('Nothing to roll back: no committed ai-agent-setup transaction found');
  const { restored, removed } = restoreJournal(root, journal, force);
  saveJournal(root, { ...journal, status: 'rolled-back' });
  return { transactionId: journal.id, restored, removed };
}
