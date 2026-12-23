/**
 * @fileoverview S9, the helper side: the one `ssh` connection of a host, shared by the windows that hold a lease.
 * The oldest live lease owns the login; the others wait. The connection counts as set up at the first setup report
 * of `ssh -v`. A login that fails is classified and handed to the next window; a connection that is lost after it
 * was set up ends the helper. The shared record stays in this process's memory.
 */

import type {
  EndpointConnection,
  HelperControl,
  MessageHandler,
  PlainData,
  RequestContext,
  Scheduler,
} from 'lib-helper';
import {AskpassEndpoint} from 'lib-helper';
import type {Interpreter} from 'lib-host';
import {classifyPrompt} from '../prompts/classify.ts';
import type {PromptSurface} from './messages.ts';
import type {Invocation} from '../arguments/invocation.ts';
import {classify} from '../diagnostics/classify.ts';
import {
  type LoginTarget,
  targetAuthenticated,
} from '../diagnostics/setup-report.ts';
import {
  ConnectWait,
  type ConnectWaitSettings,
} from '../process/connect-wait.ts';
import {LocalCommandLog} from './local-command-log.ts';
import {LineSplitter} from '../process/line-splitter.ts';
import type {ProcessSpawner} from '../process/ports.ts';
import {spawnSession, type SshSession} from '../process/session.ts';
import {SshLineFeed} from './ssh-line-feed.ts';
import type {SocksProbe} from './socks-probe.ts';
import {
  type ConnectionEvent,
  type ConnectionReply,
  type ConnectionRequest,
  readConnectionRequest,
  SESSION_PROBE_MILLISECONDS,
  SHARED_CLI_STOP_MILLISECONDS,
  type SharedRecord,
  STOP_SHARED_CLI,
} from './messages.ts';
import {LoginOwnership} from './ownership.ts';
import {
  type DetectedPlatform,
  isProbeAnswer,
  isProbeExecLine,
  isSessionEntered,
  platformProbeInput,
  PlatformProbeReader,
  probeHandOverLine,
} from './platform-probe.ts';
import {
  type BootstrapEvent,
  bootstrapEventOf,
  bootstrapLogLine,
  type SessionOpening,
} from './session-bootstrap.ts';
import {ShellRuns} from './shell-runs.ts';

/** What the handler needs to run the connection. */
export interface ConnectionHandlerOptions {
  /** The `ssh` run that opens the connection, with its SOCKS forward. */
  invocation: Invocation;
  /** The run's target, whose own login line, not a hop's, lets the session's input be written. */
  target: LoginTarget;
  /** The loopback port the invocation forwards, reported to the windows once the connection is set up. */
  socksPort: number;
  spawner: ProcessSpawner;
  /** The environment the askpass adds to the run. */
  askpassEnvironment: Readonly<Record<string, string>>;
  editorEnvironment: Readonly<Record<string, string | undefined>>;
  waitSettings: ConnectWaitSettings;
  /** How the session opens: the bootstrap written once, before any run's commands, or the platform's detection first. */
  opening: SessionOpening;
  scheduler: Scheduler;
  /** What the askpass endpoint needs: the nonce its program presents, the host's name and its first-message deadline. */
  askpass: {
    nonce: string;
    displayHost: string;
    firstMessageMilliseconds: number;
  };
  /** A marker for the commands of one script run on the session; unguessable and new on every call. */
  newMarker: () => string;
  logLine: (line: string) => void;
  /** The probe of the shared session over its SOCKS forward. */
  socksProbe: SocksProbe;
}

type ConnectionState = 'idle' | 'connecting' | 'connected';

/** ssh's own exit status for a failure of its own; any other status is the remote command's or the host shell's. */
const SSH_OWN_FAILURE = 255;

/** The port on the host's loopback the session check connects to: the host's own sshd. */
const PROBE_TARGET_PORT = 22;

/** The events and requests of one shared connection. */
export class ConnectionHandler implements MessageHandler {
  private readonly options: ConnectionHandlerOptions;
  private readonly ownership: LoginOwnership;
  private readonly askpass: AskpassEndpoint<PromptSurface>;
  private control!: HelperControl;
  private wait: ConnectWait | undefined;
  private runs: ShellRuns | undefined;
  private state: ConnectionState = 'idle';
  private session: SshSession | undefined;
  private feed: SshLineFeed | undefined;
  private sharedRecord: SharedRecord | null = null;
  private detected: DetectedPlatform | null = null;
  private killed = false;
  /** The session a check is probing, until the check has ended it or found it alive. */
  private probing: SshSession | undefined;
  private probe: Promise<boolean> | undefined;

