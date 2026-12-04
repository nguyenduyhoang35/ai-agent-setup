import { describe, expect, it, vi } from 'vitest';
import { readProjectFile } from '../../src/shared/project-fs';
import { writeTree } from '../helpers/fs-tree';

vi.mock('node:worker_threads', () => ({ isMainThread: false }));

/** The working directory is process-wide and cannot be changed from a worker thread, so refuse there. */
describe('project file operations off the main thread', () => {
  it('should refuse instead of falling back to path-based operations', () => {
    const root = writeTree({ 'README.md': '# App\n' });

    expect(() => readProjectFile(root, 'README.md')).toThrow(/main thread/);
  });
});
