import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectProfile } from '../contracts';
import { readProjectFile } from '../../shared/project-fs';
import type { ArchitectureStyle } from './model';

/** One fact about the project with how it was found; a heuristic fact is never presented as certain. */
export interface DetectedStyle {
  style: ArchitectureStyle;
  confidence: number;
  evidence: string[];
}

/** What foundation selection knows about a project: the detected profile, framework versions, architecture. */
export interface FoundationProjectFacts {
  languages: string[];
  frameworks: string[];
  /** Version of a framework as declared in a manifest (`18.3.1` from `^18.3.1`); null when unknown. */
  versions: Record<string, string | null>;
  architectures: DetectedStyle[];
  signals: string[];
  /** License the project declares (package.json, pom.xml), null when it declares none. */
  license: string | null;
}

const NPM_PACKAGES: Record<string, string> = { next: 'nextjs', react: 'react', vue: 'vue', '@angular/core': 'angular', express: 'express', '@nestjs/core': 'nestjs', fastify: 'fastify', 'react-native': 'react-native', expo: 'expo', '@prisma/client': 'prisma', typescript: 'typescript' };
const PYTHON_PACKAGES: Record<string, string> = { fastapi: 'fastapi', django: 'django', flask: 'flask', sqlalchemy: 'sqlalchemy' };

const text = (root: string, path: string) => readProjectFile(root, path)?.toString('utf8') ?? null;

