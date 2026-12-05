import type { SpecProblem } from './model';

/**
 * The project constitution (specs/constitution.md): principles every spec and plan must respect,
 * each with a stable id and a level. The idea comes from github/spec-kit (MIT, /speckit.constitution);
 * the format and checks are this toolkit's own.
 */
export type PrincipleLevel = 'MUST' | 'SHOULD';

export interface Principle {
  /** `P-001` */
  id: string;
  level: PrincipleLevel;
  text: string;
}

export interface Constitution {
  project: string;
  principles: Principle[];
}

export const CONSTITUTION_PATH = 'specs/constitution.md';
const TITLE = /^# Constitution: (.+)$/;
const PRINCIPLE = /^- (P-\d{3}) \[(MUST|SHOULD)\]: (.+)$/;

export function parseConstitution(text: string): { constitution: Constitution; problems: SpecProblem[] } {
  const constitution: Constitution = { project: '', principles: [] };
  const problems: SpecProblem[] = [];
  let inComment = false;
  text.replace(/\r\n/g, '\n').split('\n').forEach((line, index) => {
    const trimmed = line.trim();
    if (inComment || trimmed.startsWith('<!--')) {
      inComment = !trimmed.endsWith('-->');
      return;
    }
    const title = TITLE.exec(line);
    if (title) constitution.project = title[1]!.trim();
    const principle = PRINCIPLE.exec(line);
    if (principle) constitution.principles.push({ id: principle[1]!, level: principle[2] as PrincipleLevel, text: principle[3]!.trim() });
    else if (/^- /.test(line)) problems.push({ severity: 'error', code: 'E_CONSTITUTION_LINE', at: `line ${index + 1}`, message: 'a principle is "- P-001 [MUST]: …" or "- P-001 [SHOULD]: …"' });
  });
  const ids = constitution.principles.map((principle) => principle.id);
  for (const id of new Set(ids.filter((item, index) => ids.indexOf(item) !== index))) problems.push({ severity: 'error', code: 'E_SPEC_DUPLICATE', at: id, message: `${id} is used more than once` });
  if (!constitution.project) problems.unshift({ severity: 'error', code: 'E_SPEC_TITLE', at: 'line 1', message: 'the first heading must be "# Constitution: <project>"' });
  return { constitution, problems };
}

/** A starting constitution from what the project is: principles the gates can check come first. */
export function draftConstitution(project: string, facts: { languages: string[]; testRunners: string[]; ui: boolean }): string {
  const principles: Array<[PrincipleLevel, string]> = [
    ['MUST', 'Every requirement has a Given/When/Then scenario proved by a named test; PASS comes from the gates, never from an agent’s report.'],
    ['MUST', 'A locked spec changes only through spec plan (or a change proposal); acceptance scenarios are not edited to make a failing test pass.'],
    ['MUST', 'Secrets and personal data are never written to logs, fixtures or reports.'],
    ['MUST', 'A change to existing behavior states its compatibility, and a removal its migration.'],
    ['SHOULD', `Tests run with ${facts.testRunners.join(', ') || 'the project test runner'} and stay fast enough to run before every commit.`],
    ['SHOULD', `Follow the conventions already in the code (${facts.languages.join(', ') || 'detected languages'}) before introducing new ones.`],
    ...(facts.ui ? ([['MUST', 'User interfaces meet WCAG 2.2 AA and use the design tokens (gate.design-system, gate.design-render).']] as Array<[PrincipleLevel, string]>) : []),
  ];
  return [
    `# Constitution: ${project}`,
    '',
    '<!-- Principles every spec and plan of this project must respect. Edit them; keep the ids stable. -->',
    '',
    '## Principles',
    '',
    ...principles.map(([level, text], index) => `- P-${String(index + 1).padStart(3, '0')} [${level}]: ${text}`),
    '',
  ].join('\n');
}
