import { join } from 'node:path';
import { selectProfileEntries } from '../core/context/profile-selection';
import { KnowledgeIndex, Registry, type AdapterSupport, type CatalogEntry } from '../registry';
import { projectCatalog } from './packs';

const PACKAGE_ROOT = join(__dirname, '..', '..');
const PREVIEW_LINES = 40;

export interface ExploreItem {
  id: string;
  kind: string;
  name: string;
  description: string;
  category: string;
  status: string;
  /** `bundled`, or `pack:<id>` for an installed pack. */
  source: string;
  adapters: Record<string, AdapterSupport>;
}

export interface ExploreFilter {
  query?: string;
  kind?: string;
  domain?: string;
  /** `bundled` or a pack id. */
  source?: string;
}

/**
 * Catalog explorer (P4, read-only): the bundled catalog with the project's installed packs, searched and
 * filtered, so a person can see what a profile would install before running setup.
 */
export class CatalogExplorer {
  private readonly registry: Registry;
  private readonly knowledge: KnowledgeIndex;
  private readonly sources = new Map<string, string>();

  constructor(root: string, catalogDir = join(PACKAGE_ROOT, 'catalog')) {
    const { report } = projectCatalog(root, catalogDir);
    this.registry = new Registry(report.entries);
    this.knowledge = new KnowledgeIndex(report.loaded);
    for (const item of report.loaded) this.sources.set(item.entry.id, item.pack ? `pack:${item.pack}` : 'bundled');
  }

  private item(entry: CatalogEntry): ExploreItem {
    return { id: entry.id, kind: entry.kind, name: entry.name, description: entry.description, category: entry.category, status: entry.status, source: this.sources.get(entry.id) ?? 'bundled', adapters: entry.supportedAdapters };
  }

  search(filter: ExploreFilter = {}): ExploreItem[] {
    const words = (filter.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    return this.registry
      .all()
      .map((entry) => this.item(entry))
      .filter((item) => !filter.kind || item.kind.toLowerCase() === filter.kind.toLowerCase())
      .filter((item) => !filter.domain || item.category === filter.domain || (item.kind === 'Domain' && item.id === filter.domain))
      .filter((item) => !filter.source || item.source === (filter.source === 'bundled' ? 'bundled' : `pack:${filter.source}`))
      .filter((item) => words.every((word) => `${item.id} ${item.name} ${item.description}`.toLowerCase().includes(word)))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  }

  /** One entry: metadata, the first lines of its body, and the profiles that would install it. */
  show(id: string): { item: ExploreItem; dependencies: string[]; requiredPermissions: string[]; profiles: string[]; preview: string | null; previewTruncated: boolean } {
    const entry = this.registry.get(id);
    if (!entry) throw new Error(`No catalog entry ${id}; search with explore <words>`);
    const body = this.knowledge.body(id);
    const lines = body ? this.knowledge.read(body).split('\n') : null;
    const profiles = this.registry
      .list('Profile')
      .filter((profile) => selectProfileEntries(this.registry, profile).some((selected) => selected.id === id))
      .map((profile) => profile.id);
    return {
      item: this.item(entry),
      dependencies: entry.dependencies,
      requiredPermissions: entry.requiredPermissions,
      profiles,
      preview: lines ? lines.slice(0, PREVIEW_LINES).join('\n') : null,
      previewTruncated: (lines?.length ?? 0) > PREVIEW_LINES,
    };
  }

  /** What `setup --profile <id>` would install, by kind. */
  profile(id: string): { profile: string; counts: Record<string, number>; items: ExploreItem[] } {
    const profile = this.registry.get(id);
    if (profile?.kind !== 'Profile') throw new Error(`Unknown profile "${id}" (${this.registry.list('Profile').map((item) => item.id).join(', ')})`);
    const items = selectProfileEntries(this.registry, profile).map((entry) => this.item(entry)).sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
    const counts: Record<string, number> = {};
    for (const item of items) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    return { profile: id, counts, items };
  }
}
