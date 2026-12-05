/**
 * License inventories: what a project ships, with the license each package declares, read from files
 * the project already has. Parsers only; reading files is the caller's job, and nothing here runs a
 * tool or reaches the network.
 *
 * Sources:
 * - npm lockfiles v2/v3, which record each package's license;
 * - CycloneDX JSON SBOMs, which build plugins write for any ecosystem (Maven, Gradle, Python, Go…);
 * - the metadata of packages installed in a Python virtualenv, walked from the runtime dependencies.
 */

export type Ecosystem = 'npm' | 'maven' | 'pypi' | 'golang' | 'cargo' | 'composer' | 'gem' | 'nuget' | 'other';

export interface InventoryPackage {
  name: string;
  version: string;
  /** SPDX expression or the declared text; null when the package declares none. */
  license: string | null;
}

export interface Inventory {
  ecosystem: Ecosystem;
  /** File or directory it was read from. */
  source: string;
  packages: InventoryPackage[];
  /** What should have been read and was not (a dependency not installed, an unreadable entry). */
  gaps: string[];
  /** How the inventory was read, when that affects what it means. */
  notes?: string[];
}

/** Manifests and lockfiles, and the ecosystem whose shipped packages they describe. */
export const MANIFEST_ECOSYSTEMS: Readonly<Record<string, Ecosystem>> = {
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'pnpm-lock.yaml': 'npm',
  'yarn.lock': 'npm',
  'requirements.txt': 'pypi',
  'pyproject.toml': 'pypi',
  'poetry.lock': 'pypi',
  'pom.xml': 'maven',
  'build.gradle': 'maven',
  'build.gradle.kts': 'maven',
  'go.mod': 'golang',
  'Cargo.toml': 'cargo',
  'composer.json': 'composer',
  Gemfile: 'gem',
};

/** Where CycloneDX build plugins write their JSON SBOM by default, and the names people commit. */
export const SBOM_PATHS = ['bom.json', 'sbom.json', 'bom.cdx.json', 'sbom.cdx.json', 'target/bom.json', 'target/classes/META-INF/sbom/application.cdx.json', 'build/reports/bom.json', 'build/reports/cyclonedx/bom.json'];

// npm ----------------------------------------------------------------------------------------------

interface LockPackage {
  version?: unknown;
  license?: unknown;
  dev?: boolean;
  devOptional?: boolean;
  link?: boolean;
}

/** Packages an npm lockfile ships: dev-only and linked packages are left out. */
export function npmInventory(text: string, source: string): Inventory | { unreadable: string } {
  let lock: { packages?: Record<string, LockPackage> };
  try {
    lock = JSON.parse(text) as typeof lock;
  } catch {
    return { unreadable: `${source} does not parse` };
  }
  if (!lock.packages) return { unreadable: `${source} is lockfile v1, which records no license; regenerate it with npm 7 or later` };
  const packages = Object.entries(lock.packages)
    .filter(([path, pkg]) => path.startsWith('node_modules/') && !pkg.dev && !pkg.devOptional && !pkg.link)
    .map(([path, pkg]) => ({
      name: path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length),
      version: typeof pkg.version === 'string' ? pkg.version : '',
      license: typeof pkg.license === 'string' ? pkg.license : null,
    }));
  return { ecosystem: 'npm', source, packages, gaps: [] };
}

// CycloneDX ----------------------------------------------------------------------------------------

interface CdxLicenseChoice {
  license?: { id?: unknown; name?: unknown };
  expression?: unknown;
}

interface CdxComponent {
  name?: unknown;
  group?: unknown;
  version?: unknown;
  purl?: unknown;
  scope?: unknown;
  licenses?: CdxLicenseChoice[];
  components?: CdxComponent[];
}

const PURL_ECOSYSTEMS: Readonly<Record<string, Ecosystem>> = { npm: 'npm', maven: 'maven', pypi: 'pypi', golang: 'golang', cargo: 'cargo', composer: 'composer', gem: 'gem', nuget: 'nuget' };

/** One license for the component: an expression as given; several entries joined with AND, the strict reading. */
function cdxLicense(choices: CdxLicenseChoice[] | undefined): string | null {
  const found = (choices ?? [])
    .map((choice) => (typeof choice.expression === 'string' ? choice.expression : typeof choice.license?.id === 'string' ? choice.license.id : typeof choice.license?.name === 'string' ? choice.license.name : null))
    .filter((value): value is string => Boolean(value?.trim()));
  if (!found.length) return null;
  return found.length === 1 ? found[0]! : found.map((value) => (/\s(AND|OR)\s/i.test(value) ? `(${value})` : value)).join(' AND ');
}

/**
 * Packages of a CycloneDX JSON SBOM, grouped by ecosystem (from each component's purl). Components
 * with scope `excluded` (test, build-only) are not shipped and are left out; nested components count.
 */
