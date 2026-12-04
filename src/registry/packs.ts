import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { compareCodeUnits } from '../shared/compare';
import { loadCatalogFiles } from './loader';
import { KIND_DIRECTORIES, type EntityKind } from './types';

/**
 * Packs (P4): extra catalog entries from outside the toolkit. A pack is a directory with `pack.yaml` and
 * the usual kind directories. It may add instructions only: agents, skills, rules, workflows,
 * capabilities and domains, as text. It may not add tools, profiles, policies, schemas, hooks or any
 * file that runs, and its entries may not ask for more than the permission ceiling unless a person
 * grants the extra permission when installing it.
 */
export const PACK_MANIFEST = 'pack.yaml';
export const PACK_KINDS: readonly EntityKind[] = ['Domain', 'Capability', 'Agent', 'Skill', 'Rule', 'Workflow'];
/** What a pack's entries may ask for without a grant: read, write, and the project's own scripts. */
export const PERMISSION_CEILING = [/^fs\.read(:.+)?$/, /^fs\.write(:.+)?$/, /^cmd:project-scripts$/];

const TEXT_EXTENSIONS = new Set(['.yaml', '.yml', '.md', '.txt', '.json']);
const TOP_FILES = new Set([PACK_MANIFEST, 'README.md', 'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'NOTICE', 'NOTICE.md', 'CHANGELOG.md']);
const KIND_DIRS = new Set(PACK_KINDS.map((kind) => KIND_DIRECTORIES[kind]));
export const PACK_LIMITS = { files: 2000, fileBytes: 1024 * 1024, totalBytes: 20 * 1024 * 1024 };

export interface PackDependency {
  id: string;
  version: string;
}

/** Contract `urn:ai-agent-setup:contracts:v1:pack` (catalog/schemas/pack.schema.json). */
export interface PackManifest {
  apiVersion: 'pack.ai-agent-setup/v1';
  id: string;
  name: string;
  version: string;
  description: string;
  /** SPDX licence expression. */
  license: string;
  /** What the author says about where the pack comes from; the recorded source is authoritative. */
  provenance?: { repository?: string; authors?: string[] };
  compatibility: { toolkit: string; adapters?: string[] };
  dependencies?: PackDependency[];
}

export interface PackInspection {
  /** Files of the pack, relative to its root with `/`, sorted. */
  files: string[];
  bytes: number;
  /** Reasons the pack cannot be installed. */
  problems: string[];
  /** Permissions its entries ask for beyond the ceiling, with the entries asking. */
  permissions: Array<{ permission: string; entries: string[] }>;
  /** Entry ids by kind. */
  entries: Array<{ id: string; kind: string; status: string }>;
}

const toPosix = (path: string) => path.split(sep).join('/');
const list = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);

function walk(root: string, dir: string, out: { files: string[]; bytes: number; problems: string[] }) {
  for (const name of readdirSync(dir).sort()) {
    if (dir === root && name === '.git') continue;
    const full = join(dir, name);
    const path = toPosix(relative(root, full));
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) out.problems.push(`${path}: symbolic links are not allowed`);
    else if (stat.isDirectory()) {
      if (dir === root && !KIND_DIRS.has(name)) out.problems.push(`${path}/: a pack may only contain ${[...KIND_DIRS].join(', ')} directories`);
      else walk(root, full, out);
    } else if (!stat.isFile()) out.problems.push(`${path}: not a regular file`);
    else {
      if (dir === root && !TOP_FILES.has(name)) out.problems.push(`${path}: unexpected file at the top of the pack`);
      if (!TEXT_EXTENSIONS.has(extname(name).toLowerCase()) && !(dir === root && TOP_FILES.has(name))) out.problems.push(`${path}: only text files are allowed (${[...TEXT_EXTENSIONS].join(', ')})`);
      if (stat.mode & 0o111) out.problems.push(`${path}: executable files are not allowed`);
      if (stat.size > PACK_LIMITS.fileBytes) out.problems.push(`${path}: larger than ${PACK_LIMITS.fileBytes} bytes`);
      out.files.push(path);
      out.bytes += stat.size;
    }
  }
}

