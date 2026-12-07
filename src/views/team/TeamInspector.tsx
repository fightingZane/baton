import { useEffect, useId, useRef, useState } from 'react';
import { Avatar, Button, Icon, Modal, Progress } from '../../components/fluent';
import type { ProjectRecord } from '../../ipc/projects';
import { sampleVersions } from '../../store/samples';
import {
  edgeId, edgeStyles, effortNames, memberById, newRelation, vendorNames,
  type Edge, type EdgeKind, type Member, type Permission, type Team, type Vendor,
} from '../../store/team';
import type { TeamDocument } from '../../store/teamDocument';
import { toolNames } from '../../store/teamValidation';
import { modelOptions, rolePresets } from '../../store/templates';
import type { Selection } from './TeamCanvas';

const permissions = {
  ro: ['只读', '能看项目文件，不能修改'],
  ws: ['可写指定目录', '越界改动会被回滚'],
  full: ['完全访问', '仅建议在隔离环境使用'],
} as const;
const passes = { sum: '摘要', diff: '摘要 + diff', full: '完整记录' };
const onLimit = { back: '停止并交回上级', ask: '暂停，等我确认', cheap: '换更便宜的模型继续' };
const edgeDescription = {
  delegate: '上级把子任务分给下级，完成后结果交回上级。',
  handoff: '做完直接交给下一位，节省入口成员的额度。',
  review: '把改动交给对方只读审查。',
  rework: '审查不通过时打回给对方修改。',
};
const toolLabels = {
  Read: '读文件', Grep: '搜索', Glob: '找文件', Edit: '改文件', Write: '新建文件', Bash: '执行命令',
  WebSearch: '联网搜索', WebFetch: '抓取网页', MCP: 'MCP 工具',
};

function TextEdit({ value, label, commit, multiline, className = 'in', required, list, numeric, live }: {
  value: string; label: string; commit?: (value: string, group?: symbol) => void; multiline?: number;
  className?: string; required?: boolean; list?: string; numeric?: boolean; live?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const group = useRef<symbol>();
  const composing = useRef(false);
  useEffect(() => { if (!group.current) setDraft(value); }, [value]);
  function update(next: string) {
    const number = Number(next);
    const validNumber = !numeric || Number.isInteger(number) && number >= 1 && number <= 4294967295;
    if (!commit || required && !next.trim() || !validNumber) return false;
    if (next !== value) commit(next, live ? group.current : undefined);
    return true;
  }
  const props = {
    className, value: draft, 'aria-label': label, readOnly: !commit,
    onFocus: () => { group.current = Symbol(); },
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: (event: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      composing.current = false;
      if (live) update(event.currentTarget.value);
    },
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const next = event.target.value;
      setDraft(next);
      if (live && !composing.current) update(next);
    },
    onBlur: () => {
      const next = required ? draft.trim() : draft;
      setDraft(update(next) ? (numeric ? String(Number(next)) : next) : value);
      group.current = undefined;
    },
  };
  return multiline ? <textarea {...props} rows={multiline} /> : <input {...props}
    type={numeric ? 'number' : 'text'} min={numeric ? 1 : undefined} list={list}
    onKeyDown={(event) => {
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur();
      if (event.key === 'Escape') setDraft(value);
    }} />;
}

function PositiveNumber({ label, value, change }: { label: string; value: number; change?: (value: number, group?: symbol) => void }) {
  return <TextEdit className="in team-limit-number" value={String(value)} label={label} numeric required live
    commit={change && ((source, group) => change(Number(source), group))} />;
}

function Switch({ on, label, change }: { on: boolean; label: string; change?: (value: boolean) => void }) {
  return <button type="button" className={`tg${on ? ' on' : ''}`} role="switch" aria-checked={on}
    aria-label={label} onClick={() => change?.(!on)} disabled={!change} />;
}

