/**
 * Full-text index of stored text (tool output, documents) in chunks of whole lines, searched with
 * BM25. Pure: the app layer stores what `indexText` returns and gives it back to `searchIndexes`.
 * Written for this toolkit from the published BM25 formula; no code of another project.
 */
export const CHUNK_BYTES = 4 * 1024;
const K1 = 1.2;
const B = 0.75;
const MAX_TERM_LENGTH = 64;

export interface Chunk {
  /** First line of the chunk, counted from 1. */
  line: number;
  /** Number of lines in the chunk. */
  lines: number;
  /** Number of terms in the chunk. */
  length: number;
}

export interface TextIndex {
  schemaVersion: 'text-index/v1';
  chunks: Chunk[];
  /** term → [chunk, count] pairs, chunks in ascending order. */
  terms: Record<string, Array<[number, number]>>;
}

/**
 * Words of a text: lower case, split on anything that is not a letter or digit, and at camelCase and
 * snake_case joins. Dotted numbers such as versions (1.6.1) are also kept whole.
 */
export function terms(text: string): string[] {
  const words = text.match(/[\p{L}\p{N}]+(?:['_][\p{L}\p{N}]+)*/gu) ?? [];
  const versions = text.match(/\p{N}+(?:\.\p{N}+)+/gu) ?? [];
  const out = versions.filter((version) => version.length <= MAX_TERM_LENGTH);
  for (const word of words) {
    const parts = word.split(/_|(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u).filter(Boolean);
    for (const part of parts.length > 1 ? [word, ...parts] : [word]) {
      const term = part.toLowerCase();
      if (term.length >= 2 && term.length <= MAX_TERM_LENGTH) out.push(term);
    }
  }
  return out;
}

/** Splits text into chunks of whole lines, each at most CHUNK_BYTES unless a single line is longer. */
export function chunkLines(text: string, chunkBytes = CHUNK_BYTES): Array<{ line: number; text: string }> {
  const lines = text.split('\n');
  const chunks: Array<{ line: number; text: string }> = [];
  let start = 0;
  let size = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const bytes = Buffer.byteLength(lines[index]!) + 1;
    if (size > 0 && size + bytes > chunkBytes) {
      chunks.push({ line: start + 1, text: lines.slice(start, index).join('\n') });
      start = index;
      size = 0;
    }
    size += bytes;
  }
  if (start < lines.length && (size > 0 || chunks.length === 0)) chunks.push({ line: start + 1, text: lines.slice(start).join('\n') });
  return chunks;
}

export function indexText(text: string, chunkBytes = CHUNK_BYTES): TextIndex {
  const chunks: Chunk[] = [];
  const postings = new Map<string, Array<[number, number]>>();
  chunkLines(text, chunkBytes).forEach((chunk, at) => {
    const words = terms(chunk.text);
    chunks.push({ line: chunk.line, lines: chunk.text.split('\n').length, length: words.length });
    const counts = new Map<string, number>();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    for (const [term, count] of counts) {
      const list = postings.get(term) ?? [];
      list.push([at, count]);
      postings.set(term, list);
    }
  });
  return { schemaVersion: 'text-index/v1', chunks, terms: Object.fromEntries([...postings].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) };
}

export interface SearchHit {
  /** The indexed document the chunk belongs to. */
  doc: string;
  chunk: number;
  line: number;
  lines: number;
  score: number;
  /** Query terms found in the chunk. */
  matched: string[];
}

/**
 * BM25 over the chunks of every document given, as one collection. A query term that no chunk holds
 * adds nothing; a chunk must hold at least one query term to be returned.
 */
export function searchIndexes(indexes: ReadonlyArray<{ doc: string; index: TextIndex }>, query: string, limit = 10): SearchHit[] {
  const wanted = [...new Set(terms(query))];
  if (wanted.length === 0) return [];
  const total = indexes.reduce((sum, { index }) => sum + index.chunks.length, 0);
  if (total === 0) return [];
  const averageLength = indexes.reduce((sum, { index }) => sum + index.chunks.reduce((inner, chunk) => inner + chunk.length, 0), 0) / total || 1;
  const frequency = new Map(wanted.map((term) => [term, indexes.reduce((sum, { index }) => sum + (index.terms[term]?.length ?? 0), 0)]));
  const scores = new Map<string, SearchHit>();
  for (const { doc, index } of indexes) {
    for (const term of wanted) {
      const documents = frequency.get(term)!;
      if (!documents) continue;
      const idf = Math.log(1 + (total - documents + 0.5) / (documents + 0.5));
      for (const [chunkAt, count] of index.terms[term] ?? []) {
        const chunk = index.chunks[chunkAt];
        if (!chunk) continue;
        const key = `${doc}\0${chunkAt}`;
        const hit = scores.get(key) ?? { doc, chunk: chunkAt, line: chunk.line, lines: chunk.lines, score: 0, matched: [] };
        hit.score += (idf * count * (K1 + 1)) / (count + K1 * (1 - B + (B * chunk.length) / averageLength));
        hit.matched.push(term);
        scores.set(key, hit);
      }
    }
  }
  return [...scores.values()].sort((a, b) => b.score - a.score || a.doc.localeCompare(b.doc) || a.chunk - b.chunk).slice(0, limit);
}

/** The lines of a chunk that hold a query term, with one line around each, cut to `maxBytes`. */
export function excerpt(text: string, hit: Pick<SearchHit, 'line' | 'lines' | 'matched'>, maxBytes: number): string {
  const lines = text.split('\n').slice(hit.line - 1, hit.line - 1 + hit.lines);
  const wanted = new Set(hit.matched);
  const keep = new Set<number>();
  lines.forEach((line, at) => {
    if (terms(line).some((term) => wanted.has(term))) for (const near of [at - 1, at, at + 1]) if (near >= 0 && near < lines.length) keep.add(near);
  });
  const out: string[] = [];
  let size = 0;
  let previous = -2;
  for (const at of [...keep].sort((a, b) => a - b)) {
    const entry = `${at !== previous + 1 && out.length ? '…\n' : ''}${hit.line + at}: ${lines[at]}`;
    if (size + Buffer.byteLength(entry) + 1 > maxBytes) {
      out.push('…');
      break;
    }
    out.push(entry);
    size += Buffer.byteLength(entry) + 1;
    previous = at;
  }
  return out.join('\n');
}
