import { useId, useMemo, useState } from 'react';
import '@xyflow/react/dist/style.css';
import {
  Handle, Position, ReactFlow, useInternalNode, type Edge as FlowEdge,
  type EdgeProps, type Node, type NodeProps,
} from '@xyflow/react';
import { Avatar, Badge, Button } from '../../components/fluent';
import { edgeId, edgeStyles, effortNames, memberById, newRelation, permissionNames, vendorNames, type Edge, type Member, type Team } from '../../store/team';
import type { TeamDocument } from '../../store/teamDocument';
import { makeMember } from '../../store/templates';
import styles from './canvas.module.css';

const nodeWidth = 184, nodeHeight = 96;

export type Selection = { type: 'member'; id: string } | { type: 'edge'; id: string } | null;
type MemberNode = Node<{ member: Member; entry: boolean; editable: boolean; source: boolean }, 'member'>;
type RelationEdge = FlowEdge<{ relation: Edge; paired: boolean }, 'relation'>;

function MemberCard({ data: { member, entry, editable, source }, selected, dragging }: NodeProps<MemberNode>) {
  return <div className={`node ${styles.node}${editable ? ` ${styles.editable}` : ''}${selected ? ' on' : ''}${source ? ' pend' : ''}${dragging ? ' drag' : ''}`}>
    <Handle position={Position.Top} type="target" className={editable ? styles.connectable : styles.handle} />
    <Handle position={Position.Bottom} type="source" className={editable ? styles.connectable : styles.handle} />
    {entry && <span className="badge ac entry">入口 · 结果交回这里</span>}
    <div className="nh2"><Avatar member={member} /><b>{member.name}</b><Badge>{vendorNames[member.vendor]}</Badge></div>
    <div className="nm">{member.model} · 思考 {effortNames[member.effort]}</div>
    <div className="nf">
      <span className="chip">{permissionNames[member.perm]}</span>
      {member.scope.slice(0, 2).map((scope) => <span className="chip" key={scope}>{scope}</span>)}
    </div>
  </div>;
}

function anchor(from: Member['pos'], to: Member['pos']): [number, number] {
  const dx = to.x - from.x, dy = to.y - from.y;
  const factor = 1 / (Math.max(Math.abs(dx) / (nodeWidth / 2), Math.abs(dy) / (nodeHeight / 2)) || 1);
  return [from.x + nodeWidth / 2 + dx * factor, from.y + nodeHeight / 2 + dy * factor];
}

function RelationLine({ source, target, data, selected }: EdgeProps<RelationEdge>) {
  const marker = useId();
  const from = useInternalNode<MemberNode>(source)?.internals.positionAbsolute;
  const to = useInternalNode<MemberNode>(target)?.internals.positionAbsolute;
  if (!data || !from || !to) return null;

  const [x1, y1] = anchor(from, to), [x2, y2] = anchor(to, from);
  const offset = (data.paired ? 18 : 0) / (Math.hypot(x2 - x1, y2 - y1) || 1);
  const nx = -(y2 - y1) * offset, ny = (x2 - x1) * offset;
  const sx = x1 + nx * 0.6, sy = y1 + ny * 0.6, ex = x2 + nx * 0.6, ey = y2 + ny * 0.6;
  const mx = (sx + ex) / 2, my = (sy + ey) / 2;
  const path = `M${sx},${sy} Q${mx + nx},${my + ny} ${ex},${ey}`;
  const style = edgeStyles[data.relation.kind];
  return <>
    <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M0,0L10,5L0,10z" fill={style.color} />
    </marker></defs>
    <path className={`ed${selected ? ' on' : ''}`} d={path} stroke={style.color}
      strokeDasharray={style.dash} markerEnd={`url(#${marker})`} />
    <path className="ed hit" d={path} />
    <text className="elab" x={mx + nx * 0.9} y={my + ny * 0.9 - 4} textAnchor="middle">{style.label}</text>
  </>;
}

const nodeTypes = { member: MemberCard };
const edgeTypes = { relation: RelationLine };

