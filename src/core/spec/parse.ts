import type { Contract, ContractKind, Effort, Note, Question, Requirement, Risk, Spec, SpecProblem, SpecTask } from './model';

const TITLE = /^# Spec ([a-z0-9]+(?:-[a-z0-9]+)*): (.+)$/;
const SECTION = /^## (.+?)\s*$/;
const REQUIREMENT = /^- ((?:N?FR)-\d{3}): (.+)$/;
const UI_FIELD = /^\s+- (Screens|States|Roles): (.*)$/;
const NOTE = /^- ([AD]-\d{3}): (.+)$/;
const ADR = /^\s+- ADR: (.+)$/;
const CONFIRMED = /^\s+- Confirmed: (.+)$/;
const RISK = /^- (R-\d{3}): (.+)$/;
const RISK_FIELD = /^\s+- (Mitigation|Rollback): (.+)$/;
const CONTRACT = /^- (C-\d{3}): (openapi|json-schema|graphql|proto|other) (\S+)\s*$/;
const SCENARIO = /^\s+- (SC-\d{3}): (.+?)(?:\s+Test: `([^`]+)`)?\s*$/;
const QUESTION = /^- (Q-\d+): (.+)$/;
const ANSWER = /^\s+Answer: (.+)$/;
const TASK = /^- (T-\d{3}): (.+)$/;
const FIELD = /^\s+- (Covers|After|Files|Gates|Agent|Effort|Risk|Rollback): (.*)$/;
const NONE = new Set(['', '-', 'none', '—']);

type Section = 'request' | 'requirements' | 'questions' | 'tasks' | 'out-of-scope' | 'scope' | 'assumptions' | 'decisions' | 'risks' | 'contracts' | 'other';

const SECTIONS: Record<string, Section> = {
  request: 'request',
  requirements: 'requirements',
  questions: 'questions',
  'open questions': 'questions',
  tasks: 'tasks',
  'out of scope': 'out-of-scope',
  scope: 'scope',
  'in scope': 'scope',
  assumptions: 'assumptions',
  decisions: 'decisions',
  risks: 'risks',
  contracts: 'contracts',
};

const list = (value: string): string[] => (NONE.has(value.trim().toLowerCase()) ? [] : value.split(',').map((item) => item.trim()).filter(Boolean));

/** Parser state for one spec text. Every line it does not understand in a structured section is reported. */
class SpecParser {
  readonly spec: Spec = { id: '', title: '', request: '', requirements: [], questions: [], tasks: [], outOfScope: [] };
  readonly problems: SpecProblem[] = [];
  private section: Section = 'other';
  private request: string[] = [];
  private inComment = false;

  line(text: string, number: number): void {
    if (this.comment(text)) return;
    const title = TITLE.exec(text);
    if (title) {
      this.spec.id = title[1]!;
      this.spec.title = title[2]!.trim();
      return;
    }
    const section = SECTION.exec(text);
    if (section) {
      this.section = SECTIONS[section[1]!.toLowerCase()] ?? 'other';
      return;
    }
    if (this.section === 'request') this.request.push(text);
    else if (this.section === 'out-of-scope' && /^- /.test(text)) this.spec.outOfScope.push(text.slice(2).trim());
    else if (this.section === 'scope' && /^- /.test(text)) (this.spec.scope ??= []).push(text.slice(2).trim());
    else if (text.trim() !== '' && !this.structured(text) && this.section !== 'other' && this.section !== 'out-of-scope' && this.section !== 'scope') {
      this.problems.push({ severity: 'error', code: 'E_SPEC_LINE', at: `line ${number}`, message: `not understood in ${this.section}: ${text.trim().slice(0, 80)}` });
    }
  }

  /** HTML comments are guidance for the writer, and `(none)` marks an empty section: both are skipped. */
  private comment(text: string): boolean {
    const trimmed = text.trim();
    if (this.inComment || trimmed.startsWith('<!--')) {
      this.inComment = !trimmed.endsWith('-->');
      return true;
    }
    return trimmed === '(none)';
  }

  private structured(text: string): boolean {
    if (this.section === 'requirements') return this.requirement(text);
    if (this.section === 'questions') return this.question(text);
    if (this.section === 'assumptions' || this.section === 'decisions') return this.note(text, this.section);
    if (this.section === 'risks') return this.risk(text);
    if (this.section === 'contracts') return this.contract(text);
    return this.task(text);
  }

  private note(text: string, section: 'assumptions' | 'decisions'): boolean {
    const note = NOTE.exec(text);
    const notes = (this.spec[section] ??= []);
    if (note && note[1]!.startsWith(section === 'assumptions' ? 'A-' : 'D-')) {
      notes.push({ id: note[1]!, text: note[2]!.trim() });
      return true;
    }
    const owner: Note | undefined = notes.at(-1);
    const confirmed = CONFIRMED.exec(text);
    if (confirmed && owner && section === 'assumptions') {
      owner.confirmed = confirmed[1]!.trim();
      return true;
    }
    const adr = ADR.exec(text);
    if (!adr || !owner || section !== 'decisions') return false;
    owner.adr = adr[1]!.trim();
    return true;
  }

  private risk(text: string): boolean {
    const risk = RISK.exec(text);
    const risks = (this.spec.risks ??= []);
    if (risk) {
      risks.push({ id: risk[1]!, text: risk[2]!.trim(), mitigation: null, rollback: null });
      return true;
    }
    const field = RISK_FIELD.exec(text);
    const owner: Risk | undefined = risks.at(-1);
    if (!field || !owner) return false;
    owner[field[1] === 'Mitigation' ? 'mitigation' : 'rollback'] = field[2]!.trim();
    return true;
  }

  private contract(text: string): boolean {
    const contract = CONTRACT.exec(text);
    if (!contract) return false;
    const item: Contract = { id: contract[1]!, kind: contract[2]! as ContractKind, path: contract[3]! };
    (this.spec.contracts ??= []).push(item);
    return true;
  }

  private requirement(text: string): boolean {
    const requirement = REQUIREMENT.exec(text);
    if (requirement) {
      this.spec.requirements.push({ id: requirement[1]!, text: requirement[2]!.trim(), scenarios: [], ...(requirement[1]!.startsWith('NFR-') ? { kind: 'non-functional' as const } : {}) });
      return true;
    }
    const scenario = SCENARIO.exec(text);
    const owner: Requirement | undefined = this.spec.requirements.at(-1);
    const ui = UI_FIELD.exec(text);
    if (ui && owner) {
      owner.ui ??= { screens: [], states: [], roles: [] };
      owner.ui[ui[1]!.toLowerCase() as 'screens' | 'states' | 'roles'] = list(ui[2]!);
      return true;
    }
    if (!scenario || !owner) return false;
    owner.scenarios.push({ id: scenario[1]!, text: scenario[2]!.trim(), test: scenario[3]?.trim() || null });
    return true;
  }

  private question(text: string): boolean {
    const question = QUESTION.exec(text);
    if (question) {
      this.spec.questions.push({ id: question[1]!, text: question[2]!.trim(), answer: null });
      return true;
    }
    const answer = ANSWER.exec(text);
    const owner: Question | undefined = this.spec.questions.at(-1);
    if (!answer || !owner) return false;
    owner.answer = answer[1]!.trim();
    return true;
  }

  private task(text: string): boolean {
    const task = TASK.exec(text);
    if (task) {
      this.spec.tasks.push({ id: task[1]!, text: task[2]!.trim(), covers: [], after: [], files: [], gates: [], agent: null });
      return true;
    }
    const field = FIELD.exec(text);
    const owner: SpecTask | undefined = this.spec.tasks.at(-1);
    if (!field || !owner) return false;
    const value = field[2]!;
    if (field[1] === 'Agent') owner.agent = NONE.has(value.trim().toLowerCase()) ? null : value.trim();
    else if (field[1] === 'Effort') {
      const effort = value.trim().toUpperCase();
      if (!['S', 'M', 'L'].includes(effort)) return false;
      owner.effort = effort as Effort;
    } else if (field[1] === 'Risk') owner.risk = list(value);
    else if (field[1] === 'Rollback') owner.rollback = value.trim();
    else owner[field[1]!.toLowerCase() as 'covers' | 'after' | 'files' | 'gates'] = list(value);
    return true;
  }

  finish(): { spec: Spec; problems: SpecProblem[] } {
    this.spec.request = this.request.join('\n').trim();
    if (!this.spec.id) this.problems.unshift({ severity: 'error', code: 'E_SPEC_TITLE', at: 'line 1', message: 'the first heading must be "# Spec <id>: <title>"' });
    return { spec: this.spec, problems: this.problems };
  }
}

/** Reads spec.md. The format is line based so that a person and the toolkit read the same thing. */
export function parseSpec(text: string): { spec: Spec; problems: SpecProblem[] } {
  const parser = new SpecParser();
  text.replace(/\r\n/g, '\n').split('\n').forEach((line, index) => parser.line(line, index + 1));
  return parser.finish();
}

const items = (values: string[]) => (values.length ? values : ['none']).join(', ');

/**
 * spec.md from a Spec: the same line format parseSpec reads (parseSpec(renderSpec(s)) gives s back).
 * Used when the toolkit writes a spec, for example when a change is archived into the living spec.
 */
export function renderSpec(spec: Spec): string {
  const lines = [`# Spec ${spec.id}: ${spec.title}`, '', '## Request', '', spec.request || '(none)', ''];
  const section = (title: string, body: string[]) => lines.push(`## ${title}`, '', ...(body.length ? body : ['(none)']), '');
  section('Questions', spec.questions.flatMap((question) => [`- ${question.id}: ${question.text}`, ...(question.answer ? [`  Answer: ${question.answer}`] : [])]));
  section(
    'Requirements',
    spec.requirements.flatMap((requirement) => [
      `- ${requirement.id}: ${requirement.text}`,
      ...requirement.scenarios.map((scenario) => `  - ${scenario.id}: ${scenario.text}${scenario.test ? ` Test: \`${scenario.test}\`` : ''}`),
      ...(requirement.ui ? [`  - Screens: ${items(requirement.ui.screens)}`, `  - States: ${items(requirement.ui.states)}`, `  - Roles: ${items(requirement.ui.roles)}`] : []),
    ]),
  );
  if (spec.scope) section('Scope', spec.scope.map((item) => `- ${item}`));
  if (spec.assumptions) section('Assumptions', spec.assumptions.flatMap((note) => [`- ${note.id}: ${note.text}`, ...(note.confirmed ? [`  - Confirmed: ${note.confirmed}`] : [])]));
  if (spec.decisions) section('Decisions', spec.decisions.flatMap((note) => [`- ${note.id}: ${note.text}`, ...(note.adr ? [`  - ADR: ${note.adr}`] : [])]));
  if (spec.risks) section('Risks', spec.risks.flatMap((risk) => [`- ${risk.id}: ${risk.text}`, ...(risk.mitigation ? [`  - Mitigation: ${risk.mitigation}`] : []), ...(risk.rollback ? [`  - Rollback: ${risk.rollback}`] : [])]));
  if (spec.contracts) section('Contracts', spec.contracts.map((contract) => `- ${contract.id}: ${contract.kind} ${contract.path}`));
  section(
    'Tasks',
    spec.tasks.flatMap((task) => [
      `- ${task.id}: ${task.text}`,
      `  - Covers: ${items(task.covers)}`,
      `  - After: ${items(task.after)}`,
      `  - Files: ${items(task.files)}`,
      `  - Gates: ${items(task.gates)}`,
      ...(task.agent ? [`  - Agent: ${task.agent}`] : []),
      ...(task.effort ? [`  - Effort: ${task.effort}`] : []),
      ...(task.risk ? [`  - Risk: ${items(task.risk)}`] : []),
      ...(task.rollback ? [`  - Rollback: ${task.rollback}`] : []),
    ]),
  );
  section('Out of scope', spec.outOfScope.map((item) => `- ${item}`));
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}
