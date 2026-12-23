/**
 * @fileoverview The session bootstrap: the first bytes on the standard input of every
 * session whose commands `ShellRuns` writes. `sh` evaluates them as the remote command's prelude; they take the
 * environment the user's own login shell builds from its startup files, bounded, and then `exec` a POSIX `sh` that
 * reads the commands from the rest of the input, whatever the login shell is.
 */

import {
  type ConnectWaitSettings,
  connectWaitMilliseconds,
} from '../process/connect-wait.ts';
import {type Interpreter, type PlatformHint, posixQuote} from 'lib-host';
import {TUNNEL_COMMAND} from '../arguments/invocation.ts';
import {preludeProgram} from '../process/remote-program.ts';
import {
  interpreterOfPlatform,
  powershellSessionStart,
} from './powershell-session.ts';

/** The fewest and the most seconds the login shell's startup may take. */
const LAYER_ONE_SECONDS = {minimum: 1, maximum: 600} as const;

/**
 * What the login shell runs once its startup files are done: `export -p` into a file of its own, which a rename puts in
 * place only when the command has finished. The startup files write to another file that nothing reads, so nothing
 * they print can reach what the bootstrap evaluates.
 */
const WRITE_ENVIRONMENT = 'export -p >"$1.part" && mv "$1.part" "$1"';

/** The line that ends the session after `LAYER1-TIMEOUT`; a session that goes on without the login shell's environment leaves it out. */
const TIMEOUT_EXIT = '    exit 124';

/**
 * The script of the bootstrap. The user's login shell runs as a login shell on a command that writes the environment it
 * built to a file; a watchdog kills it after `LAYER1_SECONDS`. The session reaches `exec sh` unless the login shell
 * outlasts its bound or ends by itself without starting the command: it then prints one line, `LAYER1-TIMEOUT
 * <seconds>` or `LAYER1-EXITED <status>`, and ends, so the connect never goes on without the user's environment. Before
 * `exec sh` it prints `LAYER1-READY`: the connect is set up only when a reader has seen that line. Each of the three is
 * printed after a line end of its own, so that it is a line even when what came before wrote none.
 */
/** The lines that end every bootstrap: the ready line, and the hand-over to POSIX `sh`. */
const HAND_OVER_LINES: readonly string[] = [
  "printf '\\nLAYER1-READY\\n'",
  'exec sh',
];

const SESSION_BOOTSTRAP_LINES: readonly string[] = [
  'LAYER1_DIR=$(mktemp -d 2>/dev/null) || LAYER1_DIR=',
  'if [ -n "$LAYER1_DIR" ] && [ -n "${SHELL:-}" ] && [ -x "$SHELL" ]; then',
  `  printf 'exec sh -c %s sh "%s"\\n' ${posixQuote(posixQuote(WRITE_ENVIRONMENT))} "$LAYER1_DIR/env" >"$LAYER1_DIR/in"`,
  '  if command -v setsid >/dev/null 2>&1; then',
  '    setsid "$SHELL" -l <"$LAYER1_DIR/in" >"$LAYER1_DIR/out" 2>/dev/null &',
  '  else',
  '    "$SHELL" -l <"$LAYER1_DIR/in" >"$LAYER1_DIR/out" 2>/dev/null &',
  '  fi',
  '  LAYER1_PID=$!',
  '  (',
  '    sleep "$LAYER1_SECONDS" &',
  '    LAYER1_SLEEP=$!',
  '    trap \'kill -9 "$LAYER1_SLEEP" 2>/dev/null; exit 0\' TERM',
  '    wait "$LAYER1_SLEEP"',
  '    : >"$LAYER1_DIR/timeout"',
  '    kill -9 -"$LAYER1_PID" "$LAYER1_PID" 2>/dev/null',
  '  ) >/dev/null 2>&1 </dev/null &',
  '  LAYER1_WATCH=$!',
  '  wait "$LAYER1_PID" 2>/dev/null',
  '  LAYER1_STATUS=$?',
  '  kill -TERM "$LAYER1_WATCH" 2>/dev/null',
  '  wait "$LAYER1_WATCH" 2>/dev/null',
  '  kill -9 -"$LAYER1_PID" 2>/dev/null',
  '  if [ -f "$LAYER1_DIR/env" ]; then',
  '    eval "$(cat "$LAYER1_DIR/env")"',
  '  elif [ -e "$LAYER1_DIR/timeout" ]; then',
  '    rm -rf "$LAYER1_DIR"',
  '    printf \'\\nLAYER1-TIMEOUT %s\\n\' "$LAYER1_SECONDS"',
  TIMEOUT_EXIT,
  '  else',
  '    rm -rf "$LAYER1_DIR"',
  '    printf \'\\nLAYER1-EXITED %s\\n\' "$LAYER1_STATUS"',
  '    exit 1',
  '  fi',
  'fi',
  '[ -n "$LAYER1_DIR" ] && rm -rf "$LAYER1_DIR"',
  'unset LAYER1_DIR LAYER1_PID LAYER1_WATCH LAYER1_STATUS LAYER1_SECONDS',
  ...HAND_OVER_LINES,
];

