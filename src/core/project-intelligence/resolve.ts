import { builtinModules } from 'node:module';
import { posix } from 'node:path';
import type { ImportSpecifier, SourceLanguage } from './imports';

/** What resolution needs from the project's configuration; every field is optional data. */
export interface ResolveConfig {
  /** tsconfig/jsconfig `compilerOptions.paths`, relative to `baseUrl`. */
  paths: Array<{ pattern: string; targets: string[] }>;
  /** tsconfig/jsconfig `compilerOptions.baseUrl`, relative to the project root, or null. */
  baseUrl: string | null;
  /** `module` line of go.mod, or null. */
  goModule: string | null;
}

export interface ResolvedImports {
  /** Project files the source imports. */
  files: string[];
  /** Packages outside the project (npm package, Python top-level module, Go import path, Java package). */
  external: string[];
  /** Relative or aliased imports that point at no project file. */
  unresolved: string[];
}

const JS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.vue', '.svelte'];
const JS_EMITTED: Record<string, string[]> = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] };
const NODE_BUILTINS = new Set(builtinModules);
const PYTHON_ROOTS = ['', 'src/'];

const append = (map: Map<string, string[]>, key: string, value: string) => {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
};

/** Files of the project, with lookups the resolvers need, built once per graph. */
export class ProjectFiles {
  readonly all: ReadonlySet<string>;
  private readonly byDirectory = new Map<string, string[]>();
  private readonly byName = new Map<string, string[]>();

  constructor(paths: readonly string[]) {
    this.all = new Set(paths);
    for (const path of paths) {
      const dir = posix.dirname(path);
      const name = posix.basename(path);
      append(this.byDirectory, dir, path);
      append(this.byName, name, path);
    }
  }

  inDirectory(dir: string): string[] {
    return this.byDirectory.get(dir === '' ? '.' : dir) ?? [];
  }

  /** Files in a directory that is `dir` or ends with `/<dir>`. */
  inDirectoriesEndingWith(dir: string): string[] {
    return [...this.byDirectory.entries()].filter(([candidate]) => candidate === dir || candidate.endsWith(`/${dir}`)).flatMap(([, files]) => files);
  }

  /** Paths equal to `suffix` or ending with `/<suffix>`. */
  endingWith(suffix: string): string[] {
    return (this.byName.get(posix.basename(suffix)) ?? []).filter((path) => path === suffix || path.endsWith(`/${suffix}`));
  }
}

/** A relative path inside the project, or null when it leaves the project. */
function inside(path: string): string | null {
  const normal = posix.normalize(path);
  return normal === '..' || normal.startsWith('../') || posix.isAbsolute(normal) ? null : normal.replace(/^\.\//, '');
}

function javascriptCandidates(base: string): string[] {
  const extension = posix.extname(base);
  const swapped = (JS_EMITTED[extension] ?? []).map((replacement) => base.slice(0, -extension.length) + replacement);
  return [base, ...swapped, ...JS_EXTENSIONS.map((ext) => base + ext), ...JS_EXTENSIONS.map((ext) => `${base}/index${ext}`)];
}

function firstExisting(files: ProjectFiles, candidates: string[]): string | null {
  for (const candidate of candidates) {
    const path = inside(candidate);
    if (path !== null && files.all.has(path)) return path;
  }
  return null;
}

function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}