  /** A handler with no connection yet. */
  constructor(options: ConnectionHandlerOptions) {
    this.options = options;
    this.ownership = new LoginOwnership(owner => {
      this.tell({type: 'ownerChanged', owner});
    });
    const {displayHost, ...askpass} = options.askpass;
    this.askpass = new AskpassEndpoint({
      ...askpass,
      classify: text => classifyPrompt(text, displayHost).surface,
      scheduler: options.scheduler,
      logLine: options.logLine,
      onPrompt: prompt => {
        this.feed?.flush();
        this.tell({type: 'prompt', ...prompt});
        this.wait?.promptOpened();
      },
      onPromptClosed: promptId => {
        this.closePrompt(promptId);
      },
    });
  }

  /** Takes a connection of the askpass program; pass it to the askpass endpoint's `listen`. */
  acceptAskpass(connection: EndpointConnection): void {
    this.askpass.accept(connection);
  }

  /** Takes the helper's control, before the endpoint listens. */
  attach(control: HelperControl): void {
    this.control = control;
  }

  /** Passes the live leases to the login ownership. */
  onLeasesChanged(leaseIds: readonly number[]): void {
    this.ownership.leasesChanged(leaseIds);
  }

  /** The helper ends: `ssh` ends with it and the open questions close, whichever way the helper came to its end. */
  close(): void {
    this.killed = true;
    this.runs?.end();
    this.session?.kill();
    this.askpass.closeAll();
  }

  /**
   * The helper's end action: it stops the command-line program the connection shares, by the script the record keeps,
   * over the session while it still runs, and forgets the program. With no program, or no session, nothing runs: a
   * program whose session is gone is left to its own end.
   */
  async runAction(action: string): Promise<void> {
    const record = this.sharedRecord;
    const runs = this.runs;
    if (
      action !== STOP_SHARED_CLI ||
      record?.sharedCli === undefined ||
      this.state !== 'connected' ||
      runs === undefined
    ) {
      return;
    }
    const {sharedCli, ...kept} = record;
    this.sharedRecord = kept;
    const end = await runs.execute(
      {
        script: sharedCli.stopScript,
        environment: {},
        inputBase64: null,
        deadlineMilliseconds: SHARED_CLI_STOP_MILLISECONDS,
      },
      () => undefined,
    );
    if (end.kind !== 'ended' || end.status !== 0) {
      this.options.logLine(
        `the shared CLI was not stopped: ${end.kind === 'ended' ? `status ${String(end.status)}` : end.reason}`,
      );
    }
  }

  /**
   * Takes a window's record. A record with no program keeps the one the connection shares: the direct and the
   * program's parts stay apart. A record with a program replaces the one the window found, or none; when the
   * connection shares another program by then, it keeps that one and names it, so that the window takes it up.
   */
  private storeRecord(
    record: SharedRecord,
    replacing: string | null | undefined,
  ): PlainData {
    const shared = this.sharedRecord?.sharedCli;
    if (shared !== undefined && record.sharedCli === undefined) {
      this.sharedRecord = {...record, sharedCli: shared};
    } else if (
      shared !== undefined &&
      replacing !== undefined &&
      replacing !== shared.controlToken
    ) {
      return {type: 'sharedCliKept', sharedCli: {...shared}};
    } else {
      this.sharedRecord = record;
    }
    return {type: 'accepted'};
  }

  /** Answers one request of a window. */
  async onRequest(
    body: PlainData,
    context: RequestContext,
  ): Promise<PlainData> {
    const request = readConnectionRequest(body);
    switch (request?.type) {
      case 'connect':
        // The open questions go to a window when it asks: by then it listens, which it does not yet do when it joins.
        // A window that has seen them ignores the repeat.
        for (const prompt of this.askpass.pending()) {
          context.notify(plainEvent({type: 'prompt', ...prompt}));
        }
        return this.connect(context.lease);
      case 'sharedRecord':
        return {
          type: 'sharedRecord',
          record: this.sharedRecord && {...this.sharedRecord},
          detectedPlatform: this.detected,
          ...(this.session?.processId === undefined
            ? {}
            : {sshProcessId: this.session.processId}),
        };
      case 'setSharedRecord':
        if (this.state !== 'connected') {
          throw new Error('the connection is not set up');
        }
        return this.storeRecord(request.record, request.replacing);
      case 'answer':
        return this.answer(request.promptId, request.text);
      case 'refuse':
        return this.refuse(request.promptId, context.lease);
      case 'runScript':
        return this.runScript(request, context);
      case 'kill':
        this.close();
        this.control.stop();
        return {type: 'accepted'};
      case 'checkSession':
        return {type: 'sessionChecked', alive: await this.sessionAnswers()};
      default:
        throw new Error('not a connection request');
    }
  }

