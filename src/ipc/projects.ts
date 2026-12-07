import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type { Team } from '../store/team';
import { projectFailure, teamFromJson, teamToJson } from '../store/teamValidation';

export interface ProjectRecord { id: string; name: string; path: string }
export interface LoadedProject { project: ProjectRecord; team: Team; revision: string }

async function request<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw projectFailure(error);
  }
}

function readLoaded(response: LoadedProject): LoadedProject {
  return { ...response, team: teamFromJson(JSON.stringify(response.team)) };
}

function writeTeam(team: Team): unknown {
  return JSON.parse(teamToJson(team));
}

export const listProjects = () => request<ProjectRecord[]>('list_projects');
export const getProject = async (id: string) => readLoaded(await request<LoadedProject>('get_project', { id }));
export const openProject = async (path: string, name?: string, initialTeam?: Team) =>
  readLoaded(await request<LoadedProject>('open_project', { path, name, initialTeam: initialTeam && writeTeam(initialTeam) }));
export const renameProject = (id: string, name: string) => request<ProjectRecord>('rename_project', { id, name });
export const saveTeam = (id: string, team: Team, revision: string) =>
  request<string>('save_team', { id, team: writeTeam(team), revision });
export const chooseDirectory = (title: string) => open({ title, directory: true, multiple: false });
