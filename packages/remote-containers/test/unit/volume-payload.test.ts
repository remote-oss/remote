import {deepStrictEqual} from 'node:assert';
import {encodeAuthority} from 'lib-authority';
import {devContainerTargetOf} from '../../src/authority/payload.ts';
import {
  type DevContainerVolume,
  holdsTemplate,
  UNIQUE_VOLUME,
  volumePayloadOf,
  volumeTargetOf,
  windowOnVolume,
} from '../../src/volumes/volume-payload.ts';

/** The JSON text a payload holds. */
function textOf(payload: string): string {
  return Buffer.from(payload, 'hex').toString('utf8');
}

/** The hex of a JSON value, as a payload. */
function hexOf(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('hex');
}

const CLONE: DevContainerVolume = {
  kind: 'volume',
  repositoryPath: 'https://github.com/o/r/tree/main',
  volumeName: UNIQUE_VOLUME,
  folder: 'r',
  cloneInfo: {urlToClone: 'https://github.com/o/r', ref: 'main'},
  inspectVolume: false,
};

describe('the volume payload (card containers-151)', () => {
  it('F-0701 BR-12: the members are the clone request’s, in a fixed order, and a unique volume is __UNIQUE__', () => {
    deepStrictEqual(
      textOf(volumePayloadOf(CLONE)),
      '{"repositoryPath":"https://github.com/o/r/tree/main","volumeName":"__UNIQUE__","folder":"r","cloneInfo":{"urlToClone":"https://github.com/o/r","ref":"main"},"inspectVolume":false}',
    );
  });

  it('F-0102 AC-12: the file of the host a clone builds from is a member of the payload, after the clone request, and reads back; one that is empty or no text makes the payload unreadable', () => {
    const file = '/roots/github.com/o/r/.devcontainer/devcontainer.json';
    const carried: DevContainerVolume = {...CLONE, externalConfiguration: file};
    const written = JSON.parse(textOf(volumePayloadOf(carried))) as object;
    deepStrictEqual(
      [
        Object.keys(written),
        volumeTargetOf(volumePayloadOf(carried)),
        volumeTargetOf(hexOf({...written, externalConfiguration: ''})),
        volumeTargetOf(hexOf({...written, externalConfiguration: 7})),
        textOf(volumePayloadOf(CLONE)).includes('externalConfiguration'),
      ],
      [
        [
          'repositoryPath',
          'volumeName',
          'folder',
          'cloneInfo',
          'externalConfiguration',
          'inspectVolume',
        ],
        carried,
        undefined,
        undefined,
        false,
      ],
    );
  });

  it('F-0205 BR-19: a pinned engine joins as settings, and the payload reads back to the same target', () => {
    const pinned: DevContainerVolume = {...CLONE, context: 'ctx1'};
    deepStrictEqual(
      [
        textOf(volumePayloadOf(pinned)).endsWith(
          ',"settings":{"context":"ctx1"}}',
        ),
        volumeTargetOf(volumePayloadOf(pinned)),
        volumeTargetOf(volumePayloadOf(CLONE)),
      ],
      [true, pinned, CLONE],
    );
  });

  it('a clone request without a ref reads back without one', () => {
    const plain: DevContainerVolume = {
      ...CLONE,
      cloneInfo: {urlToClone: 'https://github.com/o/r'},
    };
    deepStrictEqual(volumeTargetOf(volumePayloadOf(plain)), plain);
  });

  it('F-0703 BR-2: a pull request’s segment, as typed, is part of the clone request and reads back', () => {
    const pull: DevContainerVolume = {
      ...CLONE,
      repositoryPath: 'github.com/o/r/pull/1abc',
      cloneInfo: {urlToClone: 'https://github.com/o/r', pullRequestId: '1abc'},
    };
    deepStrictEqual(
      [
        textOf(volumePayloadOf(pull)).includes(
          '"cloneInfo":{"urlToClone":"https://github.com/o/r","pullRequestId":"1abc"}',
        ),
        volumeTargetOf(volumePayloadOf(pull)),
        volumeTargetOf(
          hexOf({
            ...pull,
            cloneInfo: {
              urlToClone: 'https://github.com/o/r',
              pullRequestId: '',
            },
          }),
        ),
        volumeTargetOf(
          hexOf({
            ...pull,
            cloneInfo: {urlToClone: 'https://github.com/o/r', pullRequestId: 1},
          }),
        ),
      ],
      [true, pull, undefined, undefined],
    );
  });

  it('F-0703 BR-4: a pull request’s checkout reads back, and one that is wrong or has no segment beside it makes the payload unreadable', () => {
    const checkout = {
      number: 7,
      baseOwner: 'o',
      baseName: 'r',
      head: {kind: 'same', branch: 'topic'},
    } as const;
    const pull: DevContainerVolume = {
      ...CLONE,
      repositoryPath: 'github.com/o/r/pull/7',
      cloneInfo: {
        urlToClone: 'https://github.com/o/r',
        pullRequestId: '7',
        pullRequest: checkout,
      },
    };
    function withInfo(cloneInfo: object): DevContainerVolume | undefined {
      return volumeTargetOf(hexOf({...pull, cloneInfo}));
    }
    deepStrictEqual(
      [
        volumeTargetOf(volumePayloadOf(pull)),
        withInfo({urlToClone: 'https://github.com/o/r', pullRequest: checkout}),
        withInfo({
          urlToClone: 'https://github.com/o/r',
          pullRequestId: '7',
          pullRequest: {...checkout, head: {kind: 'same', branch: '-x'}},
        }),
      ],
      [pull, undefined, undefined],
    );
  });

  it('an explored volume carries no clone request', () => {
    const explored: DevContainerVolume = {
      kind: 'volume',
      repositoryPath: '',
      volumeName: 'data',
      folder: '',
      inspectVolume: true,
    };
    deepStrictEqual(volumeTargetOf(volumePayloadOf(explored)), explored);
  });

  it('F-0806 BR-5 (card #1979): a volume that holds an applied template has no source, reads back as it was written, and is told from a clone and from an explored volume', () => {
    const template: DevContainerVolume = {
      kind: 'volume',
      repositoryPath: '',
      volumeName: 'alpine',
      folder: 'alpine',
      inspectVolume: false,
    };
    deepStrictEqual(
      [
        volumeTargetOf(volumePayloadOf(template)),
        holdsTemplate(template),
        holdsTemplate(CLONE),
        holdsTemplate({...template, inspectVolume: true}),
        holdsTemplate({...template, cloneInfo: {urlToClone: 'https://x/y'}}),
      ],
      [template, true, false, false, false],
    );
  });

  it('a payload of another shape or a member of the wrong type is no volume target', () => {
    deepStrictEqual(
      [
        'zz',
        hexOf('x').slice(0, 3),
        Buffer.from('{', 'utf8').toString('hex'),
        hexOf({hostPath: '/w', localDocker: false}),
        hexOf({...CLONE, volumeName: ''}),
        hexOf({...CLONE, folder: 1}),
        hexOf({...CLONE, inspectVolume: 'no'}),
        hexOf({...CLONE, cloneInfo: {urlToClone: ''}}),
        hexOf({...CLONE, cloneInfo: {urlToClone: 'u', ref: 2}}),
        hexOf({...CLONE, settings: {context: ''}}),
        hexOf({...CLONE, settings: 'x'}),
      ].map(volumeTargetOf),
      Array.from({length: 11}, () => undefined),
    );
  });

  it('the folder payload’s reader still refuses a volume payload by its shape', () => {
    deepStrictEqual(devContainerTargetOf(volumePayloadOf(CLONE)), {
      malformed: 'shape',
    });
  });

  it('F-0705 AC-28 (c5452-on-volume): only a dev-container authority whose payload is a volume, cloned or explored, is a window on a volume', () => {
    function authorityOf(
      family: 'dev-container' | 'attached-container',
      payload: string,
    ): string {
      return encodeAuthority({
        family,
        target: {payload},
        rawHostString: payload,
      });
    }
    deepStrictEqual(
      [
        windowOnVolume(
          authorityOf(
            'dev-container',
            volumePayloadOf({...CLONE, inspectVolume: true}),
          ),
        ),
        windowOnVolume(authorityOf('dev-container', volumePayloadOf(CLONE))),
        windowOnVolume(
          authorityOf(
            'attached-container',
            volumePayloadOf({...CLONE, inspectVolume: true}),
          ),
        ),
        windowOnVolume(authorityOf('dev-container', '7b7d')),
        windowOnVolume('not an authority'),
        windowOnVolume(undefined),
      ],
      [true, true, false, false, false, false],
    );
  });
});

describe('the volume payload’s distro (card #6025, F-0410 AC-26)', () => {
  it('F-0410 AC-26 (c6025-payload-distro): the distro a clone pins comes back from its payload, and a clone that pins none has none', () => {
    deepStrictEqual(
      [
        volumeTargetOf(volumePayloadOf({...CLONE, wslDistro: 'Ubuntu'}))
          ?.wslDistro,
        volumeTargetOf(volumePayloadOf(CLONE))?.wslDistro,
      ],
      ['Ubuntu', undefined],
    );
  });
});