/** The lines of the bootstrap: when the login shell outlasts its bound, `exit` the session, or go on to `exec sh` after the report. */
function bootstrapLines(goesOnAfterTimeout: boolean): readonly string[] {
  return goesOnAfterTimeout
    ? SESSION_BOOTSTRAP_LINES.filter(line => line !== TIMEOUT_EXIT)
    : SESSION_BOOTSTRAP_LINES;
}

/** The remote command of a session that `ShellRuns` writes to, and the prelude written before any of its commands. */
export function sessionStart(
  layerOneSeconds: number,
  goesOnAfterTimeout = false,
): {
  remoteProgram: string;
  prelude: string;
} {
  if (
    !Number.isInteger(layerOneSeconds) ||
    layerOneSeconds < LAYER_ONE_SECONDS.minimum ||
    layerOneSeconds > LAYER_ONE_SECONDS.maximum
  ) {
    throw new RangeError(
      `the login shell's bound is a whole number of seconds from ${String(LAYER_ONE_SECONDS.minimum)} to ${String(LAYER_ONE_SECONDS.maximum)}, not ${String(layerOneSeconds)}`,
    );
  }
  const prelude = `LAYER1_SECONDS=${String(layerOneSeconds)}\n${bootstrapLines(goesOnAfterTimeout).join('\n')}\n`;
  return {
    remoteProgram: preludeProgram(Buffer.byteLength(prelude, 'utf8')),
    prelude,
  };
}

/**
 * The session start for a connect wait: the login shell may take as long as the connect wait itself, in whole seconds,
 * rounded up, at least 1 and at most the ceiling; a host's own 0 takes the ceiling the wait names. A host decided as
 * Windows gets the PowerShell loop instead; every other platform gets the POSIX bootstrap.
 */
export function sessionStartFor(
  settings: ConnectWaitSettings,
  goesOnAfterTimeout = false,
  platform: PlatformHint = 'unknown',
): {
  remoteProgram: string;
  prelude: string;
} {
  if (platform === 'windows') {
    return powershellSessionStart();
  }
  const seconds = connectWaitMilliseconds(settings) / 1000;
  return sessionStart(
    Math.min(
      LAYER_ONE_SECONDS.maximum,
      Math.max(LAYER_ONE_SECONDS.minimum, Math.ceil(seconds)),
    ),
    goesOnAfterTimeout,
  );
}

/**
 * The lines that give a bash which read no startup files the read of an interactive login shell, once. The session's
 * login shell reads them before the line that hands it over, whichever shell it is, and they do nothing unless it is a
 * login bash with no `i` in `$-`. A bash built
 * without `NON_INTERACTIVE_LOGIN_SHELLS` (upstream's, Alpine's package) starts such a login shell and reads nothing;
 * Debian's and Ubuntu's read them. The build is a property of the binary, so a throwaway bash of the same binary answers
 * it once: it starts as a login shell with an empty folder for its home that holds a `.bash_profile` printing one
 * marker, and stdin from `/dev/null`. The answer is kept in `<serverDataFolderName>/bash-login-reads` of the host's
 * home, a line `<bash path> <bash version>=<reads|none>` for each bash, and a write that fails is ignored. For `none`
 * the shell sources `/etc/profile` (with stdin from `/dev/null`) and the first readable of `~/.bash_profile`,
 * `~/.bash_login` and `~/.profile` with the session's own stdin, as the real read of Debian's bash does: a file that
 * replaces the shell (`exec zsh`) goes on reading the hand-over, one that ends it ends the session, and one that reads a
 * line takes the hand-over, so the connect waits out its timeout.
 */
