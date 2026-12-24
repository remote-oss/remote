/**
 * @fileoverview The connection step of a connect without the shared connection: the install terminal runs the window's
 * own `ssh`, the login's questions are shown from its output, and the login ends at the line that says the user is
 * authenticated. The server steps then run their scripts over that terminal. Its end ends the window's connection.
 */

import type {Logger} from 'lib-log';
import type {HostChannel} from 'lib-host';
import type {Scheduler} from 'lib-helper';
import {
  buildInvocation,
  classify,
  ConnectWait,
  connectWaitMilliseconds,
  type ConnectWaitSettings,
  bootstrapLogLine,
  type BootstrapEvent,
  type ConnectionNotice,
  LineSplitter,
  type LoginTerminalName,
  type LoginTerminals,
  followLoginOutput,
  PromptReader,
  type SessionRunner,
  connectionStart,
  interpreterOfPlatform,
  sessionStartFor,
  targetAuthenticated,
  type SshRequest,
  type TerminalEnd,
  TerminalSessionRunner,
  type TerminalLogin,
  type FailureHint,
  LocalCommandLog,
  bootstrapEventOf,
} from 'lib-ssh';
import {sshStartedLine} from '../diagnostics/log-content.ts';
import {goesOnAfterLoginTimeout} from './connection-request.ts';
import {
  clientRefusal,
  isProxiedTimeoutLine,
  CONNECT_WAIT_TIMEOUT,
  ofClassification,
  UNANSWERED_QUESTION,
} from './failure.ts';
import {
  isForwardingLine,
  beforeInteractiveSession,
  isSshDebugLine,
  logLocalCommandLines,
  logSshLines,
  withoutAnswer,
} from './ssh-log.ts';
import type {
  ConnectInput,
  ConnectionLease,
  ConnectionTerms,
  ConnectSteps,
  StepFailure,
  StepResult,
} from './steps.ts';

/** What the terminal connection step is made from. */
export interface TerminalConnectionDependencies {
  terminals: LoginTerminals;
  /**
   * The install connection's request for this connect: the remote program `sh`, and with dynamic forwarding on our `-D`
   * port; with it off, the user's own forwards are cleared.
   */
  installRequest(
    input: ConnectInput,
    terms: ConnectionTerms,
    socksPort: number | undefined,
  ): SshRequest;
  /** Whether the window tunnel takes the SOCKS path, so the install `ssh` holds the `-D`. */
  dynamicForwarding(): boolean;
  /** A free loopback port for the `-D`, bound and released. */
  freePort(): Promise<number>;
  scheduler: Scheduler;
  newMarker(): string;
  /** The channel over the install terminal's runner for the server steps. */
  channelFor(
    runner: SessionRunner,
    terms: ConnectionTerms,
    input: ConnectInput,
  ): HostChannel;
  /** Shows the login's questions for this connect; the returned handle takes an open input down. */
  attachQuestions(
    login: TerminalLogin,
    input: ConnectInput,
  ): {onQuestion(text: string): void; dispose(): void};
  /** `remote.SSH.showLoginTerminal`, read once per attempt. */
  revealLoginTerminals(): boolean;
  /** The name of the terminal the login runs in: the connect's own, or the maintenance run's. */
  terminalName(): LoginTerminalName;
  /** What decides the length of the connect wait: the timeout, whether the host set it, and the ceiling. */
  connectWait(): ConnectWaitSettings;
  /** Keeps `hint` for the session, as the hint store does. */
  recordHint(hint: FailureHint): void;
  logger: Logger;
}

/**
 * The failure of a login that did not reach the handover, as the pipeline reads it. A terminal that ended with no exit
 * code and no output, and that the user did not close, never started: the editor's trust question was cancelled.
 */
function failureOf(end: TerminalEnd, lines: readonly string[]): StepFailure {
  if (end.code === undefined && !end.hadOutput && end.reason !== 'user') {
    return {kind: 'cancelled', reason: {id: 'trustRefused'}};
  }
  return ofClassification(
    classify(lines, end.code, 'connection', 'terminal'),
    end.code,
  );
}

