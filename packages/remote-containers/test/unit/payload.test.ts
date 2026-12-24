import {deepStrictEqual} from 'node:assert';
import {type DecodedTarget, encodeAuthority} from 'lib-authority';
import {
  type DevContainerFolder,
  decodedFolderOf,
  devContainerPayloadOf,
  devContainerTargetOf,
  folderTargetOf,
  type SerializedUri,
  serializedUriOf,
  windowOriginOf,
  windowOuterHopOf,
  windowPayloadOf,
} from '../../src/authority/payload.ts';

const CONFIG_PATH = '/home/u/p/.devcontainer/devcontainer.json';
const CONFIG: SerializedUri = {
  $mid: 1,
  fsPath: CONFIG_PATH,
  external: `file://${CONFIG_PATH}`,
  path: CONFIG_PATH,
  scheme: 'file',
};
const FOLDER: DevContainerFolder = {
  kind: 'folder',
  hostPath: '/home/u/p',
  localDocker: false,
  configFile: CONFIG,
};

/** A folder whose configuration file is on the SSH host: no `fsPath` and no `external`. */
const SSH_FOLDER: DevContainerFolder = {
  ...FOLDER,
  configFile: {$mid: 1, path: CONFIG_PATH, scheme: 'vscode-fileHost'},
};

/** The lowercase hex of a text. */
function hexOf(text: string): string {
  return Buffer.from(text, 'utf8').toString('hex');
}

/** The text a payload holds. */
function textOf(payload: string): string {
  return Buffer.from(payload, 'hex').toString('utf8');
}

/** A dev-container authority over the payload. */
function containerAuthority(payload: string): string {
  return encodeAuthority({
    family: 'dev-container',
    target: {payload},
    rawHostString: payload,
  });
}