export function bashLoginLead(serverDataFolderName: string): string {
  return `${[
    'if [ -n "${BASH_VERSION:-}" ] && shopt -q login_shell 2>/dev/null; then',
    '  case $- in',
    '  *i*) ;;',
    '  *)',
    `    LAYER1_MEMO="$HOME"/${posixQuote(serverDataFolderName)}/bash-login-reads`,
    '    LAYER1_KEY="$BASH $BASH_VERSION"',
    '    LAYER1_ANSWER=',
    '    if [ -r "$LAYER1_MEMO" ]; then',
    '      while IFS= read -r LAYER1_LINE; do',
    '        case $LAYER1_LINE in',
    '        "$LAYER1_KEY="*) LAYER1_ANSWER=${LAYER1_LINE#"$LAYER1_KEY="} ;;',
    '        esac',
    '      done <"$LAYER1_MEMO"',
    '    fi',
    '    if [ -z "$LAYER1_ANSWER" ]; then',
    '      LAYER1_PROBE=$(mktemp -d 2>/dev/null)',
    '      if [ -n "$LAYER1_PROBE" ]; then',
    '        printf \'echo layer1-probe\\n\' >"$LAYER1_PROBE/.bash_profile"',
    '        LAYER1_ANSWER=none',
    '        case $(HOME="$LAYER1_PROBE" "$BASH" -c \'exec -a -bash "$BASH"\' </dev/null 2>/dev/null) in',
    '        *layer1-probe*) LAYER1_ANSWER=reads ;;',
    '        esac',
    '        rm -rf "$LAYER1_PROBE"',
    '        mkdir -p "${LAYER1_MEMO%/*}" 2>/dev/null &&',
    '          printf \'%s=%s\\n\' "$LAYER1_KEY" "$LAYER1_ANSWER" >>"$LAYER1_MEMO" 2>/dev/null',
    '      fi',
    '    fi',
    '    if [ "$LAYER1_ANSWER" = none ]; then',
    '      if [ -r /etc/profile ]; then . /etc/profile </dev/null; fi',
    '      for LAYER1_FILE in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do',
    '        if [ -r "$LAYER1_FILE" ]; then',
    '          . "$LAYER1_FILE"',
    '          break',
    '        fi',
    '      done',
    '    fi',
    '    unset LAYER1_MEMO LAYER1_KEY LAYER1_ANSWER LAYER1_LINE LAYER1_PROBE LAYER1_FILE',
    '    ;;',
    '  esac',
    'fi',
  ].join('\n')}\n`;
}

/**
 * The start of a session whose shell is the user's login shell already: the ready line and the hand-over, with no
 * second run of the user's startup files. The `sh` it starts is a child of that shell, which has read them, so it
 * inherits what they exported; nothing here bounds the shell's own startup, which the client's wait does. A bash that was
 * built not to read them as a non-interactive login shell (Alpine's) has read none: `bashLoginLead` gives it the one
 * read it missed, in the lines the login shell itself reads before the hand-over.
 */
export function loginShellStart(): {remoteProgram: string; prelude: string} {
  const prelude = `${HAND_OVER_LINES.join('\n')}\n`;
  return {
    remoteProgram: preludeProgram(Buffer.byteLength(prelude, 'utf8')),
    prelude,
  };
}

/**
 * The start of the connection's session: `start` as it is, or, with the host's RemoteCommand in effect, no remote
 * program (ssh refuses one beside it) and the program as the first line of the prelude, which the shell the
 * RemoteCommand starts reads from standard input: `exec <program>` on POSIX, the program's line alone on Windows,
 * whose shells have no `exec`.
 */
export function connectionStart(
  start: {remoteProgram: string; prelude: string},
  remoteCommandInEffect: boolean,
  platform: PlatformHint = 'unknown',
): {remoteProgram: string | undefined; prelude: string} {
  if (!remoteCommandInEffect) {
    return start;
  }
  const line =
    platform === 'windows'
      ? start.remoteProgram
      : `exec ${start.remoteProgram}`;
  return {remoteProgram: undefined, prelude: `${line}\n${start.prelude}`};
}