  /**
   * Whether the shared session answers one trivial run within the probe's bound. A session that does not is ended,
   * which ends `ssh`, and the windows are told its transport is lost; the helper and its leases stay, so the next
   * connect starts a fresh session. With no session set up there is nothing to answer. Checks that come while a probe
   * is running share it.
   */
  private sessionAnswers(): Promise<boolean> {
    if (this.state !== 'connected') {
      return Promise.resolve(false);
    }
    this.probe ??= this.probeSession(this.session).finally(() => {
      this.probe = undefined;
    });
    return this.probe;
  }

  private async probeSession(
    session: SshSession | undefined,
  ): Promise<boolean> {
    this.probing = session;
    // A connect through the forward to the host's own sshd, which never waits for a run on the session: a run of S10
    // would queue behind the one that is active, and a healthy session busy with another window's long run would
    // answer late.
    const alive = await this.options.socksProbe({
      socksPort: this.options.socksPort,
      targetPort: PROBE_TARGET_PORT,
      deadlineMilliseconds: SESSION_PROBE_MILLISECONDS,
    });
    if (alive) {
      this.probing = undefined;
      return true;
    }
    session?.kill();
    await session?.exit();
    this.probing = undefined;
    return false;
  }

  /** The session of a check ended: its windows are told, and the login is to be made again by the oldest lease. */
  private sessionEnded(): void {
    this.state = 'idle';
    this.session = undefined;
    this.tell({type: 'transportLost'});
    this.ownership.reopen();
  }

  private async runScript(
    request: Extract<ConnectionRequest, {type: 'runScript'}>,
    context: RequestContext,
  ): Promise<PlainData> {
    const {runs} = this;
    if (this.state !== 'connected' || runs === undefined) {
      return {
        type: 'scriptFailed',
        reason: 'notConnected',
        detail: 'the connection is not set up',
      };
    }
    const end = await runs.execute(request, line => {
      context.notify({type: 'scriptLine', runId: request.runId, line});
    });
    return end.kind === 'ended'
      ? {type: 'scriptEnded', status: end.status}
      : {type: 'scriptFailed', reason: end.reason, detail: end.detail};
  }

  private answer(promptId: number, text: string): PlainData {
    const accepted = this.askpass.answer(promptId, text);
    if (accepted) {
      this.closePrompt(promptId);
    }
    return {type: 'answered', accepted};
  }

  /** Tells the windows that a question closed, after ssh's lines that came before it. */
  private closePrompt(promptId: number): void {
    this.feed?.flush();
    this.tell({type: 'promptClosed', promptId});
    this.wait?.promptAnswered();
  }

  /**
   * The owner's window cancels one of the run's questions: the question closes and the attempt is marked cancelled,
   * so the questions the run asks after it are closed on arrival. A window that is not the owner closes nothing.
   */
  private refuse(promptId: number, lease: number): PlainData {
    if (lease !== this.ownership.current()) {
      return {type: 'questionRefused', accepted: false};
    }
    const accepted = this.askpass.refuse(promptId);
    if (accepted) {
      this.askpass.refuseRun();
    }
    return {type: 'questionRefused', accepted};
  }

  private async connect(
    lease: number,
  ): Promise<Extract<ConnectionReply, {type: 'accepted' | 'refused'}>> {
    if (this.state === 'connected') {
      return {type: 'refused', reason: 'alreadyConnected'};
    }
    if (this.state === 'connecting') {
      return {type: 'refused', reason: 'alreadyConnecting'};
    }
    if (lease !== this.ownership.current()) {
      return {type: 'refused', reason: 'notOwner'};
    }
    this.state = 'connecting';
    const {invocation, askpassEnvironment, editorEnvironment} = this.options;
    const outcome = await spawnSession(
      this.options.spawner,
      invocation,
      askpassEnvironment,
      editorEnvironment,
    );
    if (outcome.kind === 'failed') {
      this.options.logLine(`ssh did not start: ${outcome.failure}`);
      this.state = 'idle';
      this.tell({
        type: 'spawnFailed',
        cause: outcome.failure,
        detail: outcome.detail,
      });
      this.ownership.ownerGaveUp();
    } else if (this.killed) {
      outcome.session.kill();
    } else {
      this.watch(outcome.session);
    }
    return {type: 'accepted'};
  }

