import { useEffect, useRef } from 'react';
import { Avatar, Badge, Button, Icon } from '../../components/fluent';
import { formatDuration, type RunSummary, type TaskEvent } from '../../store/activity';
import { edgeStyles, effortNames, memberById, vendorNames, type Team } from '../../store/team';

type Action = 'attach' | 'send' | 'merge' | 'diff';

function Message({ event, team, run, thinking, onAction }: {
  event: TaskEvent; team: Team; run: RunSummary; thinking: boolean; onAction: (action: Action) => void;
}) {
  switch (event.t) {
    case 'user':
      return <div className="ev user">{event.text}</div>;
    case 'msg': {
      const member = memberById(team, event.a);
      return <div className={`ev msg${member.id === team.entry ? '' : ' sm'}`}>
        <Avatar member={member} />
        <div className="mh"><b>{member.name}</b><span className="m">{vendorNames[member.vendor]} · {member.model} · {effortNames[member.effort]}</span></div>
        <div className="mb">
          <div className="think">{thinking || event.running
            ? <><span className="ring" /><span>{event.running ? '正在处理…' : '思考中…'}</span></>
            : <><Icon name="thought" size={12} />思考了 {event.think} 秒</>}</div>
          {!thinking && <>
            {event.tools.map(([tool, detail, outcome], index) => <div key={index} className={`tool${outcome ? ' wa' : ''}`}>
              <Icon name={outcome ? 'warning' : 'check'} /><b>{tool}</b><span title={detail}>{detail}</span>
            </div>)}
            <div className="txt">{event.text}</div>
          </>}
        </div>
      </div>;
    }
    case 'hand': {
      const from = memberById(team, event.f), to = memberById(team, event.to);
      const style = edgeStyles[event.k];
      return <div className="ev hand" style={{ borderLeftColor: style.color }}>
        <Icon name="handoff" style={{ color: style.color, marginTop: 2 }} />
        <div className="hb">
          <div className="hr"><Avatar member={from} /><b>{from.name}</b><span style={{ color: 'var(--fg2)' }}>{style.label} →</span>
            <Avatar member={to} /><b>{to.name}</b>{from.id !== team.entry && to.id !== team.entry && <Badge kind="ac">成员间自主交接</Badge>}</div>
          <div><b>{event.sub}</b></div>
          <div className="hr">{event.scope.map((scope) => <span key={scope} className="chip">{scope}</span>)}</div>
        </div>
      </div>;
    }
    case 'rep': {
      const from = memberById(team, event.f), to = memberById(team, event.to);
      return <div className="ev rep"><Icon name="reply" size={12} /><Avatar member={from} />
        <b>{from.name}</b>交回结果给 <Avatar member={to} /><b>{to.name}</b><span>· {event.text}</span></div>;
    }
    case 'guard':
      return <div className="ev ib wa"><Icon name="warning" /><div><b>范围护栏已拦截</b><br />{event.text}</div></div>;
    case 'done':
      return <div className="ev ib ok"><Icon name="done" /><div style={{ flex: 1 }}>
        <b>任务完成，已交回给你</b> · 用时 {formatDuration(event.at)} · 交接 {run.handoffs} 次（自主 {run.autonomous} 次）
        <ul>{event.items.map((item) => <li key={item}>{item}</li>)}</ul>
        <div className="row" style={{ marginTop: 8 }}>
          <Button className="s p" icon="merge" onClick={() => onAction('merge')}>确认合并</Button>
          <Button className="s" icon="diff" onClick={() => onAction('diff')}>查看改动</Button>
        </div>
      </div></div>;
  }
}

export function Conversation({ team, events, run, thinking, replaying, onAction }: {
  team: Team; events: TaskEvent[]; run: RunSummary; thinking: boolean; replaying: boolean;
  onAction: (action: Action) => void;
}) {
  const latest = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (replaying) latest.current?.scrollIntoView({ block: 'nearest' }); }, [events.length, thinking, replaying]);
  const entry = memberById(team, team.entry);

  function send() {
    if (input.current?.value.trim()) onAction('send');
    else input.current?.focus();
  }

  return <>
    <div className="tx">
      {events.map((event, index) => <Message key={index} event={event} team={team} run={run}
        thinking={thinking && index === events.length - 1} onAction={onAction} />)}
      {replaying && <div ref={latest} />}
    </div>
    <div className="compose"><div className="cbox">
      <textarea ref={input} aria-label="描述任务" placeholder={`描述任务，交给 ${entry.name}（${vendorNames[entry.vendor]}）分派…  Enter 发送，Shift+Enter 换行`}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            send();
          }
        }} />
      <div className="cbar">
        <Badge><Avatar member={entry} /> 入口：{entry.name}</Badge>
        <Badge>{entry.model} · {effortNames[entry.effort]}</Badge>
        <Badge>{team.members.length} 名成员</Badge>
        <span className="sp" />
        <Button className="s sub" icon="attach" aria-label="附加文件" title="附加文件" onClick={() => onAction('attach')} />
        <Button className="s p" icon="send" onClick={send}>发送</Button>
      </div>
    </div></div>
  </>;
}
