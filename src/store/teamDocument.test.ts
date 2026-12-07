import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamDocument } from './teamDocument';
import { teamFromJson, teamToJson } from './teamValidation';
import { makeTeam } from './templates';
import type { Team } from './team';

afterEach(() => vi.useRealTimers());

describe('team auto-save', () => {
  it('coalesces changes for 300 ms and writes the latest snapshot', async () => {
    vi.useFakeTimers();
    let file = '';
    const save = vi.fn(async (team: Team) => {
      file = teamToJson(team);
      return 'file-v2';
    });
    const editor = new TeamDocument(makeTeam('lead'), 'file-v1', save);
    editor.edit((draft) => { draft.members[0].name = '命名'; });
    await vi.advanceTimersByTimeAsync(200);
    editor.edit((draft) => { draft.guard.maxMinutes = 14; });
    await vi.advanceTimersByTimeAsync(299);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].guard.maxMinutes).toBe(14);
    expect(teamFromJson(file)).toEqual(editor.getSnapshot().team);
    expect(editor.getSnapshot().status).toBe('saved');
  });

  it('orders edits and undo behind an in-flight save with the new revision', async () => {
    let finish!: (value: string) => void;
    const saving = new Promise<string>((resolve) => { finish = resolve; });
    const save = vi.fn<(team: Team, version: string) => Promise<string>>()
      .mockReturnValueOnce(saving).mockResolvedValueOnce('r3');
    const editor = new TeamDocument(makeTeam('lead'), 'r1', save);
    editor.edit((draft) => { draft.entry = 'm1'; });
    const first = editor.flush();
    editor.replace(makeTeam('solo'));
    editor.undo();
    expect(editor.flush()).toBe(first);
    finish('r2');
    expect(await first).toBe(true);
    expect(save.mock.calls.map(([team, revision]) => [team.entry, revision])).toEqual([['m1', 'r1'], ['m1', 'r2']]);
    expect(editor.getSnapshot().team.members).toHaveLength(3);
  });

  it('retains an unsaved draft and reports the save error', async () => {
    const editor = new TeamDocument(makeTeam('solo'), 'r1', async () => { throw new Error('外部修改'); });
    editor.edit((draft) => { draft.members[0].name = '未保存'; });
    expect(await editor.flush()).toBe(false);
    expect(editor.getSnapshot().error?.message).toBe('外部修改');
    expect(editor.getSnapshot().team.members[0].name).toBe('未保存');
  });

  it('uses one undo step for typing into the same focused field', async () => {
    const editor = new TeamDocument(makeTeam('solo'), 'r1', async () => 'r2');
    const field = Symbol();
    editor.edit((draft) => { draft.members[0].name = '实'; }, field);
    editor.edit((draft) => { draft.members[0].name = '实现员'; }, field);
    editor.undo();
    expect(editor.getSnapshot().team.members[0].name).toBe('Leader');
    expect(editor.getSnapshot().canUndo).toBe(false);
    await editor.flush();
  });

  it('can refresh role files when manually saving an unchanged team', async () => {
    const team = makeTeam('solo');
    const save = vi.fn(async () => 'r2');
    const editor = new TeamDocument(team, 'r1', save);
    expect(await editor.flush()).toBe(true);
    expect(save).not.toHaveBeenCalled();
    expect(await editor.flush(true)).toBe(true);
    expect(save).toHaveBeenCalledWith(team, 'r1');
    expect(editor.getSnapshot().canUndo).toBe(false);
  });
});
