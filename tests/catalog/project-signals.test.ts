import { join } from 'node:path';
import { expect, it } from 'vitest';
import { stacksOfSignal } from '../../src/core/project-detection';
import { validateCatalog } from '../../src/registry';
import { REPO_ROOT } from '../helpers/v1-cli';

/** A signal the installer does not understand is ignored, so the entry would go to every project. */
it('every rule, skill, agent and workflow should use signals the installer understands', () => {
  const unknown = validateCatalog(join(REPO_ROOT, 'catalog'))
    .loaded.map(({ entry }) => entry)
    .filter((entry) => ['Rule', 'Skill', 'Agent', 'Workflow'].includes(entry.kind))
    .flatMap((entry) => entry.requiredContext.projectSignals.filter((signal) => stacksOfSignal(signal).length === 0).map((signal) => `${entry.id}: ${signal}`));

  expect(unknown).toEqual([]);
});