export function cyclonedxInventories(text: string, source: string): Inventory[] | { unreadable: string } {
  let bom: { bomFormat?: unknown; components?: CdxComponent[] };
  try {
    bom = JSON.parse(text) as typeof bom;
  } catch {
    return { unreadable: `${source} does not parse` };
  }
  if (bom.bomFormat !== 'CycloneDX') return { unreadable: `${source} is not a CycloneDX JSON SBOM` };
  const byEcosystem = new Map<Ecosystem, Inventory>();
  const visit = (components: CdxComponent[] | undefined) => {
    for (const component of components ?? []) {
      if (component.scope !== 'excluded') {
        const type = typeof component.purl === 'string' ? /^pkg:([a-z0-9.+-]+)\//i.exec(component.purl)?.[1]?.toLowerCase() : undefined;
        const ecosystem = (type && PURL_ECOSYSTEMS[type]) || 'other';
        const inventory = byEcosystem.get(ecosystem) ?? { ecosystem, source, packages: [], gaps: [] };
        const name = [component.group, component.name].filter((part) => typeof part === 'string' && part).join(ecosystem === 'maven' ? ':' : '/');
        inventory.packages.push({ name: name || '(unnamed component)', version: typeof component.version === 'string' ? component.version : '', license: cdxLicense(component.licenses) });
        byEcosystem.set(ecosystem, inventory);
      }
      visit(component.components);
    }
  };
  visit(bom.components);
  return [...byEcosystem.values()];
}

// Python -------------------------------------------------------------------------------------------

/** PEP 503 name: lower case, runs of `-`, `_` and `.` as one `-`. */
export const pythonName = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, '-');

const CLASSIFIERS: Readonly<Record<string, string>> = {
  'MIT License': 'MIT',
  'MIT No Attribution License (MIT-0)': 'MIT-0',
  'Apache Software License': 'Apache-2.0',
  'ISC License (ISCL)': 'ISC',
  'Python Software Foundation License': 'Python-2.0',
  'The Unlicense (Unlicense)': 'Unlicense',
  'Zero-Clause BSD (0BSD)': '0BSD',
  'Mozilla Public License 2.0 (MPL 2.0)': 'MPL-2.0',
  'GNU Lesser General Public License v2 (LGPLv2)': 'LGPL-2.1-only',
  'GNU Lesser General Public License v2 or later (LGPLv2+)': 'LGPL-2.1-or-later',
  'GNU Lesser General Public License v3 (LGPLv3)': 'LGPL-3.0-only',
  'GNU Lesser General Public License v3 or later (LGPLv3+)': 'LGPL-3.0-or-later',
  'GNU General Public License v2 (GPLv2)': 'GPL-2.0-only',
  'GNU General Public License v2 or later (GPLv2+)': 'GPL-2.0-or-later',
  'GNU General Public License v3 (GPLv3)': 'GPL-3.0-only',
  'GNU General Public License v3 or later (GPLv3+)': 'GPL-3.0-or-later',
  'GNU Affero General Public License v3': 'AGPL-3.0-only',
  'GNU Affero General Public License v3 or later (AGPLv3+)': 'AGPL-3.0-or-later',
  'Eclipse Public License 2.0 (EPL-2.0)': 'EPL-2.0',
};

/** Common spellings of the `License:` field for licenses whose SPDX id differs. */
const LICENSE_ALIASES: Readonly<Record<string, string>> = {
  'mit license': 'MIT',
  'apache 2.0': 'Apache-2.0',
  'apache 2': 'Apache-2.0',
  'apache-2': 'Apache-2.0',
  'apache license 2.0': 'Apache-2.0',
  'apache license, version 2.0': 'Apache-2.0',
  'apache software license': 'Apache-2.0',
  'bsd-2-clause license': 'BSD-2-Clause',
  'bsd-3-clause license': 'BSD-3-Clause',
  '3-clause bsd license': 'BSD-3-Clause',
  'new bsd license': 'BSD-3-Clause',
  psf: 'Python-2.0',
  'psf license': 'Python-2.0',
  'mpl 2.0': 'MPL-2.0',
};

/** The longest `License:` value read as a name; longer values are a pasted license text. */
const MAX_LICENSE_NAME = 100;

export interface PythonMetadata {
  name: string;
  version: string;
  license: string | null;
  /** Requirement names without an `extra` marker, with whether another marker limits them. */
  requires: Array<{ name: string; conditional: boolean }>;
}

/**
 * Reads a METADATA or PKG-INFO file. The license is, in order: `License-Expression` (PEP 639), the
 * license classifiers (several are alternatives), then the `License:` field when it is short.
 */
