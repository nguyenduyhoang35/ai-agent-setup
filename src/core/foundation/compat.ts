import { satisfies } from '../../registry';
import type { FoundationEntry } from './model';
import type { FoundationProjectFacts } from './project-facts';

export interface Compatibility {
  /** False when a hard requirement fails: another language, a framework the project lacks, a version out of range. */
  compatible: boolean;
  /** 0–1: how closely the entry fits, used for ranking among compatible entries. */
  fit: number;
  reasons: string[];
  problems: string[];
  /** Requirements that could not be checked (a version the manifests do not pin). */
  unverified: string[];
}

const lower = (values: readonly string[]) => values.map((value) => value.toLowerCase());

/** TypeScript projects can use JavaScript code and the other way round only for JavaScript entries. */
function languageMatch(entryLanguages: string[], projectLanguages: string[]): string[] {
  const project = new Set(lower(projectLanguages));
  if (project.has('typescript')) project.add('javascript');
  return lower(entryLanguages).filter((language) => project.has(language));
}

function inRange(version: string, range: string): boolean {
  try {
    return satisfies(version, range);
  } catch {
    return false;
  }
}

/** Checks an entry's `appliesTo` against the project. Empty lists in `appliesTo` mean "any". */
export function checkCompatibility(entry: FoundationEntry, facts: FoundationProjectFacts): Compatibility {
  const reasons: string[] = [];
  const problems: string[] = [];
  const unverified: string[] = [];
  let fit = 0.5;
  const { languages, frameworks, architectures, signals } = entry.appliesTo;

  if (languages.length) {
    const matched = languageMatch(languages, facts.languages);
    if (matched.length) {
      reasons.push(`language ${matched.join(', ')}`);
      fit += 0.15;
    } else problems.push(`needs ${languages.join(' or ')}; the project uses ${facts.languages.join(', ') || 'no detected language'}`);
  } else fit += 0.05;

  if (frameworks.length) {
    const present = frameworks.filter((framework) => facts.frameworks.includes(framework.name));
    if (!present.length) problems.push(`needs ${frameworks.map((framework) => framework.name).join(' or ')}; not in the project`);
    for (const framework of present) {
      const version = facts.versions[framework.name] ?? null;
      if (framework.versions === '*') {
        reasons.push(`framework ${framework.name}`);
        fit += 0.2;
      } else if (version === null) {
        unverified.push(`${framework.name} ${framework.versions}: the manifests do not pin a version`);
        fit += 0.1;
      } else if (inRange(version, framework.versions)) {
        reasons.push(`${framework.name} ${version} is in ${framework.versions}`);
        fit += 0.25;
      } else problems.push(`${framework.name} ${version} is outside ${framework.versions}`);
    }
  }

  if (architectures.length) {
    const detected = facts.architectures.filter((style) => architectures.includes(style.style));
    if (detected.length) {
      reasons.push(`architecture ${detected.map((style) => `${style.style} (${style.evidence[0]})`).join(', ')}`);
      fit += 0.1 * Math.max(...detected.map((style) => style.confidence));
    } else if (facts.architectures.length) {
      // Detection is heuristic: a mismatch lowers the rank, it does not exclude.
      reasons.push(`written for ${architectures.join(' or ')}; the layout suggests ${facts.architectures.map((style) => style.style).join(', ')}`);
      fit -= 0.1;
    } else unverified.push(`architecture ${architectures.join(' or ')}: the layout does not show a style`);
  }

  if (signals.length) {
    const matched = signals.filter((signal) => facts.signals.includes(signal));
    if (matched.length) {
      reasons.push(`signals ${matched.join(', ')}`);
      fit += 0.05;
    }
  }

  return { compatible: problems.length === 0, fit: Math.max(0, Math.min(1, fit)), reasons, problems, unverified };
}
