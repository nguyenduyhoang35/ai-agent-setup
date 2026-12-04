import { specProblems, type LockContext } from './lock';
import type { Requirement, Spec, SpecProblem, SpecTask } from './model';
import { parseSpec } from './parse';

/**
 * Change-driven development on a living spec (the idea of Fission-AI/OpenSpec, MIT: a change folder
 * with ADDED / MODIFIED / REMOVED requirement deltas, archived into the spec once verified). The file
 * format and checks are this toolkit's own, in the same line format as spec.md.
 */
export interface Removal {
  id: string;
  reason: string;
}

export interface ChangeDoc {
  id: string;
  title: string;
  /** Living spec the change applies to (it may not exist yet: the change then creates it). */
  spec: string;
  why: string;
  current: string;
  proposed: string;
  added: Requirement[];
  modified: Requirement[];
  removed: Removal[];
  affected: string[];
  compatibility: string;
  migration: string;
  testPlan: string;
  tasks: SpecTask[];
  outOfScope: string[];
}

const TITLE = /^# Change ([a-z0-9]+(?:-[a-z0-9]+)*): (.+)$/;
const SPEC_LINE = /^Spec: ([a-z0-9]+(?:-[a-z0-9]+)*)\s*$/;
const SECTION = /^## (.+?)\s*$/;
const REMOVED = /^- ((?:N?FR)-\d{3}): (.+)$/;
const UNCHANGED = /^(unchanged|no change|không đổi)\b/i;
const REGRESSION_GATES = ['gate.no-regression', 'gate.unit-tests', 'gate.regression-proof'];

const SECTIONS = ['why', 'current behavior', 'proposed behavior', 'added requirements', 'modified requirements', 'removed requirements', 'affected components', 'compatibility', 'migration', 'test plan', 'tasks', 'out of scope'] as const;
type ChangeSection = (typeof SECTIONS)[number];

const prose = (lines: string[]) => lines.filter((line) => !/^\s*<!--.*-->\s*$/.test(line) && line.trim() !== '(none)').join('\n').trim();

/** Reads change.md. Requirement and task lines use the spec.md format and the same parser. */
export function parseChange(text: string): { change: ChangeDoc; problems: SpecProblem[] } {
  const problems: SpecProblem[] = [];
  const sections = new Map<ChangeSection, string[]>();
  const change: ChangeDoc = { id: '', title: '', spec: '', why: '', current: '', proposed: '', added: [], modified: [], removed: [], affected: [], compatibility: '', migration: '', testPlan: '', tasks: [], outOfScope: [] };
  let section: ChangeSection | null = null;
  text.replace(/\r\n/g, '\n').split('\n').forEach((line, index) => {
    const title = TITLE.exec(line);
    if (title) {
      change.id = title[1]!;
      change.title = title[2]!.trim();
      return;
    }
    const spec = SPEC_LINE.exec(line);
    if (spec && section === null) {
      change.spec = spec[1]!;
      return;
    }
    const heading = SECTION.exec(line);
    if (heading) {
      const name = heading[1]!.toLowerCase().replace('behaviour', 'behavior') as ChangeSection;
      section = (SECTIONS as readonly string[]).includes(name) ? name : null;
      if (section === null) problems.push({ severity: 'warning', code: 'W_CHANGE_SECTION', at: `line ${index + 1}`, message: `unknown section "${heading[1]}"` });
      return;
    }
    if (section) sections.set(section, [...(sections.get(section) ?? []), line]);
  });
  const lines = (name: ChangeSection) => sections.get(name) ?? [];
  const requirements = (name: ChangeSection) => {
    const parsed = parseSpec(['# Spec x: x', '## Requirements', ...lines(name)].join('\n'));
    problems.push(...parsed.problems.map((problem) => ({ ...problem, at: `${name}: ${problem.at}` })));
    return parsed.spec.requirements;
  };
  change.why = prose(lines('why'));
  change.current = prose(lines('current behavior'));
  change.proposed = prose(lines('proposed behavior'));
  change.added = requirements('added requirements');
  change.modified = requirements('modified requirements');
  for (const line of lines('removed requirements')) {
    const removed = REMOVED.exec(line);
    if (removed) change.removed.push({ id: removed[1]!, reason: removed[2]!.trim() });
    else if (line.trim() && !/^\s*<!--/.test(line) && line.trim() !== '(none)') problems.push({ severity: 'error', code: 'E_SPEC_LINE', at: 'removed requirements', message: `not understood: ${line.trim().slice(0, 80)}` });
  }
  change.affected = lines('affected components').filter((line) => /^- /.test(line)).map((line) => line.slice(2).trim());
  change.compatibility = prose(lines('compatibility'));
  change.migration = prose(lines('migration'));
  change.testPlan = prose(lines('test plan'));
  const tasks = parseSpec(['# Spec x: x', '## Tasks', ...lines('tasks'), '## Out of scope', ...lines('out of scope')].join('\n'));
  problems.push(...tasks.problems.map((problem) => ({ ...problem, at: `tasks: ${problem.at}` })));
  change.tasks = tasks.spec.tasks;
  change.outOfScope = tasks.spec.outOfScope;
  if (!change.id) problems.unshift({ severity: 'error', code: 'E_SPEC_TITLE', at: 'line 1', message: 'the first heading must be "# Change <id>: <title>"' });
  if (!change.spec) problems.push({ severity: 'error', code: 'E_CHANGE_SPEC', at: 'line 2', message: 'name the living spec: "Spec: <spec-id>"' });
  return { change, problems };
}

