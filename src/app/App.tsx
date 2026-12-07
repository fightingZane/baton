import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Badge, Button, Icon, Modal, type IconName } from '../components/fluent';
import { getProject, listProjects, openProject, renameProject, saveTeam, type LoadedProject, type ProjectRecord } from '../ipc/projects';
import { isDesktop } from '../ipc/window';
import { detectClis, startTask, stopTask, type Detection, type TaskEvent, type TaskRecord } from '../ipc/tasks';
import { summarize, type DemoProject, type DemoTask } from '../store/activity';
import { useNavigation, type View } from '../store/navigation';
import { liveProjection } from '../store/liveProjection';
import { useTaskHistory } from '../store/useTaskHistory';
import { sampleProjects } from '../store/samples';
import type { Team } from '../store/team';
import { TeamDocument } from '../store/teamDocument';
import { ProjectFailure, projectFailure } from '../store/teamValidation';
import { Conversation } from '../views/chat/Conversation';
import { RunPanel } from '../views/chat/RunPanel';
import { useReplay } from '../views/chat/useReplay';
import { isRunning, statuses, TaskConversation, TaskRunPanel } from '../views/chat/TaskConversation';
import type { Selection } from '../views/team/TeamCanvas';
import { Timeline } from '../views/timeline/Timeline';
import { Navigation } from './Navigation';
import { PreviewDialog, Toast, type Preview } from './PreviewDialogs';
import { ProjectDialog, ProjectErrorPanel, TemplateDialog } from './ProjectDialogs';
import { TitleBar } from './TitleBar';

type Dialog = Preview | 'new' | 'open' | 'templates' | 'reload';
const TeamCanvas = lazy(() => import('../views/team/TeamCanvas').then((module) => ({ default: module.TeamCanvas })));
const TeamInspector = lazy(() => import('../views/team/TeamInspector').then((module) => ({ default: module.TeamInspector })));
type ActiveProject =
  | { project: ProjectRecord; editor: TeamDocument; error?: never }
  | { project: ProjectRecord; error: ProjectFailure; editor?: never };

const tabs: { id: View; icon: IconName; label: string }[] = [
  { id: 'chat', icon: 'chat', label: '会话' },
  { id: 'team', icon: 'team', label: '团队编排' },
  { id: 'time', icon: 'timeline', label: '时间线' },
];
const noSnapshot = () => null;
const noSubscribe = () => () => {};
const noEvents: DemoTask['ev'] = [];