/**
 * How the connection's session opens. A known platform has its remote program, and its prelude written once ssh
 * reports the login. An unknown one has no remote program: the host's own shell reads the platform probe, and the
 * answers choose the line that goes on, the PowerShell loop's line on Windows, or on POSIX a line that prints the
 * hand-over line and starts `program`, the bootstrap's reader, whose prelude is written only once that line is back, so
 * that no shell that reads its input ahead can take it.
 */
export type SessionOpening =
  | {kind: 'known'; prelude: string; interpreter: Interpreter}
  | {
      kind: 'detect';
      posix: {program: string; prelude: string; lead: string};
      windows: {line: string};
    };

/**
 * The remote program and the opening of the connection's session: a known platform's start as `connectionStart` gives
 * it; with the platform unknown, no remote program and the opening that detects it, whether or not the host's
 * RemoteCommand is in effect, since either way a shell reads the session's input. `serverDataFolderName` is the
 * product's folder of the host's home, where the login shell's answer about its bash is kept.
 */
export function sessionOpeningFor(
  settings: ConnectWaitSettings,
  remoteCommandInEffect: boolean,
  platform: PlatformHint,
  serverDataFolderName: string,
): {remoteProgram: string | undefined; opening: SessionOpening} {
  if (platform !== 'unknown') {
    const start = connectionStart(
      sessionStartFor(settings, false, platform),
      remoteCommandInEffect,
      platform,
    );
    return {
      remoteProgram: start.remoteProgram,
      opening: {
        kind: 'known',
        prelude: start.prelude,
        interpreter: interpreterOfPlatform(platform),
      },
    };
  }
  // With the host's RemoteCommand in effect the shell that reads the probe is that command's program, not sshd's login
  // shell, so nothing says the startup files were applied: the second run stays. Without it the shell is sshd's own login
  // shell, which applied them.
  const posix = remoteCommandInEffect
    ? sessionStartFor(settings, false, 'unknown')
    : loginShellStart();
  return {
    remoteProgram: undefined,
    opening: {
      kind: 'detect',
      posix: {
        program: posix.remoteProgram,
        prelude: posix.prelude,
        lead: remoteCommandInEffect ? '' : bashLoginLead(serverDataFolderName),
      },
      windows: {line: `${powershellSessionStart().remoteProgram}\n`},
    },
  };
}

/**
 * The start of the tunnel `ssh`: its fixed command as the remote program, or, with the host's RemoteCommand in effect,
 * no remote program (ssh refuses one beside it) and the command as one line for the shell the RemoteCommand starts to
 * read from its input.
 */
export function tunnelStart(remoteCommandInEffect: boolean): {
  remoteProgram?: string;
  input?: string;
} {
  return remoteCommandInEffect
    ? {input: `exec sh -c ${posixQuote(TUNNEL_COMMAND)}\n`}
    : {remoteProgram: TUNNEL_COMMAND};
}

/** What the first lines of a session's output say about the bootstrap. */
export type BootstrapEvent =
  | {kind: 'ready'}
  | {kind: 'timeout'; seconds: number}
  | {kind: 'exited'; status: number};

const BOOTSTRAP_LINE = /^LAYER1-(READY|TIMEOUT (\d+)|EXITED (\d+))\r?$/;

/** The event a line of a session's output reports, or none for any other line. */
export function bootstrapEventOf(line: string): BootstrapEvent | undefined {
  const match = BOOTSTRAP_LINE.exec(line);
  if (match === null) {
    return undefined;
  }
  if (match[2] !== undefined) {
    return {kind: 'timeout', seconds: Number(match[2])};
  }
  if (match[3] !== undefined) {
    return {kind: 'exited', status: Number(match[3])};
  }
  return {kind: 'ready'};
}

/** The line the log gets for an event that ends the session before it was ready. */
export function bootstrapLogLine(
  event: Exclude<BootstrapEvent, {kind: 'ready'}>,
): string {
  return event.kind === 'timeout'
    ? `the login shell did not finish its startup within ${String(event.seconds)} s`
    : `the SSH session ended before the host reported its platform: the login shell's startup exited with status ${String(event.status)}`;
}
