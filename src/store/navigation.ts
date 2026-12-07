import { create } from 'zustand';
import { sampleProjects } from './samples';

export type View = 'chat' | 'team' | 'time';

interface Navigation {
  projectId: string;
  taskId: string;
  view: View;
  chooseProject: (projectId: string, taskId: string) => void;
  chooseTask: (taskId: string) => void;
  chooseView: (view: View) => void;
}

export const useNavigation = create<Navigation>((set) => ({
  projectId: sampleProjects[0].id,
  taskId: sampleProjects[0].tasks[0].id,
  view: 'chat',
  chooseProject: (projectId, taskId) => set({ projectId, taskId }),
  chooseTask: (taskId) => set({ taskId }),
  chooseView: (view) => set({ view }),
}));
