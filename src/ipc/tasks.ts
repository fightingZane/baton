import { invoke } from '@tauri-apps/api/core';
import type { Vendor } from '../store/team';

export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped';
export interface TaskRecord {
  id: string;
  projectId: string;
  title: string;
  brief: string;
  status: TaskStatus;
  branch: string | null;
  startedAt: number;
  endedAt: number | null;
}

export interface TaskEvent {
  id: number;
  taskId: string;
  runId: string | null;
  at: number;
  kind: string;
  payload: {
    text?: string; name?: string; member?: string; vendor?: Vendor; model?: string; started?: boolean;
    input?: number; output?: number; status?: TaskStatus; branch?: string; files?: { path: string; diff: string }[];
    from?: string; to?: string; relation?: string; title?: string; estimate?: boolean;
    requestId?: string; runStatus?: string;
  };
}

export interface Detection {
  vendor: Vendor;
  installed: boolean;
  version: string | null;
  logged_in: boolean | null;
  detail: string | null;
}

export const listTasks = (projectId: string) => invoke<TaskRecord[]>('list_tasks', { projectId });
export const getEvents = (taskId: string) => invoke<TaskEvent[]>('get_events', { taskId });
export const startTask = (projectId: string, brief: string) => invoke<TaskRecord>('start_task', { projectId, brief });
export const stopTask = (taskId: string) => invoke<void>('stop_task', { taskId });
export const getDiff = (taskId: string) => invoke<string>('get_diff', { taskId });
export const detectClis = () => invoke<Detection[]>('detect_clis');
export const mergeTask = (taskId: string, confirmed: boolean) => invoke<string>('merge_task', { taskId, confirmed });
export const answerLimit = (taskId: string, requestId: string, proceed: boolean) =>
  invoke<void>('answer_limit', { taskId, requestId, proceed });
export const getConcurrency = () => invoke<number>('get_concurrency');
export const setConcurrency = (value: number) => invoke<void>('set_concurrency', { value });