export function TeamCanvas({ team, selection, select, openTemplates, notify, editor, canUndo = false }: {
  team: Team; selection: Selection; select: (selection: Selection) => void;
  openTemplates: () => void; notify: (message: string) => void; editor?: TeamDocument; canUndo?: boolean;
}) {
  const [link, setLink] = useState<string | null>(null);
  const [positions, setPositions] = useState<Record<string, Member['pos']>>({});
  const editable = Boolean(editor);
  const nodes = useMemo<MemberNode[]>(() => team.members.map((member) => ({
    id: member.id,
    type: 'member',
    position: Object.hasOwn(positions, member.id) ? positions[member.id] : member.pos,
    width: nodeWidth,
    data: { member, entry: member.id === team.entry, editable, source: link === member.id },
    ariaLabel: member.name,
    ariaRole: 'button',
    selected: selection?.type === 'member' && selection.id === member.id,
  })), [team, selection, positions, editable, link]);
  const edges = useMemo<RelationEdge[]>(() => team.edges.map((edge) => ({
    id: edgeId(edge),
    source: edge.from,
    target: edge.to,
    type: 'relation',
    data: { relation: edge, paired: team.edges.some(({ from, to }) => from === edge.to && to === edge.from) },
    ariaLabel: `${memberById(team, edge.from).name} ${edgeStyles[edge.kind].label}给 ${memberById(team, edge.to).name}`,
    ariaRole: 'button',
    selected: selection?.type === 'edge' && selection.id === edgeId(edge),
  })), [team, selection]);

  function connect(from: string, to: string) {
    const edge = newRelation(team, from, to);
    if (!edge) {
      notify(from === to ? '请选择不同的成员' : '这条关系已经存在');
      return;
    }
    editor?.edit((draft) => { draft.edges.push(edge); });
    select({ type: 'edge', id: edgeId(edge) });
    setLink(null);
  }

  function pickMember(id: string) {
    if (link === '') setLink(id);
    else if (link) connect(link, id);
    else select({ type: 'member', id });
  }

  function addMember() {
    if (!editor) return;
    let index = 1;
    while (team.members.some((member) => member.id.toLowerCase() === `m${index}`)) index++;
    const id = `m${index}`;
    editor.edit((draft) => {
      draft.members.push(makeMember(id, `成员 ${index}`, { x: 60 + draft.members.length * 40 % 400, y: 500 }, { role: '描述这名成员负责什么' }));
    });
    select({ type: 'member', id });
  }

  function deleteSelection() {
    if (!editor || !selection) return;
    if (selection.type === 'member' && team.entry === selection.id) {
      notify('请先把另一位成员设为入口');
      return;
    }
    editor.edit((draft) => {
      if (selection.type === 'edge') draft.edges = draft.edges.filter((edge) => edgeId(edge) !== selection.id);
      else {
        draft.members = draft.members.filter(({ id }) => id !== selection.id);
        draft.edges = draft.edges.filter(({ from, to }) => from !== selection.id && to !== selection.id);
      }
    });
    select(null);
    setLink(null);
  }

  function undo() {
    editor?.undo();
    select(null);
    setLink(null);
  }

  return <div className={`cv${link !== null ? ' link' : ''}`} onKeyDownCapture={(event) => {
    if (event.key === 'Escape') setLink(null);
    if (event.key === 'Delete' && editor && selection) {
      event.preventDefault();
      deleteSelection();
    }
    if (link !== null && (event.key === 'Enter' || event.key === ' ')) {
      const id = (event.target as HTMLElement).closest<HTMLElement>('.react-flow__node')?.dataset.id;
      if (id) {
        event.preventDefault();
        event.stopPropagation();
        pickMember(id);
      }
    }
  }}>
    <div className="cmd">
      <Button className="s" icon="newMember" onClick={addMember} disabled={!editable}>添加成员</Button>
      <Button className={`s${link !== null ? ' on' : ''}`} icon="connect" aria-pressed={link !== null}
        onClick={() => setLink(link === null ? '' : null)} disabled={!editable}>
        {link === null ? '连线' : link === '' ? '选择来源成员…' : '选择目标成员…'}
      </Button>
      <span className="sep" />
      <Button className="s sub" icon="template" onClick={openTemplates}>套用模板</Button>
      <Button className="s sub" icon="undo" disabled={!canUndo} onClick={undo}>撤销</Button>
      <Button className="s sub" icon="remove" disabled={!selection || !editable} onClick={deleteSelection}>删除</Button>
      <span className="sp" /><span className="hint">{editable ? '点选成员配置 · 拖动调整位置 · Esc 取消' : '点选成员查看配置 · Esc 取消'}</span>
    </div>
    <div className={`stage ${styles.stage}`}>
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        nodesDraggable={editable && link === null} nodesConnectable={editable && link === null} autoPanOnNodeFocus={editable}
        panOnDrag={editable} zoomOnScroll={false} zoomOnPinch={editable} zoomOnDoubleClick={false}
        snapToGrid={editable} snapGrid={[10, 10]} multiSelectionKeyCode={null}
        preventScrolling={false} deleteKeyCode={null} proOptions={{ hideAttribution: true }}
        onPaneClick={() => { select(null); if (link !== null) setLink(''); }}
        onNodeClick={(_, node) => pickMember(node.id)}
        onEdgeClick={(_, edge) => select({ type: 'edge', id: edge.id })}
        onConnect={({ source, target }) => connect(source, target)}
        isValidConnection={({ source, target }) => Boolean(newRelation(team, source, target))}
        onNodesChange={(changes) => {
          const change = changes.find((item) => item.type === 'select' && item.selected);
          if (change?.type === 'select' && link === null) select({ type: 'member', id: change.id });
          const moved = changes.filter((item) => item.type === 'position' && item.position);
          if (!editor || !moved.length) return;
          const completed: Record<string, Member['pos']> = {};
          const preview = { ...positions };
          for (const item of moved) {
            if (item.type !== 'position' || !item.position) continue;
            if (item.dragging) preview[item.id] = item.position;
            else {
              completed[item.id] = item.position;
              delete preview[item.id];
            }
          }
          setPositions(preview);
          if (Object.keys(completed).length) editor.edit((draft) => {
            for (const member of draft.members) {
              if (Object.hasOwn(completed, member.id)) member.pos = completed[member.id];
            }
          });
        }}
        onEdgesChange={(changes) => {
          const change = changes.find((item) => item.type === 'select' && item.selected);
          if (change?.type === 'select') select({ type: 'edge', id: change.id });
        }} />
    </div>
    <div className="legend">{Object.entries(edgeStyles).map(([kind, style]) => <span key={kind}>
      <i style={{ background: style.color }} />{style.label}
    </span>)}</div>
  </div>;
}