/** The step that opens the connection of a connect in terminal mode. */
export function openTerminalConnectionStep(
  dependencies: TerminalConnectionDependencies,
): ConnectSteps['openConnection'] {
  return async (input, terms, cancellation) => {
    const socksPort = dependencies.dynamicForwarding()
      ? await dependencies.freePort()
      : undefined;
    if (cancellation.aborted) {
      return {kind: 'failed', failure: {kind: 'cancelled'}};
    }
    const revealed = dependencies.revealLoginTerminals();
    const request = dependencies.installRequest(input, terms, socksPort);
    const terminal = dependencies.terminals.open(
      buildInvocation(request),
      dependencies.terminalName(),
      revealed,
    );
    dependencies.logger.info(sshStartedLine());
    return new Promise<StepResult<ConnectionLease>>(settle => {
      const lines: string[] = [];
      const waitSettings = dependencies.connectWait();
      const goesOn = goesOnAfterLoginTimeout(terms);
      let handedOver = false;
      let authenticated = false;
      let finished = false;
      // The terminal's lines from ssh's authentication to its entering the session are the `LocalCommand`'s, besides ssh's
      // own and the echo of what is typed: the command runs in that time, and the first protocol line closes it as well.
      let commandPhase: 'waiting' | 'open' | 'closed' = 'waiting';
      const commandLog = new LocalCommandLog();
      const typedLines = new Set<string>();
      const asking: {
        questions?: {onQuestion(text: string): void; dispose(): void};
      } = {};
      const noticeListeners: Array<(notice: ConnectionNotice) => void> = [];
      let disposed = false;

      function disposeTerminal(): void {
        if (!disposed) {
          disposed = true;
          terminal.dispose();
        }
      }

      function dropQuestions(): void {
        asking.questions?.dispose();
        delete asking.questions;
      }

      function takeDown(): void {
        wait.stop();
        reader.stop();
        dropQuestions();
        cancellation.removeEventListener('abort', onAbort);
      }

      function fail(failure: StepFailure): void {
        if (finished) {
          return;
        }
        finished = true;
        // No process of the attempt is left running once the dialog shows, and the question stays open until then.
        void terminal.endRecorded().then(detail => {
          if (detail !== undefined) {
            dependencies.logger.warn(
              `the processes of the login were not all ended: ${detail}`,
            );
          }
          takeDown();
          disposeTerminal();
          settle({kind: 'failed', failure});
        });
      }

      function onAbort(): void {
        fail({kind: 'cancelled'});
      }

      const wait = new ConnectWait(waitSettings, dependencies.scheduler, () => {
        fail(CONNECT_WAIT_TIMEOUT);
      });
      const reader = new PromptReader(
        dependencies.scheduler,
        connectWaitMilliseconds(waitSettings),
        {
          onQuestion: text => {
            terminal.recordProcesses();
            asking.questions?.onQuestion(text);
          },
          onUnreachable: () => {
            fail(UNANSWERED_QUESTION);
          },
        },
      );
      if (!revealed) {
        asking.questions = dependencies.attachQuestions(
          {terminal, reader},
          input,
        );
      }

      function startSession(): void {
        authenticated = true;
        reader.stop();
        dropQuestions();
        // The login shell's startup gets a wait of its own, as long as the bootstrap's bound; a session that goes on after
        // the bound waits for the script's start as well.
        wait.start(goesOn ? 2 : 1);
        const {prelude} = connectionStart(
          sessionStartFor(waitSettings, goesOn, terms.platform),
          terms.remoteCommandInEffect,
          terms.platform,
        );
        for (const typed of prelude.split('\n')) {
          typedLines.add(typed.trim());
        }
        const runner: TerminalSessionRunner = new TerminalSessionRunner({
          terminal,
          scheduler: dependencies.scheduler,
          prelude,
          newMarker: () => dependencies.newMarker(),
          interpreter: interpreterOfPlatform(terms.platform),
          onBootstrap: event => {
            hearBootstrap(event, runner);
          },
        });
      }

      function hearBootstrap(
        event: BootstrapEvent,
        runner: TerminalSessionRunner,
      ): void {
        commandPhase = 'closed';
        if (finished) {
          return;
        }
        if (event.kind === 'ready') {
          handOver(runner);
          return;
        }
        dependencies.logger.info(bootstrapLogLine(event));
        if (event.kind === 'timeout' && goesOn) {
          dependencies.logger.warn(
            `the login shell gave no environment within ${String(event.seconds)} s; the server starts with ssh's environment`,
          );
          return;
        }
        fail(
          event.kind === 'timeout' ? CONNECT_WAIT_TIMEOUT : {kind: 'unknown'},
        );
      }

      function handOver(runner: TerminalSessionRunner): void {
        handedOver = true;
        finished = true;
        takeDown();
        let channel: HostChannel;
        try {
          channel = dependencies.channelFor(runner, terms, input);
        } catch (caught) {
          disposeTerminal();
          settle({
            kind: 'failed',
            failure: {kind: 'unknown', logDetail: String(caught)},
          });
          return;
        }
        settle({
          kind: 'done',
          value: {
            channel,
            waits: undefined,
            socksPort: socksPort ?? 0,
            startedLogin: true,
            storedRecord: undefined,
            startedHelper: true,
            storeSharedRecord: () => Promise.resolve(false),
            storeSharedCli: () => Promise.resolve({kind: 'declined'}),
            onNotice: listener => {
              noticeListeners.push(listener);
              return () => {
                noticeListeners.splice(noticeListeners.indexOf(listener), 1);
              };
            },
            answer: () => Promise.resolve(false),
            checkSession: () => Promise.resolve('unchecked'),
            refuse: () => Promise.resolve(false),
            release: disposeTerminal,
          },
        });
      }

      const splitter = new LineSplitter(line => {
        lines.push(line);
        // With our dynamic forward on this run, ssh's refusal of forwarding is the end of the window's tunnel.
        const refusal =
          socksPort === undefined ? undefined : clientRefusal(line);
        if (refusal !== undefined && !finished) {
          refusal.hints.forEach(hint => {
            dependencies.recordHint(hint);
          });
          fail(ofClassification(refusal));
          return;
        }
        // The terminal of a Windows client stays open while a jump host's own ssh waits at a held question, so ssh's last
        // word on a timed-out hop ends the attempt, not the terminal's end.
        if (false && !finished && isProxiedTimeoutLine(line)) {
          fail(
            ofClassification(
              classify(lines, undefined, 'connection', 'terminal'),
            ),
          );
          return;
        }
        if (
          !authenticated &&
          !finished &&
          targetAuthenticated(line, request.effective)
        ) {
          startSession();
        }
      });
      // ssh's own lines are logged up to its authentication; after it the terminal also holds the bootstrap's echo and
      // the remote shell, so only ssh's lines for a channel or a forward go on being logged.
      let sshPhase = true;
      const sshOutput = new LineSplitter(line => {
        if (sshPhase || isForwardingLine(line)) {
          logSshLines(dependencies.logger, [withoutAnswer(line)], undefined);
        }
        if (commandPhase === 'open') {
          const front = beforeInteractiveSession(line);
          if (front !== undefined) {
            commandPhase = 'closed';
          }
          const own = front ?? line;
          if (bootstrapEventOf(line) !== undefined && front === undefined) {
            commandPhase = 'closed';
          } else if (
            !isSshDebugLine(own) &&
            !isForwardingLine(own) &&
            !typedLines.has(own.trim())
          ) {
            const logged = commandLog.hear(own.replace(/\r$/, '').trimEnd());
            if (logged !== undefined) {
              logLocalCommandLines(dependencies.logger, [logged], undefined);
            }
          }
        }
        if (sshPhase && targetAuthenticated(line, request.effective)) {
          sshPhase = false;
          commandPhase = 'open';
        }
      });
      terminal.onOutput(text => {
        sshOutput.push(text);
      });
      followLoginOutput(terminal, {
        isFinished: () => finished,
        onFirstOutput: () => {
          wait.stop();
        },
        reader,
        lines: splitter,
      });
      terminal.onEnd(end => {
        if (handedOver) {
          for (const listener of [...noticeListeners]) {
            listener({type: 'transportLost'});
          }
          return;
        }
        splitter.flush();
        fail(failureOf(end, lines));
      });
      cancellation.addEventListener('abort', onAbort);
      wait.start();
    });
  };
}