describe('the dev-container payload', () => {
  it('F-0501 BR-2a: a folder target is the reference JSON text, in hex', () => {
    const payload = devContainerPayloadOf(FOLDER);
    deepStrictEqual(
      [textOf(payload), payload === payload.toLowerCase()],
      [
        '{"hostPath":"/home/u/p","localDocker":false,"configFile":{"$mid":1,"fsPath":"/home/u/p/.devcontainer/devcontainer.json","external":"file:///home/u/p/.devcontainer/devcontainer.json","path":"/home/u/p/.devcontainer/devcontainer.json","scheme":"file"}}',
        true,
      ],
    );
  });

  it('F-0501 BR-2a: a Docker context sits between localDocker and configFile', () => {
    const text = textOf(
      devContainerPayloadOf({...FOLDER, context: 'desktop-linux'}),
    );
    deepStrictEqual(
      [
        Object.keys(JSON.parse(text) as object),
        text.includes('"settings":{"context":"desktop-linux"},"configFile"'),
      ],
      [['hostPath', 'localDocker', 'settings', 'configFile'], true],
    );
  });

  it('F-0205 AC-51: a host and its TLS members sit in the settings member, in a fixed order', () => {
    const text = textOf(
      devContainerPayloadOf({
        ...FOLDER,
        tlsVerify: '1',
        host: 'tcp://h:1',
        certPath: '/c',
      }),
    );
    deepStrictEqual(
      Object.keys((JSON.parse(text) as {settings: object}).settings),
      ['host', 'certPath', 'tlsVerify'],
    );
  });

  it('F-0207 BR-15: the WSL distro is the last member of settings, and a payload without it is a local one', () => {
    const text = textOf(
      devContainerPayloadOf({
        ...FOLDER,
        context: 'desktop-linux',
        tlsVerify: '1',
        wslDistro: 'Ubuntu-24.04',
      }),
    );
    deepStrictEqual(
      [
        Object.keys((JSON.parse(text) as {settings: object}).settings),
        devContainerTargetOf(
          devContainerPayloadOf({...FOLDER, wslDistro: 'Ubuntu-24.04'}),
        ),
        devContainerTargetOf(devContainerPayloadOf(FOLDER)),
      ],
      [
        ['context', 'tlsVerify', 'wslDistro'],
        {...FOLDER, wslDistro: 'Ubuntu-24.04'},
        FOLDER,
      ],
    );
  });

  it('F-0207 BR-15: a settings member whose distro is empty or not a string is malformed', () => {
    deepStrictEqual(
      [{wslDistro: ''}, {wslDistro: 7}].map(settings =>
        devContainerTargetOf(
          hexOf(
            JSON.stringify({
              hostPath: '/home/u/p',
              localDocker: false,
              settings,
              configFile: CONFIG,
            }),
          ),
        ),
      ),
      [{malformed: 'shape'}, {malformed: 'shape'}],
    );
  });

  it('F-0501 BR-2a: a host path with a space, a hash, a non-ASCII letter and a quote survives the round trip', () => {
    const target = {...FOLDER, hostPath: '/home/u/h #é "x"'};
    deepStrictEqual(
      devContainerTargetOf(devContainerPayloadOf(target)),
      target,
    );
  });

  for (const [name, target] of [
    ['no context', FOLDER],
    ['a context', {...FOLDER, context: 'ctx1'}],
    [
      'a host with its certificates',
      {
        ...FOLDER,
        host: 'tcp://10.0.0.5:2376',
        certPath: '/certs',
        tlsVerify: '1',
      },
    ],
    ['the SSH variant of the configuration file', SSH_FOLDER],
  ] as const) {
    it(`F-0501 BR-2a: the round trip of ${name} is the target`, () => {
      deepStrictEqual(
        devContainerTargetOf(devContainerPayloadOf(target)),
        target,
      );
    });
  }

  it('F-0501 BR-2a: the five members of a URI come from its properties and never from its toJSON', () => {
    let called = false;
    const uri = {
      fsPath: CONFIG_PATH,
      path: CONFIG_PATH,
      scheme: 'file',
      toString: () => `file://${CONFIG_PATH}`,
      toJSON: () => {
        called = true;
        return {$mid: 1, path: CONFIG_PATH, scheme: 'file'};
      },
    };
    deepStrictEqual(
      [JSON.stringify(serializedUriOf(uri)), called],
      [JSON.stringify(CONFIG), false],
    );
  });

  it('F-0501 BR-2a: the file system path of a URI is read from fsPath and not from path', () => {
    const uri = {
      fsPath: 'C:\\Users\\u\\p\\devcontainer.json',
      path: '/c:/Users/u/p/devcontainer.json',
      scheme: 'file',
      toString: () => 'file:///c%3A/Users/u/p/devcontainer.json',
    };
    deepStrictEqual(
      [serializedUriOf(uri).fsPath, serializedUriOf(uri).path],
      ['C:\\Users\\u\\p\\devcontainer.json', '/c:/Users/u/p/devcontainer.json'],
    );
  });

  it('F-0501 BR-2c: the hex of a plain host path is the legacy form', () => {
    deepStrictEqual(devContainerTargetOf(hexOf('/home/u/legacy')), {
      kind: 'legacy',
      hostPath: '/home/u/legacy',
    });
  });

  it('contracts §3: a payload that is empty, odd, not hex or in capitals is a malformed hex', () => {
    deepStrictEqual(
      ['', 'abc', 'zz', '7B'].map(payload => devContainerTargetOf(payload)),
      [
        {malformed: 'hex'},
        {malformed: 'hex'},
        {malformed: 'hex'},
        {malformed: 'hex'},
      ],
    );
  });

  it('contracts §3: a text that starts with a brace and does not parse is a malformed JSON', () => {
    deepStrictEqual(devContainerTargetOf(hexOf('{"hostPath":')), {
      malformed: 'json',
    });
  });

  it('F-1201 BR-17, contracts §3: a payload without localDocker reads as a local engine, the form devcontainer open --config writes, and a localDocker that is no boolean stays malformed', () => {
    const configFile = {$mid: 1, path: CONFIG_PATH, scheme: 'file'};
    deepStrictEqual(
      [
        devContainerTargetOf(
          hexOf(JSON.stringify({hostPath: '/p', configFile})),
        ),
        devContainerTargetOf(
          hexOf(JSON.stringify({hostPath: '/p', localDocker: 7, configFile})),
        ),
      ],
      [
        {kind: 'folder', hostPath: '/p', localDocker: false, configFile},
        {malformed: 'shape'},
      ],
    );
  });

  it('contracts §3: each member of the wrong shape makes the payload malformed', () => {
    const file = {path: CONFIG_PATH, scheme: 'file'};
    const base = {hostPath: '/p', localDocker: false, configFile: file};
    const shapes = [
      {},
      {...base, hostPath: ''},
      {...base, hostPath: 5},
      {...base, localDocker: 'no'},
      {...base, settings: []},
      {...base, settings: {context: ''}},
      {...base, settings: {}},
      {...base, settings: {host: 5}},
      {...base, settings: {context: 'c', certPath: ''}},
      {hostPath: '/p', localDocker: false},
      {...base, configFile: {scheme: 'file'}},
      {...base, configFile: {path: CONFIG_PATH, scheme: 3}},
      {...base, configFile: {...file, fsPath: 3}},
      {...base, configFile: {...file, external: 3}},
    ];
    deepStrictEqual(
      shapes.map(shape => devContainerTargetOf(hexOf(JSON.stringify(shape)))),
      shapes.map(() => ({malformed: 'shape'})),
    );
  });

  it('contracts §3: a member that is not listed is ignored', () => {
    const text = JSON.stringify({
      hostPath: '/p',
      localDocker: false,
      extra: 1,
      configFile: {path: CONFIG_PATH, scheme: 'file'},
    });
    deepStrictEqual(devContainerTargetOf(hexOf(text)), {
      kind: 'folder',
      hostPath: '/p',
      localDocker: false,
      configFile: {$mid: 1, path: CONFIG_PATH, scheme: 'file'},
    });
  });

  it('contracts §3: the authority is the family, a plus and the payload unchanged', () => {
    const payload = devContainerPayloadOf(FOLDER);
    deepStrictEqual(
      encodeAuthority({
        family: 'dev-container',
        target: {payload},
        rawHostString: payload,
      }),
      `dev-container+${payload}`,
    );
  });
});

