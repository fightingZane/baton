import { describe, expect, it } from 'vitest';
import { makeTeam, templates, type Template } from './templates';
import { teamFromJson, teamToJson, validateTeam, type ProjectFailure } from './teamValidation';

function paths(operation: () => unknown) {
  try {
    operation();
    throw new Error('expected validation to fail');
  } catch (error) {
    return (error as ProjectFailure).issues.map(({ path }) => path);
  }
}

describe('team.json', () => {
  it.each(Object.keys(templates) as Template[])('round-trips the %s template', (template) => {
    const team = makeTeam(template);
    expect(teamFromJson(teamToJson(team))).toEqual(team);
  });

  it('preserves editable strings, ordering, sets, limits, coordinates and BOM input', () => {
    const team = makeTeam('pipe');
    const member = team.members[1];
    Object.assign(member, { model: 'own-model', prompt: '第一行\n第二行', deny: ['notes/private/**'], cmds: ['git diff -- src/a,b'], pass: 'full' });
    member.limits = { minutes: 2, budgetK: 16, onLimit: 'ask' };
    member.pos = { x: -100.25, y: 250 };
    team.guard.pingPong = 8;
    expect(teamFromJson('\uFEFF' + teamToJson(team))).toEqual(team);
  });

  it('reports the precise path of missing, unknown and invalid fields', () => {
    const team = makeTeam('lead');
    const { model: _model, ...invalidMember } = team.members[0];
    expect(paths(() => validateTeam({
      ...team, guard: { ...team.guard, pingPong: 0 }, members: [{ ...invalidMember, extra: true }],
    }))).toEqual(expect.arrayContaining(['$.members[0].model', '$.members[0].extra', '$.guard.pingPong']));
    expect(paths(() => teamFromJson('{ "entry":'))).toEqual(['$']);
  });

  it('rejects invalid graph references and Windows file-name collisions', () => {
    const team = makeTeam('lead');
    team.entry = 'missing';
    team.members[1].id = 'LEAD';
    team.edges.push({ from: 'lead', to: 'lead', kind: 'review' }, { ...team.edges[0] });
    expect(paths(() => validateTeam(team))).toEqual(expect.arrayContaining([
      '$.entry', '$.members[1].id', '$.edges[2].to', '$.edges[3]',
    ]));
  });
});
