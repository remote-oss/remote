import {deepStrictEqual} from 'node:assert';
import {
  containerLabel,
  coreButtons,
  engineSuffix,
  folderUriOf,
  isPreReloadNotice,
  preReloadNoticeFor,
  preReloadNoticeSampled,
  readMillisecondsOf,
  shownLabel,
  userIdSyncs,
} from '../tests/acceptance/windows/platform-forms.ts';

describe('the forms of a value on the platform of the run (card #2828)', () => {
  it('#2828: core puts the primary button last on Linux and first on Windows, the others in their order', () => {
    deepStrictEqual(
      [
        coreButtons(['Cancel', 'Reload Window'], 'linux'),
        coreButtons(['Cancel', 'Reload Window'], 'win32'),
        coreButtons(
          ['Edit devcontainer.json Locally', 'More Actions...', 'Retry'],
          'win32',
        ),
        coreButtons([], 'win32'),
      ],
      [
        ['Cancel', 'Reload Window'],
        ['Reload Window', 'Cancel'],
        ['Retry', 'Edit devcontainer.json Locally', 'More Actions...'],
        [],
      ],
    );
  });

  it('#2828: a folder URI has a lower-case drive letter and forward slashes on Windows, and the path as it is elsewhere', () => {
    deepStrictEqual(
      [
        folderUriOf(
          'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\run\\proj',
          'win32',
        ),
        folderUriOf('/tmp/run/proj', 'linux'),
        folderUriOf('/tmp/run/proj', 'darwin'),
      ],
      [
        'file:///c:/Users/RUNNER~1/AppData/Local/Temp/run/proj',
        'file:///tmp/run/proj',
        'file:///tmp/run/proj',
      ],
    );
  });

  it('#2828: the engine is named after the window on Windows with a TCP engine, and not on Linux or with another engine', () => {
    deepStrictEqual(
      [
        engineSuffix('tcp://127.0.0.1:61168', 'win32'),
        engineSuffix('tcp://127.0.0.1:61168', 'linux'),
        engineSuffix('npipe:////./pipe/docker_engine', 'win32'),
        engineSuffix(undefined, 'win32'),
      ],
      [' @ tcp://127.0.0.1:61168', '', '', ''],
    );
  });

  it('#2828: the status bar cuts a label of more than 40 characters, and the label of a dev container carries the suffix first', () => {
    deepStrictEqual(
      [
        shownLabel('Dev Container: short'),
        containerLabel('c43-stop', 'tcp://127.0.0.1:61168', 'win32'),
        containerLabel('c43-restart', 'tcp://127.0.0.1:61168', 'win32'),
        containerLabel('c43-stop', 'tcp://127.0.0.1:61168', 'linux'),
      ],
      [
        'Dev Container: short',
        'Dev Container: c43-stop @ tcp://127.0.0.…',
        'Dev Container: c43-restart @ tcp://127.0…',
        'Dev Container: c43-stop',
      ],
    );
  });
  it('#3535: a read of the configuration under 400 ms forbids the pre-reload notice, from 400 to 499 ms either is fine, and from 500 ms on it is expected', () => {
    deepStrictEqual(
      [0, 399, 400, 499, 500, 501, 1500, 40_943].map(milliseconds =>
        preReloadNoticeFor(milliseconds),
      ),
      [
        'forbidden',
        'forbidden',
        'allowed',
        'allowed',
        'expected',
        'expected',
        'expected',
        'expected',
      ],
    );
  });

  it('#3535: a row that samples must have seen the notice only when it was expected and has been up for a second', () => {
    deepStrictEqual(
      [0, 400, 499, 500, 1499, 1500, 40_943].map(milliseconds =>
        preReloadNoticeSampled(milliseconds),
      ),
      [false, false, false, false, false, true, true],
    );
  });

  it('#3535: the length of the read is the last Reading configuration line, and none when there is no such line', () => {
    deepStrictEqual(
      [
        readMillisecondsOf([]),
        readMillisecondsOf(['Reading configuration']),
        readMillisecondsOf([
          'Reading configuration',
          'Reading configuration: 2977 ms',
          'the engine check failed: x',
          'Reading configuration: 607 ms',
        ]),
        readMillisecondsOf(['Reading configuration: 12 s']),
        readMillisecondsOf(['x Reading configuration: 12 ms']),
        readMillisecondsOf(['Reading configuration: 12 ms later']),
      ],
      [undefined, undefined, 607, undefined, undefined, undefined],
    );
  });

  it('#3464, #3535: the notice of the checks before a reload is a Cancel and an endless bar with the product’s title, and nothing else is', () => {
    const notice = {
      message: 'Reading Dev Container Configuration (show log)',
      buttons: ['Cancel'],
      progress: 'infinite',
    };
    deepStrictEqual(
      [
        isPreReloadNotice(notice),
        isPreReloadNotice({...notice, message: 'Connecting to Dev Container'}),
        isPreReloadNotice({...notice, buttons: []}),
        isPreReloadNotice({...notice, buttons: ['Cancel', 'Retry']}),
        isPreReloadNotice({...notice, buttons: ['Retry']}),
        isPreReloadNotice({message: notice.message, buttons: notice.buttons}),
      ],
      [true, false, false, false, false, false],
    );
  });
});

describe('userIdSyncs (#2828)', () => {
  it('#2828: the CLI syncs the account to the host ids on Linux only', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform => userIdSyncs(platform)),
      [true, false, false],
    );
  });
});