function Chips({ values, label, change }: { values: string[]; label: string; change?: (values: string[]) => void }) {
  const [entry, setEntry] = useState('');
  return <div className="globs">
    {values.map((value) => <span className="chip" key={value}>{value}{change && <button
      type="button" aria-label={`移除 ${value}`} onClick={() => change(values.filter((item) => item !== value))}><Icon name="close" /></button>}</span>)}
    {change && <input value={entry} aria-label={label} placeholder="回车确认"
      onChange={(event) => setEntry(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        const value = entry.trim();
        if (value && !values.includes(value)) change([...values, value]);
        setEntry('');
      }} />}
  </div>;
}

function ProjectSettings({ project, team, editor, onRename, openDirectory }: {
  project: ProjectRecord; team: Team; editor?: TeamDocument;
  onRename?: (name: string) => void; openDirectory: () => void;
}) {
  const { members, guard } = team;
  const numbers = [
    ['maxHandoffs', '最多交接', '次'], ['maxMinutes', '最长运行', '分钟'], ['pingPong', '两人来回上限', '次'],
  ] as const;

  return <>
    <section className="card" style={{ display: 'grid', gap: 10 }}>
      <p className="ct" style={{ margin: 0 }}><Icon name="folder" size={12} />项目</p>
      <div className="f"><label>名称</label><TextEdit label="项目名称" value={project.name} commit={onRename} required /></div>
      <div className="f"><label htmlFor="project-path">目录</label>
        <div className="row"><input id="project-path" className="in" value={project.path} readOnly
          style={{ fontFamily: 'var(--fm)', fontSize: 12.5 }} />
          <Button className="ic" icon="browse" aria-label="打开项目目录" onClick={openDirectory} /></div>
      </div>
    </section>
    <section className="card" style={{ display: 'grid', gap: 12 }}>
      <p className="ct" style={{ margin: 0 }}><Icon name="shield" size={12} />护栏</p>
      {numbers.map(([key, label, unit]) => <div className="row" style={{ justifyContent: 'space-between' }} key={key}>
        <span>{label}</span><span className="row" style={{ width: 120 }}>
          <PositiveNumber label={label} value={guard[key]} change={editor && ((value, group) => editor.edit((draft) => { draft.guard[key] = value; }, group))} />
          <span className="hint" style={{ flexShrink: 0 }}>{unit}</span>
        </span>
      </div>)}
      {([
        ['confirmMerge', '合并前确认', '改动留在分支，你确认后才合并'],
        ['worktree', '并行写入用 worktree', '多人同时写代码时互不干扰'],
      ] as const).map(([key, label, detail]) => <div className="row" style={{ justifyContent: 'space-between' }} key={key}>
        <div><div>{label}</div><p className="hint">{detail}</p></div>
        <Switch on={guard[key]} label={label} change={editor && ((value) => editor.edit((draft) => { draft.guard[key] = value; }))} />
      </div>)}
    </section>
    <section className="card">
      <p className="ct">团队概况</p>
      {(Object.keys(vendorNames) as Vendor[]).map((vendor) => {
        const total = members.filter((member) => member.vendor === vendor).length;
        return <div className="bar" key={vendor}><span>{vendorNames[vendor]}</span>
          <Progress value={total / members.length * 100} color={`var(--${vendor})`} /><em>{total} 人</em></div>;
      })}
      <p className="hint">点击画布空白处返回项目设置。</p>
    </section>
  </>;
}

