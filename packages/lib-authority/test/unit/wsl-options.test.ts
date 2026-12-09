import {deepStrictEqual} from 'node:assert';
import {barPositionOf, distroLink} from '../../src/index.ts';

describe('the WSL family’s settings for the resolver host (card #5224, con-4)', () => {
  it('(con4-title-link) the distro is the text of a link that shows the log', () => {
    deepStrictEqual(
      distroLink('Ubuntu-24.04'),
      '[Ubuntu-24.04](command:remote-wsl.showLog)',
    );
  });

  it('(con4-title-link) a distro name holding ] and ) has both escaped in the link text', () => {
    deepStrictEqual(
      distroLink('a]b)c'),
      '[a\\]b\\)c](command:remote-wsl.showLog)',
    );
  });

  it('(con4-title-link) a distro name holding [ and ( and a backslash has each escaped once, in one pass', () => {
    deepStrictEqual(
      [distroLink('a[b(c'), distroLink('a\\b')],
      [
        '[a\\[b\\(c](command:remote-wsl.showLog)',
        '[a\\\\b](command:remote-wsl.showLog)',
      ],
    );
  });

  it('(con4-bar) the distro starting leaves the bar indefinite', () => {
    deepStrictEqual(
      barPositionOf({name: 'startingSubsystem'}, false),
      undefined,
    );
  });

  it('(con4-bar) an installation starts at 1 %, and its download keeps it there', () => {
    deepStrictEqual(
      [
        barPositionOf({name: 'installing'}, false),
        barPositionOf({name: 'downloading'}, false),
      ],
      [1, 1],
    );
  });

  it('(con4-bar) unpacking carries the bar from 1 % to 45 % and never lets it fall', () => {
    const positions = [0, 21, 30, 74, 91, 97, 100].map(percent =>
      barPositionOf({name: 'unpackingPercent', percent}, false),
    );
    deepStrictEqual(positions, [1, 10, 14, 34, 41, 44, 45]);
  });

  it('(con4-bar) a share outside 0 to 100 is held to it, and a missing share is 0', () => {
    deepStrictEqual(
      [
        barPositionOf({name: 'unpackingPercent', percent: -5}, false),
        barPositionOf({name: 'unpackingPercent', percent: 250}, false),
        barPositionOf({name: 'unpackingPercent'}, false),
      ],
      [1, 45, 1],
    );
  });

  it('(con4-bar) the server start keeps 45 % after an installation and stands at 90 % with the server installed already', () => {
    deepStrictEqual(
      [
        barPositionOf({name: 'startingServer'}, false),
        barPositionOf({name: 'startingServer'}, true),
      ],
      [45, 90],
    );
  });
});