describe('the folder of a window’s decoded target (card containers-11)', () => {
  /** A dev-container target with `payload`. */
  function containerTarget(payload: string): DecodedTarget {
    return {family: 'dev-container', target: {payload}, rawHostString: payload};
  }

  it('F-0410: a folder payload names its folder', () => {
    deepStrictEqual(
      decodedFolderOf(containerTarget(devContainerPayloadOf(FOLDER))),
      FOLDER,
    );
  });

  it('F-0410: no target yet, a target with no payload, a legacy payload and a malformed one name no folder', () => {
    deepStrictEqual(
      [
        decodedFolderOf(undefined),
        decodedFolderOf({
          family: 'ssh-remote',
          target: {kind: 'plain', text: 'host'},
          rawHostString: 'host',
        }),
        decodedFolderOf(
          containerTarget(Buffer.from('/home/u/p').toString('hex')),
        ),
        decodedFolderOf(containerTarget('zz')),
      ],
      [undefined, undefined, undefined, undefined],
    );
  });
});

describe('the origin a window reopens at, from its own authority (card containers-135)', () => {
  it('F-0406 BR-13: a window with no authority names no origin', () => {
    deepStrictEqual(windowOriginOf(undefined, 'linux'), undefined);
  });

  it('F-0406 BR-13: an authority that is not a dev container names no origin', () => {
    deepStrictEqual(
      [
        windowOriginOf(
          encodeAuthority({
            family: 'ssh-remote',
            target: {kind: 'plain', text: 'u@h'},
            rawHostString: 'u@h',
          }),
          'linux',
        ),
        windowOriginOf(
          encodeAuthority({
            family: 'attached-container',
            target: {payload: '7b7d'},
            rawHostString: '7b7d',
          }),
          'linux',
        ),
      ],
      [undefined, undefined],
    );
  });

  it('F-0406 BR-13: a payload that is not a hex names no origin', () => {
    deepStrictEqual(
      windowOriginOf(containerAuthority('zz'), 'linux'),
      undefined,
    );
  });

  it('F-0406 BR-13: a legacy payload names its host folder', () => {
    deepStrictEqual(
      windowOriginOf(containerAuthority(hexOf('/home/user/project')), 'linux'),
      {kind: 'local', folder: '/home/user/project'},
    );
  });

  it('F-0406 BR-13: a folder payload with a file configuration names its host folder, with a context', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(
          devContainerPayloadOf({...FOLDER, context: 'desktop-linux'}),
        ),
        'linux',
      ),
      {kind: 'local', folder: '/home/u/p'},
    );
  });

  it('F-0406 BR-13: a folder payload whose configuration is not on this machine names no origin', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(devContainerPayloadOf(SSH_FOLDER)),
        'linux',
      ),
      undefined,
    );
  });
});

