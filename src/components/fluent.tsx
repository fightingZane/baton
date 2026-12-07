import { useEffect, useRef, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { vendorNames, type Member, type Vendor } from '../store/team';

const glyph = {
  minimize: 0xe921, maximize: 0xe922, close: 0xe8bb, add: 0xe710, folder: 0xe8b7,
  settings: 0xe713, chat: 0xe8bd, team: 0xe716, timeline: 0xe823, clock: 0xe916,
  check: 0xe73e, thought: 0xe76c, warning: 0xe7ba, handoff: 0xe8ab, reply: 0xe72a,
  done: 0xe930, merge: 0xe8fb, diff: 0xe8a5, attach: 0xe723, send: 0xe724,
  speed: 0xec4a, stop: 0xe71a, play: 0xe768, save: 0xe74e, newMember: 0xe8fa,
  connect: 0xe71b, template: 0xe8a1, undo: 0xe7a7, remove: 0xe74d, browse: 0xe838,
  shield: 0xea18, info: 0xe946, entry: 0xe734,
} as const;

export type IconName = keyof typeof glyph;

export function Icon({ name, size, style }: { name: IconName; size?: number; style?: CSSProperties }) {
  return <i className="i" aria-hidden="true" style={{ fontSize: size, ...style }}>{String.fromCodePoint(glyph[name])}</i>;
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: IconName;
}

export function Button({ icon, className = '', children, ...props }: ButtonProps) {
  return <button type="button" className={`b ${className}`} {...props}>
    {icon && <Icon name={icon} />}
    {children}
  </button>;
}

export function Badge({ children, kind = '' }: { children: ReactNode; kind?: 'ok' | 'wa' | 'ac' | '' }) {
  return <span className={`badge ${kind}`}>{children}</span>;
}

export function Avatar({ member, vendor, large }: { member?: Member; vendor?: Vendor; large?: boolean }) {
  const provider = member?.vendor ?? vendor ?? 'claude';
  return <span className={`av${large ? ' lg' : ''}`} aria-hidden="true" style={{ background: `var(--${provider})` }}>
    {(member?.name || vendorNames[provider]).charAt(0)}
  </span>;
}

export function Progress({ value, color = 'var(--accent)' }: { value: number; color?: string }) {
  return <span className="pb" aria-hidden="true"><i style={{ width: `${value}%`, background: color }} /></span>;
}

export function Modal({ title, children, onClose, action }: {
  title: string; children: ReactNode; onClose: () => void; action?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return <dialog ref={dialog} className="dlg" aria-label={title}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="db"><h2>{title}</h2>{children}</div>
    <div className="df">{action}<Button onClick={onClose}>{action ? '取消' : '关闭'}</Button></div>
  </dialog>;
}
