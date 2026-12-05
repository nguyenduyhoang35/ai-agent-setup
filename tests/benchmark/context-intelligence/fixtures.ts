import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Projects the benchmark runs on, all in fresh temporary directories (the benchmark writes indexes
 * and journals there, never in the repository it measures):
 * - small: a hand-written service with known dependencies, decisions and tests;
 * - monorepo: generated workspace packages that import each other through tsconfig `paths`;
 * - self: this repository at a commit, extracted with git archive.
 */
export const git = (root: string, ...args: string[]) => spawnSync('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

function writeAll(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

function commitAll(root: string): void {
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'bench base');
}

export function smallProject(): string {
  const root = mkdtempSync(join(tmpdir(), 'ci-bench-small-'));
  writeAll(root, {
    'package.json': '{"name":"shop","type":"module"}\n',
    'tsconfig.json': '{"compilerOptions":{"strict":true,"module":"ESNext","moduleResolution":"Bundler"}}\n',
    'src/money.ts': 'export function toCents(value: number): number {\n  return Math.round(value * 100);\n}\nexport function format(cents: number): string {\n  return `${cents / 100}`;\n}\n',
    'src/cart.ts': 'import { toCents } from "./money";\nexport function total(items: number[]): number {\n  return items.reduce((sum, item) => sum + toCents(item), 0);\n}\n',
    'src/checkout.ts': 'import { total } from "./cart";\nimport { format } from "./money";\nexport function receipt(items: number[]): string {\n  return format(total(items));\n}\n',
    'src/api/orders.ts': 'import { receipt } from "../checkout";\nexport function postOrder(items: number[]) {\n  return { body: receipt(items) };\n}\n',
    'src/api/index.ts': 'export { postOrder } from "./orders";\n',
    'src/report.ts': 'import type { Item } from "./types";\nexport function count(items: Item[]): number {\n  return items.length;\n}\n',
    'src/types.ts': 'export interface Item { price: number }\n',
    'src/lazy.ts': 'export async function load() {\n  const { total } = await import("./cart");\n  return total([1]);\n}\n',
    'src/unrelated.ts': 'export function other(): number {\n  return 1;\n}\n',
    'tests/cart.test.ts': 'import { total } from "../src/cart";\nif (total([1]) !== 100) throw new Error("cart");\n',
    'tests/money.test.ts': 'import { toCents } from "../src/money";\nif (toCents(1) !== 100) throw new Error("money");\n',
    'tests/api.test.ts': 'import { postOrder } from "../src/api";\npostOrder([1]);\n',
    'tests/report.test.ts': 'import { count } from "../src/report";\ncount([]);\n',
  });
  commitAll(root);
  return root;
}

/** `packages` workspace packages of `modules` files; each module imports the previous one and one of another package. */
export function monorepo(packages = 20, modules = 50): string {
  const root = mkdtempSync(join(tmpdir(), 'ci-bench-mono-'));
  const files: Record<string, string> = {
    'package.json': '{"name":"mono","private":true,"workspaces":["packages/*"]}\n',
    'tsconfig.json': `${JSON.stringify({ compilerOptions: { strict: true, module: 'ESNext', moduleResolution: 'Bundler', baseUrl: '.', paths: { '@mono/*': ['packages/*/src'] } } })}\n`,
  };
  for (let p = 0; p < packages; p += 1) {
    files[`packages/p${p}/package.json`] = `{"name":"@mono/p${p}"}\n`;
    const exports: string[] = [];
    for (let m = 0; m < modules; m += 1) {
      const imports = [m > 0 ? `import { f${p}_${m - 1} } from "./m${m - 1}";` : '', p > 0 && m % 10 === 0 ? `import { f${p - 1}_${m} } from "@mono/p${p - 1}";` : ''].filter(Boolean);
      const calls = [m > 0 ? `f${p}_${m - 1}()` : '0', p > 0 && m % 10 === 0 ? `f${p - 1}_${m}()` : '0'].join(' + ');
      files[`packages/p${p}/src/m${m}.ts`] = `${imports.join('\n')}\nexport function f${p}_${m}(): number {\n  return ${calls} + 1;\n}\n`;
      exports.push(`export { f${p}_${m} } from "./m${m}";`);
    }
    files[`packages/p${p}/src/index.ts`] = `${exports.join('\n')}\n`;
    files[`packages/p${p}/test/m0.test.ts`] = `import { f${p}_0 } from "../src/m0";\nf${p}_0();\n`;
  }
  writeAll(root, files);
  commitAll(root);
  return root;
}

/** The repository at `commit`, extracted into a temporary directory (git archive; no history). */
export function selfProject(repo: string, commit: string): string {
  const root = mkdtempSync(join(tmpdir(), 'ci-bench-self-'));
  const archive = spawnSync('git', ['archive', '--format=tar', commit], { cwd: repo, maxBuffer: 512 * 1024 * 1024 });
  if (archive.status !== 0) throw new Error(`git archive ${commit} failed`);
  const untar = spawnSync('tar', ['-x', '-C', root], { input: archive.stdout });
  if (untar.status !== 0) throw new Error('tar -x failed');
  commitAll(root);
  return root;
}
