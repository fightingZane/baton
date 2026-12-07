import { useEffect, useRef, useState } from 'react';
import { Avatar, Badge, Button, Icon, Modal } from '../../components/fluent';
import { answerLimit, getDiff, mergeTask, type TaskEvent, type TaskRecord } from '../../ipc/tasks';
import { summarize } from '../../store/activity';
import { liveProjection } from '../../store/liveProjection';
import { RunPanel } from './RunPanel';
import { edgeStyles, memberById, vendorNames, type EdgeKind, type Team } from '../../store/team';
import { projectFailure } from '../../store/teamValidation';

export const statuses = { queued: '排队中', running: '运行中', done: '已完成', failed: '任务失败', stopped: '已停止' };
export const isRunning = (task?: TaskRecord) => Boolean(task && (task.status === 'running' || task.status === 'queued'));

function Entry({ data, team }: { data: TaskEvent; team: Team }) {
  const { kind, payload } = data;
  const text = payload.text ?? '';
  const member = team.members.find(({ id }) => id === payload.member);
  const who = member?.name ?? payload.member ?? 'Baton';
  if (kind === 'usage' || kind === 'limit_request' || kind === 'limit_answer') return null;
  if (kind === 'user') return <div className="ev user">{text}</div>;
  if (kind === 'done' || kind === 'error' || kind === 'guard') return <div className={`ev ib ${kind === 'done' ? 'ok' : 'wa'}`}>
    <Icon name={kind === 'done' ? 'done' : 'warning'} />
    <div><b>{kind === 'done' ? '任务完成，已交回给你' : kind === 'guard' ? '范围护栏' : payload.status ? statuses[payload.status] : 'CLI 提示'}</b>
      <div className="txt">{text}</div>
      {payload.files && <ul>{payload.files.map(({ path }) => <li key={path}>{path}</li>)}</ul>}
      {payload.branch && <p className="hint">分支 <code>{payload.branch}</code></p>}
    </div>
  </div>;
  if (kind === 'hand' || kind === 'rep') {
    const from = team.members.find(({ id }) => id === payload.from)?.name ?? payload.from;
    const to = team.members.find(({ id }) => id === payload.to)?.name ?? payload.to;
    const label = payload.relation && edgeStyles[payload.relation as EdgeKind]?.label;
    return <div className={kind === 'hand' ? 'ev hand' : 'ev rep'}>
      <Icon name={kind === 'hand' ? 'handoff' : 'reply'} /><b>{from}</b>
      <span>{kind === 'hand' ? label : '交回结果给'}</span><b>{to}</b><span>{text}</span>
    </div>;
  }
  if (kind === 'tool') return <div className="ev tool">
    <Icon name="handoff" /><b>{payload.name || '工具'}</b><span title={text}>{text}</span>
  </div>;
  return <div className="ev msg">
    <Avatar member={member} vendor={payload.vendor} />
    <div className="mh"><b>{who}</b>{payload.vendor && <span className="m">{vendorNames[payload.vendor]}{payload.model && ` · ${payload.model}`}</span>}</div>
    <div className="mb"><div className={kind === 'think' ? 'think txt' : 'txt'}>{text}</div></div>
  </div>;
}

export function TaskConversation({ task, team, events, send, notify }: {
  task?: TaskRecord; team: Team; events: TaskEvent[]; send: (brief: string) => Promise<boolean>; notify: (message: string) => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const latest = useRef<HTMLDivElement>(null);
  const [sending, setSending] = useState(false);
  const [diff, showDiff] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [merging, setMerging] = useState(false);
  const [mergedBranch, setMergedBranch] = useState<string | null>(null);
  const entry = memberById(team, team.entry);
  const running = isRunning(task);
  const merged = mergedBranch || events.find(({ kind }) => kind === 'merge')?.payload.branch;
  const decisions = new Set(events.filter(({ kind }) => kind === 'limit_answer').map(({ payload }) => payload.requestId));
  const waiting = events.filter(({ kind, payload }) => kind === 'limit_request' && !decisions.has(payload.requestId));
  useEffect(() => { if (running) latest.current?.scrollIntoView({ block: 'nearest' }); }, [events.length, running]);

  async function submit() {
    const text = input.current?.value.trim() ?? '';
    if (!text || sending || running) return;
    setSending(true);
    try {
      if (await send(text) && input.current) input.current.value = '';
    } finally {
      setSending(false);
    }
  }

  async function diffView(id: string) {
    try { showDiff(await getDiff(id)); }
    catch (error) { notify(projectFailure(error).message); }
  }

  async function merge() {
    if (!task || merging) return;
    setMerging(true);
    try {
      setMergedBranch(await mergeTask(task.id, true));
      setConfirm(false);
    } catch (error) {
      notify(projectFailure(error).message);
    } finally { setMerging(false); }
  }

  function decide(request: string, proceed: boolean) {
    if (task) void answerLimit(task.id, request, proceed).catch((error) => notify(projectFailure(error).message));
  }

  return <>
    {!task && <div className="empty"><Icon name="chat" /><b>还没有任务</b><p className="hint">从下方提交给入口成员。</p></div>}
    <div className="tx">
      {events.map((event) => <Entry key={event.id} data={event} team={team} />)}
      {waiting.map(({ id, payload }) => payload.requestId && <div className="ib wa" key={id} role="status">
        <Icon name="warning" /><div><b>{payload.text}，等待确认</b><div className="row">
          <Button className="s p" onClick={() => decide(payload.requestId!, true)}>批准继续</Button>
          <Button className="s" onClick={() => decide(payload.requestId!, false)}>交回上级</Button>
        </div></div>
      </div>)}
      {task && !running && <div className="row">
        <Button className="s" icon="diff" onClick={() => void diffView(task.id)}>查看改动</Button>
        {task.status === 'done' && <Button className="s p" icon="merge" disabled={Boolean(merged)}
          onClick={() => setConfirm(true)}>{merged ? `已合并到 ${merged}` : '确认合并'}</Button>}
      </div>}
      <div ref={latest} />
    </div>
    <div className="compose"><div className="cbox">
      <textarea ref={input} aria-label="描述任务" placeholder={`交给 ${entry.name}（${vendorNames[entry.vendor]}）… Enter 发送`}
        disabled={sending || running} onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault(); void submit();
          }
        }} />
      <div className="cbar"><Badge><Avatar member={entry} /> 入口：{entry.name}</Badge>
        <Badge>{entry.model}</Badge><span className="sp" />
        <Button className="s p" icon="send" disabled={sending || running} onClick={() => void submit()}>发送</Button>
      </div>
    </div></div>
    {diff !== null && <Modal title="任务改动" onClose={() => showDiff(null)}><pre className="pre">{diff || '这个任务没有可显示的改动。'}</pre></Modal>}
    {confirm && <Modal title="确认合并" onClose={() => { if (!merging) setConfirm(false); }}
      action={<Button className="p" disabled={merging} onClick={() => void merge()}>合并到原分支</Button>}>
      <p>将任务分支 <code>{task?.branch}</code> 的改动合并到提交任务时的原分支。</p>
    </Modal>}
  </>;
}

export function TaskRunPanel({ task, events, team }: { task?: TaskRecord; events: TaskEvent[]; team: Team }) {
  if (!task) return null;
  const activity = liveProjection(team, task, events);
  return <>
    <RunPanel team={team} task={activity} run={summarize(team, activity.ev)} sample={false}
      estimated={events.some(({ payload }) => payload.estimate)} />
    {task.branch && <div className="card"><p className="ct">任务分支</p><code>{task.branch}</code></div>}
  </>;
}