export function pythonMetadata(text: string): PythonMetadata {
  const header = text.split(/\r?\n\r?\n/)[0] ?? '';
  const fields = header.split(/\r?\n(?![ \t])/).map((line) => {
    const at = line.indexOf(':');
    return at < 0 ? ['', ''] : [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()];
  });
  const field = (key: string) => fields.find(([name]) => name === key)?.[1] ?? '';
  const all = (key: string) => fields.filter(([name]) => name === key).map(([, value]) => value!);
  const classifiers = all('classifier')
    .filter((value) => value.startsWith('License :: '))
    .map((value) => CLASSIFIERS[value.split(' :: ').at(-1)!])
    .filter((value): value is string => Boolean(value));
  const declared = field('license').split(/\r?\n/)[0]!.trim();
  const named = declared && declared.length <= MAX_LICENSE_NAME && !/^unknown$/i.test(declared) ? (LICENSE_ALIASES[declared.toLowerCase()] ?? declared) : '';
  const license = field('license-expression') || (classifiers.length ? [...new Set(classifiers)].join(' OR ') : '') || named || null;
  const requires = all('requires-dist')
    .map((value) => {
      const [requirement = '', marker = ''] = value.split(';');
      return { name: /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(requirement)?.[1] ?? '', marker: marker.trim() };
    })
    .filter((item) => item.name && !/\bextra\s*==/.test(item.marker))
    .map((item) => ({ name: item.name, conditional: Boolean(item.marker) }));
  return { name: field('name'), version: field('version'), license, requires };
}

/** Text of one `[table]` of a TOML file, up to the next table header. */
function tomlTable(text: string, table: string): string | null {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `[${table}]`);
  if (start < 0) return null;
  const end = lines.findIndex((line, at) => at > start && /^\s*\[/.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}

/** The strings of `key = [ … ]` in a TOML table; brackets inside the strings (extras) do not end it. */
function tomlStringArray(table: string, key: string): string[] | null {
  const start = new RegExp(`^\\s*${key}\\s*=\\s*\\[`, 'm').exec(table);
  if (!start) return null;
  const values: string[] = [];
  const rest = table.slice(start.index + start[0].length);
  const token = /\s*(?:#[^\n]*|"((?:[^"\\]|\\.)*)"|'([^']*)'|,|(\]))/y;
  for (let match = token.exec(rest); match; match = token.exec(rest)) {
    if (match[3]) return values;
    const value = match[1] ?? match[2];
    if (value !== undefined) values.push(value);
  }
  return values;
}

const requirementName = (spec: string) => /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec)?.[1] ?? null;

/**
 * Runtime dependencies a Python project declares: `[project] dependencies` (PEP 621), else
 * `[tool.poetry.dependencies]` without `python`, else the lines of requirements.txt. null when none
 * of these is present, so the caller knows the runtime set is not declared.
 */
export function pythonRuntimeRoots(files: { pyproject?: string | null; requirements?: string | null }): string[] | null {
  if (files.pyproject) {
    const project = tomlTable(files.pyproject, 'project');
    const list = project === null ? null : tomlStringArray(project, 'dependencies');
    if (list !== null) return list.map(requirementName).filter((name): name is string => Boolean(name));
    const poetry = tomlTable(files.pyproject, 'tool.poetry.dependencies');
    if (poetry !== null) return [...poetry.matchAll(/^\s*["']?([A-Za-z0-9][A-Za-z0-9._-]*)["']?\s*=/gm)].map((match) => match[1]!).filter((name) => name.toLowerCase() !== 'python');
  }
  if (files.requirements) {
    return files.requirements
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+#.*$/, '').trim())
      .filter((line) => line && !line.startsWith('#') && !line.startsWith('-'))
      .map(requirementName)
      .filter((name): name is string => Boolean(name));
  }
  return null;
}

/**
 * Packages a Python project ships: the runtime roots and what they require, transitively, as installed
 * in the virtualenv. A root that is not installed is a gap; a conditional requirement (one with an
 * environment marker) that is not installed is taken not to apply here. With no declared roots, every
 * installed package counts, which errs on the side of reading too much.
 */
export function pythonInventory(roots: string[] | null, installed: readonly PythonMetadata[], source: string): Inventory {
  const byName = new Map(installed.map((meta) => [pythonName(meta.name), meta]));
  const gaps: string[] = [];
  const seen = new Set<string>();
  const queue: Array<{ name: string; conditional: boolean; from: string | null }> = (roots ?? installed.map((meta) => meta.name)).map((name) => ({ name, conditional: false, from: null }));
  while (queue.length) {
    const next = queue.shift()!;
    const key = pythonName(next.name);
    if (seen.has(key)) continue;
    const meta = byName.get(key);
    if (!meta) {
      if (!next.conditional) gaps.push(`${next.name} is ${next.from ? `required by ${next.from} but ` : ''}not installed in ${source}`);
      continue;
    }
    seen.add(key);
    for (const requirement of meta.requires) queue.push({ ...requirement, from: meta.name });
  }
  const packages = [...seen].map((key) => byName.get(key)!).map((meta) => ({ name: meta.name, version: meta.version, license: meta.license }));
  return { ecosystem: 'pypi', source, packages, gaps, ...(roots === null ? { notes: ['no runtime dependencies are declared (pyproject.toml or requirements.txt): every installed package was read'] } : {}) };
}
