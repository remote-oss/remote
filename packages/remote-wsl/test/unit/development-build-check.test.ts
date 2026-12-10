import {deepStrictEqual} from 'node:assert';
import {developmentBuildCheck} from '../../src/server/development-build-check.ts';

const REFUSED = {
  kind: 'refused',
  stringId: 'S041',
  text: 'Running from dev not supported yet.',
};

describe('the commit check at the start of a connect (F-6001 7.E4, brief-wsl-connect §2)', () => {
  it('F-6001 7.E4 (con7-s041): an absent, empty or white-space commit is refused with S041 and its text', () => {
    deepStrictEqual([undefined, '', ' ', '\t\n '].map(developmentBuildCheck), [
      REFUSED,
      REFUSED,
      REFUSED,
      REFUSED,
    ]);
  });

  it('F-6001 7.E4 (con7-s041): a commit goes on, trimmed', () => {
    deepStrictEqual(developmentBuildCheck(' bed945dd42ba \n'), {
      kind: 'commit',
      commit: 'bed945dd42ba',
    });
  });
});