function Workspace({ project, task, editor, open, notify, onRename, reload, liveTask, liveEvents, onSend }: {
  project: ProjectRecord & { team: Team }; task?: DemoTask; editor?: TeamDocument; open: (kind: Dialog) => void;
  notify: (message: string) => void; onRename?: (name: string) => void; reload: () => void;
  liveTask?: TaskRecord; liveEvents: TaskEvent[]; onSend: (brief: string) => Promise<boolean>;
}) {
  const { view, chooseView } = useNavigation();
  const [selection, select] = useState<Selection>(null);
  const main = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLElement>(null);
  const document = useSyncExternalStore(editor?.subscribe ?? noSubscribe, editor?.getSnapshot ?? noSnapshot);
  const replay = useReplay(task?.ev ?? noEvents);
  const team = document?.team ?? project.team;
  const events = view === 'chat' ? replay.events : task?.ev ?? noEvents;
  const run = summarize(team, events);
  const teamView = view === 'team';
  const activeTab = tabs.findIndex((tab) => tab.id === view);
  const timelineTask = liveTask && view === 'time' ? liveProjection(team, liveTask, liveEvents) : task;

  useEffect(() => {
    main.current?.scrollTo(0, 0);
    side.current?.scrollTo(0, 0);
  }, [view]);

  function switchView(next: View) {
    if (next !== view) {
      replay.stop();
      chooseView(next);
    }
  }

  async function saveNow() {
    if (await editor?.flush(true)) notify('已保存团队配置');
  }

  return <section className="content">
    <div>
      <div className="ph">
        <h1>{teamView ? `${project.name} · 团队` : task?.name ?? liveTask?.title ?? project.name}</h1>
        {!teamView && task && <Badge kind={task.status === 'run' ? 'wa' : 'ok'}>{task.status === 'run' ? '运行中' : '已完成'}</Badge>}
        {!teamView && liveTask && <Badge kind={liveTask.status === 'done' ? 'ok' : 'wa'}>{statuses[liveTask.status]}</Badge>}
        <span className="sp" />
        <div className="row">
          {view === 'chat' && task && <>
            <Button className="s sub" icon="speed" title="切换回放速度" onClick={replay.cycleSpeed}>{replay.speed}×</Button>
            <Button className={`s${replay.replaying ? '' : ' p'}`} icon={replay.replaying ? 'stop' : 'play'}
              onClick={replay.toggle}>{replay.replaying ? '停止' : '回放交接过程'}</Button>
          </>}
          {view === 'chat' && liveTask && isRunning(liveTask) &&
            <Button icon="stop" className="s" onClick={() => {
              void stopTask(liveTask.id).catch((error) => notify(projectFailure(error).message));
            }}>停止</Button>}
          {teamView && editor && document && <>
            <span role="status" className="hint">{document.status === 'saved' ? '已保存' : document.status === 'pending' ? '保存中…' : '保存失败'}</span>
            <Button icon="save" className="s" onClick={() => void saveNow()}>保存到 .baton/team.json</Button>
          </>}
        </div>
      </div>
      <div role="tablist" aria-label="项目视图" className="pv" onKeyDown={(event) => {
        const offsets = { ArrowLeft: -1, ArrowRight: 1, Home: -activeTab, End: tabs.length - 1 - activeTab };
        if (!Object.hasOwn(offsets, event.key)) return;
        const offset = offsets[event.key as keyof typeof offsets];
        const next = tabs[(activeTab + offset + tabs.length) % tabs.length].id;
        event.preventDefault();
        switchView(next);
        event.currentTarget.querySelector<HTMLButtonElement>(`#tab-${next}`)?.focus();
      }}>
        {tabs.map(({ id, icon, label }) => <button type="button" key={id} id={`tab-${id}`}
          className={`tab${id === view ? ' on' : ''}`} role="tab" aria-selected={id === view}
          aria-controls="workspace-panel" tabIndex={id === view ? 0 : -1} onClick={() => switchView(id)}>
          <Icon name={icon} />{label}
        </button>)}
      </div>
      {document?.error && <div style={{ padding: '10px 24px' }}>
        <ProjectErrorPanel error={document.error} />
        <Button className="s" style={{ marginTop: 8 }} onClick={reload}>重新加载项目</Button>
      </div>}
    </div>
    <div id="workspace-panel" className="body" role="tabpanel" aria-labelledby={`tab-${view}`}
      onKeyDown={(event) => { if (teamView && event.key === 'Escape') select(null); }}>
      <div className="main" ref={main}>
        {view === 'chat' && task && <Conversation team={team} events={events} run={run} replaying={replay.replaying}
          thinking={replay.thinking} onAction={(action) => {
            switch (action) {
              case 'attach': notify('任务附件将在真实任务运行时开放'); break;
              case 'send': notify('真实任务运行将在 M3 开放'); break;
              case 'merge': open('merge'); break;
              case 'diff': notify('真实改动将在任务分支接入后显示'); break;
            }
          }} />}
        {view === 'chat' && editor && <TaskConversation task={liveTask} team={team} events={liveEvents} send={onSend} notify={notify} />}
        {teamView && <Suspense fallback={<div className="empty">正在打开团队画布…</div>}>
          <TeamCanvas team={team} selection={selection} select={select} editor={editor} canUndo={document?.canUndo}
            openTemplates={() => editor ? open('templates') : notify('请打开本地项目后套用模板')} notify={notify} />
        </Suspense>}
        {view === 'time' && timelineTask && <Timeline team={team} task={timelineTask} run={summarize(team, timelineTask.ev)} />}
        {view === 'time' && !timelineTask && <div className="empty">
          <Icon name="timeline" /><b>任务时间线</b>
          <p className="hint">当前任务过程可在会话查看。</p>
        </div>}
      </div>
      {(teamView || task || liveTask) && <aside className="side" ref={side} aria-label={teamView ? '团队配置' : '任务运行详情'}>
        {teamView ? <Suspense fallback={null}><TeamInspector project={project} team={team} selection={selection} select={select} editor={editor}
          notify={notify} onRename={onRename} openDirectory={() => open('open')} /></Suspense> : task
          ? <RunPanel team={team} task={task} run={run} /> : <TaskRunPanel task={liveTask} events={liveEvents} team={team} />}
      </aside>}
    </div>
  </section>;
}