/** First `x.y.z` of a declared range; `18` → `18.0.0`, `~5.4` → `5.4.0`. Null for tags, URLs and workspaces. */
export function coerceVersion(declared: string | null | undefined): string | null {
  const match = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(declared ?? '');
  if (!match || /^(workspace|file|link|portal|git(\+[a-z]+)?|https?|npm|github):|^[\w.-]+\/[\w.-]+(#|$)/.test(declared ?? '')) return null;
  return `${match[1]}.${match[2] ?? 0}.${match[3] ?? 0}`;
}

function npmVersions(root: string, dir: string, into: Record<string, string | null>): string | null {
  const raw = text(root, join(dir, 'package.json'));
  if (!raw) return null;
  try {
    const manifest = JSON.parse(raw) as { license?: unknown; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
    const declared = { ...manifest.peerDependencies, ...manifest.devDependencies, ...manifest.dependencies };
    for (const [name, framework] of Object.entries(NPM_PACKAGES)) if (declared[name] !== undefined && into[framework] == null) into[framework] = coerceVersion(declared[name]);
    return typeof manifest.license === 'string' ? manifest.license : null;
  } catch {
    return null;
  }
}

function mavenVersions(root: string, dir: string, into: Record<string, string | null>): string | null {
  const pom = text(root, join(dir, 'pom.xml'));
  if (!pom) return null;
  const parent = /<parent>[\s\S]*?<artifactId>spring-boot-starter-parent<\/artifactId>[\s\S]*?<version>([^<]+)<\/version>/.exec(pom);
  if (parent || /spring-boot/.test(pom)) into['spring-boot'] ??= coerceVersion(parent?.[1]);
  const java = /<java\.version>([^<]+)<\/java\.version>|<maven\.compiler\.release>([^<]+)</.exec(pom);
  if (java) into.java ??= coerceVersion(java[1] ?? java[2]);
  return /<licenses>[\s\S]*?<name>([^<]+)<\/name>/.exec(pom)?.[1] ?? null;
}

function pythonVersions(root: string, dir: string, into: Record<string, string | null>): void {
  const manifests = ['pyproject.toml', 'requirements.txt'].map((name) => text(root, join(dir, name)) ?? '').join('\n');
  for (const [name, framework] of Object.entries(PYTHON_PACKAGES)) {
    const match = new RegExp(`(?:^|["'\\s])${name}(?![\\w-])\\s*(?:\\[[^\\]]*\\])?\\s*([=<>~!^]=?\\s*[\\d.]+)?`, 'mi').exec(manifests);
    if (match && into[framework] == null) into[framework] = coerceVersion(match[1]);
  }
}

const listDirs = (root: string, dir: string): string[] => {
  try {
    return readdirSync(join(root, dir), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
};

const isDir = (root: string, path: string) => {
  try {
    return statSync(join(root, path)).isDirectory();
  } catch {
    return false;
  }
};

/** Directories that, together, mark an architecture style. Names are matched in source roots. */
const STYLE_MARKERS: Array<{ style: ArchitectureStyle; all: string[]; weight: number }> = [
  { style: 'clean', all: ['domain', 'application', 'infrastructure'], weight: 0.75 },
  { style: 'hexagonal', all: ['domain', 'ports', 'adapters'], weight: 0.8 },
  { style: 'ddd', all: ['domain'], weight: 0.35 },
  { style: 'layered', all: ['controllers', 'services'], weight: 0.6 },
  { style: 'layered', all: ['controller', 'service', 'repository'], weight: 0.7 },
];

const SOURCE_ROOTS = ['src', 'app', 'lib', 'src/main/java', 'internal', '.'];

/**
 * Architecture styles suggested by the directory layout. Heuristic: every style carries its evidence
 * and a confidence below 1, and an empty result means "unknown", not "none".
 */
export function detectArchitecture(root: string, profile: Pick<ProjectProfile, 'workspaces' | 'frameworks'>): DetectedStyle[] {
  const found = new Map<ArchitectureStyle, DetectedStyle>();
  const add = (style: ArchitectureStyle, confidence: number, evidence: string) => {
    const current = found.get(style);
    if (!current) found.set(style, { style, confidence, evidence: [evidence] });
    else if (!current.evidence.includes(evidence)) found.set(style, { style, confidence: Math.max(current.confidence, confidence), evidence: [...current.evidence, evidence] });
  };
  const directories = new Set<string>();
  for (const base of SOURCE_ROOTS) {
    if (!isDir(root, base)) continue;
    for (const name of listDirs(root, base)) directories.add(name.toLowerCase());
    // Java sources sit under a package path: look two levels below src/main/java.
    if (base === 'src/main/java') for (const first of listDirs(root, base)) for (const second of listDirs(root, join(base, first))) for (const name of listDirs(root, join(base, first, second))) directories.add(name.toLowerCase());
  }
  for (const marker of STYLE_MARKERS) if (marker.all.every((name) => directories.has(name))) add(marker.style, marker.weight, `directories ${marker.all.join(', ')}`);
  if (directories.has('modules') && listDirs(root, isDir(root, 'src/modules') ? 'src/modules' : 'modules').length >= 2) add('modular-monolith', 0.6, 'two or more folders under modules/');
  const services = profile.workspaces.filter((workspace) => /^(services|apps)\//.test(workspace));
  if (profile.workspaces.length >= 2) add('monorepo', 0.9, `${profile.workspaces.length} workspaces`);
  if (services.filter((workspace) => text(root, join(workspace, 'Dockerfile')) !== null).length >= 2) add('microservices', 0.7, 'two or more services with their own Dockerfile');
  if (profile.frameworks.some((framework) => framework === 'nextjs')) add('ssr', 0.6, 'Next.js renders on the server');
  else if (profile.frameworks.some((framework) => ['react', 'vue', 'angular', 'svelte'].includes(framework))) add('spa', 0.55, 'client-side UI framework without a server renderer');
  return [...found.values()].sort((a, b) => b.confidence - a.confidence || a.style.localeCompare(b.style));
}

/** Facts for foundation selection, from a detected profile plus the manifests it names. */
export function foundationFacts(root: string, profile: ProjectProfile): FoundationProjectFacts {
  const versions: Record<string, string | null> = {};
  let license: string | null = null;
  for (const dir of ['.', ...profile.workspaces]) {
    license ??= npmVersions(root, dir, versions);
    license ??= mavenVersions(root, dir, versions);
    pythonVersions(root, dir, versions);
  }
  for (const framework of profile.frameworks) if (!(framework in versions)) versions[framework] = null;
  const frameworks = [...new Set([...profile.frameworks, ...Object.keys(versions).filter((name) => name !== 'typescript' && name !== 'java')])].sort();
  return { languages: [...profile.languages].sort(), frameworks, versions, architectures: detectArchitecture(root, profile), signals: [...profile.signals].sort(), license };
}
