import { readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { currentGraph, projectArchitecture, readRepoIndex, refreshRepoIndex, REPO_INDEX, writeRepoIndex } from '../../src/app/repo-index';
import { main, type CliIO } from '../../src/cli/main';
import { architectureMap, architectureMermaid, buildRepoGraph, extractImports, ProjectFiles, relatedFiles, resolveImports, sourceLanguage, type ResolveConfig } from '../../src/core/project-intelligence';
import { writeTree } from '../helpers/fs-tree';
import { REPO_ROOT } from '../helpers/v1-cli';

const NO_CONFIG: ResolveConfig = { paths: [], baseUrl: null, goModule: null };
const specifiers = (language: Parameters<typeof extractImports>[0], text: string) => extractImports(language, text).map((item) => item.specifier);

async function cli(cwd: string, argv: string[]) {
  let out = '';
  let err = '';
  const io: CliIO = { cwd, write: (text) => void (out += text), error: (text) => void (err += text), ask: null };
  return { code: await main(argv, io), out, err };
}

describe('import extraction (P1 repo intelligence)', () => {
  it('should read the import forms of JavaScript and TypeScript, and skip comments', () => {
    const text = [
      "import a from './a';",
      "import type { B } from './b';",
      "import * as c from './c';",
      "import './side-effect';",
      "export { d } from './d';",
      "export * from './e';",
      "const f = require('./f');",
      "const g = await import('./g');",
      "// import x from './commented';",
      "/* import y from './block'; */",
      "const url = 'http://example.invalid/import'; // a string is not a comment",
      'obj.import("./not-an-import");',
    ].join('\n');
    expect(specifiers('javascript', text)).toEqual(['./a', './b', './c', './side-effect', './d', './e', './f', './g']);
  });

  it('should read Python, Go and Java imports', () => {
    expect(specifiers('python', 'import os, json as j\nfrom . import util\nfrom ..pkg.mod import (a,\n  b)\n"""import not_this"""\n# import nor_this\n')).toEqual(['os', 'json', '.', '.util', '..pkg.mod', '..pkg.mod.a', '..pkg.mod.b']);
    expect(specifiers('python', 'if not re: import re\ntry: from json import loads\nexcept ImportError: pass\nx = 1; import os\n')).toEqual(['re', 'os', 'json', 'json.loads']);
    expect(specifiers('go', 'package main\nimport "fmt"\nimport (\n  "example.com/app/internal/db"\n  log "github.com/sirupsen/logrus"\n)\n// import "commented"\n')).toEqual(['fmt', 'example.com/app/internal/db', 'github.com/sirupsen/logrus']);
    expect(specifiers('java', 'package a;\nimport com.acme.Order;\nimport static com.acme.Util.max;\nimport com.acme.model.*;\n// import com.acme.Hidden;\nimport com.acme .Spaced. Name;\n')).toEqual(['com.acme.Order', 'com.acme.Util.max', 'com.acme.model.*', 'com.acme.Spaced.Name']);
  });

  it('should know which files are sources', () => {
    expect(['a.ts', 'a.d.ts', 'a.tsx', 'a.vue', 'a.py', 'a.go', 'A.java', 'a.kt', 'a.md'].map(sourceLanguage)).toEqual(['javascript', null, 'javascript', 'javascript', 'python', 'go', 'java', 'java', null]);
  });
});

describe('import resolution (P1 repo intelligence)', () => {
  const files = new ProjectFiles([
    'src/app/main.ts', 'src/app/util.ts', 'src/lib/index.ts', 'src/emitted.ts', 'src/data.json',
    'pkg/__init__.py', 'pkg/mod.py', 'pkg/sub/thing.py', 'src/svc/core.py',
    'internal/db/db.go', 'internal/db/db_test.go', 'cmd/main.go',
    'java/com/acme/Order.java', 'java/com/acme/Util.java', 'java/com/acme/model/Item.java',
  ]);

  it('should resolve relative, index, emitted-extension, path-alias and baseUrl imports', () => {
    const config: ResolveConfig = { paths: [{ pattern: '@lib/*', targets: ['src/lib/*'] }, { pattern: '@app', targets: ['src/app/main.ts'] }], baseUrl: '.', goModule: null };
    const resolved = resolveImports('src/app/main.ts', 'javascript', ['./util', '../lib', '../emitted.js', '../data.json', '@lib/index', '@app', 'src/app/util', 'react', '@scope/pkg/deep', 'fs', 'node:path', './missing', '../../../outside'].map((specifier) => ({ specifier })), files, config);
    expect(resolved.files).toEqual(['src/app/util.ts', 'src/data.json', 'src/emitted.ts', 'src/lib/index.ts']);
    expect(resolved.external).toEqual(['@scope/pkg', 'node:fs', 'node:path', 'react']);
    expect(resolved.unresolved).toEqual(['../../../outside', './missing']);
  });

  it('should resolve Python packages, Go module directories and Java classes', () => {
    const python = resolveImports('pkg/sub/thing.py', 'python', extractImports('python', 'import pkg.mod\nfrom .. import mod\nfrom svc import core\nimport requests\n'), files, NO_CONFIG);
    expect(python.files).toEqual(['pkg/__init__.py', 'pkg/mod.py', 'src/svc/core.py']);
    expect(python.external).toEqual(['requests']);
    const go = resolveImports('cmd/main.go', 'go', [{ specifier: 'example.com/app/internal/db' }, { specifier: 'example.com/app/missing' }, { specifier: 'fmt' }], files, { ...NO_CONFIG, goModule: 'example.com/app' });
    expect(go).toEqual({ files: ['internal/db/db.go'], external: ['fmt'], unresolved: ['example.com/app/missing'] });
    const java = resolveImports('java/com/acme/Order.java', 'java', extractImports('java', 'import com.acme.Util;\nimport static com.acme.Util.max;\nimport com.acme.model.*;\nimport static com.acme.Order.*;\nimport org.slf4j.Logger;\n'), files, NO_CONFIG);
    expect(java.files).toEqual(['java/com/acme/Util.java', 'java/com/acme/model/Item.java']);
    const statics = resolveImports('java/com/acme/Util.java', 'java', extractImports('java', 'import static com.acme.Order.*;\n'), files, NO_CONFIG);
    expect(statics).toEqual({ files: ['java/com/acme/Order.java'], external: [], unresolved: [] });
    expect(java.external).toEqual(['org.slf4j']);
  });
});

describe('repository graph (P1 repo intelligence)', () => {
  const graph = buildRepoGraph([
    { path: 'a/x.ts', language: 'javascript', imports: ['b/y.ts'], external: ['react'], unresolved: [] },
    { path: 'b/y.ts', language: 'javascript', imports: ['c/z.ts'], external: [], unresolved: ['./gone'] },
    { path: 'c/z.ts', language: 'javascript', imports: ['b/y.ts'], external: [], unresolved: [] },
    { path: 'd/w.ts', language: 'javascript', imports: ['a/x.ts'], external: [], unresolved: [] },
  ]);

  it('should find dependencies and dependents up to a depth, nearest first', () => {
    expect(relatedFiles(graph, ['a/x.ts'])).toEqual([
      { path: 'b/y.ts', relation: 'dependency', distance: 1 },
      { path: 'd/w.ts', relation: 'dependent', distance: 1 },
    ]);
    expect(relatedFiles(graph, ['a/x.ts'], 2).map((file) => `${file.relation}:${file.path}:${file.distance}`)).toEqual(['dependency:b/y.ts:1', 'dependent:d/w.ts:1', 'dependency:c/z.ts:2']);
  });

  it('should group JVM files by the package after the prefix most of them share', () => {
    const java = (path: string, imports: string[] = []) => ({ path, language: 'java', imports, external: [], unresolved: [] });
    const root = 'app/src/main/java/vn/acme/shop';
    const jvm = buildRepoGraph([
      ...Array.from({ length: 12 }, (_, index) => java(`${root}/order/O${index}.java`, [`${root}/billing/B.java`])),
      java(`${root}/billing/B.java`),
      java('app/src/main/java/vn/other/Stray.java'),
      java('app/src/test/java/vn/acme/shop/order/OTest.java', [`${root}/order/O0.java`]),
    ]);
    expect(architectureMap(jvm).modules.map((module) => `${module.path}:${module.files}->${module.dependsOn.map((edge) => edge.module).join(',')}`)).toEqual([
      'app/src/main/java/vn/acme/shop/billing:1->',
      'app/src/main/java/vn/acme/shop/order:12->app/src/main/java/vn/acme/shop/billing',
      'app/src/main/java/vn/other:1->',
      'app/src/test/java/vn/acme/shop/order:1->app/src/main/java/vn/acme/shop/order',
    ]);
  });

  it('should map modules, their edges and cycles, and draw them', () => {
    const map = architectureMap(graph);
    expect(map.modules.map((module) => `${module.path}->${module.dependsOn.map((edge) => edge.module).join(',')}`)).toEqual(['a->b', 'b->c', 'c->b', 'd->a']);
    expect(map.cycles).toEqual([['b', 'c']]);
    expect(map.unresolved).toEqual([{ path: 'b/y.ts', imports: ['./gone'] }]);
    expect(architectureMermaid(map)).toContain('m1 -->|1| m2');
  });
});

describe('repository index (P1 repo intelligence)', () => {
  const project = () =>
    writeTree({
      'package.json': '{"name":"demo"}\n',
      'tsconfig.json': '{\n  // comment\n  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] }, },\n}\n',
      'src/a.ts': "import { b } from '@/b';\nexport const a = b;\n",
      'src/b.ts': "import { c } from './c';\nexport const b = c;\n",
      'src/c.ts': 'export const c = 1;\n',
    }, 'repo-index-');
  const old = (root: string, path: string) => utimesSync(join(root, path), new Date(2020, 0, 1), new Date(2020, 0, 1));

  it('should read only the files that changed since the stored index', () => {
    const root = project();
    for (const path of ['src/a.ts', 'src/b.ts', 'src/c.ts']) old(root, path);
    const first = writeRepoIndex(root);
    expect(first).toMatchObject({ sources: 3, parsed: 3, rebuilt: true });
    expect(readRepoIndex(root)?.files['src/a.ts']?.imports).toEqual([{ specifier: '@/b' }]);

    const unchanged = refreshRepoIndex(root).changes;
    expect(unchanged).toMatchObject({ parsed: 0, reused: 3, added: [], changed: [], removed: [], rebuilt: false });

    writeFileSync(join(root, 'src/c.ts'), "import { a } from './a';\nexport const c = a;\n");
    writeFileSync(join(root, 'src/d.ts'), "import { a } from './a';\n");
    const after = refreshRepoIndex(root).changes;
    expect(after).toMatchObject({ parsed: 2, reused: 2, added: ['src/d.ts'], changed: ['src/c.ts'], removed: [] });
    expect(projectArchitecture(root).cycles).toEqual([]);
    const related = relatedFiles(currentGraph(root).graph, ['src/a.ts']).map((file) => `${file.relation}:${file.path}`);
    expect(related).toEqual(['dependency:src/b.ts', 'dependent:src/c.ts', 'dependent:src/d.ts']);
  });

  it('should read a file again when its content changed without its size or time changing', () => {
    const root = project();
    // The file was written just before the scan: the same size and time no longer prove the same content.
    const recent = Math.floor(Date.now() / 1000);
    utimesSync(join(root, 'src/c.ts'), recent, recent);
    writeRepoIndex(root);
    writeFileSync(join(root, 'src/c.ts'), 'export const c = 2;\n');
    utimesSync(join(root, 'src/c.ts'), recent, recent);
    expect(statSync(join(root, 'src/c.ts')).mtimeMs).toBe(readRepoIndex(root)!.files['src/c.ts']!.mtimeMs);
    expect(refreshRepoIndex(root).changes).toMatchObject({ changed: ['src/c.ts'], parsed: 1 });
  });

  it('should rebuild when the configuration changes, and ignore a broken index', () => {
    const root = project();
    for (const path of ['src/a.ts', 'src/b.ts', 'src/c.ts']) old(root, path);
    writeRepoIndex(root);
    writeFileSync(join(root, 'tsconfig.json'), '{ "compilerOptions": { "paths": { "~/*": ["src/*"] } } }\n');
    expect(refreshRepoIndex(root).changes).toMatchObject({ rebuilt: true, parsed: 3 });
    writeRepoIndex(root);
    const stored = JSON.parse(readFileSync(join(root, REPO_INDEX), 'utf8')) as { parser: number };
    writeFileSync(join(root, REPO_INDEX), JSON.stringify({ ...stored, parser: stored.parser - 1 }));
    expect(refreshRepoIndex(root).changes).toMatchObject({ rebuilt: true, parsed: 3 });
    writeFileSync(join(root, REPO_INDEX), '{ not json');
    expect(readRepoIndex(root)).toBeNull();
  });

  it('should answer index, status, map and related from the command line', async () => {
    const root = project();
    expect((await cli(root, ['repo', 'status'])).code).toBe(2);
    const indexed = await cli(root, ['repo', 'index']);
    expect(indexed.code).toBe(0);
    expect(indexed.out).toContain('3 source file(s): 3 read');
    expect((await cli(root, ['repo', 'status'])).out).toContain('matches the project');
    expect((await cli(root, ['repo', 'map'])).out).toContain('Cycles between modules: none');
    expect((await cli(root, ['repo', 'map', '--mermaid'])).out).toMatch(/^flowchart LR/);
    const related = await cli(root, ['repo', 'related', 'src/b.ts', '--json']);
    expect(JSON.parse(related.out)).toMatchObject({ related: [{ path: 'src/c.ts', relation: 'dependency' }, { path: 'src/a.ts', relation: 'dependent' }] });
    expect((await cli(root, ['repo', 'related', 'src/b.ts', '--depth', '0'])).code).not.toBe(0);
  });

  it('should list the files that import a change in impact, only when the project has an index', async () => {
    const root = project();
    expect((await cli(root, ['impact', 'src/c.ts'])).out).not.toContain('Imported by');
    writeRepoIndex(root);
    expect((await cli(root, ['impact', 'src/c.ts'])).out).toContain('Imported by (repo index): src/b.ts');
    expect(JSON.parse((await cli(root, ['impact', 'src/c.ts', '--json'])).out)).not.toHaveProperty('dependents');
  });
});

describe('repository graph against the TypeScript compiler (oracle)', () => {
  it('should find the same project imports as the compiler for every source file of this repository', () => {
    const configPath = join(REPO_ROOT, 'tsconfig.json');
    const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, (path) => ts.sys.readFile(path)).config, ts.sys, REPO_ROOT);
    const { graph } = currentGraph(REPO_ROOT);
    const sources = [...graph.files.keys()].filter((path) => path.startsWith('src/') && path.endsWith('.ts'));
    expect(sources.length).toBeGreaterThan(150);
    const differences: string[] = [];
    for (const path of sources) {
      const text = readFileSync(join(REPO_ROOT, path), 'utf8');
      const expected = new Set<string>();
      for (const imported of ts.preProcessFile(text, true, true).importedFiles) {
        const resolved = ts.resolveModuleName(imported.fileName, join(REPO_ROOT, path), parsed.options, ts.sys).resolvedModule;
        if (!resolved || resolved.isExternalLibraryImport) continue;
        const relative = resolved.resolvedFileName.slice(REPO_ROOT.length + 1);
        if (!relative.startsWith('node_modules/')) expected.add(relative);
      }
      const actual = new Set(graph.files.get(path)!.imports);
      const missing = [...expected].filter((file) => !actual.has(file));
      const extra = [...actual].filter((file) => !expected.has(file));
      if (missing.length || extra.length) differences.push(`${path}: missing ${missing.join(',') || '-'}; extra ${extra.join(',') || '-'}`);
    }
    expect(differences).toEqual([]);
  });
});