describe('the workspace file of a workspace window, at its origin (card containers-139)', () => {
  /** A host folder on a Windows client. */
  const WIN_FOLDER: DevContainerFolder = {
    kind: 'folder',
    hostPath: 'C:\\Users\\u\\proj',
    localDocker: false,
    configFile: {$mid: 1, path: CONFIG_PATH, scheme: 'file'},
  };

  it('F-0406 BR-11: a workspace file under the mount maps to the host folder', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(devContainerPayloadOf(FOLDER)),
        'linux',
        '/workspaces/p/proj.code-workspace',
      ),
      {
        kind: 'local',
        folder: '/home/u/p',
        workspaceFile: '/home/u/p/proj.code-workspace',
      },
    );
  });

  it('F-0406 BR-11: a workspace file in a subfolder of the mount keeps its subfolder', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(devContainerPayloadOf(FOLDER)),
        'linux',
        '/workspaces/p/sub/w.code-workspace',
      ),
      {
        kind: 'local',
        folder: '/home/u/p',
        workspaceFile: '/home/u/p/sub/w.code-workspace',
      },
    );
  });

  it('F-0406 BR-11: a workspace file outside the mount names no file', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(devContainerPayloadOf(FOLDER)),
        'linux',
        '/srv/other.code-workspace',
      ),
      {kind: 'local', folder: '/home/u/p'},
    );
  });

  it('F-0406 BR-11: a workspace file that escapes its mount with a `..` segment names no file', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(devContainerPayloadOf(FOLDER)),
        'linux',
        '/workspaces/p/../../etc/x.code-workspace',
      ),
      {kind: 'local', folder: '/home/u/p'},
    );
  });

  it('F-0406 BR-11: a workspace file in a sibling folder of the mount names no file', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(devContainerPayloadOf(FOLDER)),
        'linux',
        '/workspaces/p2/other.code-workspace',
      ),
      {kind: 'local', folder: '/home/u/p'},
    );
  });

  it('F-0406 BR-11: on win32 a workspace file under the mount maps over the host folder', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(devContainerPayloadOf(WIN_FOLDER)),
        'win32',
        '/workspaces/proj/w.code-workspace',
      ),
      {
        kind: 'local',
        folder: WIN_FOLDER.hostPath,
        workspaceFile: 'C:\\Users\\u\\proj\\w.code-workspace',
      },
    );
  });

  it('F-0406 BR-11: on win32 a workspace file that escapes its mount with a `..` segment names no file', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(devContainerPayloadOf(WIN_FOLDER)),
        'win32',
        '/workspaces/proj/../../etc/x.code-workspace',
      ),
      {kind: 'local', folder: WIN_FOLDER.hostPath},
    );
  });

  it('coverage-117: on win32 a workspace file that carries host separators inside its posix name escapes its mount, and names no file', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(devContainerPayloadOf(WIN_FOLDER)),
        'win32',
        '/workspaces/proj/a\\b\\..\\..\\..\\x.code-workspace',
      ),
      {kind: 'local', folder: WIN_FOLDER.hostPath},
    );
  });

  it('F-0406 BR-11: on win32 a workspace file in a sibling folder of the mount names no file', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(devContainerPayloadOf(WIN_FOLDER)),
        'win32',
        '/workspaces/proj2/other.code-workspace',
      ),
      {kind: 'local', folder: WIN_FOLDER.hostPath},
    );
  });

  it('F-0406 BR-11: no workspace file names no file', () => {
    deepStrictEqual(
      windowOriginOf(
        containerAuthority(devContainerPayloadOf(FOLDER)),
        'linux',
        undefined,
      ),
      {kind: 'local', folder: '/home/u/p'},
    );
  });
});

