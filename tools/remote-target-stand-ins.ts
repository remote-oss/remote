/**
 * The ssh, scp and git of the remote-target rows (tools/remote-target.test.ts), run as
 * `node remote-target-stand-ins.ts <settings.json> <ssh|scp|git> <arguments...>`. Each logs its call to the file the
 * settings name, and answers as the settings' switches say: git lists the tip of main; ssh answers `query user` with
 * the account's console session in the settings' state, the run phase with a line and a status (or a wait to be ended),
 * and refuses with a changed host key or an unreachable host when asked; scp copies a folder back as one holding
 * console.log.
 */
import {appendFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';

/** The settings a row writes: its call log, its switches and the tip git lists. */
type Settings = Readonly<Record<string, string | undefined>>;

const WAIT_MILLISECONDS = 30_000;

function failed(message: string, status: number): void {
  process.stderr.write(`${message}\n`);
  process.exitCode = status;
}

function answerGit(settings: Settings, joined: string): void {
  if (joined.includes('ls-remote')) {
    process.stdout.write(
      `${settings.STAND_IN_MAIN_TIP ?? ''}\trefs/heads/main\n`,
    );
  }
}

function answerSsh(settings: Settings, command: string): void {
  if (settings.STAND_IN_HOST_KEY) {
    failed('Host key verification failed.', 255);
  } else if (settings.STAND_IN_UNREACHABLE) {
    failed(
      'ssh: connect to host remote-target port 22: Connection timed out',
      255,
    );
  } else if (command.includes('query user')) {
    process.stdout.write(
      ` USERNAME  SESSIONNAME  ID  STATE\r\n runner  console  1  ${settings.STAND_IN_SESSION ?? 'Active'}  none\r\n`,
    );
  } else if (command.includes('/dev/console')) {
    process.stdout.write(`${settings.STAND_IN_CONSOLE ?? 'runner'}\n`);
  } else if (command.includes('shasum -a 256 -c')) {
    process.stdout.write(`/cache/image: ${settings.STAND_IN_PIN ?? 'OK'}\n`);
    process.exitCode = settings.STAND_IN_PIN === undefined ? 0 : 1;
  } else if (/-Phase run|--phase run/u.test(command)) {
    process.stdout.write('the launches ran\n');
    if (settings.STAND_IN_WAIT) {
      writeFileSync(`${settings.STAND_IN_CALLS ?? ''}.waiting`, 'waiting\n');
      setTimeout(() => undefined, WAIT_MILLISECONDS);
    } else {
      process.exitCode = Number(settings.STAND_IN_STATUS ?? 0);
    }
  } else if (/-Phase cancel|--phase cancel/u.test(command)) {
    process.stdout.write('remote-target: cancelled\n');
  }
}

function answerScp(settings: Settings, joined: string, last: string): void {
  if (joined.includes('incoming')) {
    if (settings.STAND_IN_UPLOAD) {
      failed('scp: dest open: Permission denied', 1);
    }
  } else if (joined.includes(' -r ')) {
    if (settings.STAND_IN_NO_FOLDER) {
      failed('scp: remote-target/runs: No such file or directory', 1);
    } else {
      mkdirSync(last, {recursive: true});
      writeFileSync(path.join(last, 'console.log'), 'console\n');
    }
  }
}

const [settingsFile = '', program = '', ...programArguments] =
  process.argv.slice(2);
const settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as Settings;
const joined = programArguments.join(' ');
appendFileSync(settings.STAND_IN_CALLS ?? '', `${program} ${joined}\n`);
if (program === 'git') {
  answerGit(settings, joined);
} else if (program === 'ssh') {
  answerSsh(settings, programArguments[3] ?? '');
} else {
  answerScp(settings, joined, programArguments.at(-1) ?? '');
}