const within = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** Checks a pack directory without trusting it: file types, layout, entry kinds, references, permissions. */
export function inspectPack(root: string, grants: readonly string[] = []): PackInspection {
  const found = { files: [] as string[], bytes: 0, problems: [] as string[] };
  walk(root, root, found);
  if (!found.files.includes(PACK_MANIFEST)) found.problems.push(`${PACK_MANIFEST} is missing`);
  if (found.files.length > PACK_LIMITS.files) found.problems.push(`more than ${PACK_LIMITS.files} files`);
  if (found.bytes > PACK_LIMITS.totalBytes) found.problems.push(`larger than ${PACK_LIMITS.totalBytes} bytes in all`);

  const { raw, diagnostics } = loadCatalogFiles(root);
  found.problems.push(...diagnostics.map((diagnostic) => `${toPosix(relative(root, diagnostic.file ?? root))}: ${diagnostic.message}`));
  const asked = new Map<string, string[]>();
  const entries: PackInspection['entries'] = [];
  for (const { value, file, directoryKind } of raw) {
    const id = String(value.id);
    const where = toPosix(relative(root, file));
    if (!PACK_KINDS.includes(directoryKind) || value.kind !== directoryKind) found.problems.push(`${where}: a pack may only add ${PACK_KINDS.join(', ')} entries, each in its own directory`);
    entries.push({ id, kind: String(value.kind), status: String(value.status) });
    const references = [value.body, (value.neutral as { body?: unknown } | undefined)?.body, ...list(value.resources)].filter((ref): ref is string => typeof ref === 'string');
    for (const reference of references) if (!within(root, resolve(dirname(file), reference))) found.problems.push(`${where}: ${reference} points outside the pack`);
    const tools = value.tools as { allow?: unknown } | undefined;
    const permissions = [...list(value.requiredPermissions), ...list(tools?.allow)].map(String);
    for (const permission of new Set(permissions)) {
      if (PERMISSION_CEILING.some((pattern) => pattern.test(permission))) continue;
      asked.set(permission, [...(asked.get(permission) ?? []), id]);
    }
  }
  const permissions = [...asked].map(([permission, ids]) => ({ permission, entries: ids })).sort((a, b) => a.permission.localeCompare(b.permission));
  for (const { permission, entries: ids } of permissions) {
    if (!grants.includes(permission)) found.problems.push(`${ids.join(', ')} ask(s) for ${permission}, beyond what a pack may use; a person can grant it with --grant ${permission}`);
  }
  return { files: found.files, bytes: found.bytes, problems: found.problems, permissions, entries };
}

/** Digest of a pack's files (as `inspectPack` lists them, so a `.git` directory is left out): `sha256:<hex>`. */
export function packDigest(root: string, files: readonly string[]): string {
  const hash = createHash('sha256');
  for (const path of [...files].sort(compareCodeUnits)) {
    hash.update(`${path}\0`);
    hash.update(readFileSync(join(root, path)));
    hash.update('\0');
  }
  return `sha256:${hash.digest('hex')}`;
}

type Version = { core: [number, number, number]; pre: string | null };

function parseVersion(text: string): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(text.trim());
  return match ? { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ?? null } : null;
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) throw new Error(`Not a version: ${left ? b : a}`);
  for (let index = 0; index < 3; index += 1) if (left.core[index] !== right.core[index]) return left.core[index]! - right.core[index]!;
  if (left.pre === right.pre) return 0;
  if (left.pre === null) return 1;
  if (right.pre === null) return -1;
  return left.pre < right.pre ? -1 : 1;
}

/**
 * Whether a version is in a range: space-separated comparators (`>=1.2.0 <2.0.0`), an exact version,
 * `^x.y.z`, `~x.y.z` or `*`. Unknown syntax throws rather than matching.
 */
export function satisfies(version: string, range: string): boolean {
  return range
    .trim()
    .split(/\s+/)
    .every((comparator) => {
      if (comparator === '*') return true;
      const match = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(comparator);
      const [, operator = '=', base = ''] = match ?? [];
      const order = compareVersions(version, base);
      const [major, minor] = parseVersion(base)!.core;
      switch (operator) {
        case '>=':
          return order >= 0;
        case '<=':
          return order <= 0;
        case '>':
          return order > 0;
        case '<':
          return order < 0;
        case '^':
          return order >= 0 && (major > 0 ? compareVersions(version, `${major + 1}.0.0-0`) < 0 : compareVersions(version, `0.${minor + 1}.0-0`) < 0);
        case '~':
          return order >= 0 && compareVersions(version, `${major}.${minor + 1}.0-0`) < 0;
        default:
          return order === 0;
      }
    });
}