describe('the folder target of a legacy entry (card containers-121)', () => {
  const LEGACY = {kind: 'legacy', hostPath: '/home/u/p'} as const;

  it('F-0501 AC-7: one configuration gives the folder target a Reopen carries, with no Docker context', () => {
    deepStrictEqual(folderTargetOf(LEGACY, [{file: CONFIG_PATH}]), {
      kind: 'folder',
      hostPath: '/home/u/p',
      localDocker: false,
      configFile: {$mid: 1, path: CONFIG_PATH, scheme: 'file'},
    });
  });

  it('F-0501 AC-7: several configurations give the first, in the order they come', () => {
    deepStrictEqual(
      folderTargetOf(LEGACY, [
        {file: '/home/u/p/.devcontainer.json'},
        {file: CONFIG_PATH},
      ])?.configFile.path,
      '/home/u/p/.devcontainer.json',
    );
  });

  it('F-0501 AC-7: no configuration gives none', () => {
    deepStrictEqual(folderTargetOf(LEGACY, []), undefined);
  });
});

describe('the remote origin of a window reached through an outer hop (card #5613, F-0406 AC-4)', () => {
  const OUTER_HOP = 'ssh-remote+devbox';

  /** A folder whose configuration file is a `vscode-remote` address on `authority`. */
  function remoteFolder(
    authority: string,
    changes: Partial<DevContainerFolder> = {},
  ): DevContainerFolder {
    return {
      ...FOLDER,
      configFile: {
        $mid: 1,
        external: `vscode-remote://${encodeURIComponent(authority)}${CONFIG_PATH}`,
        path: CONFIG_PATH,
        scheme: 'vscode-remote',
      },
      ...changes,
    };
  }

  /** The authority of a window with `folder`, nested in `outer` when there is one. */
  function authorityOf(folder: DevContainerFolder, outer?: string): string {
    return `${containerAuthority(devContainerPayloadOf(folder))}${outer === undefined ? '' : `@${outer}`}`;
  }

  it('F-0406 AC-4: a folder whose configuration is on the outer hop names the folder of that host, with its hop', () => {
    deepStrictEqual(
      windowOriginOf(authorityOf(remoteFolder(OUTER_HOP), OUTER_HOP), 'linux'),
      {kind: 'remote', authority: OUTER_HOP, folder: '/home/u/p'},
    );
  });

  it("F-0406 AC-4, AC-31: a workspace file under the mount maps to the host's own form of path, whatever the client is", () => {
    const windows = remoteFolder(OUTER_HOP, {hostPath: 'C:\\Users\\u\\p'});
    deepStrictEqual(
      [
        windowOriginOf(
          authorityOf(remoteFolder(OUTER_HOP), OUTER_HOP),
          'win32',
          '/workspaces/p/a/proj.code-workspace',
        ),
        windowOriginOf(
          authorityOf(windows, OUTER_HOP),
          'linux',
          '/workspaces/p/a/proj.code-workspace',
        ),
        windowOriginOf(
          authorityOf(windows, OUTER_HOP),
          'linux',
          '/workspaces/other/proj.code-workspace',
        ),
      ],
      [
        {
          kind: 'remote',
          authority: OUTER_HOP,
          folder: '/home/u/p',
          workspaceFile: '/home/u/p/a/proj.code-workspace',
        },
        {
          kind: 'remote',
          authority: OUTER_HOP,
          folder: 'C:\\Users\\u\\p',
          workspaceFile: 'C:\\Users\\u\\p\\a\\proj.code-workspace',
        },
        {kind: 'remote', authority: OUTER_HOP, folder: 'C:\\Users\\u\\p'},
      ],
    );
  });

  it('F-0406 AC-4: any other pairing of an outer hop and a configuration names no origin', () => {
    deepStrictEqual(
      [
        // an address on another host than the hop, which a link could write
        windowOriginOf(
          authorityOf(remoteFolder('ssh-remote+other'), OUTER_HOP),
          'linux',
        ),
        // a configuration with no `vscode-remote` address, and one whose address is malformed
        windowOriginOf(authorityOf(FOLDER, OUTER_HOP), 'linux'),
        windowOriginOf(
          authorityOf(
            {
              ...FOLDER,
              configFile: {
                ...CONFIG,
                scheme: 'vscode-remote',
                external: 'vscode-remote://%E0%A4%A/x',
              },
            },
            OUTER_HOP,
          ),
          'linux',
        ),
        windowOriginOf(
          authorityOf(
            {
              ...FOLDER,
              configFile: {
                $mid: 1,
                path: CONFIG_PATH,
                scheme: 'vscode-remote',
              },
            },
            OUTER_HOP,
          ),
          'linux',
        ),
        // a legacy payload has no configuration to compare, and an address with no hop is not this window's
        windowOriginOf(
          `${containerAuthority(hexOf('/home/u/p'))}@${OUTER_HOP}`,
          'linux',
        ),
        windowOriginOf(authorityOf(remoteFolder(OUTER_HOP)), 'linux'),
      ],
      [undefined, undefined, undefined, undefined, undefined, undefined],
    );
  });

  it('F-0406 AC-4: a tunnel hop names a remote origin of its own authority', () => {
    deepStrictEqual(
      windowOriginOf(
        authorityOf(remoteFolder('tunnel+mytunnel'), 'tunnel+mytunnel'),
        'linux',
      ),
      {kind: 'remote', authority: 'tunnel+mytunnel', folder: '/home/u/p'},
    );
  });
});

