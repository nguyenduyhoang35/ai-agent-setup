import type { ApprovalPoint, PlanMode, PlanOverrides } from '../core/contracts';
import { oneOf, single, UsageError, type ParsedArgs } from './args';

export const MODES: readonly PlanMode[] = ['hybrid', 'automatic', 'manual'];
const APPROVAL_POINTS: readonly ApprovalPoint[] = ['plan', 'each-step', 'gates'];

export function planOverrides(args: ParsedArgs): PlanOverrides {
  const list = (name: string) => args.values.get(name);
  const budget = single(args, 'budget');
  if (budget !== undefined && !/^\d+$/.test(budget)) throw new UsageError('--budget must be a number of bytes');
  return {
    ...(list('domain') ? { domains: list('domain')! } : {}),
    ...(list('agent') ? { agents: list('agent')! } : {}),
    ...(list('exclude-agent') ? { excludeAgents: list('exclude-agent')! } : {}),
    ...(list('skill') ? { skills: list('skill')! } : {}),
    ...(single(args, 'workflow') ? { workflow: single(args, 'workflow')! } : {}),
    ...(list('allow-tools') ? { allowTools: list('allow-tools')! } : {}),
    ...(budget !== undefined ? { budgetBytes: Number(budget) } : {}),
    ...(list('approve-at') ? { approveAt: list('approve-at')!.map((point) => oneOf('approve-at', point, APPROVAL_POINTS)!) } : {}),
  };
}

