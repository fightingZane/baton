import { z } from 'zod';
import type { Team } from './team';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const named = z.string().regex(/\S/);
const positive = z.int().min(1).max(4294967295);
const unique = <T extends z.ZodString | z.ZodEnum>(item: T) =>
  z.array(item).refine((items) => new Set(items).size === items.length, '不能有重复项');
export const toolNames = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'WebSearch', 'WebFetch', 'MCP'] as const;

const memberSchema = z.strictObject({
  id, name: named, model: named, role: z.string(), prompt: z.string(),
  vendor: z.enum(['claude', 'codex', 'gemini']),
  effort: z.enum(['low', 'medium', 'high', 'xhigh']),
  perm: z.enum(['ro', 'ws', 'full']),
  scope: unique(named), deny: unique(named), cmds: unique(named), tools: unique(z.enum(toolNames)),
  pass: z.enum(['sum', 'diff', 'full']), resume: z.boolean(), reviewFirst: z.boolean(),
  limits: z.strictObject({ minutes: positive, budgetK: positive, onLimit: z.enum(['back', 'ask', 'cheap']) }),
  pos: z.strictObject({ x: z.number(), y: z.number() }),
});

const teamSchema = z.strictObject({
  version: z.literal(1), entry: id, members: z.array(memberSchema).min(1),
  edges: z.array(z.strictObject({ from: id, to: id, kind: z.enum(['delegate', 'handoff', 'review', 'rework']) })),
  guard: z.strictObject({
    maxHandoffs: positive, maxMinutes: positive, pingPong: positive, confirmMerge: z.boolean(), worktree: z.boolean(),
  }),
}).superRefine((team, context) => {
  const ids = new Set(team.members.map((member) => member.id));
  const names = new Set<string>();
  function report(path: (string | number)[], message: string) {
    context.addIssue({ code: 'custom', path, message });
  }
  team.members.forEach((member, index) => {
    const normalized = member.id.toLowerCase();
    if (names.has(normalized) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(normalized)) {
      report(['members', index, 'id'], '成员 ID 重复，或是 Windows 保留文件名');
    }
    names.add(normalized);
  });
  if (!ids.has(team.entry)) report(['entry'], '入口成员不存在');
  const relations = new Set<string>();
  team.edges.forEach(({ from, to }, index) => {
    if (!ids.has(from)) report(['edges', index, 'from'], '来源成员不存在');
    if (!ids.has(to) || from === to) report(['edges', index, 'to'], '目标成员不存在或与来源相同');
    const relation = `${from}:${to}`;
    if (relations.has(relation)) report(['edges', index], '同一方向已存在关系');
    relations.add(relation);
  });
});

export interface FieldIssue { path: string; message: string }

export class ProjectFailure extends Error {
  constructor(message: string, readonly issues: FieldIssue[] = []) {
    super(message);
  }
}

export function validateTeam(value: unknown): Team {
  const result = teamSchema.safeParse(value);
  if (result.success) return result.data;
  const issues = result.error.issues.flatMap((issue) => {
    const path = issue.path.reduce<string>((base, part) => base + (typeof part === 'number' ? `[${part}]` : `.${String(part)}`), '$');
    return issue.code === 'unrecognized_keys'
      ? issue.keys.map((key) => ({ path: `${path}.${key}`, message: '字段未定义' }))
      : [{ path, message: issue.message }];
  });
  throw new ProjectFailure('team.json 校验失败', issues);
}

export function teamFromJson(source: string): Team {
  let value: unknown;
  try {
    value = JSON.parse(source.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new ProjectFailure('team.json 校验失败', [{ path: '$', message: String(error) }]);
  }
  return validateTeam(value);
}

export function teamToJson(value: Team): string {
  return JSON.stringify(validateTeam(value), null, 2) + '\n';
}

export function projectFailure(error: unknown): ProjectFailure {
  if (error instanceof ProjectFailure) return error;
  if (typeof error === 'object' && error && 'message' in error && typeof error.message === 'string') {
    return new ProjectFailure(error.message, 'issues' in error && Array.isArray(error.issues) ? error.issues : []);
  }
  return new ProjectFailure(String(error));
}
