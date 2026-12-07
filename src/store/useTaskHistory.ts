import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getEvents, listTasks, type TaskEvent, type TaskRecord } from '../ipc/tasks';
import { projectFailure } from './teamValidation';

function ordered(current: TaskEvent[], extra: TaskEvent[]) {
  const byId = new Map(current.map((event) => [event.id, event]));
  extra.forEach((event) => byId.set(event.id, event));
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export function useTaskHistory(projectId: string | undefined, taskId: string, notify: (message: string) => void) {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [stream, setStream] = useState<{ id: string; items: TaskEvent[] }>({ id: '', items: [] });

  useEffect(() => {
    if (!projectId) return;
    let live = true;
    function readTasks() {
      void listTasks(projectId!).then((rows) => { if (live) setTasks(rows); })
        .catch((error) => { if (live) notify(projectFailure(error).message); });
    }
    const subscribed = listen<{ taskId: string; event: TaskEvent }>('task:event', ({ payload }) => {
      if (!live) return;
      const event = payload.event;
      if (event.taskId === taskId) {
        setStream((stream) => ({ id: taskId, items: ordered(stream.id === taskId ? stream.items : [], [event]) }));
      }
      if (event.kind === 'user' || event.payload.status) readTasks();
    });
    void subscribed.then(() => {
      if (!live) return;
      readTasks();
      if (taskId) void getEvents(taskId).then((rows) => {
        if (live) setStream((stream) => ({ id: taskId, items: ordered(stream.id === taskId ? stream.items : [], rows) }));
      }).catch((error) => { if (live) notify(projectFailure(error).message); });
    }).catch((error) => { if (live) notify(projectFailure(error).message); });
    return () => {
      live = false;
      void subscribed.then((remove) => remove()).catch(() => {});
    };
  }, [projectId, taskId, notify]);

  return {
    tasks: tasks.filter((task) => task.projectId === projectId),
    events: stream.id === taskId ? stream.items : [],
    add: (task: TaskRecord) => setTasks((current) => [task, ...current.filter(({ id }) => id !== task.id)]),
  };
}