export const isBehaviorPreserving = (change: ChangeDoc): boolean => change.added.length + change.modified.length + change.removed.length === 0 && UNCHANGED.test(change.proposed);

/** The spec a change locks: its own requirements (added and modified) and tasks. */
export function changeAsSpec(change: ChangeDoc): Spec {
  return { id: change.id, title: change.title, request: change.why, requirements: [...change.added, ...change.modified], questions: [], tasks: change.tasks, outOfScope: change.outOfScope };
}

/** Review: what stops the change from being applied (errors) or verified (warnings). */
export function reviewChange(change: ChangeDoc, base: Spec | null, context: LockContext): SpecProblem[] {
  const error = (code: string, at: string, message: string): SpecProblem => ({ severity: 'error', code, at, message });
  const warn = (code: string, at: string, message: string): SpecProblem => ({ severity: 'warning', code, at, message });
  const problems: SpecProblem[] = [];
  const existing = new Map((base?.requirements ?? []).map((requirement) => [requirement.id, requirement]));
  const existingScenarios = new Set((base?.requirements ?? []).flatMap((requirement) => requirement.scenarios.map((scenario) => scenario.id)));
  const existingTasks = new Set((base?.tasks ?? []).map((task) => task.id));
  if (!change.why) problems.push(error('E_CHANGE_WHY', 'Why', 'say why the change is needed'));
  if (!change.proposed) problems.push(error('E_CHANGE_PROPOSED', 'Proposed behavior', 'describe the behavior after the change (or "unchanged" for a refactor)'));
  if (base && !change.current) problems.push(error('E_CHANGE_CURRENT', 'Current behavior', 'describe the behavior today: the spec exists, so the change starts from it'));
  for (const requirement of change.added) {
    if (existing.has(requirement.id)) problems.push(error('E_CHANGE_ADDED_EXISTS', requirement.id, `${requirement.id} is already in specs/${change.spec}/spec.md; use MODIFIED, or a new id`));
    for (const scenario of requirement.scenarios.filter((item) => existingScenarios.has(item.id))) problems.push(error('E_CHANGE_ADDED_EXISTS', scenario.id, `${scenario.id} is already used in the spec; scenario ids stay unique`));
  }
  for (const requirement of change.modified) if (!existing.has(requirement.id)) problems.push(error('E_CHANGE_UNKNOWN', requirement.id, `${requirement.id} is MODIFIED but not in specs/${change.spec}/spec.md`));
  for (const removed of change.removed) if (!existing.has(removed.id)) problems.push(error('E_CHANGE_UNKNOWN', removed.id, `${removed.id} is REMOVED but not in specs/${change.spec}/spec.md`));
  for (const task of change.tasks.filter((item) => existingTasks.has(item.id))) problems.push(error('E_CHANGE_TASK_EXISTS', task.id, `${task.id} is already a task of the spec; give the change's tasks new ids`));
  if ((change.modified.length || change.removed.length) && !change.compatibility) problems.push(error('E_CHANGE_COMPATIBILITY', 'Compatibility', 'existing behavior changes: say who or what is affected and whether it stays compatible'));
  if ((change.removed.length || /\bbreaking\b|không tương thích/i.test(change.compatibility)) && !change.migration) problems.push(error('E_CHANGE_MIGRATION', 'Migration', 'removed or breaking behavior needs a migration plan'));
  if (!change.testPlan) problems.push(error('E_CHANGE_TEST_PLAN', 'Test plan', 'say how the change is proved, including what must not regress'));
  if (!change.affected.length) problems.push(warn('W_CHANGE_AFFECTED', 'Affected components', 'no affected component listed; run spec change propose with --files, or spec impact'));
  const preserving = isBehaviorPreserving(change);
  if (preserving && !change.tasks.some((task) => task.gates.some((gate) => REGRESSION_GATES.includes(gate)))) problems.push(error('E_CHANGE_REGRESSION_GATE', 'Tasks', `behavior is unchanged: a task must name a regression gate (${REGRESSION_GATES.join(', ')})`));
  if (!preserving && change.added.length + change.modified.length + change.removed.length === 0) problems.push(error('E_CHANGE_NO_DELTA', 'Deltas', 'no ADDED, MODIFIED or REMOVED requirement; for a refactor write "unchanged" as the proposed behavior'));
  const own = specProblems(changeAsSpec(change), context).filter((problem) => !(problem.code === 'E_SPEC_EMPTY' && problem.at === 'Requirements' && preserving));
  problems.push(...own.filter((problem) => !(problem.code === 'E_SPEC_UNKNOWN_REF' && /covers (N?FR|SC)-\d{3}/.test(problem.message) && change.removed.length === 0 && coversBase(problem, base)) && !(problem.code === 'E_SPEC_UNCOVERED' && coveredInBase(problem.at, change, base))));
  return problems;
}

