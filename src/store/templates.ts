import type { EdgeKind, Effort, Member, Permission, Team, Vendor } from './team';

export const templates = {
  lead: ['Leader + 执行者', '1 个 Leader 分派给 2 个执行者'],
  pipe: ['流水线', '调研 → 实现 → 审查，逐个交接'],
  rev: ['实现 + 交叉审查', '两家互审，减少单一模型盲区'],
  solo: ['单人', '只有 Leader，最省额度'],
} as const;
export type Template = keyof typeof templates;

export const modelOptions: Record<Vendor, string[]> = {
  claude: ['opus-5.5', 'sonnet-5.5', 'haiku-5.5', 'sonnet', 'haiku', 'opus', 'default'],
  codex: ['gpt-6.1-sol', 'gpt-6.1-mini', 'default'],
  gemini: ['default', 'gemini-3-pro-preview', 'gemini-3-flash-preview'],
};

export const rolePresets: Array<{ label: string; role: string; perm: Permission; effort: Effort; tools: string[] }> = [
  { label: '规划', role: '拆任务、分派、汇总并交回结果', perm: 'ro', effort: 'high', tools: ['Read', 'Grep', 'Glob'] },
  { label: '调研', role: '只读调研代码、文档和网页，输出结论和来源', perm: 'ro', effort: 'medium', tools: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'] },
  { label: '开发', role: '在可写范围内实现功能并补测试', perm: 'ws', effort: 'high', tools: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'] },
  { label: '审查', role: '审查 diff，发现问题时打回返工', perm: 'ro', effort: 'high', tools: ['Read', 'Grep', 'Glob', 'Bash'] },
  { label: '写作', role: '整理材料，撰写文档或报告', perm: 'ws', effort: 'medium', tools: ['Read', 'Grep', 'Glob', 'Edit', 'Write'] },
];

export function makeMember(id: string, name: string, pos: Member['pos'], settings?: Partial<Member>): Member {
  return {
    id, name, pos, vendor: 'codex', model: modelOptions.codex[0], role: '', effort: 'medium',
    perm: 'ws', scope: ['src/**'], deny: ['.env*', '**/secrets/**'], prompt: '',
    tools: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'], cmds: ['pnpm test', 'pnpm lint', 'git diff'],
    pass: 'sum', resume: true, reviewFirst: false,
    limits: { minutes: 10, budgetK: 80, onLimit: 'back' }, ...settings,
  };
}

export function makeTeam(template: Template): Team {
  const leader = (x: number, y: number, solo = false) => makeMember('lead', 'Leader', { x, y }, {
    role: rolePresets[0].role, vendor: 'claude', model: solo || template === 'pipe' ? modelOptions.claude[1] : modelOptions.claude[0],
    perm: solo ? 'ws' : 'ro', scope: ['**'],
    effort: solo || template === 'pipe' ? 'medium' : 'high',
    tools: solo ? [...rolePresets[2].tools] : [...rolePresets[0].tools],
  });
  function add(id: string, name: string, vendor: Vendor, x: number, y: number, preset: number, scope: string[]) {
    const { role, perm, effort, tools } = rolePresets[preset];
    return makeMember(id, name, { x, y }, { vendor, model: modelOptions[vendor][0], role, perm, effort, scope, tools: [...tools] });
  }
  const edges = (...items: [string, string, EdgeKind][]) => items.map(([from, to, kind]) => ({ from, to, kind }));
  const base = { version: 1 as const, entry: 'lead', guard: { maxHandoffs: 20, maxMinutes: 30, pingPong: 3, confirmMerge: true, worktree: true } };
  switch (template) {
    case 'lead':
      return { ...base, members: [leader(440, 60), add('m1', '执行 A', 'codex', 220, 260, 2, ['src/**']), add('m2', '执行 B', 'gemini', 660, 260, 4, ['docs/**'])], edges: edges(['lead', 'm1', 'delegate'], ['lead', 'm2', 'delegate']) };
    case 'pipe':
      return { ...base, members: [leader(440, 40), add('m1', '调研', 'gemini', 120, 240, 1, ['.baton/**']), add('m2', '实现', 'codex', 440, 240, 2, ['src/**']), add('m3', '审查', 'claude', 760, 240, 3, ['**'])], edges: edges(['lead', 'm1', 'delegate'], ['m1', 'm2', 'handoff'], ['m2', 'm3', 'review'], ['m3', 'm2', 'rework']) };
    case 'rev':
      return { ...base, members: [leader(440, 40), add('m1', '实现', 'codex', 220, 240, 2, ['src/**']), add('m2', '审查', 'gemini', 660, 240, 3, ['**'])], edges: edges(['lead', 'm1', 'delegate'], ['m1', 'm2', 'review'], ['m2', 'm1', 'rework']) };
    case 'solo':
      return { ...base, members: [leader(440, 120, true)], edges: [] };
  }
}
