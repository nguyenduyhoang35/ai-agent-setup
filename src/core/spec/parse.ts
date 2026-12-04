import type { Question, Requirement, Spec, SpecProblem, SpecTask } from './model';

const TITLE = /^# Spec ([a-z0-9]+(?:-[a-z0-9]+)*): (.+)$/;
const SECTION = /^## (.+?)\s*$/;
const REQUIREMENT = /^- (FR-\d{3}): (.+)$/;
const SCENARIO = /^\s+- (SC-\d{3}): (.+?)(?:\s+Test: `([^`]+)`)?\s*$/;
const QUESTION = /^- (Q-\d+): (.+)$/;
const ANSWER = /^\s+Answer: (.+)$/;
const TASK = /^- (T-\d{3}): (.+)$/;
const FIELD = /^\s+- (Covers|After|Files|Gates|Agent): (.*)$/;
const NONE = new Set(['', '-', 'none', '—']);

type Section = 'request' | 'requirements' | 'questions' | 'tasks' | 'out-of-scope' | 'other';

const SECTIONS: Record<string, Section> = {
  request: 'request',
  requirements: 'requirements',
  questions: 'questions',
  'open questions': 'questions',
  tasks: 'tasks',
  'out of scope': 'out-of-scope',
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
    else if (text.trim() !== '' && !this.structured(text) && this.section !== 'other' && this.section !== 'out-of-scope') {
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
    return this.task(text);
  }

  private requirement(text: string): boolean {
    const requirement = REQUIREMENT.exec(text);
    if (requirement) {
      this.spec.requirements.push({ id: requirement[1]!, text: requirement[2]!.trim(), scenarios: [] });
      return true;
    }
    const scenario = SCENARIO.exec(text);
    const owner: Requirement | undefined = this.spec.requirements.at(-1);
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
