import type { TaskEvent, TaskRecord } from '../ipc/tasks';
import type { DemoTask, TaskEvent as StoryEvent } from './activity';
import { edgeStyles, type EdgeKind, type Team } from './team';

/** Projects stored runtime events into the lanes and relationship panel. */
export function liveProjection(team: Team, task: TaskRecord, events: TaskEvent[]): DemoTask {
  const known = new Set(team.members.map(({ id }) => id));
  const active = new Map<string, Extract<StoryEvent, { t: 'msg' }>>();
  const handoffs: Array<Extract<StoryEvent, { t: 'hand' }>> = [];
  const story: StoryEvent[] = [];
  const elapsed = (at: number) => Math.max(0, Math.floor((at - task.startedAt) / 1000));
  for (const record of events) {
    const { kind, payload, runId } = record;
    const at = elapsed(record.at);
    const member = payload.member;
    if (kind === 'think' && payload.started && runId && member && known.has(member)) {
      const start: Extract<StoryEvent, { t: 'msg' }> = {
        t: 'msg', a: member, at, dur: 0, think: 0, text: '', tok: 0, tools: [], running: true,
      };
      active.set(runId, start);
      story.push(start);
    }
    const run = runId ? active.get(runId) : undefined;
    if (run && kind === 'msg' && payload.text) run.text = payload.text;
    if (run && kind === 'usage') {
      run.dur = Math.max(1, at - run.at);
      run.running = false;
      run.tok = Math.round(((payload.input ?? 0) + (payload.output ?? 0))) / 1000;
    }
    if (kind === 'hand' && payload.from && payload.to && known.has(payload.from) && known.has(payload.to)
        && payload.relation && Object.hasOwn(edgeStyles, payload.relation)) {
      const edge: Extract<StoryEvent, { t: 'hand' }> = {
        t: 'hand', at, f: payload.from, to: payload.to, k: payload.relation as EdgeKind,
        sub: payload.title ?? payload.text ?? '', scope: [],
      };
      handoffs.push(edge);
      story.push(edge);
    }
    if (kind === 'rep' && payload.from && payload.to && known.has(payload.from) && known.has(payload.to)) {
      const handoff = [...handoffs].reverse().find((entry) => entry.to === payload.from && entry.f === payload.to);
      story.push({ t: 'rep', at, f: payload.from, to: payload.to, done: handoff?.sub ?? '', text: payload.text ?? '' });
    }
    if (kind === 'guard') story.push({ t: 'guard', at, text: payload.text ?? '' });
    if (kind === 'done') story.push({ t: 'done', at, items: payload.text ? [payload.text] : [] });
  }
  for (const run of active.values()) {
    if (run.running && task.endedAt) {
      run.running = false;
      run.dur = Math.max(1, elapsed(task.endedAt) - run.at);
    }
  }
  return { id: task.id, name: task.title, status: task.status === 'running' || task.status === 'queued' ? 'run' : 'done', ev: story };
}