function Relationship({ team, edge, editor, select, notify }: {
  team: Team; edge: Edge; editor?: TeamDocument; select: (selection: Selection) => void; notify: (message: string) => void;
}) {
  const from = memberById(team, edge.from), to = memberById(team, edge.to);
  function replace(next: Edge) {
    editor?.edit((draft) => { draft.edges = draft.edges.map((current) => edgeId(current) === edgeId(edge) ? next : current); });
    select({ type: 'edge', id: edgeId(next) });
  }
  return <>
    <div className="card">
      <p className="ct"><Icon name="connect" size={12} />关系</p>
      <div className="hr" style={{ marginBottom: 12 }}><Avatar member={from} /><b>{from.name}</b>→<Avatar member={to} /><b>{to.name}</b></div>
      <div className="f"><label>类型</label><div className="seg">
        {(Object.keys(edgeStyles) as EdgeKind[]).map((kind) => <button className={kind === edge.kind ? 'on' : ''} type="button" key={kind}
          aria-pressed={kind === edge.kind} disabled={!editor} onClick={() => replace({ ...edge, kind })}>{edgeStyles[kind].label}</button>)}
      </div></div>
      <p className="hint" style={{ marginTop: 10 }}>{edgeDescription[edge.kind]}</p>
    </div>
    <div className="row">
      <Button className="s" icon="handoff" disabled={!editor} onClick={() => {
        if (!newRelation(team, edge.to, edge.from)) notify('反方向已存在关系');
        else replace({ ...edge, from: edge.to, to: edge.from });
      }}>反转方向</Button>
      <Button className="s" icon="remove" disabled={!editor} onClick={() => {
        editor?.edit((draft) => { draft.edges = draft.edges.filter((current) => edgeId(current) !== edgeId(edge)); });
        select(null);
      }}>删除关系</Button>
    </div>
  </>;
}

let confirmedFullAccess = false;

