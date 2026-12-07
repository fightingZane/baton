import { Fragment } from 'react';
import { Icon } from '../components/fluent';
import { useNavigation } from '../store/navigation';
import { sampleProjects, sampleVersions } from '../store/samples';
import { vendorNames, type Vendor } from '../store/team';
import type { ProjectRecord } from '../ipc/projects';
import type { Detection, TaskRecord } from '../ipc/tasks';
import { isRunning } from '../views/chat/TaskConversation';

export const vendors = Object.keys(vendorNames) as Vendor[];

export function Navigation({ projects, chooseProject, createProject, openProject, showSettings, busy, tasks, detections }: {
  projects: ProjectRecord[]; chooseProject: (projectId: string) => void; createProject: () => void;
  openProject: () => void; showSettings: () => void; busy: boolean; tasks: TaskRecord[]; detections: Detection[];
}) {
  const { projectId, taskId, chooseTask } = useNavigation();
  const demo = sampleProjects.some(({ id }) => id === projectId);

  return <nav aria-label="项目导航">
    <button className="ni" type="button" disabled={busy} onClick={createProject}><Icon name="add" /><span>新建项目</span></button>
    <button className="ni" type="button" disabled={busy} onClick={openProject}><Icon name="browse" /><span>打开已有目录</span></button>
    <div className="navs">
      {projects.map((project) => <Fragment key={project.id}>
        <button className={`ni${project.id === projectId ? ' on' : ''}`}
          type="button" title={project.path} disabled={busy} aria-current={project.id === projectId ? 'true' : undefined}
          onClick={() => { if (project.id !== projectId) chooseProject(project.id); }}>
          <Icon name="folder" /><span>{project.name}</span>
        </button>
        {project.id === projectId && tasks.map((task) => <button type="button" key={task.id}
          aria-current={task.id === taskId ? 'true' : undefined} className={`ni sub${task.id === taskId ? ' on' : ''}`}
          onClick={() => { chooseTask(task.id); useNavigation.getState().chooseView('chat'); }}>
          <Icon name={isRunning(task) ? 'clock' : task.status === 'done' ? 'check' : 'warning'} /><span>{task.title}</span>
        </button>)}
      </Fragment>)}
      {projects.length > 0 && <div className="nh">示例项目</div>}
      {sampleProjects.map((project) => {
        const selected = project.id === projectId;
        const running = project.tasks.filter((task) => task.status === 'run').length;
        return <Fragment key={project.id}>
          <button className={`ni${selected ? ' on' : ''}`} type="button" disabled={busy}
            aria-expanded={selected} onClick={() => { if (!selected) chooseProject(project.id); }}>
            <Icon name="folder" /><span>{project.name}</span>{running > 0 && <i className="cnt">{running}</i>}
          </button>
          {selected && project.tasks.map((task) => <button type="button" key={task.id}
            aria-current={task.id === taskId ? 'true' : undefined}
            className={`ni sub${task.id === taskId ? ' on' : ''}`} onClick={() => chooseTask(task.id)}>
            <Icon name={task.status === 'run' ? 'clock' : 'check'} /><span>{task.name}</span>
          </button>)}
        </Fragment>;
      })}
    </div>
    <div className="nh">CLI 连接</div>
    <div aria-label={demo ? 'CLI 连接示例状态' : 'CLI 连接状态'}>
      {vendors.map((vendor) => {
        const result = detections.find((entry) => entry.vendor === vendor);
        const status = result ? !result.installed ? '未安装' : result.logged_in ? result.version ?? '已登录'
          : result.logged_in === false ? '未登录' : '待验证' : demo && sampleVersions[vendor] ? `v${sampleVersions[vendor]}` : '待检测';
        return <div className="cli" key={vendor}><span className={`dot${result?.logged_in ? '' : ' off'}`} />
          {vendorNames[vendor]}<span style={{ flex: 1 }} />{status}</div>;
      })}
    </div>
    <button className="ni" type="button" onClick={showSettings}><Icon name="settings" /><span>设置</span></button>
  </nav>;
}
