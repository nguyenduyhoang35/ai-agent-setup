import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse } from 'yaml';
import { FoundationRegistry, type FoundationDiagnostic, type FoundationEntry, type FoundationEvidence, type LoadedFoundation } from '../core/foundation';
import { compareCodeUnits } from '../shared/compare';
import { SchemaValidator } from '../registry';

export const FOUNDATION_SCHEMA_ID = 'urn:ai-agent-setup:foundation:v1:entry';
/** Where each kind lives under the registry root. Implementations are one directory each. */
const ENTRY_GLOBS = { standards: 'standards', templates: 'templates', source: 'source' } as const;
export const EVIDENCE_DIR = 'evidence';
/** Files of an implementation directory that do not change what its tests prove. */
const NOT_IN_DIGEST = new Set(['foundation.yaml', 'README.md']);

const posix = (path: string) => path.split(sep).join('/');

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) return [];
      return entry.isDirectory() ? (entry.name === 'node_modules' || entry.name === 'target' || entry.name === '__pycache__' ? [] : walk(full)) : [full];
    })
    .sort((a, b) => compareCodeUnits(a, b));
}

/** Entry files: `standards/*.yaml`, `templates/*.yaml`, `source/<id>/foundation.yaml`. */
function entryFiles(root: string): string[] {
  const yaml = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((name) => /\.ya?ml$/.test(name)).map((name) => join(dir, name)) : []);
  const source = join(root, ENTRY_GLOBS.source);
  const implementations = existsSync(source) ? readdirSync(source, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(source, entry.name, 'foundation.yaml')).filter((file) => existsSync(file)) : [];
  return [...yaml(join(root, ENTRY_GLOBS.standards)), ...yaml(join(root, ENTRY_GLOBS.templates)), ...implementations].sort((a, b) => compareCodeUnits(a, b));
}

/**
 * Digest of what an implementation's tests prove: every file of its directory except the metadata and
 * the readme, by path and content. Evidence recorded for another digest is stale.
 */
export function implementationDigest(dir: string): string {
  const hash = createHash('sha256');
  for (const file of walk(dir)) {
    const path = posix(relative(dir, file));
    if (NOT_IN_DIGEST.has(path)) continue;
    hash.update(`${path}\0`).update(readFileSync(file)).update('\0');
  }
  return `sha256:${hash.digest('hex')}`;
}

/** Text a search indexes for an entry: the standard's body or the implementation's/template's docs. */
function searchableText(item: LoadedFoundation): string {
  const reference = item.entry.kind === 'Standard' ? item.entry.body : item.entry.docs;
  try {
    return readFileSync(resolve(item.dir, reference), 'utf8');
  } catch {
    return '';
  }
}

export interface LoadedRegistry {
  root: string;
  registry: FoundationRegistry;
  diagnostics: FoundationDiagnostic[];
}

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** File references an entry makes, each relative to the entry's directory, that must exist inside the registry or package. */
function referencedFiles(entry: FoundationEntry): string[] {
  switch (entry.kind) {
    case 'Standard':
      return [entry.body];
    case 'Implementation':
      return [entry.docs, entry.example, ...entry.files];
    case 'Template':
      return [entry.docs];
  }
}

/**
 * Loads and validates the foundation registry at `root` (normally `<package>/foundations`).
 * `packageRoot` is where template paths resolve; `catalogRules` are the rule ids standards may cite.
 */
export function loadFoundations(root: string, packageRoot: string, catalogRules: ReadonlySet<string>): LoadedRegistry {
  const schemas = new SchemaValidator(join(root, 'schemas'));
  const items: LoadedFoundation[] = [];
  const diagnostics: FoundationDiagnostic[] = [];
  for (const file of entryFiles(root)) {
    const rel = posix(relative(root, file));
    let value: unknown;
    try {
      value = parse(readFileSync(file, 'utf8'));
    } catch (error) {
      diagnostics.push({ severity: 'error', code: 'E_PARSE', file: rel, id: null, message: `Invalid YAML: ${(error as Error).message}` });
      continue;
    }
    const check = schemas.validate(FOUNDATION_SCHEMA_ID, value);
    const id = typeof (value as { id?: unknown })?.id === 'string' ? (value as { id: string }).id : null;
    if (!check.valid) {
      for (const message of check.errors) diagnostics.push({ severity: 'error', code: 'E_SCHEMA', file: rel, id, message });
      continue;
    }
    const item: LoadedFoundation = { entry: value as FoundationEntry, file: rel, dir: dirname(file) };
    const expected = item.entry.kind === 'Standard' ? 'standards/' : item.entry.kind === 'Template' ? 'templates/' : 'source/';
    if (!rel.startsWith(expected)) diagnostics.push({ severity: 'error', code: 'E_LOCATION', file: rel, id, message: `a ${item.entry.kind} belongs under ${expected}` });
    for (const reference of referencedFiles(item.entry)) {
      const path = resolve(item.dir, reference);
      if (!inside(root, path)) diagnostics.push({ severity: 'error', code: 'E_FILE', file: rel, id, message: `${reference} points outside the registry` });
      else if (!existsSync(path) || lstatSync(path).isSymbolicLink()) diagnostics.push({ severity: 'error', code: 'E_FILE', file: rel, id, message: `${reference} does not exist or is a link` });
    }
    if (item.entry.kind === 'Template') {
      const path = resolve(packageRoot, item.entry.path);
      if (!inside(packageRoot, path) || !existsSync(path)) diagnostics.push({ severity: 'error', code: 'E_FILE', file: rel, id, message: `template path ${item.entry.path} does not exist in the package` });
    }
    items.push(item);
  }
  const registry = new FoundationRegistry(items, searchableText);
  diagnostics.push(...registry.validate(catalogRules));
  return { root, registry, diagnostics };
}

/** Reads `evidence/<id>.json`; null when there is none or it does not parse. */
export function readEvidence(root: string, id: string): FoundationEvidence | null {
  try {
    const value = JSON.parse(readFileSync(join(root, EVIDENCE_DIR, `${id}.json`), 'utf8')) as FoundationEvidence;
    return value.schemaVersion === 'foundation-evidence/v1' && value.id === id ? value : null;
  } catch {
    return null;
  }
}
