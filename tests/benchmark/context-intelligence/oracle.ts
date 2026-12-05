import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import ts from 'typescript';

/**
 * Ground truth for the context-intelligence benchmark, computed with the TypeScript compiler (not
 * with the toolkit's own parser): module resolution as tsc does it, and references as the language
 * service finds them. Only TypeScript/JavaScript files are judged.
 */
export const ORACLE_EXTENSIONS = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

const posix = (path: string) => path.split(sep).join('/');

function compilerOptions(root: string): ts.CompilerOptions {
  const configPath = ts.findConfigFile(root, (path) => ts.sys.fileExists(path), 'tsconfig.json');
  const defaults: ts.CompilerOptions = { allowJs: true, moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.Preserve };
  // tsc returns forward slashes on Windows, so compare through path.relative, not by prefix.
  const outside = !configPath || relative(root, configPath).startsWith('..') || isAbsolute(relative(root, configPath));
  if (outside) return defaults;
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined });
  return { ...defaults, ...(parsed?.options ?? {}), allowJs: true, noEmit: true };
}

export interface OracleGraph {
  imports: Map<string, Set<string>>;
  importedBy: Map<string, Set<string>>;
  options: ts.CompilerOptions;
}

/** Project files each file imports (static, re-export, require and dynamic import), resolved like tsc. */
export function oracleGraph(root: string, files: readonly string[]): OracleGraph {
  const options = compilerOptions(root);
  const host = ts.createCompilerHost(options);
  const cache = ts.createModuleResolutionCache(root, (name) => name, options);
  const inside = new Set(files);
  const imports = new Map<string, Set<string>>();
  const importedBy = new Map<string, Set<string>>();
  for (const file of files) {
    const absolute = join(root, file);
    const info = ts.preProcessFile(readFileSync(absolute, 'utf8'), true, true);
    const targets = new Set<string>();
    for (const imported of info.importedFiles) {
      const resolved = ts.resolveModuleName(imported.fileName, absolute, options, host, cache).resolvedModule;
      if (!resolved || resolved.isExternalLibraryImport) continue;
      const target = posix(relative(root, resolved.resolvedFileName));
      if (target !== file && inside.has(target)) targets.add(target);
    }
    imports.set(file, targets);
    for (const target of targets) importedBy.set(target, new Set([...(importedBy.get(target) ?? []), file]));
  }
  return { imports, importedBy, options };
}

/** Files that reach `seed` through imports, any number of steps. */
export function oracleDependents(graph: OracleGraph, seed: string): Set<string> {
  const seen = new Set<string>();
  let frontier = [seed];
  while (frontier.length) {
    const next: string[] = [];
    for (const path of frontier) {
      for (const importer of graph.importedBy.get(path) ?? []) {
        if (importer === seed || seen.has(importer)) continue;
        seen.add(importer);
        next.push(importer);
      }
    }
    frontier = next;
  }
  return seen;
}

export interface ExportedFunction {
  file: string;
  name: string;
  /** Offset of the name in the file. */
  position: number;
}

/** Exported top-level functions of a file, read from its syntax tree. */
export function exportedFunctions(root: string, file: string): ExportedFunction[] {
  const text = readFileSync(join(root, file), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: ExportedFunction[] = [];
  for (const statement of source.statements) {
    const exported = ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (exported && ts.isFunctionDeclaration(statement) && statement.name) found.push({ file, name: statement.name.text, position: statement.name.getStart(source) });
  }
  return found;
}

/** A language service over the project files, for references. */
export function referenceFinder(root: string, files: readonly string[], options: ts.CompilerOptions): (fn: ExportedFunction) => Set<string> {
  const texts = new Map<string, string>();
  const read = (absolute: string) => {
    if (!texts.has(absolute)) texts.set(absolute, ts.sys.readFile(absolute) ?? '');
    return texts.get(absolute)!;
  };
  const names = files.map((file) => join(root, file));
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => names,
    getScriptVersion: () => '1',
    getScriptSnapshot: (name) => (ts.sys.fileExists(name) ? ts.ScriptSnapshot.fromString(read(name)) : undefined),
    getCurrentDirectory: () => root,
    getCompilationSettings: () => ({ ...options, noEmit: true }),
    getDefaultLibFileName: (settings) => ts.getDefaultLibFilePath(settings),
    fileExists: (path) => ts.sys.fileExists(path),
    readFile: (path, encoding) => ts.sys.readFile(path, encoding),
    readDirectory: (path, extensions, exclude, include, depth) => ts.sys.readDirectory(path, extensions, exclude, include, depth),
    directoryExists: (path) => ts.sys.directoryExists(path),
    getDirectories: (path) => ts.sys.getDirectories(path),
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  return (fn) => {
    const users = new Set<string>();
    for (const symbol of service.findReferences(join(root, fn.file), fn.position) ?? []) {
      for (const reference of symbol.references) {
        const path = posix(relative(root, reference.fileName));
        if (path !== fn.file && !path.startsWith('..') && !path.includes('node_modules/')) users.add(path);
      }
    }
    return users;
  };
}