export function App() {
  const { projectId, taskId } = useNavigation();
  const [dialog, open] = useState<Dialog | null>(null);
  const [toast, setToast] = useState('');
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [detections, setDetections] = useState<Detection[]>([]);
  const [active, setActive] = useState<ActiveProject | null>(null);
  const [busy, setBusy] = useState(false);
  const activeRef = useRef<ActiveProject | null>(null);
  const busyRef = useRef(false);
  const toastTimer = useRef<number>();
  const [workspaceKey, resetWorkspace] = useState(0);

  const notify = useCallback((message: string) => {
    window.clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = window.setTimeout(() => setToast(''), 3200);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  const history = useTaskHistory(active?.editor ? active.project.id : undefined, taskId, notify);
  const liveTask = history.tasks.find(({ id }) => id === taskId);

  const refreshClis = useCallback(() => {
    if (isDesktop) void detectClis().then(setDetections).catch((error) => notify(projectFailure(error).message));
  }, [notify]);
  useEffect(refreshClis, [refreshClis]);
  useEffect(() => {
    if (active?.editor && !taskId && history.tasks[0]) useNavigation.getState().chooseTask(history.tasks[0].id);
  }, [active?.editor, history.tasks, taskId]);

  async function sendTask(brief: string) {
    const current = activeRef.current;
    if (!current?.editor) return false;
    try {
      if (!await flushCurrent()) throw new ProjectFailure('请先处理团队配置保存错误');
      const task = await startTask(current.project.id, brief);
      history.add(task);
      useNavigation.getState().chooseTask(task.id);
      useNavigation.getState().chooseView('chat');
      return true;
    } catch (error) {
      notify(projectFailure(error).message);
      return false;
    }
  }

  const flushCurrent = useCallback(async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    return (await activeRef.current?.editor?.flush()) ?? true;
  }, []);

  const activate = useCallback((next: ActiveProject | null) => {
    activeRef.current = next;
    setActive(next);
    if (next) {
      useNavigation.getState().chooseProject(next.project.id, '');
      useNavigation.getState().chooseView('team');
      resetWorkspace((value) => value + 1);
    }
  }, []);

  const acceptLoaded = useCallback(({ project, team, revision }: LoadedProject) => {
    setProjects((current) => current.some(({ id }) => id === project.id)
      ? current.map((item) => item.id === project.id ? project : item)
      : [project, ...current]);
    activate({ project, editor: new TeamDocument(team, revision, (draft, expected) => saveTeam(project.id, draft, expected)) });
  }, [activate]);

  const loadRegistered = useCallback(async (project: ProjectRecord, cancelled: () => boolean = () => false) => {
    try {
      const result = await getProject(project.id);
      if (!cancelled()) acceptLoaded(result);
    } catch (error) {
      if (!cancelled()) activate({ project, error: projectFailure(error) });
    }
  }, [acceptLoaded, activate]);

  useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;
    void listProjects().then(async (registered) => {
      if (cancelled) return;
      setProjects(registered);
      if (registered[0] && !busyRef.current && useNavigation.getState().projectId === sampleProjects[0].id) {
        busyRef.current = true;
        setBusy(true);
        await loadRegistered(registered[0], () => cancelled);
        busyRef.current = false;
        if (!cancelled) setBusy(false);
      }
    }).catch((error) => { if (!cancelled) notify(projectFailure(error).message); });
    return () => { cancelled = true; };
  }, [loadRegistered, notify]);

  useEffect(() => {
    if (!isDesktop) return;
    const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
      if (!await flushCurrent()) {
        event.preventDefault();
        notify('当前团队配置尚未保存');
      }
    });
    void unlisten.catch(() => notify('无法注册窗口关闭时的保存操作'));
    return () => { void unlisten.then((dispose) => dispose()).catch(() => {}); };
  }, [flushCurrent, notify]);

  async function changeProject(id: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      if (!await flushCurrent()) {
        notify('请先处理当前项目的保存错误');
        return;
      }
      const stored = projects.find((project) => project.id === id);
      if (stored) await loadRegistered(stored);
      else {
        const sample = sampleProjects.find((project) => project.id === id);
        if (sample) {
          activate(null);
          useNavigation.getState().chooseProject(sample.id, sample.tasks[0].id);
        }
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function openDirectory(path: string, name?: string, team?: Team) {
    if (!isDesktop) throw new ProjectFailure('请在 Windows 桌面版打开项目目录');
    if (busyRef.current) throw new ProjectFailure('正在打开项目，请稍候');
    busyRef.current = true;
    setBusy(true);
    try {
      if (!await flushCurrent()) throw new ProjectFailure('请先处理当前项目的保存错误');
      acceptLoaded(await openProject(path, name, team));
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }

  async function rename(name: string) {
    const current = activeRef.current;
    if (!current?.editor) return;
    try {
      const project = await renameProject(current.project.id, name);
      setProjects((list) => list.map((item) => item.id === project.id ? project : item));
      if (activeRef.current?.editor === current.editor) {
        const updated = { project, editor: current.editor };
        activeRef.current = updated;
        setActive(updated);
      }
    } catch (error) {
      notify(projectFailure(error).message);
    }
  }

  async function reload(discard = false) {
    const current = activeRef.current;
    if (!current || busyRef.current) return;
    if (current.editor && current.editor.getSnapshot().status !== 'saved' && !discard) {
      open('reload');
      return;
    }
    current.editor?.cancelScheduled();
    busyRef.current = true;
    setBusy(true);
    try {
      await loadRegistered(current.project);
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }

  const sample: DemoProject = sampleProjects.find(({ id }) => id === projectId) ?? sampleProjects[0];
  const project = active?.project ?? sample;
  const task = active ? undefined : sample.tasks.find(({ id }) => id === taskId) ?? sample.tasks[0];
  const breadcrumb = task || liveTask ? `${project.name} › ${task?.name ?? liveTask?.title}` : project.name;

  return <>
    <TitleBar breadcrumb={breadcrumb} demo={!active} notify={notify} />
    <div className="shell">
      <Navigation projects={projects} chooseProject={(id) => void changeProject(id)} createProject={() => open('new')}
        openProject={() => open('open')} showSettings={() => { open('settings'); refreshClis(); }}
        busy={busy} tasks={history.tasks} detections={detections} />
      {active?.error ? <section className="content">
        <div className="ph"><h1>{active.project.name}</h1></div>
        <div className="main" style={{ padding: 24 }}>
          <p className="hint" style={{ marginBottom: 10 }}>{active.project.path} / .baton/team.json</p>
          <ProjectErrorPanel error={active.error} />
          <Button style={{ marginTop: 12 }} onClick={() => void reload()} disabled={busy}>重新加载项目</Button>
        </div>
      </section> : <Workspace key={`${project.id}:${task?.id ?? workspaceKey}`}
        project={{ ...project, team: active?.editor?.getSnapshot().team ?? sample.team }} task={task}
        open={open} notify={notify} editor={active?.editor} onRename={active?.editor ? (name) => void rename(name) : undefined}
        reload={() => void reload()} liveTask={liveTask} liveEvents={history.events} onSend={sendTask} />}
    </div>
    {(dialog === 'new' || dialog === 'open') && <ProjectDialog create={dialog === 'new'} close={() => open(null)} open={openDirectory} />}
    {dialog === 'reload' && <Modal title="重新加载项目" onClose={() => open(null)}
      action={<Button className="p" onClick={() => { open(null); void reload(true); }}>丢弃编辑并重新加载</Button>}>
      <p>将从磁盘读取团队配置，尚未保存的编辑会被丢弃。</p>
    </Modal>}
    {dialog === 'templates' && active?.editor && <TemplateDialog close={() => open(null)} apply={(template) => {
      const editor = active.editor;
      if (!editor) return;
      editor.replace({ ...template, guard: editor.getSnapshot().team.guard });
      resetWorkspace((value) => value + 1);
    }} />}
    {(dialog === 'settings' || dialog === 'merge') && <PreviewDialog kind={dialog} close={() => open(null)} notify={notify} demo={!active} detections={detections} />}
    {toast && <Toast message={toast} />}
  </>;
}
