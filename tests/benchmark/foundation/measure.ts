import { foundationRegistry } from '../../../src/app/foundation';
import { main, type CliIO } from '../../../src/cli/main';
import { licenseDecision } from '../../../src/core/foundation';
import { score, tokens, type Score } from '../context-intelligence/measure';
import { projectFor, SCENARIOS, type Scenario } from './scenarios';

/** The four arms: no foundation, keyword search, task selection, and the role-narrowed context pack. */
export const ARMS = ['baseline', 'keyword', 'select', 'role-pack'] as const;
export type Arm = (typeof ARMS)[number];

export interface Retrieved {
  implementations: string[];
  standards: string[];
  /** Bytes of foundation text the arm hands the agent. */
  bytes: number;
}

async function cli(cwd: string, argv: string[]): Promise<string> {
  let out = '';
  let err = '';
  const io: CliIO = { cwd, write: (text) => void (out += text), error: (text) => void (err += text), ask: null };
  const code = await main(argv, io);
  if (code !== 0) throw new Error(`${argv.join(' ')} exited ${code}: ${err}`);
  return out;
}

const split = (ids: string[]) => ({ implementations: ids.filter((id) => id.startsWith('impl.')), standards: ids.filter((id) => id.startsWith('std.')) });

export async function retrieve(arm: Arm, scenario: Scenario, root: string): Promise<Retrieved> {
  switch (arm) {
    case 'baseline':
      return { implementations: [], standards: [], bytes: 0 };
    case 'keyword': {
      const text = await cli(root, ['foundation', 'search', scenario.task]);
      const hits = JSON.parse(await cli(root, ['foundation', 'search', scenario.task, '--json'])) as Array<{ id: string }>;
      return { ...split(hits.map((hit) => hit.id)), bytes: Buffer.byteLength(text) };
    }
    case 'select': {
      const text = await cli(root, ['foundation', 'select', '--task', scenario.task]);
      const selection = JSON.parse(await cli(root, ['foundation', 'select', '--task', scenario.task, '--json'])) as { recommended: Array<{ id: string }>; standards: Array<{ id: string }> };
      return { ...split([...selection.recommended, ...selection.standards].map((item) => item.id)), bytes: Buffer.byteLength(text) };
    }
    case 'role-pack': {
      const pack = JSON.parse(await cli(root, ['context', 'pack', '--task', scenario.task, '--role', scenario.role, '--json'])) as { items: Array<{ category: string; id: string; text: string }> };
      const items = pack.items.filter((item) => item.category === 'foundation');
      return { ...split(items.map((item) => item.id.replace(/^foundation:/, ''))), bytes: items.reduce((sum, item) => sum + Buffer.byteLength(item.text), 0) };
    }
  }
}

export interface ArmResult {
  arm: Arm;
  /** Implementations against `expect`, summed over the scenarios. */
  implementations: Score;
  /** Required standards found / required. */
  standardsRecall: number;
  /** Positive scenarios whose expected implementation was handed over / positive scenarios. */
  reuseRate: number;
  /** Implementations for another language or stack handed over (scenario `forbidden`). */
  wrongStack: number;
  /** Implementations handed over in scenarios where none fits. */
  falseReuse: number;
  /** Handed-over implementations whose license the policy would not allow outright. */
  licenseNotAllowed: number;
  /** Median foundation text per scenario, estimated tokens (bytes / 4). */
  medianTokens: number;
  scenarios: Array<{ id: string; implementations: string[]; standardsFound: string[]; tokens: number }>;
}

const round = (value: number) => Math.round(value * 1000) / 1000;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)] ?? 0;

export async function measureArm(arm: Arm, scenarios: readonly Scenario[] = SCENARIOS): Promise<ArmResult> {
  const { registry } = foundationRegistry();
  let implementations: Score = { tp: 0, fp: 0, fn: 0, precision: null, recall: null };
  let requiredFound = 0;
  let required = 0;
  let reused = 0;
  let wrongStack = 0;
  let falseReuse = 0;
  let licenseNotAllowed = 0;
  const rows: ArmResult['scenarios'] = [];
  for (const scenario of scenarios) {
    const got = await retrieve(arm, scenario, projectFor(scenario));
    implementations = score(got.implementations, scenario.expect, implementations);
    const found = scenario.required.filter((id) => got.standards.includes(id));
    requiredFound += found.length;
    required += scenario.required.length;
    if (scenario.expect.length && scenario.expect.every((id) => got.implementations.includes(id))) reused += 1;
    wrongStack += got.implementations.filter((id) => scenario.forbidden.includes(id)).length;
    if (!scenario.expect.length) falseReuse += got.implementations.length;
    licenseNotAllowed += got.implementations.filter((id) => licenseDecision(registry.get(id)?.license).decision !== 'allow').length;
    rows.push({ id: scenario.id, implementations: got.implementations, standardsFound: found, tokens: tokens(got.bytes) });
  }
  const positives = scenarios.filter((scenario) => scenario.expect.length).length;
  return {
    arm,
    implementations,
    standardsRecall: required ? round(requiredFound / required) : 1,
    reuseRate: positives ? round(reused / positives) : 0,
    wrongStack,
    falseReuse,
    licenseNotAllowed,
    medianTokens: median(rows.map((row) => row.tokens)),
    scenarios: rows,
  };
}

/** Outcomes that need a model or people doing the work; this benchmark does not run them. */
export const NOT_MEASURED = ['development time', 'rework', 'coordination quality between agents', 'quality of the code an agent writes with the context'] as const;
