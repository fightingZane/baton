import type { Team } from './team';
import { projectFailure, type ProjectFailure } from './teamValidation';

export interface TeamSnapshot {
  team: Team;
  canUndo: boolean;
  status: 'saved' | 'pending' | 'error';
  error: ProjectFailure | null;
}

type SaveTeam = (team: Team, revision: string) => Promise<string>;

export class TeamDocument {
  private snapshot: TeamSnapshot;
  private history: Team[] = [];
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<boolean> | undefined;
  private editGroup: symbol | undefined;
  private generation = 0;
  private saved = 0;

  constructor(team: Team, private revision: string, private save: SaveTeam) {
    this.snapshot = { team, canUndo: false, status: 'saved', error: null };
  }

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  edit = (change: (team: Team) => void, group?: symbol) => {
    const next = structuredClone(this.snapshot.team);
    change(next);
    this.replace(next, group);
  };

  replace = (next: Team, group?: symbol) => {
    if (JSON.stringify(this.snapshot.team) === JSON.stringify(next)) return;
    if (!group || this.editGroup !== group) {
      this.history.push(this.snapshot.team);
      if (this.history.length > 40) this.history.shift();
    }
    this.editGroup = group;
    this.queue(next);
  };

  undo = () => {
    this.editGroup = undefined;
    const previous = this.history.pop();
    if (previous) this.queue(previous);
  };

  cancelScheduled() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  flush = (force = false) => {
    this.cancelScheduled();
    if (this.inFlight) return this.inFlight;
    if (force && this.saved === this.generation) {
      this.generation++;
      this.publish({ ...this.snapshot, status: 'pending', error: null });
    }
    if (this.saved === this.generation) return Promise.resolve(true);
    const operation = this.savePending().finally(() => { this.inFlight = undefined; });
    this.inFlight = operation;
    return operation;
  };

  private queue(team: Team) {
    this.generation++;
    this.publish({ team, canUndo: this.history.length > 0, status: 'pending', error: null });
    this.cancelScheduled();
    this.timer = setTimeout(() => { void this.flush(); }, 300);
  }

  private async savePending(): Promise<boolean> {
    while (this.saved !== this.generation) {
      const generation = this.generation;
      try {
        this.revision = await this.save(this.snapshot.team, this.revision);
        this.saved = generation;
      } catch (error) {
        this.cancelScheduled();
        this.publish({ ...this.snapshot, status: 'error', error: projectFailure(error) });
        return false;
      }
    }
    this.publish({ ...this.snapshot, status: 'saved', error: null });
    return true;
  }

  private publish(snapshot: TeamSnapshot) {
    this.snapshot = snapshot;
    this.listeners.forEach((listener) => listener());
  }
}
