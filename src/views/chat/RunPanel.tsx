import { useId } from 'react';
import { Avatar, Badge, Icon, Progress } from '../../components/fluent';
import { formatDuration, type DemoTask, type RunSummary } from '../../store/activity';
import { memberById, vendorNames, type Member, type Team, type Vendor } from '../../store/team';

function MiniGraph({ team, run }: { team: Team; run: RunSummary }) {
  const marker = useId();
  const xs = team.members.map((member) => member.pos.x);
  const ys = team.members.map((member) => member.pos.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const width = Math.max(...xs) - left + 184;
  const height = Math.max(...ys) - top + 70;
  const scale = Math.min(260 / width, 150 / height, 0.4);
  const x = (member: Member) => (member.pos.x - left + 92) * scale + 16;
  const y = (member: Member) => (member.pos.y - top + 35) * scale + 16;

  return <svg className="mg" viewBox={`0 0 ${width * scale + 32} ${height * scale + 32}`}
    role="img" aria-label="团队关系">
    <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M0,0L10,5L0,10z" fill="var(--fg3)" />
    </marker></defs>
    {team.edges.map((edge) => {
      const a = memberById(team, edge.from);
      const b = memberById(team, edge.to);
      const ax = x(a), ay = y(a), bx = x(b), by = y(b);
      const length = Math.hypot(bx - ax, by - ay) || 1;
      const ux = (bx - ax) / length, uy = (by - ay) / length;
      const isActive = run.edge?.[0] === edge.from && run.edge[1] === edge.to;
      return <path key={`${edge.from}-${edge.to}-${edge.kind}`}
        d={`M${ax + ux * 13},${ay + uy * 13} Q${(ax + bx) / 2 - uy * 10},${(ay + by) / 2 + ux * 10} ${bx - ux * 15},${by - uy * 15}`}
        fill="none" stroke={isActive ? 'var(--accent)' : 'var(--fg3)'} strokeWidth={isActive ? 2.4 : 1.1}
        strokeDasharray={isActive ? '5 3' : undefined} markerEnd={`url(#${marker})`} opacity={isActive ? 1 : 0.6} />;
    })}
    {team.members.map((member) => {
      const isActive = run.active === member.id;
      const dimmed = run.ran.size > 0 && !run.ran.has(member.id) && !isActive;
      const cx = x(member), cy = y(member);
      return <g key={member.id} opacity={dimmed ? 0.35 : 1}>
        {isActive && <circle cx={cx} cy={cy} r="15" fill="none" stroke="var(--accent)" strokeWidth="2" className="active-member" />}
        <circle cx={cx} cy={cy} r="11" fill={`var(--${member.vendor})`} />
        <text x={cx} y={cy + 4} textAnchor="middle" fontSize="10" fontWeight="600" fill="#fff">{member.name[0]}</text>
        <text x={cx} y={cy + 24} textAnchor="middle" fontSize="10" fill="var(--fg2)">{member.name}</text>
      </g>;
    })}
  </svg>;
}

export function RunPanel({ team, task, run, estimated = true, sample = true }: {
  team: Team; task: DemoTask; run: RunSummary; estimated?: boolean; sample?: boolean;
}) {
  const tokenBudget = task.ev.reduce((total, event) => total + (event.t === 'msg' ? event.tok : 0), 0);
  const tokenValues = Object.values(run.tokens);
  const max = Math.max(1, ...tokenValues);
  const subtasks = [...run.subtasks.values()];
  const percent = task.status === 'run'
    ? Math.round(subtasks.filter((subtask) => subtask.done).length / Math.max(3, subtasks.length) * 100)
    : tokenBudget ? Math.round(tokenValues.reduce((sum, value) => sum + value, 0) / tokenBudget * 100) : 100;

  return <>
    <div className="card"><p className="ct"><Icon name="team" size={12} />团队关系</p><MiniGraph team={team} run={run} /></div>
    <div className="kv">
      <div><b>{run.handoffs}</b><span>交接次数</span></div>
      <div><b>{run.autonomous}</b><span>自主交接</span></div>
      <div><b>{formatDuration(run.seconds)}</b><span>用时</span></div>
      <div><b style={{ color: run.violations ? 'var(--warn)' : undefined }}>{run.violations}</b><span>越界拦截</span></div>
    </div>
    <div className="card">
      <p className="ct">进度<span style={{ flex: 1 }} /><Badge>{percent}%</Badge></p>
      <Progress value={percent} />
      <p className="hint" style={{ marginTop: 6 }}>护栏：最多交接 {team.guard.maxHandoffs} 次 · 最长 {team.guard.maxMinutes} 分钟</p>
    </div>
    <div className="card">
      <p className="ct">额度消耗（{estimated ? '含估算 ' : ''}tokens）</p>
      {(Object.keys(run.tokens) as Vendor[]).map((vendor) => <div className="bar" key={vendor}>
        <span>{vendorNames[vendor]}</span>
        <Progress value={run.tokens[vendor] / max * 100} color={`var(--${vendor})`} />
        <em>{run.tokens[vendor] ? `${Number(run.tokens[vendor].toFixed(2))}k` : '—'}</em>
      </div>)}
      {sample && <p className="hint">入口成员只读摘要和文件路径，所以 Leader 用量最低。</p>}
    </div>
    <div className="card">
      <p className="ct">子任务</p>
      {subtasks.length ? subtasks.map(({ title, memberId, done }) => <div className="st" key={title}>
        <Avatar member={memberById(team, memberId)} /><span>{title}</span>
        {done ? <Icon name="check" /> : <span className="ring" aria-label="未完成" />}
      </div>) : <p className="hint">尚未分派</p>}
    </div>
  </>;
}
