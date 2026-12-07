import { Fragment, useId } from 'react';
import { formatDuration, type DemoTask, type RunSummary } from '../../store/activity';
import { edgeStyles, memberById, type Team } from '../../store/team';

export function Timeline({ team, task, run }: { team: Team; task: DemoTask; run: RunSummary }) {
  const marker = useId();
  const end = Math.max(60, run.seconds + (task.status === 'run' ? 60 : 0));
  const left = 110, width = 900, rowHeight = 44, height = team.members.length * rowHeight + 50;
  const x = (seconds: number) => left + seconds / end * (width - left - 10);
  const row = (id: string) => team.members.findIndex((member) => member.id === id);
  const center = (id: string) => 30 + row(id) * rowHeight + rowHeight / 2;
  const step = end > 300 ? 60 : 30;
  const ticks = Array.from({ length: Math.floor(end / step) + 1 }, (_, index) => index * step);

  return <div className="tl">
    <div className="card">
      <p className="ct">{task.name} · 每行一名成员，色块是在干活，箭头是交接（虚线为交回结果）</p>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="时间线">
        <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,0L10,5L0,10z" fill="var(--fg2)" />
        </marker></defs>
        {ticks.map((seconds) => <Fragment key={seconds}>
          <line className="tick" x1={x(seconds)} x2={x(seconds)} y1="22" y2={height - 20} />
          <text x={x(seconds)} y="16" textAnchor="middle">{formatDuration(seconds)}</text>
        </Fragment>)}
        {team.members.map((member, index) => <Fragment key={member.id}>
          <rect className="lane" x={left} y={36 + index * rowHeight} width={width - left - 10} height={rowHeight - 12} rx="4" />
          <circle cx="14" cy={center(member.id)} r="9" fill={`var(--${member.vendor})`} />
          <text x="30" y={center(member.id) + 4} style={{ fill: 'var(--fg)' }}>{member.name}</text>
        </Fragment>)}
        {task.ev.map((event, index) => {
          switch (event.t) {
            case 'msg': {
              const duration = event.running ? end - event.at : Math.max(event.dur, 2);
              const member = memberById(team, event.a);
              return <rect key={index} x={x(event.at)} y={40 + row(event.a) * rowHeight}
                width={Math.max(3, x(event.at + duration) - x(event.at))} height={rowHeight - 20} rx="3"
                fill={`var(--${member.vendor})`} opacity={event.running ? 0.5 : 0.9}>
                <title>{member.name}：{event.text || '进行中'}（{event.tok}k tokens）</title>
              </rect>;
            }
            case 'hand':
            case 'rep': {
              const from = center(event.f), to = center(event.to);
              const start = x(event.at);
              return <path key={index} d={`M${start},${from} L${start + 4},${to + (to > from ? -10 : 10)}`}
                stroke={event.t === 'hand' ? edgeStyles[event.k].color : 'var(--fg3)'} strokeWidth="1.6" fill="none"
                markerEnd={`url(#${marker})`} strokeDasharray={event.t === 'rep' ? '3 3' : undefined} />;
            }
            case 'guard':
              return <text key={index} x={x(event.at)} y={height - 6} textAnchor="middle" style={{ fill: 'var(--warn)' }}>⚠ 越界</text>;
            default:
              return null;
          }
        })}
      </svg>
    </div>
    <div className="card" style={{ marginTop: 12 }}>
      <p className="ct">事件</p>
      {task.ev.map((event, index) => {
        let content: string;
        switch (event.t) {
          case 'hand':
            content = `${memberById(team, event.f).name} ${edgeStyles[event.k].label} → ${memberById(team, event.to).name}：${event.sub}`;
            break;
          case 'rep':
            content = `${memberById(team, event.f).name} 交回 ${memberById(team, event.to).name}：${event.text}`;
            break;
          case 'guard': content = '范围护栏拦截一次越界改动'; break;
          case 'done': content = '任务完成，结果交回给你'; break;
          default: return null;
        }
        return <div className="st" key={index}><span className="badge" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {formatDuration(event.at)}</span><span>{content}</span></div>;
      })}
    </div>
  </div>;
}
