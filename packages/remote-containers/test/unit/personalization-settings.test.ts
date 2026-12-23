import {deepStrictEqual} from 'node:assert';
import {
  RecordingChannel,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';
import {reading} from './machine-file.fixture.ts';
import {
  type LocalPersonalizationSettings,
  machineValuesOf,
  type PersonalizationSettings,
  personalizationSettingsOf,
  readMachineValues,
} from '../../src/settings/personalization-settings.ts';

const NEVER = new AbortController().signal;

const UNSET: LocalPersonalizationSettings = {
  copyGitConfig: undefined,
  deprecatedCopyGitConfig: undefined,
  dockerCredentialHelper: undefined,
  gitCredentialHelperConfigLocation: undefined,
  deprecatedGitCredentialHelperConfigLocation: undefined,
  dotfilesRepository: undefined,
  dotfilesInstallCommand: undefined,
  dotfilesTargetPath: undefined,
};

/** The settings of a connection whose user's values are `local` and whose container's file holds `machine`. */
function settingsOf(
  local: Partial<LocalPersonalizationSettings>,
  machine: Readonly<Record<string, unknown>> = {},
): PersonalizationSettings {
  return personalizationSettingsOf({...UNSET, ...local}, machine);
}

const COPY = 'dev.containers.copyGitConfig';
const DOCKER = 'dev.containers.dockerCredentialHelper';
const LOCATION = 'dev.containers.gitCredentialHelperConfigLocation';

describe('the user’s values of the personalization settings (card containers-181)', () => {
  it('brief-personalization §5: with nothing set the copy is on and the helper goes to both files', () => {
    deepStrictEqual(settingsOf({}), {
      copyGitConfig: true,
      dockerCredentialHelper: true,
      credentialHelperLocation: 'global',
      dotfiles: undefined,
    });
  });

  it('F-1005 AC-2: dockerCredentialHelper false in the user’s settings turns the helper off, and any other value leaves it on', () => {
    deepStrictEqual(
      [false, true, undefined, 'false', 0, null].map(
        value =>
          settingsOf({dockerCredentialHelper: value}).dockerCredentialHelper,
      ),
      [false, true, true, true, true, true],
    );
  });

  it('brief-personalization §5 (the setting of F-1001 AC-5): copyGitConfig false in the user’s settings turns the copy off', () => {
    deepStrictEqual(settingsOf({copyGitConfig: false}).copyGitConfig, false);
  });

  it('brief-personalization §5 (the setting of F-1001 AC-6): only the deprecated key set to false turns the copy off', () => {
    deepStrictEqual(
      settingsOf({deprecatedCopyGitConfig: false}).copyGitConfig,
      false,
    );
  });

  it('brief-personalization §5 (the setting of F-1002 AC-12): when both keys are set, the current key’s value counts', () => {
    deepStrictEqual(
      [
        settingsOf({copyGitConfig: true, deprecatedCopyGitConfig: false})
          .copyGitConfig,
        settingsOf({
          gitCredentialHelperConfigLocation: 'none',
          deprecatedGitCredentialHelperConfigLocation: 'system',
        }).credentialHelperLocation,
        settingsOf({
          gitCredentialHelperConfigLocation: 'system',
          deprecatedGitCredentialHelperConfigLocation: 'none',
        }).credentialHelperLocation,
      ],
      [true, 'none', 'system'],
    );
  });

  it('brief-personalization §5 (the setting of F-1002 AC-5): only the deprecated key set to system gives the system location', () => {
    deepStrictEqual(
      settingsOf({deprecatedGitCredentialHelperConfigLocation: 'system'})
        .credentialHelperLocation,
      'system',
    );
  });

  it('brief-personalization §5 (the setting of F-1002 AC-4): exactly none is none; global, the empty string and unset are global; any other value is system', () => {
    deepStrictEqual(
      [
        undefined,
        '',
        'global',
        'none',
        'system',
        'bogus',
        'None',
        'GLOBAL',
        'none ',
        5,
        null,
      ].map(
        value =>
          settingsOf({gitCredentialHelperConfigLocation: value})
            .credentialHelperLocation,
      ),
      [
        'global',
        'global',
        'global',
        'none',
        'system',
        'system',
        'system',
        'system',
        'system',
        'system',
        'system',
      ],
    );
  });
});

describe('the container’s machine settings narrow the user’s values (card containers-181, ruling-2044-machine-narrows)', () => {
  it('brief-personalization §5 (ruling-2044-machine-narrows): a copyGitConfig false in the container turns the copy off, and a true one never turns it on', () => {
    deepStrictEqual(
      [
        settingsOf({}, {[COPY]: false}).copyGitConfig,
        settingsOf({copyGitConfig: true}, {[COPY]: false}).copyGitConfig,
        settingsOf({copyGitConfig: false}, {[COPY]: true}).copyGitConfig,
        settingsOf({deprecatedCopyGitConfig: false}, {[COPY]: true})
          .copyGitConfig,
        settingsOf({}, {[COPY]: true}).copyGitConfig,
      ],
      [false, false, false, false, true],
    );
  });

  it('brief-personalization §5 (ruling-2044-machine-narrows, the setting of F-1005 AC-42): a dockerCredentialHelper false in the container turns the helper off, and a true one never turns it on', () => {
    deepStrictEqual(
      [
        settingsOf({}, {[DOCKER]: false}),
        settingsOf({dockerCredentialHelper: true}, {[DOCKER]: false}),
        settingsOf({dockerCredentialHelper: false}, {[DOCKER]: true}),
        settingsOf({}, {[DOCKER]: true}),
      ].map(settings => settings.dockerCredentialHelper),
      [false, false, false, true],
    );
  });

  it('brief-personalization §5 (ruling-2044-machine-narrows, the setting of F-1002 AC-21): the container’s none beats the user’s system and global', () => {
    deepStrictEqual(
      [
        settingsOf(
          {gitCredentialHelperConfigLocation: 'system'},
          {[LOCATION]: 'none'},
        ),
        settingsOf({}, {[LOCATION]: 'none'}),
      ].map(settings => settings.credentialHelperLocation),
      ['none', 'none'],
    );
  });

  it('brief-personalization §5 (ruling-2044-machine-narrows, F-1002 BR-6): the user’s none wins over the container’s value', () => {
    deepStrictEqual(
      [
        settingsOf(
          {gitCredentialHelperConfigLocation: 'none'},
          {[LOCATION]: 'global'},
        ),
        settingsOf(
          {gitCredentialHelperConfigLocation: 'none'},
          {[LOCATION]: 'system'},
        ),
        settingsOf({gitCredentialHelperConfigLocation: 'none'}, {}),
      ].map(settings => settings.credentialHelperLocation),
      ['none', 'none', 'none'],
    );
  });

  it('brief-personalization §5 (ruling-2044-machine-narrows): the container’s system narrows the user’s global, and its global never widens the user’s system', () => {
    deepStrictEqual(
      [
        settingsOf(
          {gitCredentialHelperConfigLocation: 'global'},
          {[LOCATION]: 'system'},
        ),
        settingsOf({}, {[LOCATION]: 'system'}),
        settingsOf(
          {gitCredentialHelperConfigLocation: 'system'},
          {[LOCATION]: 'global'},
        ),
        settingsOf({}, {[LOCATION]: 'global'}),
        settingsOf(
          {gitCredentialHelperConfigLocation: 'system'},
          {[LOCATION]: 'system'},
        ),
      ].map(settings => settings.credentialHelperLocation),
      ['system', 'system', 'system', 'global', 'system'],
    );
  });

  it('brief-personalization §5 (ruling-2044-machine-narrows, F-1002 3.2): a container value outside the enum acts as system, so it narrows a user global and never widens a system', () => {
    deepStrictEqual(
      [
        settingsOf(
          {gitCredentialHelperConfigLocation: 'global'},
          {[LOCATION]: 'bogus'},
        ),
        settingsOf(
          {gitCredentialHelperConfigLocation: 'system'},
          {[LOCATION]: 'bogus'},
        ),
      ].map(settings => settings.credentialHelperLocation),
      ['system', 'system'],
    );
  });
});

describe('the text of the container’s machine settings file (card containers-181)', () => {
  it('brief-personalization §5 (F-1002 3.2): comments and a trailing comma are accepted', () => {
    deepStrictEqual(
      machineValuesOf(`{
        // set on the Remote tab
        "${LOCATION}": "none", /* kept */
        "${COPY}": false,
      }`),
      {[LOCATION]: 'none', [COPY]: false},
    );
  });

  it('brief-personalization §5 (F-1002 3.2): a file that is not valid, or not an object, holds no value', () => {
    deepStrictEqual(
      [`{"${LOCATION}": "none`, '[]', '"none"', 'null', '', '{"a": 1} x'].map(
        machineValuesOf,
      ),
      [{}, {}, {}, {}, {}, {}],
    );
  });
});

function channelOf(answer: ScriptAnswer): RecordingChannel {
  return new RecordingChannel({
    identity: 'c1',
    platformHint: 'linux',
    scripts: [answer],
  });
}

describe('the read of the container’s machine settings (card containers-181)', () => {
  it('brief-personalization §5 (F-1002 3.2): the file under the server’s data folder is read, and its values come back', async () => {
    const channel = channelOf(reading(`{"${COPY}": false}`));
    const read = await readMachineValues(channel, '/home/dev/.server', NEVER);
    const scripts = channel.calls.flatMap(call =>
      call.operation === 'runScript' ? [call.request.script] : [],
    );
    deepStrictEqual(
      [
        read,
        scripts.map(script =>
          script.includes('/home/dev/.server/data/Machine/settings.json'),
        ),
      ],
      [{kind: 'read', values: {[COPY]: false}}, [true]],
    );
  });

  it('brief-personalization §5: a first connect has no machine file, so there are no values', async () => {
    deepStrictEqual(
      await readMachineValues(channelOf(reading(undefined)), '/s', NEVER),
      {kind: 'read', values: {}},
    );
  });

  it('brief-personalization §5: a reading that answers with the write-once marker is no file, and is reported', async () => {
    deepStrictEqual(
      await readMachineValues(
        channelOf({
          interpreter: 'posixShell',
          matches: () => true,
          lines: ['marker:present'],
          ending: {kind: 'exit', status: 0},
        }),
        '/s',
        NEVER,
      ),
      {kind: 'failed', detail: 'the reading found a marker, not the file'},
    );
  });

  it('brief-personalization §5: a read that fails is reported, with no value', async () => {
    deepStrictEqual(
      await readMachineValues(channelOf(reading(undefined, 3)), '/s', NEVER),
      {kind: 'failed', detail: '/s/data/Machine/settings.json is not a file'},
    );
  });
});

describe('the dotfiles settings (F-1007, brief-personalization §4.1 and §5)', () => {
  const REPOSITORY = 'dotfiles.repository';
  const COMMAND = 'dotfiles.installCommand';
  const TARGET = 'dotfiles.targetPath';

  it('F-1007 BR-2: no repository set, or an empty one or only spaces, gives no dotfiles', () => {
    deepStrictEqual(
      [
        settingsOf({}).dotfiles,
        settingsOf({dotfilesRepository: ''}).dotfiles,
        settingsOf({dotfilesRepository: ' '}).dotfiles,
        settingsOf({dotfilesRepository: null}).dotfiles,
        settingsOf({dotfilesRepository: 7}).dotfiles,
        settingsOf({}, {[REPOSITORY]: '  '}).dotfiles,
      ],
      [undefined, undefined, undefined, undefined, undefined, undefined],
    );
  });

  it('F-1007 AC-1: a repository in the user’s settings alone is the dotfiles, with no command and no target path', () => {
    deepStrictEqual(settingsOf({dotfilesRepository: 'owner/repo'}).dotfiles, {
      repository: 'owner/repo',
    });
  });

  it('F-1007 AC-9, AC-10: the install command and the target path in the user’s settings go with the repository', () => {
    deepStrictEqual(
      settingsOf({
        dotfilesRepository: 'https://example.test/r.git',
        dotfilesInstallCommand: 'make-setup',
        dotfilesTargetPath: '~/dots',
      }).dotfiles,
      {
        repository: 'https://example.test/r.git',
        installCommand: 'make-setup',
        targetPath: '~/dots',
      },
    );
  });

  it('F-1007 AC-40: an empty install command or target path counts as unset', () => {
    deepStrictEqual(
      settingsOf({
        dotfilesRepository: 'owner/repo',
        dotfilesInstallCommand: '',
        dotfilesTargetPath: '',
      }).dotfiles,
      {repository: 'owner/repo'},
    );
  });

  it('F-1007 AC-17: a repository in the container’s machine file alone is the dotfiles', () => {
    deepStrictEqual(settingsOf({}, {[REPOSITORY]: 'owner/machine'}).dotfiles, {
      repository: 'owner/machine',
    });
  });

  it('brief-personalization §5: the container’s machine value is read over the user’s, key by key, with no narrowing', () => {
    deepStrictEqual(
      settingsOf(
        {
          dotfilesRepository: 'owner/user',
          dotfilesInstallCommand: 'user-setup',
          dotfilesTargetPath: '~/user-dots',
        },
        {[REPOSITORY]: 'owner/machine', [COMMAND]: 'machine-setup'},
      ).dotfiles,
      {
        repository: 'owner/machine',
        installCommand: 'machine-setup',
        targetPath: '~/user-dots',
      },
    );
  });

  it('brief-personalization §5: a machine file that turns the repository off turns the user’s off', () => {
    deepStrictEqual(
      settingsOf({dotfilesRepository: 'owner/user'}, {[REPOSITORY]: ''})
        .dotfiles,
      undefined,
    );
  });

  it('F-0102 (the three dotfiles pairs): the deprecated key wins in the machine file when both are set, and an empty one does not count', () => {
    deepStrictEqual(
      [
        settingsOf(
          {},
          {
            [REPOSITORY]: 'owner/current',
            'remote.containers.dotfiles.repository': 'owner/legacy',
          },
        ).dotfiles,
        settingsOf(
          {},
          {
            [REPOSITORY]: 'owner/current',
            'remote.containers.dotfiles.repository': '',
            [TARGET]: '~/current',
            'remote.containers.dotfiles.targetPath': '~/legacy',
          },
        ).dotfiles,
      ],
      [
        {repository: 'owner/legacy'},
        {repository: 'owner/current', targetPath: '~/legacy'},
      ],
    );
  });

  it('F-1007 AC-41: a target path with shell characters is carried as it is', () => {
    deepStrictEqual(
      settingsOf({
        dotfilesRepository: 'owner/repo',
        dotfilesTargetPath: '~/dot;touch ~/x',
      }).dotfiles?.targetPath,
      '~/dot;touch ~/x',
    );
  });
});