  private watch(session: SshSession): void {
    this.session = session;
    const errorLines: string[] = [];
    const feed = new SshLineFeed(batch => {
      this.tell({type: 'sshLines', lines: batch});
    }, this.options.scheduler);
    this.feed = feed;
    let timedOut = false;
    const wait = new ConnectWait(
      this.options.waitSettings,
      this.options.scheduler,
      () => {
        timedOut = true;
        session.kill();
      },
    );
    this.wait = wait;
    const startRuns = (interpreter: Interpreter): void => {
      this.runs = new ShellRuns({
        write: text => {
          void session.write(text);
        },
        scheduler: this.options.scheduler,
        newMarker: this.options.newMarker,
        interpreter,
        onWedged: () => {
          session.kill();
        },
      });
    };
    const {opening} = this.options;
    let entered = false;
    const profileLog = new LocalCommandLog();
    const tellProfile = (line: string): void => {
      const logged = profileLog.hear(line);
      if (logged !== undefined) {
        this.tell({type: 'profileLines', lines: [logged]});
      }
    };
    const opened = this.opened(opening, session, startRuns, tellProfile);
    let ready = false;
    let early: Exclude<BootstrapEvent, {kind: 'ready'}> | undefined;
    const commandLog = new LocalCommandLog();
    let bootstrapped = false;
    const output = new LineSplitter(line => {
      if (opened.hear(line)) {
        return;
      }
      const event = ready ? undefined : bootstrapEventOf(line);
      if (event !== undefined) {
        bootstrapped = true;
      }
      if (event === undefined) {
        if (entered) {
          if (!bootstrapped) {
            tellProfile(line);
          }
        } else {
          const logged = bootstrapped ? undefined : commandLog.hear(line);
          if (logged !== undefined) {
            this.tell({type: 'localCommandLines', lines: [logged]});
          }
        }
        this.runs?.hear(line);
      } else if (event.kind === 'ready') {
        ready = true;
        if (this.state === 'connecting') {
          wait.stop();
          this.askpass.closeAll();
          feed.flush();
          this.state = 'connected';
          this.ownership.finish();
          this.tell({
            type: 'connected',
            socksPort: this.options.socksPort,
            ...(session.processId === undefined
              ? {}
              : {sshProcessId: session.processId}),
          });
        }
      } else {
        early = event;
        this.options.logLine(bootstrapLogLine(event));
      }
    });
    session.onOutput(piece => {
      output.push(piece);
    });
    // The session's input waits for ssh to report it is authenticated, so that nothing on the host that reads its
    // standard input before the login can take it; a session that ends first is written nothing.
    let preludeWritten = false;
    const lines = new LineSplitter(line => {
      if (!preludeWritten && targetAuthenticated(line, this.options.target)) {
        preludeWritten = true;
        opened.authenticated();
      }
      opened.sshLine(line, () => {
        output.flush();
      });
      entered ||= isSessionEntered(line);
      feed.push(line);
      if (this.state === 'connecting') {
        errorLines.push(line);
      }
    });
    session.onError(piece => {
      lines.push(piece);
    });
    wait.start();
    void session.exit().then(status => {
      this.runs?.end();
      wait.stop();
      this.askpass.closeAll();
      lines.flush();
      feed.flush();
      this.feed = undefined;
      if (this.killed) {
        return;
      }
      if (this.state === 'connected') {
        if (session === this.probing) {
          this.sessionEnded();
          return;
        }
        this.tell({type: 'transportLost'});
        this.control.stop();
        return;
      }
      if (
        early === undefined &&
        !timedOut &&
        status !== undefined &&
        status !== SSH_OWN_FAILURE &&
        opened.inOpening()
      ) {
        early = {kind: 'exited', status};
        this.options.logLine(bootstrapLogLine(early));
      }
      this.loginFailed(errorLines, status, timedOut, early);
    });
  }