function MemberSettings({ team, member, editor, select }: {
  team: Team; member: Member; editor?: TeamDocument; select: (selection: Selection) => void;
}) {
  const modelList = useId();
  const [confirmAccess, requestAccess] = useState(false);
  const isEntry = member.id === team.entry;
  const outgoing = team.edges.filter((edge) => edge.from === member.id);
  const candidates = team.members.filter(({ id }) => id !== member.id && !outgoing.some(({ to }) => to === id));
  const editable = Boolean(editor);
  const set = (change: (draft: Member) => void, group?: symbol) => editor?.edit((draft) => change(memberById(draft, member.id)), group);
  const textField = (key: 'name' | 'model' | 'role' | 'prompt') =>
    editor && ((value: string, group?: symbol) => set((draft) => { draft[key] = value; }, group));
  function permission(perm: Permission) {
    set((draft) => {
      draft.perm = perm;
      if (perm === 'ro') draft.tools = draft.tools.filter((tool) => tool !== 'Edit' && tool !== 'Write');
    });
  }

  return <>
    <div className="ih"><Avatar member={member} large /><div className="ihn">
      <TextEdit className="nm-in" value={member.name} label="成员名称" required live commit={textField('name')} />
      <small>{isEntry ? '入口成员 · 任务结果交回这里' : `${vendorNames[member.vendor]} · ${member.model}`}</small>
    </div></div>
    <div className="sec"><p className="lbl">职责</p><div className="pre-c">
      {rolePresets.map(({ label, role, perm, effort, tools }) => <button
        className={`pill sm${role === member.role ? ' on' : ''}`} type="button" key={label}
        aria-pressed={role === member.role} disabled={!editable} onClick={() => set((draft) => {
          Object.assign(draft, { role, perm, effort, tools: [...tools] });
        })}>{label}</button>)}</div>
      <TextEdit value={member.role} label="职责描述" multiline={2} live commit={textField('role')} />
    </div>
    <div className="sec">
      <p className="lbl">AI</p>
      <div className="vc">{(Object.keys(vendorNames) as Vendor[]).map((vendor) => <button className={vendor === member.vendor ? 'on' : ''}
        type="button" aria-pressed={vendor === member.vendor} disabled={!editable} key={vendor}
        onClick={() => set((draft) => {
          if (draft.vendor !== vendor) Object.assign(draft, { vendor, model: modelOptions[vendor][0] });
        })}>
        <Avatar vendor={vendor} />{vendorNames[vendor]}
        {!editable && <small>{sampleVersions[vendor] ? '已连接' : '未安装'}</small>}
      </button>)}</div>
      <div className="row">
        <TextEdit value={member.model} label="模型" required list={modelList} live commit={textField('model')} />
        <datalist id={modelList}>{modelOptions[member.vendor].map((model) => <option value={model} key={model} />)}</datalist>
      </div>
      <p className="lbl">思考强度<span className="hint">{member.vendor === 'gemini' ? 'Gemini CLI 无此参数' : '越高越准，也越费额度'}</span></p>
      <div className="seg">{Object.entries(effortNames).map(([effort, label]) => <button className={effort === member.effort ? 'on' : ''}
        type="button" aria-pressed={effort === member.effort} disabled={!editable || member.vendor === 'gemini'} key={effort}
        onClick={() => set((draft) => { draft.effort = effort as Member['effort']; })}>{label}</button>)}</div>
    </div>
    <div className="sec">
      <p className="lbl">工作范围</p>
      <div className="pc">{(Object.keys(permissions) as Permission[]).map((perm) => <button
        type="button" className={member.perm === perm ? 'on' : ''} aria-pressed={member.perm === perm}
        disabled={!editable} key={perm} onClick={() => {
          if (perm === 'full' && member.perm !== 'full' && !confirmedFullAccess) requestAccess(true);
          else permission(perm);
        }}>
        <span className="radio" /><span>{permissions[perm][0]}<small>{permissions[perm][1]}</small></span>
        {perm === 'full' && <Icon name="warning" style={{ color: 'var(--warn)' }} />}
      </button>)}</div>
      {member.perm === 'ws' && <Chips values={member.scope} label="添加可写路径"
        change={editor && ((scope) => set((draft) => { draft.scope = scope; }))} />}
    </div>
    <div className="sec">
      <p className="lbl">可以交给</p>
      <div className="pre-c">{outgoing.map((edge) => {
        const to = memberById(team, edge.to);
        return <button type="button" className="pill sm" key={edgeId(edge)} onClick={() => select({ type: 'edge', id: edgeId(edge) })}>
          <Avatar member={to} />{to.name} · {edgeStyles[edge.kind].label}
        </button>;
      })}</div>
      {editable && candidates.length > 0 && <select className="sel" aria-label="添加交接对象" value=""
        onChange={(event) => {
          const next = newRelation(team, member.id, event.target.value);
          if (next) editor?.edit((draft) => { draft.edges.push(next); });
        }}>
        <option value="" disabled>+ 添加交接对象</option>
        {candidates.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
      </select>}
      {!outgoing.length && <p className="hint">{isEntry ? '还没有分派对象' : '没有下游，完成后把结果交回上级'}</p>}
    </div>
    <details className="more sec">
      <summary><Icon name="thought" /><span>更多设置</span><span className="hint" style={{ flex: 'none' }}>{member.tools.length} 个工具 · {member.limits.budgetK}k 预算</span></summary>
      <div className="more-b">
        <div className="f"><p className="lbl">补充提示词</p><TextEdit label="补充提示词" value={member.prompt} multiline={3}
          live commit={textField('prompt')} /></div>
        <div className="f"><p className="lbl">可用工具</p><div className="pre-c">
          {toolNames.filter((tool) => member.perm !== 'ro' || tool !== 'Edit' && tool !== 'Write' || member.tools.includes(tool)).map((tool) =>
            <button type="button" className={`pill sm${member.tools.includes(tool) ? ' on' : ''}`} aria-pressed={member.tools.includes(tool)}
              key={tool} title={tool} disabled={!editable} onClick={() => set((draft) => {
                draft.tools = draft.tools.includes(tool) ? draft.tools.filter((item) => item !== tool) : [...draft.tools, tool];
              })}>{toolLabels[tool]}</button>)}
        </div></div>
        <div className="f"><p className="lbl">允许的命令<span className="hint">留空不限</span></p>
          <Chips values={member.cmds} label="添加允许的命令" change={editor && ((cmds) => set((draft) => { draft.cmds = cmds; }))} /></div>
        <div className="f"><p className="lbl">禁止访问</p><Chips values={member.deny} label="添加禁止访问路径"
          change={editor && ((deny) => set((draft) => { draft.deny = deny; }))} /></div>
        <div className="f"><p className="lbl">交接时传递</p><div className="seg">{Object.entries(passes).map(([pass, label]) =>
          <button key={pass} type="button" className={pass === member.pass ? 'on' : ''} aria-pressed={pass === member.pass} disabled={!editable}
            onClick={() => set((draft) => { draft.pass = pass as Member['pass']; })}>{label}</button>)}</div></div>
        <div className="trow">返工时复用会话<Switch on={member.resume} label="返工时复用会话"
          change={editor && ((resume) => set((draft) => { draft.resume = resume; }))} /></div>
        <div className="trow">交出前先审查<Switch on={member.reviewFirst} label="交出前先审查"
          change={editor && ((reviewFirst) => set((draft) => { draft.reviewFirst = reviewFirst; }))} /></div>
        <div className="f"><p className="lbl">单次上限</p><div className="row">
          <PositiveNumber label="分钟" value={member.limits.minutes} change={editor && ((minutes, group) => set((draft) => { draft.limits.minutes = minutes; }, group))} />
          <span className="hint" style={{ whiteSpace: 'nowrap' }}>分钟</span>
          <PositiveNumber label="token 预算" value={member.limits.budgetK} change={editor && ((budgetK, group) => set((draft) => { draft.limits.budgetK = budgetK; }, group))} />
          <span className="hint" style={{ whiteSpace: 'nowrap' }}>k tokens</span>
        </div></div>
        <div className="f"><p className="lbl">超出上限时</p>
          <select className="sel" aria-label="超出上限时" value={member.limits.onLimit} disabled={!editable}
            onChange={(event) => set((draft) => { draft.limits.onLimit = event.target.value as Member['limits']['onLimit']; })}>
            {Object.entries(onLimit).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select></div>
      </div>
    </details>
    <div className="ifoot">
      {!isEntry && <Button className="s" icon="entry" disabled={!editable} onClick={() => editor?.edit((draft) => { draft.entry = member.id; })}>设为入口</Button>}
      <Button className="s sub" icon="remove" disabled={!editable || isEntry} onClick={() => {
        editor?.edit((draft) => {
          draft.members = draft.members.filter(({ id }) => id !== member.id);
          draft.edges = draft.edges.filter(({ from, to }) => from !== member.id && to !== member.id);
        });
        select(null);
      }}>删除成员</Button>
    </div>
    {confirmAccess && <Modal title="启用完全访问" onClose={() => requestAccess(false)}
      action={<Button className="p" onClick={() => {
        confirmedFullAccess = true;
        permission('full');
        requestAccess(false);
      }}>启用</Button>}>
      <p>允许「{member.name}」使用本机帐号权限。请先核对该成员的用途和禁止访问范围。</p>
    </Modal>}
  </>;
}

export function TeamInspector({ project, team, selection, select, editor, notify, onRename, openDirectory }: {
  project: ProjectRecord; team: Team; selection: Selection; select: (selection: Selection) => void;
  editor?: TeamDocument; notify: (message: string) => void; onRename?: (name: string) => void; openDirectory: () => void;
}) {
  if (selection?.type === 'member') {
    const member = team.members.find(({ id }) => id === selection.id);
    if (member) return <MemberSettings key={member.id} team={team} member={member} editor={editor} select={select} />;
  }
  const edge = selection?.type === 'edge' && team.edges.find((relation) => edgeId(relation) === selection.id);
  if (edge) return <Relationship team={team} edge={edge} editor={editor} select={select} notify={notify} />;
  return <ProjectSettings project={project} team={team} editor={editor} onRename={onRename} openDirectory={openDirectory} />;
}