function resolveJavascript(from: string, specifier: string, files: ProjectFiles, config: ResolveConfig, out: ResolvedImports) {
  const bare = specifier.split(/[?#]/)[0]!;
  if (bare.startsWith('.') || bare.startsWith('/')) {
    const target = bare.startsWith('/') ? null : firstExisting(files, javascriptCandidates(posix.join(posix.dirname(from), bare)));
    if (target) out.files.push(target);
    else out.unresolved.push(specifier);
    return;
  }
  for (const { pattern, targets } of config.paths) {
    const star = pattern.indexOf('*');
    const matches = star < 0 ? bare === pattern : bare.startsWith(pattern.slice(0, star)) && bare.endsWith(pattern.slice(star + 1));
    if (!matches) continue;
    const middle = star < 0 ? '' : bare.slice(star, bare.length - (pattern.length - star - 1));
    const base = config.baseUrl ?? '.';
    const target = firstExisting(files, targets.flatMap((item) => javascriptCandidates(posix.join(base, item.replace('*', middle)))));
    if (target) return void out.files.push(target);
    return void out.unresolved.push(specifier);
  }
  if (config.baseUrl !== null) {
    const target = firstExisting(files, javascriptCandidates(posix.join(config.baseUrl, bare)));
    if (target) return void out.files.push(target);
  }
  if (bare.startsWith('node:') || NODE_BUILTINS.has(bare)) out.external.push(bare.startsWith('node:') ? bare : `node:${bare}`);
  else out.external.push(packageName(bare));
}

function pythonModule(files: ProjectFiles, base: string): string | null {
  return firstExisting(files, [`${base}.py`, `${base}/__init__.py`]);
}

function resolvePython(from: string, item: ImportSpecifier, files: ProjectFiles, out: ResolvedImports) {
  const { specifier } = item;
  const dots = /^\.*/.exec(specifier)![0].length;
  const rest = specifier.slice(dots).split('.').filter(Boolean).join('/');
  if (dots > 0) {
    let dir = posix.dirname(from);
    for (let level = 1; level < dots; level += 1) dir = posix.dirname(dir);
    // `from . import name` names a package that may have no __init__.py; its modules come as optional names.
    const target = rest === '' ? firstExisting(files, [posix.join(dir, '__init__.py')]) : pythonModule(files, posix.join(dir, rest));
    if (target) out.files.push(target);
    else if (!item.optional && rest !== '') out.unresolved.push(specifier);
    return;
  }
  for (const root of PYTHON_ROOTS) {
    const target = pythonModule(files, `${root}${rest}`);
    if (target) return void out.files.push(target);
    // A namespace package (a directory without __init__.py) is the project's, not a library.
    if (files.inDirectory(`${root}${rest}`).some((path) => path.endsWith('.py'))) return;
  }
  if (!item.optional) out.external.push(specifier.split('.')[0]!);
}

function resolveGo(specifier: string, files: ProjectFiles, config: ResolveConfig, out: ResolvedImports) {
  const module = config.goModule;
  if (module && (specifier === module || specifier.startsWith(`${module}/`))) {
    const dir = specifier === module ? '.' : specifier.slice(module.length + 1);
    const targets = files.inDirectory(dir).filter((path) => path.endsWith('.go') && !path.endsWith('_test.go'));
    if (targets.length > 0) out.files.push(...targets);
    else out.unresolved.push(specifier);
    return;
  }
  out.external.push(specifier);
}

function resolveJava(specifier: string, files: ProjectFiles, out: ResolvedImports) {
  const parts = specifier.replace(/\.\*$/, '').split('.');
  if (specifier.endsWith('.*')) {
    const targets = files.inDirectoriesEndingWith(parts.join('/')).filter((path) => /\.(java|kt)$/.test(path));
    if (targets.length > 0) return void out.files.push(...targets);
  }
  // A static import names a member, and `Class.*` the members of a class: try the class, then its enclosing class.
  for (let length = parts.length; length >= 2; length -= 1) {
    const base = parts.slice(0, length).join('/');
    const targets = [`${base}.java`, `${base}.kt`].flatMap((suffix) => files.endingWith(suffix));
    if (targets.length > 0) return void out.files.push(...targets);
  }
  out.external.push(parts.slice(0, Math.min(2, parts.length)).join('.'));
}

/** Resolves the imports of one file against the project's files. Deterministic and offline. */
export function resolveImports(from: string, language: SourceLanguage, imports: readonly ImportSpecifier[], files: ProjectFiles, config: ResolveConfig): ResolvedImports {
  const out: ResolvedImports = { files: [], external: [], unresolved: [] };
  for (const item of imports) {
    if (language === 'javascript') resolveJavascript(from, item.specifier, files, config, out);
    else if (language === 'python') resolvePython(from, item, files, out);
    else if (language === 'go') resolveGo(item.specifier, files, config, out);
    else resolveJava(item.specifier, files, out);
  }
  const unique = (values: string[]) => [...new Set(values)].sort();
  return { files: unique(out.files).filter((path) => path !== from), external: unique(out.external), unresolved: unique(out.unresolved) };
}
