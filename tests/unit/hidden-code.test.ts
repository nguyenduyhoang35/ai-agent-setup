import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const SKIPPED_DIRS = new Set(['.git', 'node_modules', 'dist', 'coverage', '.ai-agent-setup']);
const BINARY = /\.(png|jpe?g|gif|ico|webp|woff2?|ttf|otf|pdf|zip|tgz|gz|tar)$/i;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Code pushed past the right edge of the editor by a long run of spaces: how the template payload hid. */
const HIDDEN_AFTER_SPACES = / {80,}\S/;

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) yield* files(join(dir, entry.name));
    } else if (entry.isFile() && !BINARY.test(entry.name)) {
      yield join(dir, entry.name);
    }
  }
}

describe('repository content', () => {
  it('should have no line that hides code after a long run of spaces', () => {
    const offenders: string[] = [];
    for (const file of files(ROOT)) {
      if (statSync(file).size > MAX_FILE_BYTES) continue;
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (HIDDEN_AFTER_SPACES.test(line)) offenders.push(`${relative(ROOT, file)}:${index + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