describe('the payload of a dev container window’s authority', () => {
  it('F-1302 AC-4 (c5965-outer-hop): a window nested in another remote gives the chain after its own segment, cut where core splits it', () => {
    deepStrictEqual(
      [
        windowOuterHopOf('dev-container+7b7d@ssh-remote+devbox'),
        windowOuterHopOf('dev-container+7b7d%40ssh-remote+devbox'),
        windowOuterHopOf('dev-container+7b7d@wsl+Ubuntu@ssh-remote+devbox'),
      ],
      [
        'ssh-remote+devbox',
        'ssh-remote+devbox',
        'wsl+Ubuntu@ssh-remote+devbox',
      ],
    );
  });

  it('F-1302 AC-4 (c5965-outer-hop): a window on this machine, another authority, or none, gives no outer hop', () => {
    deepStrictEqual(
      [
        windowOuterHopOf('dev-container+7b7d'),
        windowOuterHopOf('ssh-remote+devbox'),
        windowOuterHopOf(undefined),
      ],
      [undefined, undefined, undefined],
    );
  });

  it('F-1302 AC-4: a window nested in another remote gives its own segment, cut at the @ or %40 core splits the chain at', () => {
    deepStrictEqual(
      [
        windowPayloadOf('dev-container+7b7d'),
        windowPayloadOf('dev-container+7b7d@ssh-remote+devbox'),
        windowPayloadOf('dev-container+7b7d%40ssh-remote+devbox'),
        windowPayloadOf('dev-container+7b7d@wsl+Ubuntu@ssh-remote+devbox'),
      ],
      ['7b7d', '7b7d', '7b7d', '7b7d'],
    );
  });

  it('F-1302 AC-4: another authority, or none, gives no payload', () => {
    deepStrictEqual(
      [
        windowPayloadOf('ssh-remote+devbox'),
        windowPayloadOf('wsl+Ubuntu'),
        windowPayloadOf(undefined),
      ],
      [undefined, undefined, undefined],
    );
  });
});
