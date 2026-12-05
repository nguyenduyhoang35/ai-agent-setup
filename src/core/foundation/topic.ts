import { terms } from '../context-intel';
import type { FoundationEntry } from './model';

/**
 * Topic matching: an absolute test of whether a task is about what an entry is about. Text relevance is
 * relative to the best hit, so it always finds something; a topic match needs a word of the task among
 * the words that describe the entry (name, description, tags). Words that say nothing about a topic do
 * not count: function words, generic task verbs, layer words (api, backend…) and language and framework
 * names; stack fit is judged apart.
 */
const STOPWORDS = new Set(
  (
    'a an and any are as at be been being but by can could do does each for from had has have how if in into is it its ' +
    'may more most must no not of on one only or other our out per should so some such than that the their them then ' +
    'there these they this those to too up us use used uses using via was we were what when where which while who why ' +
    'will with within without would you your all also both every just like many much new old same see very ' +
    'add adds added make makes change changes create creates update updates fix fixes implement build get gets set ' +
    'need needs want wants support supports return returns run runs work works write writes keep keeps stop stops ' +
    'avoid show shows give gives take takes put let help one two first last latest ' +
    // Layer words: they say where code runs, not what it is about.
    'api apis rest http https backend frontend server client service services app application endpoint endpoints layer'
  ).split(' '),
);

/** Folds a word to a crude stem, so "errors" meets "error" and "paginate" meets "pagination". */
export function topicStem(term: string): string {
  const singular = term.length > 3 && term.endsWith('s') && !term.endsWith('ss') ? term.slice(0, -1) : term;
  return singular.slice(0, 6);
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Topic words of a text; `drop` names (languages, frameworks) are removed as whole words first, so "TypeScript" does not leave "type" and "script". */
function topicWords(text: string, drop: readonly string[] = []): string[] {
  const kept = drop.reduce((rest, name) => rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'giu'), ' '), text);
  return [...new Set(terms(kept).filter((term) => !STOPWORDS.has(term)))];
}

/** Topic words a task must contain for code to be offered. */
export const MIN_TOPIC_MATCHES = 1;

export class TopicIndex {
  private readonly topics = new Map<string, Set<string>>();

  constructor(entries: readonly FoundationEntry[]) {
    for (const entry of entries) {
      const stack = [...entry.appliesTo.languages, ...entry.appliesTo.frameworks.map((framework) => framework.name)];
      this.topics.set(entry.id, new Set(topicWords([entry.name, entry.description, entry.tags.join(' ')].join('\n'), stack).map(topicStem)));
    }
  }

  /** The task's words that name the entry's topic; empty when the entry is not indexed. */
  matches(id: string, task: string): string[] {
    const topic = this.topics.get(id);
    if (!topic) return [];
    const byStem = new Map<string, string>();
    for (const word of topicWords(task)) {
      const stem = topicStem(word);
      if (topic.has(stem) && !byStem.has(stem)) byStem.set(stem, word);
    }
    return [...byStem.values()];
  }

  isAbout(id: string, task: string, minMatches = MIN_TOPIC_MATCHES): boolean {
    return this.matches(id, task).length >= minMatches;
  }
}