/** A change task may cover a requirement of the base spec that it does not modify (for example a regression check). */
function coversBase(problem: SpecProblem, base: Spec | null): boolean {
  const id = /covers ((?:N?FR|SC)-\d{3})/.exec(problem.message)?.[1];
  return Boolean(id && base?.requirements.some((requirement) => requirement.id === id || requirement.scenarios.some((scenario) => scenario.id === id)));
}

/** A scenario of a MODIFIED requirement that a task of the living spec already covers stays covered. */
function coveredInBase(scenario: string, change: ChangeDoc, base: Spec | null): boolean {
  const owner = change.modified.find((requirement) => requirement.scenarios.some((item) => item.id === scenario));
  return Boolean(owner && base?.tasks.some((task) => task.covers.includes(scenario) || task.covers.includes(owner.id)));
}

/** The living spec after the change: modified requirements replaced, removed ones dropped, added ones appended, tasks appended. */
export function applyChange(base: Spec | null, change: ChangeDoc): Spec {
  const start: Spec = base ?? { id: change.spec, title: change.title, request: change.why, requirements: [], questions: [], tasks: [], outOfScope: [] };
  const modified = new Map(change.modified.map((requirement) => [requirement.id, requirement]));
  const removed = new Set(change.removed.map((item) => item.id));
  const requirements = [...start.requirements.filter((requirement) => !removed.has(requirement.id)).map((requirement) => modified.get(requirement.id) ?? requirement), ...change.added];
  const kept = new Set(requirements.flatMap((requirement) => [requirement.id, ...requirement.scenarios.map((scenario) => scenario.id)]));
  const tasks = [...start.tasks, ...change.tasks].map((task) => ({ ...task, covers: task.covers.filter((id) => kept.has(id)) })).filter((task) => task.covers.length > 0);
  return { ...start, requirements, tasks, outOfScope: [...new Set([...start.outOfScope, ...change.outOfScope])] };
}

/** First draft of change.md. */
export function draftChange(id: string, spec: string, title: string, request: string, base: Spec | null, affected: string[]): string {
  return [
    `# Change ${id}: ${title}`,
    `Spec: ${spec}`,
    '',
    '## Why',
    '',
    request.trim(),
    '',
    '## Current behavior',
    '',
    base ? `<!-- What specs/${spec}/spec.md and the code do today; cite requirement ids (${base.requirements.map((requirement) => requirement.id).slice(0, 8).join(', ')}). -->` : '<!-- No living spec yet: describe what the code does today, or "none" for new behavior. -->',
    '',
    '## Proposed behavior',
    '',
    '<!-- What changes for users and callers. Write "unchanged" for a refactor (then a task must name a regression gate). -->',
    '',
    '## ADDED Requirements',
    '',
    '<!-- - FR-0xx: <new behavior>\n       - SC-0xx: Given …, when …, then …. Test: `<test>` -->',
    '',
    '## MODIFIED Requirements',
    '',
    '<!-- - FR-00x: <the full new text of an existing requirement, with all its scenarios> -->',
    '',
    '## REMOVED Requirements',
    '',
    '<!-- - FR-00x: <why it goes> -->',
    '',
    '## Affected components',
    '',
    ...(affected.length ? affected.map((item) => `- ${item}`) : ['<!-- - src/… (spec change propose --files lists them from the impact analysis) -->']),
    '',
    '## Compatibility',
    '',
    '<!-- Callers, stored data, URLs or settings affected; compatible or breaking. -->',
    '',
    '## Migration',
    '',
    '<!-- Needed for removed or breaking behavior: steps and rollback. -->',
    '',
    '## Test plan',
    '',
    '<!-- The scenarios that prove the change and the existing tests that must still pass. -->',
    '',
    '## Tasks',
    '',
    '<!-- - T-1xx: <one change>\n       - Covers: FR-0xx\n       - Files: src/…\n       - Gates: gate.unit-tests -->',
    '',
    '## Out of scope',
    '',
    '',
  ].join('\n');
}
