import { memberById, type EdgeKind, type Team, type Vendor } from './team';

export type ToolUse = [name: string, target: string, outcome?: 'wa'];

export type TaskEvent =
  | { t: 'user'; at: number; text: string }
  | { t: 'msg'; at: number; a: string; dur: number; think: number; tok: number; tools: ToolUse[]; text: string; running?: boolean }
  | { t: 'hand'; at: number; f: string; to: string; k: EdgeKind; sub: string; scope: string[]; done?: string }
  | { t: 'rep'; at: number; f: string; to: string; done: string; text: string }
  | { t: 'guard'; at: number; text: string }
  | { t: 'done'; at: number; items: string[] };

export interface DemoTask {
  id: string;
  name: string;
  status: 'done' | 'run';
  ev: TaskEvent[];
}

export interface DemoProject {
  id: string;
  name: string;
  path: string;
  team: Team;
  tasks: DemoTask[];
}

interface Subtask {
  title: string;
  memberId: string;
  done: boolean;
}

export interface RunSummary {
  handoffs: number;
  autonomous: number;
  violations: number;
  seconds: number;
  active: string | null;
  edge: [from: string, to: string] | null;
  tokens: Record<Vendor, number>;
  subtasks: Map<string, Subtask>;
  ran: Set<string>;
}

export function summarize(team: Team, events: TaskEvent[]): RunSummary {
  const run: RunSummary = {
    handoffs: 0, autonomous: 0, violations: 0, seconds: 0, active: null, edge: null,
    tokens: { claude: 0, codex: 0, gemini: 0 }, subtasks: new Map(), ran: new Set(),
  };

  for (const event of events) {
    run.seconds = Math.max(run.seconds, event.at);
    switch (event.t) {
      case 'msg':
        run.active = event.a;
        run.edge = null;
        run.ran.add(event.a);
        run.tokens[memberById(team, event.a).vendor] += event.tok;
        run.seconds = Math.max(run.seconds, event.at + event.dur);
        break;
      case 'hand':
      case 'rep': {
        run.handoffs++;
        run.active = event.to;
        run.edge = [event.f, event.to];
        const subtask = event.done ? run.subtasks.get(event.done) : undefined;
        if (subtask) subtask.done = true;
        if (event.t === 'hand') {
          if (event.f !== team.entry && event.to !== team.entry) run.autonomous++;
          if (!run.subtasks.has(event.sub)) {
            run.subtasks.set(event.sub, { title: event.sub, memberId: event.to, done: false });
          }
        }
        break;
      }
      case 'guard':
        run.violations++;
        break;
      case 'done':
        run.active = null;
        run.edge = null;
        break;
    }
  }
  return run;
}

export function formatDuration(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}
