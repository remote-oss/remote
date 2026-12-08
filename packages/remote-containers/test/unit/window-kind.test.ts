import {deepStrictEqual} from 'node:assert';
import {windowKindOfPayload} from '../../src/surfaces/window-kind.ts';
import {
  type DevContainerVolume,
  volumePayloadOf,
} from '../../src/volumes/volume-payload.ts';

/** A volume target with the members the payload needs, the rest as `changes` say. */
function volumeWith(changes: Partial<DevContainerVolume>): DevContainerVolume {
  return {
    kind: 'volume',
    repositoryPath: '',
    volumeName: 'work',
    folder: 'work',
    inspectVolume: false,
    ...changes,
  };
}

describe('the kind of window of a dev-container payload (card #3989)', () => {
  it('F-0705 AC-30: the payload of a volume that is only explored is an Explore window, one that clones into it is a clone, and any other payload is a plain window', () => {
    deepStrictEqual(
      [
        windowKindOfPayload(volumePayloadOf(volumeWith({inspectVolume: true}))),
        windowKindOfPayload(
          volumePayloadOf(
            volumeWith({
              repositoryPath: 'https://example.invalid/r.git',
              cloneInfo: {urlToClone: 'https://example.invalid/r.git'},
            }),
          ),
        ),
        windowKindOfPayload(
          Buffer.from(JSON.stringify({hostPath: '/work'}), 'utf8').toString(
            'hex',
          ),
        ),
        windowKindOfPayload('not hex'),
      ],
      ['explore', 'clone', 'plain', 'plain'],
    );
  });

  it("#4664 (c4664-recovery-kind): the payload of a volume's recovery window, which explores the volume, is a clone window, as the clone it recovers", () => {
    deepStrictEqual(
      windowKindOfPayload(
        volumePayloadOf(volumeWith({inspectVolume: true, recovery: true})),
      ),
      'clone',
    );
  });
});
