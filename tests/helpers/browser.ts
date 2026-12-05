import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '../../src/quality';
import { REPO_ROOT } from './v1-cli';

const STARTUP_TIMEOUT_MS = 30_000;

/**
 * A browser the tests can rely on: found and able to start with its sandbox. A browser that is
 * installed but cannot start (Chromium under AppArmor's user-namespace restriction, Ubuntu 23.10+)
 * counts as none, so tests expect what the gates report then: NOT_VERIFIED. Never --no-sandbox.
 */
export function usableBrowser(): string | null {
  const browser = findBrowser(REPO_ROOT);
  if (!browser) return null;
  const profile = mkdtempSync(join(tmpdir(), 'browser-probe-'));
  try {
    const probe = spawnSync(browser, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`, '--dump-dom', 'about:blank'], { encoding: 'utf8', timeout: STARTUP_TIMEOUT_MS });
    return probe.status === 0 && probe.stdout.includes('<html') ? browser : null;
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