  /**
   * The opening of `session`: what is written once ssh reports the login, and the reader of the output lines that belong
   * to the opening rather than to the bootstrap. A known platform writes its prelude and starts the runs at once; an
   * unknown one writes the probe, takes the output lines until the answers end, then writes the platform's line, and on
   * POSIX the prelude once the shell has handed over. Until ssh says it entered the session, or a line of the
   * connection's nonce on the output shows it did first, the output is a LocalCommand's, which ssh runs to its end
   * first, its last words with no line end included; after that the lines it takes are the host shell's banner,
   * prompts, echoes and answers, so none of them is a LocalCommand's output or a run's.
   */
  private opened(
    opening: SessionOpening,
    session: SshSession,
    startRuns: (interpreter: Interpreter) => void,
    onProfile: (line: string) => void,
  ): {
    authenticated(): void;
    sshLine(line: string, endLocal: () => void): void;
    hear(line: string): boolean;
    inOpening(): boolean;
  } {
    if (opening.kind === 'known') {
      startRuns(opening.interpreter);
      return {
        authenticated: () => {
          void session.write(opening.prelude);
        },
        sshLine: () => undefined,
        hear: () => false,
        inOpening: () => false,
      };
    }
    const nonce = this.options.newMarker();
    const probe = new PlatformProbeReader(nonce);
    let phase: 'local' | 'probing' | 'handing' | 'ending' | 'open' = 'local';
    return {
      authenticated: () => {
        void session.write(platformProbeInput(nonce));
      },
      inOpening: () => phase !== 'open',
      sshLine: (line, endLocal) => {
        if (phase === 'local' && isSessionEntered(line)) {
          endLocal();
          phase = 'probing';
        }
      },
      hear: line => {
        if (phase === 'local') {
          if (!isProbeAnswer(line, nonce)) {
            // A LocalCommand's last words may join the first line's answer: the line stays the LocalCommand's, and the
            // answer still counts.
            probe.hear(line);
            return false;
          }
          phase = 'probing';
        }
        if (phase === 'probing') {
          if (!probe.isAnswer(line)) {
            onProfile(line);
          }
          const found = probe.hear(line);
          if (found === 'windows') {
            this.detected = found;
            startRuns('powershell');
            phase = 'open';
            void session.write(opening.windows.line);
          } else if (found === 'posix') {
            this.detected = found;
            phase = 'handing';
            void session.write(
              `${probe.isBash ? opening.posix.lead : ''}${probeHandOverLine(nonce, opening.posix.program)}`,
            );
          } else if (found === 'swallowed') {
            this.options.logLine(
              "the host's shell did not answer the first line of the platform check: its startup files may have read the connection's input",
            );
            phase = 'ending';
            void session.write('exit 1\n');
          }
          return true;
        }
        if (phase === 'ending') {
          return true;
        }
        if (phase === 'handing') {
          if (isProbeExecLine(line, nonce)) {
            startRuns('posixShell');
            phase = 'open';
            void session.write(opening.posix.prelude);
          }
          return true;
        }
        return false;
      },
    };
  }

  private loginFailed(
    errorLines: readonly string[],
    status: number | undefined,
    timedOut: boolean,
    early: Exclude<BootstrapEvent, {kind: 'ready'}> | undefined,
  ): void {
    if (early?.kind === 'exited') {
      // The login shell's own startup ended the session: no reason of ssh's, only the log line already written.
      this.state = 'idle';
      this.tell({
        type: 'loginFailed',
        kind: 'unknown',
        hints: [],
        exitStatus: status ?? null,
        detail: bootstrapLogLine(early),
      });
      this.ownership.ownerGaveUp();
      return;
    }
    const classification = classify(errorLines, status, 'connection', 'shared');
    this.state = 'idle';
    this.tell({
      type: 'loginFailed',
      kind:
        (timedOut || early?.kind === 'timeout') &&
        classification.kind === 'unknown'
          ? 'timeout'
          : classification.kind,
      ...(classification.reason === undefined
        ? {}
        : {reason: classification.reason}),
      hints: classification.hints,
      exitStatus: status ?? null,
      ...(early === undefined ? {} : {detail: bootstrapLogLine(early)}),
    });
    this.ownership.ownerGaveUp();
  }

  private tell(event: ConnectionEvent): void {
    this.control.broadcast(plainEvent(event));
  }
}

/** An event as the plain data a message carries. */
function plainEvent(event: ConnectionEvent): PlainData {
  // The events are plain data; the round trip gives them the type of one.
  return JSON.parse(JSON.stringify(event)) as PlainData;
}
