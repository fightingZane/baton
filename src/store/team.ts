export type Vendor = 'claude' | 'codex' | 'gemini';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh';
export type Permission = 'ro' | 'ws' | 'full';
export type EdgeKind = 'delegate' | 'handoff' | 'review' | 'rework';

export interface Member {
  id: string;
  name: string;
  vendor: Vendor;
  model: string;
  effort: Effort;
  role: string;
  prompt: string;
  perm: Permission;
  scope: string[];
  deny: string[];
  tools: string[];
  cmds: string[];
  pass: 'sum' | 'diff' | 'full';
  resume: boolean;
  reviewFirst: boolean;
  limits: { minutes: number; budgetK: number; onLimit: 'back' | 'ask' | 'cheap' };
  pos: { x: number; y: number };
}

export interface Edge {
  from: string;
  to: string;
  kind: EdgeKind;
}

export interface Guard {
  maxHandoffs: number;
  maxMinutes: number;
  pingPong: number;
  confirmMerge: boolean;
  worktree: boolean;
}

export interface Team {
  version: 1;
  entry: string;
  members: Member[];
  edges: Edge[];
  guard: Guard;
}

export const vendorNames = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' } as const;
export const effortNames = { low: '低', medium: '中', high: '高', xhigh: '极高' } as const;
export const permissionNames = { ro: '只读', ws: '工作区可写', full: '完全访问' } as const;
export const edgeStyles: Record<EdgeKind, { label: string; color: string; dash?: string }> = {
  delegate: { label: '委派', color: 'var(--accent)' },
  handoff: { label: '交接', color: 'var(--codex)' },
  review: { label: '审查', color: 'var(--claude)' },
  rework: { label: '返工', color: 'var(--warn)', dash: '5 4' },
};

export function memberById(team: Team, id: string): Member {
  const member = team.members.find((candidate) => candidate.id === id);
  if (!member) throw new Error(`团队成员不存在：${id}`);
  return member;
}

export function newRelation(team: Team, from: string, to: string): Edge | null {
  if (from === to || team.edges.some((edge) => edge.from === from && edge.to === to)) return null;
  const kind = from === team.entry ? 'delegate' : to === team.entry ? 'review' : 'handoff';
  return { from, to, kind };
}

export function edgeId(edge: Edge) {
  return `${edge.from}:${edge.to}:${edge.kind}`;
}
