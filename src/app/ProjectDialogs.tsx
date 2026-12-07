import { useId, useState } from 'react';
import { Button, Icon, Modal } from '../components/fluent';
import { chooseDirectory } from '../ipc/projects';
import { projectFailure, type ProjectFailure } from '../store/teamValidation';
import { makeTeam, templates, type Template } from '../store/templates';
import type { Team } from '../store/team';

export function ProjectErrorPanel({ error }: { error: ProjectFailure }) {
  return <div className="ib wa" role="alert">
    <Icon name="warning" />
    <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      <b>{error.message}</b>
      {!!error.issues.length && <ul>{error.issues.map(({ path, message }, index) =>
        <li key={index}><code>{path}</code> {message}</li>,
      )}</ul>}
    </div>
  </div>;
}

function TemplateCards({ value, change }: { value: Template; change: (value: Template) => void }) {
  return <div className="tmp">
    {(Object.keys(templates) as Template[]).map((key) =>
      <button key={key} type="button" className={key === value ? 'on' : ''}
        aria-pressed={key === value} onClick={() => change(key)}>
        <b>{templates[key][0]}</b><small>{templates[key][1]}</small>
      </button>,
    )}
  </div>;
}

export function ProjectDialog({ create, close, open }: {
  create: boolean; close: () => void; open: (path: string, name?: string, team?: Team) => Promise<void>;
}) {
  const formId = useId();
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [template, setTemplate] = useState<Template>('lead');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ProjectFailure | null>(null);

  async function browse() {
    try {
      const picked = await chooseDirectory('选择项目目录');
      if (picked) setPath(picked);
    } catch (error) {
      setError(projectFailure(error));
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !path.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await open(path.trim(), create ? name.trim() : undefined, create ? makeTeam(template) : undefined);
      close();
    } catch (error) {
      setError(projectFailure(error));
    } finally {
      setBusy(false);
    }
  }

  const label = create ? '新建项目' : '打开已有目录';
  return <Modal title={label} onClose={() => { if (!busy) close(); }}
    action={<Button className="p" type="submit" form={formId} disabled={busy}>{create ? '创建' : '打开'}</Button>}>
    <form id={formId} onSubmit={(event) => void submit(event)} style={{ display: 'grid', gap: 14 }}>
      {create && <label className="f">项目名称<input className="in" required value={name} maxLength={80}
        placeholder="例如 my-app" onChange={(event) => setName(event.target.value)} /></label>}
      <div className="f"><label htmlFor="directory">项目目录</label>
        <div className="row">
          <input id="directory" className="in" value={path} required style={{ fontFamily: 'var(--fm)' }}
            onChange={(event) => setPath(event.target.value)} />
          <Button className="ic" icon="browse" aria-label="浏览目录" onClick={() => void browse()} />
        </div>
      </div>
      {create && <div className="f"><label>团队模板</label><TemplateCards value={template} change={setTemplate} /></div>}
      {error && <ProjectErrorPanel error={error} />}
    </form>
  </Modal>;
}

export function TemplateDialog({ close, apply }: { close: () => void; apply: (team: Team) => void }) {
  const [template, choose] = useState<Template>('pipe');
  return <Modal title="套用团队模板" onClose={close}
    action={<Button className="p" onClick={() => { apply(makeTeam(template)); close(); }}>套用</Button>}>
    <p className="hint">会替换当前项目的成员和关系，可撤销。</p>
    <TemplateCards value={template} change={choose} />
  </Modal>;
}
