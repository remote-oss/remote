import {deepStrictEqual} from 'node:assert';
import {
  type ContainerIdentity,
  identityLabel,
  type ShutdownReply,
} from '../../src/shutdown/protocol.ts';
import type {DockerResult} from '../../src/shutdown/docker-run.ts';
import {
  CHECK_MILLISECONDS,
  createShutdownRegistry,
  HANDOVER_MILLISECONDS,
  LOOKUP_ATTEMPTS,
  type ShutdownRegistry,
} from '../../src/shutdown/registry.ts';

const ENGINE = {dockerPath: 'docker', environment: {}};
const IDENTITY = {
  hostPath: '/home/user/proj',
  configFile: '/home/user/proj/.devcontainer/devcontainer.json',
};
const OTHER_IDENTITY = {
  hostPath: '/home/user/other',
  configFile: '/home/user/other/.devcontainer/devcontainer.json',
};

/** The registry over a fake clock and a fake docker, with what it ran, the container states it read, and what it logged. */
function scene(
  answer: (
    argv: readonly string[],
  ) => DockerResult | Promise<DockerResult> = () => ({
    status: 0,
    stdout: '',
  }),
) {
  let now = 0;
  const timers: Array<{dueAt: number; callback: () => void; live: boolean}> =
    [];
  const runs: string[] = [];
  const reads: string[] = [];
  const logs: string[] = [];
  const decisions: string[] = [];
  const registry: ShutdownRegistry = createShutdownRegistry({
    runDocker: (engine, argv) => {
      (argv[0] === 'inspect' ? reads : runs).push(
        `${String(now / 1000)}s ${argv.join(' ')}`,
      );
      return Promise.resolve(answer(argv));
    },
    setTimer: (milliseconds, callback) => {
      const timer = {dueAt: now + milliseconds, callback, live: true};
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    logLine: line => logs.push(line),
    logDecision: line => decisions.push(`${String(now / 1000)}s ${line}`),
  });
  /** Moves the clock on by `milliseconds`, firing each timer at its time and letting what it starts finish. */
  async function advance(milliseconds: number): Promise<void> {
    const target = now + milliseconds;
    for (;;) {
      const next = timers
        .filter(timer => timer.live && timer.dueAt <= target)
        .sort((left, right) => left.dueAt - right.dueAt)[0];
      if (next === undefined) {
        break;
      }
      next.live = false;
      now = Math.max(now, next.dueAt);
      next.callback();
      await new Promise(resolve => setImmediate(resolve));
    }
    now = target;
  }
  return {registry, advance, runs, reads, logs, decisions, now: () => now};
}

/** Registers connection `connectionId` of lease `leaseId` for `identity`, and tells where its container is. */
function connect(
  registry: ShutdownRegistry,
  leaseId: number,
  connectionId: string,
  identity: ContainerIdentity = IDENTITY,
  container?: {containerId: string; action: 'stop' | 'none'},
): void {
  void registry.register(leaseId, {
    type: 'register',
    connectionId,
    identity,
    engine: ENGINE,
  });
  if (container !== undefined) {
    registry.setContainer({type: 'container', connectionId, ...container});
  }
}

/** A container id as Docker writes it whole: 64 hex characters. */
const COFFEE_ID = 'c0ffee'.padEnd(64, '0');
/** A container id as Docker writes it whole: 64 hex characters. */
const APP_ID = 'a1'.padEnd(64, '0');
/** A container id as Docker writes it whole: 64 hex characters. */
const DB_ID = 'd1'.padEnd(64, '0');
/** A container id as Docker writes it whole: 64 hex characters. */
const NEW_DB_ID = 'd2'.padEnd(64, '0');
/** A container id as Docker writes it whole: 64 hex characters. */
const BEEF_ID = 'beef'.padEnd(64, '0');
/** A container id as Docker writes it whole: 64 hex characters. */
const FOOD_ID = 'f00d'.padEnd(64, '0');

const STOP = {containerId: COFFEE_ID, action: 'stop'} as const;

/** What `docker ps -q` prints for the containers `listed`: twelve characters each, or the whole ids when asked with `--no-trunc`. */
function listedIds(argv: readonly string[], listed: readonly string[]): string {
  return listed
    .map(each => (argv.includes('--no-trunc') ? each : each.slice(0, 12)))
    .join('\n');
}

/** Every docker run answers that c0ffee runs. */
function running(argv: readonly string[]): DockerResult {
  return {status: 0, stdout: listedIds(argv, [COFFEE_ID])};
}

/** A scene in which the only connection, to `identity`, has ended and the docker query has found c0ffee0000000000000000000000000000000000000000000000000000000000. */
async function lookedUp(
  identity: ContainerIdentity,
): Promise<ReturnType<typeof scene>> {
  const found = scene(argv =>
    argv[0] === 'ps'
      ? {status: 0, stdout: `${listedIds(argv, [COFFEE_ID])}\n`}
      : {status: 0, stdout: ''},
  );
  connect(found.registry, 1, 'a', identity);
  found.registry.leasesChanged([]);
  await found.advance(CHECK_MILLISECONDS);
  return found;
}

describe('the shutdown registry (card containers-68)', () => {
  it('F-0417 AC-1, BR-3: a connection that ends stops its container at exactly ten seconds, with one docker stop', async () => {
    const {registry, advance, runs} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS - 1);
    const before = [...runs];
    await advance(1);
    deepStrictEqual([before, runs], [[], [`10s stop ${COFFEE_ID}`]]);
  });

  it('F-0417 AC-4, BR-12: an action of none issues no docker command at all', async () => {
    const {registry, advance, runs} = scene();
    connect(registry, 1, 'a', IDENTITY, {
      containerId: COFFEE_ID,
      action: 'none',
    });
    registry.leasesChanged([]);
    await advance(10 * CHECK_MILLISECONDS);
    deepStrictEqual(runs, []);
  });

  it('F-0417 AC-24: a reload that registers the same identity within the ten seconds keeps the container running, and its own end stops it', async () => {
    const {registry, advance, runs} = scene();
    connect(registry, 1, 'before', IDENTITY, STOP);
    registry.leasesChanged([]);
    await advance(3000);
    connect(registry, 2, 'after', IDENTITY);
    await advance(CHECK_MILLISECONDS);
    const whileReloaded = [...runs];
    registry.setContainer({type: 'container', connectionId: 'after', ...STOP});
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual([whileReloaded, runs], [[], [`23s stop ${COFFEE_ID}`]]);
  });

  it('F-0417 AC-60: a reload that registers only after the check does not stop it, and one that ends before the check leaves the stop to happen', async () => {
    const late = scene();
    connect(late.registry, 1, 'before', IDENTITY, STOP);
    late.registry.leasesChanged([]);
    await late.advance(CHECK_MILLISECONDS + 1000);
    connect(late.registry, 2, 'after', IDENTITY);
    await late.advance(CHECK_MILLISECONDS);
    const failing = scene();
    connect(failing.registry, 1, 'before', IDENTITY, STOP);
    failing.registry.leasesChanged([]);
    await failing.advance(2000);
    connect(failing.registry, 2, 'after', IDENTITY);
    failing.registry.leave({type: 'leave', connectionId: 'after'});
    await failing.advance(CHECK_MILLISECONDS);
    deepStrictEqual(
      [late.runs, failing.runs.slice(0, 1)],
      [[`10s stop ${COFFEE_ID}`], [`10s stop ${COFFEE_ID}`]],
    );
  });

  /** Two windows of one container: the first closes, and nine seconds later the second closes or reloads. */
  async function secondGoesAfterFirst(): Promise<ReturnType<typeof scene>> {
    const closing = scene();
    connect(closing.registry, 1, 'first', IDENTITY, STOP);
    connect(closing.registry, 2, 'second', IDENTITY, STOP);
    closing.registry.leasesChanged([2]);
    await closing.advance(9000);
    closing.registry.leasesChanged([]);
    return closing;
  }

  it("F-0417 AC-24: an earlier close's check that falls inside another window's reload stops nothing, and the reloaded window keeps the container", async () => {
    const {registry, advance, runs} = await secondGoesAfterFirst();
    await advance(2000);
    connect(registry, 3, 'reloaded', IDENTITY, STOP);
    await advance(2 * CHECK_MILLISECONDS);
    deepStrictEqual(runs, []);
  });

  it("F-0417 AC-1, BR-5: when two windows close in turn, the container stops once, at the last close's check", async () => {
    const {advance, runs} = await secondGoesAfterFirst();
    await advance(2 * CHECK_MILLISECONDS);
    deepStrictEqual(runs, [`19s stop ${COFFEE_ID}`]);
  });

  it('#3440: the decisions are written with their times: each register, container and end, and a check that finds the container held, by whom', async () => {
    const {registry, advance, decisions} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    connect(registry, 2, 'b', IDENTITY);
    registry.leasesChanged([2]);
    await advance(CHECK_MILLISECONDS);
    const label = identityLabel(IDENTITY);
    deepStrictEqual(decisions, [
      `0s connection a registered for ${label} on lease 1`,
      `0s connection a holds container ${COFFEE_ID}`,
      `0s connection b registered for ${label} on lease 2`,
      '0s connection a ended (its window closed); its check runs in 10 s',
      `10s the check of connection a: container ${COFFEE_ID} is held by connection b`,
    ]);
  });

  it('#3440: a check that stops the container writes the stop and its end, and a connection that leaves says so', async () => {
    const {registry, advance, decisions} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    registry.leave({type: 'leave', connectionId: 'a'});
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(decisions.slice(2), [
      '0s connection a ended (it left its container); its check runs in 10 s',
      `10s the check of connection a stops container ${COFFEE_ID}`,
      `10s the stop of container ${COFFEE_ID} ended`,
    ]);
  });

  it('#3440: a connection whose end stops nothing says so, and no check follows', async () => {
    const {registry, advance, decisions} = scene();
    connect(registry, 1, 'a', IDENTITY, {
      containerId: COFFEE_ID,
      action: 'none',
    });
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(decisions.slice(2), [
      '0s connection a ended, and its end stops nothing',
    ]);
  });

  /** Registers connection `connectionId` of lease `leaseId` as the hand-over of a window about to reload into IDENTITY's container. */
  function handOver(
    registry: ShutdownRegistry,
    leaseId: number,
    connectionId: string,
  ): void {
    void registry.register(leaseId, {
      type: 'register',
      connectionId,
      identity: IDENTITY,
      engine: ENGINE,
      handover: true,
    });
  }

  it('F-0417 BR-5, AC-61 (#3440): a hand-over registered before the check holds the container through the reload of its window, and the register of the reloaded window takes it over', async () => {
    const {registry, advance, runs, decisions} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    registry.leasesChanged([]);
    await advance(8000);
    handOver(registry, 2, 'h');
    registry.leasesChanged([]);
    await advance(2000);
    const atCheck = [...runs];
    await advance(2000);
    connect(registry, 3, 'b', IDENTITY, STOP);
    await advance(HANDOVER_MILLISECONDS);
    deepStrictEqual(
      [atCheck, runs, decisions.slice(3)],
      [
        [],
        [],
        [
          `8s connection h registered for ${identityLabel(IDENTITY)} on lease 2, as a hand-over`,
          '8s the hand-over of connection h holds its container for 38 s, until the reloaded window registers',
          `10s the check of connection a: container ${COFFEE_ID} is held by connection h`,
          '12s connection b takes over the hand-over of connection h',
          `12s connection b registered for ${identityLabel(IDENTITY)} on lease 3`,
          `12s connection b holds container ${COFFEE_ID}`,
        ],
      ],
    );
  });

  it('F-0417 BR-5 (#3440): a hand-over whose reloaded window never registers expires at its bound and stops nothing; a later check then stops the container', async () => {
    const {registry, advance, runs, decisions} = scene();
    handOver(registry, 1, 'h');
    registry.leasesChanged([]);
    await advance(HANDOVER_MILLISECONDS);
    connect(registry, 2, 'a', IDENTITY, STOP);
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(
      [runs, decisions.filter(line => line.includes('hand-over'))],
      [
        [`48s stop ${COFFEE_ID}`],
        [
          `0s connection h registered for ${identityLabel(IDENTITY)} on lease 1, as a hand-over`,
          '0s the hand-over of connection h holds its container for 38 s, until the reloaded window registers',
          '38s the hand-over of connection h expired',
        ],
      ],
    );
  });

  it('F-0417 BR-5 (#3440): a hand-over taken back is gone at once, so the check that follows stops the container', async () => {
    const {registry, advance, runs, decisions} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    registry.leasesChanged([]);
    handOver(registry, 2, 'h');
    registry.leave({type: 'leave', connectionId: 'h'});
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(
      [runs, decisions.filter(line => line.includes('taken back'))],
      [
        [`10s stop ${COFFEE_ID}`],
        ['0s the hand-over of connection h was taken back'],
      ],
    );
  });

  it('F-0417 AC-27 (#3440): a hand-over whose window has gone keeps no work pending, so the helper ends at its drain and does not wait for the hand-over to expire', async () => {
    const {registry} = scene();
    handOver(registry, 1, 'h');
    registry.leasesChanged([]);
    let drained = false;
    void registry.drain().then(() => {
      drained = true;
    });
    await new Promise(resolve => setImmediate(resolve));
    deepStrictEqual(drained, true);
  });

  it('F-0417 BR-3, BR-5 (#3440): a check a hand-over held runs again when the hand-over is taken back, and stops the container then', async () => {
    const {registry, advance, runs, decisions} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    handOver(registry, 2, 'h');
    registry.leasesChanged([2]);
    await advance(CHECK_MILLISECONDS);
    const held = [...runs];
    await advance(2000);
    registry.leave({type: 'leave', connectionId: 'h'});
    await advance(0);
    deepStrictEqual(
      [held, runs, decisions.filter(line => line.includes('runs again'))],
      [
        [],
        [`12s stop ${COFFEE_ID}`],
        [
          '12s the check of connection a runs again: the hand-over of connection h that held it went',
        ],
      ],
    );
  });

  it('F-0417 BR-3, BR-5 (#3440): a check a hand-over held runs again when the hand-over expires with no reloaded window registering, and stops the container then', async () => {
    const {registry, advance, runs} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    handOver(registry, 2, 'h');
    registry.leasesChanged([2]);
    await advance(CHECK_MILLISECONDS);
    registry.leasesChanged([]);
    await advance(HANDOVER_MILLISECONDS);
    deepStrictEqual(runs, [`48s stop ${COFFEE_ID}`]);
  });

  it('F-0417 BR-5, AC-10 (#3440): the Compose check a hand-over held runs again when the hand-over is taken back, and kills the containers of its scope then', async () => {
    const world = project(APP_AND_DB);
    const {registry, advance, runs} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app', 'db']);
    void registry.register(2, {
      type: 'register',
      connectionId: 'h',
      identity: {
        hostPath: '/home/user/a',
        configFile: '/home/user/a/devcontainer.json',
      },
      engine: ENGINE,
      handover: true,
    });
    registry.leasesChanged([2]);
    await advance(CHECK_MILLISECONDS);
    const held = world.running();
    registry.leave({type: 'leave', connectionId: 'h'});
    await advance(0);
    deepStrictEqual(
      [held, world.running(), runs.filter(each => each.includes('kill'))],
      [['app', 'db'], [], [`10s kill ${APP_ID}`, `10s kill ${DB_ID}`]],
    );
  });

  it('F-0417 BR-5 (#3440): a hand-over owns no stop: its own end checks nothing, and a register of another identity does not take it over', async () => {
    const {registry, advance, runs, decisions} = scene();
    handOver(registry, 1, 'h');
    connect(registry, 1, 'o', OTHER_IDENTITY);
    registry.leasesChanged([]);
    await advance(HANDOVER_MILLISECONDS + CHECK_MILLISECONDS);
    deepStrictEqual(
      [
        runs.filter(each => each.includes('stop')),
        decisions.filter(line => line.includes('takes over')),
        decisions.some(line => line.includes('the check of connection h')),
      ],
      [[], [], false],
    );
  });

  it('F-0417 BR-5: another live connection with the same container id keeps it running, and the check leaves a line in the log', async () => {
    const {registry, advance, runs, logs} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    connect(registry, 2, 'b', OTHER_IDENTITY, STOP);
    registry.leasesChanged([2]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(
      [runs, logs],
      [[], [`container ${COFFEE_ID} is in use and stays running`]],
    );
  });

  it('F-0417 AC-27, AC-28, BR-11: a stop that fails, because the container is gone or docker is not there, is logged once and never retried', async () => {
    const gone = scene(() => ({status: 1, stdout: ''}));
    connect(gone.registry, 1, 'a', IDENTITY, STOP);
    gone.registry.leasesChanged([]);
    await gone.advance(10 * CHECK_MILLISECONDS);
    const missing = scene(() => ({status: undefined, stdout: ''}));
    connect(missing.registry, 1, 'a', IDENTITY, STOP);
    missing.registry.leasesChanged([]);
    await missing.advance(10 * CHECK_MILLISECONDS);
    deepStrictEqual(
      [gone.runs, gone.logs, missing.runs, missing.logs],
      [
        [`10s stop ${COFFEE_ID}`],
        [`docker stop ${COFFEE_ID} failed with status 1`],
        [`10s stop ${COFFEE_ID}`],
        [`docker stop ${COFFEE_ID} failed with status undefined`],
      ],
    );
  });

  it('F-0417 AC-46: a container that was stopped by hand during the delay costs one docker stop and no more', async () => {
    const {registry, advance, runs} = scene(() => ({
      status: 0,
      stdout: COFFEE_ID,
    }));
    connect(registry, 1, 'a', IDENTITY, STOP);
    registry.leasesChanged([]);
    await advance(10 * CHECK_MILLISECONDS);
    deepStrictEqual(runs, [`10s stop ${COFFEE_ID}`]);
  });

  it('F-0417 AC-57: a connection that ends before its container is known looks it up by its labels after ten seconds, and stops what it finds', async () => {
    const {registry, advance, runs} = scene(argv =>
      argv[0] === 'ps'
        ? {status: 0, stdout: `${listedIds(argv, [COFFEE_ID])}\n`}
        : {status: 0, stdout: ''},
    );
    connect(registry, 1, 'a');
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(runs, [
      `10s ps -q --no-trunc --filter label=devcontainer.local_folder=${IDENTITY.hostPath} --filter label=devcontainer.config_file=${IDENTITY.configFile}`,
      `10s stop ${COFFEE_ID}`,
    ]);
  });

  it('F-0417 AC-58: the lookup repeats every ten seconds until the container runs, and gives up after twelve looks', async () => {
    let looks = 0;
    const found = scene(argv => {
      if (argv[0] === 'ps') {
        looks += 1;
        return {
          status: 0,
          stdout: looks === 3 ? `${listedIds(argv, [COFFEE_ID])}\n` : '',
        };
      }
      return {status: 0, stdout: ''};
    });
    connect(found.registry, 1, 'a');
    found.registry.leasesChanged([]);
    await found.advance(10 * CHECK_MILLISECONDS);
    const never = scene();
    connect(never.registry, 1, 'a');
    never.registry.leasesChanged([]);
    await never.advance(20 * CHECK_MILLISECONDS);
    deepStrictEqual(
      [
        found.runs.map(command => command.split(' ')[0]),
        found.runs.at(-1),
        never.runs.length,
        never.runs.at(-1)?.split(' ')[0],
        never.logs,
      ],
      [
        ['10s', '20s', '30s', '30s'],
        `30s stop ${COFFEE_ID}`,
        LOOKUP_ATTEMPTS,
        '120s',
        [`no running container for ${IDENTITY.hostPath}; the lookup ends`],
      ],
    );
  });

  it('F-0417 BR-11: a lookup that fails ends there, and a container found while another connection holds the folder is left running', async () => {
    const failing = scene(() => ({status: 1, stdout: ''}));
    connect(failing.registry, 1, 'a');
    failing.registry.leasesChanged([]);
    await failing.advance(5 * CHECK_MILLISECONDS);
    const held = scene(argv => ({
      status: 0,
      stdout: listedIds(argv, [COFFEE_ID]),
    }));
    connect(held.registry, 1, 'a');
    connect(held.registry, 2, 'b');
    held.registry.leasesChanged([2]);
    await held.advance(5 * CHECK_MILLISECONDS);
    deepStrictEqual(
      [failing.runs.length, failing.logs, held.runs.length, held.logs],
      [
        1,
        ['docker ps failed with status 1; the lookup ends'],
        1,
        [`container ${COFFEE_ID} is in use and stays running`],
      ],
    );
  });

  it('brief-volumes §7 (card containers-151): a clone in a volume is looked up by its volume and folder, held by a connection of the same volume, and never by a folder’s', async () => {
    const volume = {volumeName: 'r-1', folder: 'r'};
    const found = await lookedUp(volume);
    const held = scene(running);
    connect(held.registry, 1, 'a', volume);
    connect(held.registry, 2, 'b', volume);
    held.registry.leasesChanged([2]);
    await held.advance(CHECK_MILLISECONDS);
    const mixed = [
      [volume, IDENTITY],
      [IDENTITY, volume],
    ].map(async ([ending, staying]) => {
      const each = scene(running);
      connect(each.registry, 1, 'a', ending);
      connect(each.registry, 2, 'b', staying);
      each.registry.leasesChanged([2]);
      await each.advance(CHECK_MILLISECONDS);
      return each.runs.at(-1);
    });
    const never = scene();
    connect(never.registry, 1, 'a', volume);
    never.registry.leasesChanged([]);
    await never.advance(20 * CHECK_MILLISECONDS);
    deepStrictEqual(
      [found.runs, held.logs, await Promise.all(mixed), never.logs],
      [
        [
          '10s ps -q --no-trunc --filter label=vsch.local.repository.volume=r-1 --filter label=vsch.local.repository.folder=r',
          `10s stop ${COFFEE_ID}`,
        ],
        [`container ${COFFEE_ID} is in use and stays running`],
        [`10s stop ${COFFEE_ID}`, `10s stop ${COFFEE_ID}`],
        ['no running container for the volume r-1; the lookup ends'],
      ],
    );
  });

  it('F-0410 6.1 step 5, AC-30 (card #6075): the end of a recovery connection stops the recovery container after the check, without removing it, though a clone connection on the same volume holds its dev container', async () => {
    const {registry, advance, runs} = scene();
    connect(
      registry,
      1,
      'recovery',
      {volumeName: 'broken', configFile: '/r/broken/.devcontainer.json'},
      STOP,
    );
    connect(
      registry,
      2,
      'reopened',
      {volumeName: 'broken', folder: 'broken'},
      {containerId: BEEF_ID, action: 'stop'},
    );
    registry.leasesChanged([2]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(runs, [`10s stop ${COFFEE_ID}`]);
  });

  it('F-0705 BR-7 (card containers-155): an explored volume is looked up by its volume and the shared configuration, held by a connection of the same volume only, and never taken for another volume’s', async () => {
    const explored = {volumeName: 'data', configFile: '/t/devcontainer.json'};
    const other = {volumeName: 'more', configFile: '/t/devcontainer.json'};
    const found = await lookedUp(explored);
    const same = scene(running);
    connect(same.registry, 1, 'a', explored);
    connect(same.registry, 2, 'b', explored);
    same.registry.leasesChanged([2]);
    await same.advance(CHECK_MILLISECONDS);
    const different = scene(running);
    connect(different.registry, 1, 'a', explored);
    connect(different.registry, 2, 'b', other);
    different.registry.leasesChanged([2]);
    await different.advance(CHECK_MILLISECONDS);
    const never = scene();
    connect(never.registry, 1, 'a', explored);
    never.registry.leasesChanged([]);
    await never.advance(20 * CHECK_MILLISECONDS);
    deepStrictEqual(
      [found.runs, same.logs, different.runs.at(-1), never.logs],
      [
        [
          '10s ps -q --no-trunc --filter label=vsch.local.volume=data --filter label=devcontainer.config_file=/t/devcontainer.json',
          `10s stop ${COFFEE_ID}`,
        ],
        [`container ${COFFEE_ID} is in use and stays running`],
        `10s stop ${COFFEE_ID}`,
        ['no running container for the explored volume data; the lookup ends'],
      ],
    );
  });

  it('F-0417 BR-8: a leave ends the connection once, and the close of its lease afterwards changes nothing more', async () => {
    const {registry, advance, runs} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    const first = registry.leave({type: 'leave', connectionId: 'a'});
    const second = registry.leave({type: 'leave', connectionId: 'a'});
    registry.leasesChanged([]);
    await advance(10 * CHECK_MILLISECONDS);
    deepStrictEqual(
      [first, second, runs],
      [{accepted: true}, {accepted: true}, [`10s stop ${COFFEE_ID}`]],
    );
  });

  it('F-0417 AC-23, AC-50: the close of a lease ends every connection it holds, and no other', async () => {
    const {registry, advance, runs} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    connect(registry, 1, 'b', OTHER_IDENTITY, {
      containerId: BEEF_ID,
      action: 'stop',
    });
    connect(
      registry,
      2,
      'c',
      {hostPath: '/third', configFile: '/third/c.json'},
      {containerId: FOOD_ID, action: 'stop'},
    );
    registry.leasesChanged([2]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(runs.sort(), [
      `10s stop ${BEEF_ID}`,
      `10s stop ${COFFEE_ID}`,
    ]);
  });

  it('F-0417 BR-8: a lease change that keeps every lease alive ends nothing', async () => {
    const {registry, advance, runs} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    registry.leasesChanged([1, 2]);
    await advance(10 * CHECK_MILLISECONDS);
    deepStrictEqual(runs, []);
  });

  it('F-0417 BR-11: a request about a connection nobody registered is answered and changes nothing, and so is a second register', () => {
    const {registry} = scene();
    connect(registry, 1, 'a');
    const replies: Array<ShutdownReply | Promise<ShutdownReply>> = [
      registry.setContainer({
        type: 'container',
        connectionId: 'nobody',
        ...STOP,
      }),
      registry.leave({type: 'leave', connectionId: 'nobody'}),
      registry.fail({type: 'failed', connectionId: 'nobody'}),
      registry.register(1, {
        type: 'register',
        connectionId: 'a',
        identity: IDENTITY,
        engine: ENGINE,
      }),
    ];
    deepStrictEqual(replies, [
      {accepted: false, problem: 'unknown connection'},
      {accepted: false, problem: 'unknown connection'},
      {accepted: false, problem: 'unknown connection'},
      {accepted: false, problem: 'connection already registered'},
    ]);
  });

  it('F-0417 BR-7a (#3779): a check whose container is paused reads its state, stops nothing, says so, and is spent', async () => {
    const {registry, advance, runs, reads, logs} = scene(argv =>
      argv[0] === 'inspect'
        ? {status: 0, stdout: 'paused\n'}
        : {status: 0, stdout: ''},
    );
    connect(registry, 1, 'a', IDENTITY, STOP);
    registry.leasesChanged([]);
    await advance(20 * CHECK_MILLISECONDS);
    deepStrictEqual(
      [reads, runs, logs],
      [
        [`10s inspect -f {{.State.Status}} ${COFFEE_ID}`],
        [],
        [`container ${COFFEE_ID} is paused and stays as it is`],
      ],
    );
  });

  it('F-0417 BR-7a (#3779): a check reads the state right before its stop, and a state it cannot read stops as before', async () => {
    const {registry, advance, runs, reads} = scene(argv =>
      argv[0] === 'inspect' ? {status: 1, stdout: ''} : {status: 0, stdout: ''},
    );
    connect(registry, 1, 'a', IDENTITY, STOP);
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(
      [reads, runs],
      [
        [`10s inspect -f {{.State.Status}} ${COFFEE_ID}`],
        [`10s stop ${COFFEE_ID}`],
      ],
    );
  });

  it('F-0417 BR-9 (#3779): a connection whose connect failed before it named a container looks nothing up at its end and stops nothing, though a container of its identity is listed', async () => {
    const {registry, advance, runs, reads, decisions} = scene(argv =>
      argv[0] === 'ps'
        ? {status: 0, stdout: 'c0ffee\n'}
        : {status: 0, stdout: 'paused\n'},
    );
    connect(registry, 1, 'a');
    const reply = registry.fail({type: 'failed', connectionId: 'a'});
    registry.leasesChanged([]);
    await advance(20 * CHECK_MILLISECONDS);
    deepStrictEqual(
      [reply, runs, reads, decisions],
      [
        {accepted: true},
        [],
        [],
        [
          `0s connection a registered for ${identityLabel(IDENTITY)} on lease 1`,
          '0s connection a failed before it named a container; it holds none',
          '0s connection a ended, and its end stops nothing',
        ],
      ],
    );
  });

  it('F-0417 AC-60, BR-5 (#3779): a reloaded connection that named the container and then failed does not hold it for the old connection’s check, which stops it', async () => {
    const {registry, advance, runs, decisions} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    connect(registry, 2, 'b', IDENTITY, STOP);
    registry.leave({type: 'leave', connectionId: 'a'});
    registry.fail({type: 'failed', connectionId: 'b'});
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(
      [
        runs,
        decisions.includes(
          '0s connection b failed; it no longer counts, and its end still owes its check',
        ),
      ],
      [[`10s stop ${COFFEE_ID}`], true],
    );
  });

  it('F-0417 AC-24, BR-8 (#3779): a connection that named its container and then failed keeps it running until its window ends, and its end then stops it', async () => {
    const {registry, advance, runs} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    registry.fail({type: 'failed', connectionId: 'a'});
    await advance(4 * CHECK_MILLISECONDS);
    const whileOpen = [...runs];
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual([whileOpen, runs], [[], [`50s stop ${COFFEE_ID}`]]);
  });

  it('F-0417 BR-5 (#3779): a connection whose connect failed does not hold the container for another connection’s check', async () => {
    const {registry, advance, runs} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    connect(registry, 2, 'b');
    registry.fail({type: 'failed', connectionId: 'b'});
    registry.leasesChanged([2]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(runs, [`10s stop ${COFFEE_ID}`]);
  });

  it('F-0417 POST-1: a lookup still running when another window registers the same identity and names the container finds it held and stops nothing, and the registry is pending until the lookup ends', async () => {
    const {registry, advance, runs, logs} = scene(argv => ({
      status: 0,
      stdout: argv[0] === 'ps' ? listedIds(argv, [COFFEE_ID]) : '',
    }));
    connect(registry, 1, 'a');
    registry.leasesChanged([]);
    const started = registry.pending();
    await advance(CHECK_MILLISECONDS - 1);
    connect(registry, 2, 'b', IDENTITY, STOP);
    const whileWaiting = registry.pending();
    await advance(2);
    deepStrictEqual(
      [
        started,
        whileWaiting,
        runs.filter(command => command.includes(' stop ')),
        logs,
        registry.pending(),
      ],
      [
        true,
        true,
        [],
        [`container ${COFFEE_ID} is in use and stays running`],
        false,
      ],
    );
  });

  it('F-0417 POST-1: a registry with no check or lookup is not pending, and a hand-over alone does not make it so', async () => {
    const {registry, advance} = scene();
    const idle = registry.pending();
    connect(registry, 1, 'a', IDENTITY, STOP);
    registry.leasesChanged([]);
    const owing = registry.pending();
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual([idle, owing, registry.pending()], [false, true, false]);
  });

  it('F-0417 POST-1: the registry is pending while a docker run is in flight, and not before the lookup that run belongs to has ended', async () => {
    const held: {finish: (result: DockerResult) => void} = {
      finish: () => undefined,
    };
    const {registry, advance} = scene(
      () =>
        new Promise<DockerResult>(resolve => {
          held.finish = resolve;
        }),
    );
    connect(registry, 1, 'a');
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    const inFlight = registry.pending();
    await advance(5 * CHECK_MILLISECONDS);
    const stillInFlight = registry.pending();
    held.finish({status: 1, stdout: ''});
    await new Promise(resolve => setImmediate(resolve));
    deepStrictEqual(
      [inFlight, stillInFlight, registry.pending()],
      [true, true, false],
    );
  });

  it('F-0417 POST-1: a lookup whose docker ps timed out logs it and ends with no second look and no stop, and a check whose docker stop timed out logs it and runs nothing more', async () => {
    const timedOut: DockerResult = {
      status: undefined,
      stdout: '',
      timedOut: true,
    };
    const looking = scene(() => timedOut);
    connect(looking.registry, 1, 'a');
    looking.registry.leasesChanged([]);
    await looking.advance(5 * CHECK_MILLISECONDS);
    const stopping = scene(argv =>
      argv[0] === 'stop' ? timedOut : running(argv),
    );
    connect(stopping.registry, 1, 'a', IDENTITY, STOP);
    stopping.registry.leasesChanged([]);
    await stopping.advance(5 * CHECK_MILLISECONDS);
    deepStrictEqual(
      [
        looking.runs.map(command => command.split(' ')[1]),
        looking.logs,
        looking.registry.pending(),
        stopping.runs,
        stopping.logs,
      ],
      [
        ['ps'],
        ['docker ps timed out after 30 s; the lookup ends'],
        false,
        [`10s stop ${COFFEE_ID}`],
        ['docker stop timed out after 30 s'],
      ],
    );
  });

  it('F-0417 BR-3: drain resolves only when every pending check and lookup is done', async () => {
    const {registry, advance} = scene();
    connect(registry, 1, 'a');
    registry.leasesChanged([]);
    let drained = false;
    const draining = registry.drain().then(() => {
      drained = true;
    });
    await advance(5 * CHECK_MILLISECONDS);
    const midway = drained;
    await advance(20 * CHECK_MILLISECONDS);
    await draining;
    deepStrictEqual([midway, drained], [false, true]);
  });
});

/** A Compose project's containers as the engine holds them: `running` by service, and what `kill` removed. */
function project(services: ReadonlyArray<readonly [string, string]>) {
  const running = new Map<string, string>(services);
  return {
    answer: (argv: readonly string[]): DockerResult => {
      if (argv[0] === 'ps') {
        return {
          status: 0,
          stdout: [...running]
            .map(
              ([service, container]) =>
                `${listedIds(argv, [container])}\t${service}`,
            )
            .join('\n'),
        };
      }
      for (const [service, container] of running) {
        if (argv[0] === 'kill' && argv[1] === container) {
          running.delete(service);
        }
      }
      return {status: 0, stdout: ''};
    },
    running: () => [...running.keys()].sort(),
    recreate: (service: string, container: string) =>
      running.set(service, container),
  };
}

/** Registers connection `connectionId` of lease `leaseId` as a Compose one of project `proj` with `scope`, primary service `service`. */
function composeConnect(
  registry: ShutdownRegistry,
  leaseId: number,
  connectionId: string,
  scope: readonly string[],
  options: {
    action?: 'stop' | 'none';
    engine?: typeof ENGINE;
    containerId?: string;
  } = {},
): void {
  void registry.register(leaseId, {
    type: 'register',
    connectionId,
    identity: {
      hostPath: `/home/user/${connectionId}`,
      configFile: `/home/user/${connectionId}/devcontainer.json`,
    },
    engine: options.engine ?? ENGINE,
  });
  registry.setCompose({
    type: 'compose',
    connectionId,
    compose: {project: 'proj', service: scope[0] ?? 'app', scope},
  });
  if (options.containerId !== undefined) {
    registry.setContainer({
      type: 'container',
      connectionId,
      containerId: options.containerId,
      action: options.action ?? 'stop',
    });
  }
}

/** Services `app` and `db`, whose containers are `a100000000000000000000000000000000000000000000000000000000000000` and `d100000000000000000000000000000000000000000000000000000000000000`. */
const APP_AND_DB = [
  ['app', APP_ID],
  ['db', DB_ID],
] as const;

/**
 * The services running after each of the lease lists in `steps` is the live set and ten seconds have passed, for
 * connections of the project that `connections` describe (lease 1, 2, ... in order).
 */
async function runningAfter(
  services: ReadonlyArray<readonly [string, string]>,
  connections: ReadonlyArray<readonly string[]>,
  steps: ReadonlyArray<readonly number[]>,
): Promise<string[][]> {
  const world = project(services);
  const {registry, advance} = scene(world.answer);
  connections.forEach((scope, position) => {
    composeConnect(
      registry,
      position + 1,
      `conn${String(position + 1)}`,
      scope,
    );
  });
  const seen: string[][] = [];
  for (const live of steps) {
    registry.leasesChanged(live);
    await advance(CHECK_MILLISECONDS);
    seen.push(world.running());
  }
  return seen;
}

describe('the shutdown registry, the Compose stop (card containers-144)', () => {
  it('F-0417 AC-10, AC-11: a Compose connection that ends kills the running containers of its scope at ten seconds, with docker kill and no Compose call', async () => {
    const world = project(APP_AND_DB);
    const {registry, advance, runs} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app', 'db'], {containerId: APP_ID});
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(
      [runs, world.running()],
      [
        [
          '10s ps --no-trunc --filter label=com.docker.compose.project=proj --format {{.ID}}\t{{.Label "com.docker.compose.service"}}',
          `10s kill ${APP_ID}`,
          `10s kill ${DB_ID}`,
        ],
        [],
      ],
    );
  });

  it('F-0417 BR-4, BR-8 (#3779): a Compose connection that failed after its project was told still kills its scope at its end', async () => {
    const world = project(APP_AND_DB);
    const {registry, advance} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app', 'db']);
    registry.fail({type: 'failed', connectionId: 'a'});
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(world.running(), []);
  });

  it('F-0417 BR-7a, AC-73 (#3779): of a project whose db is paused, the check kills app and leaves db paused', async () => {
    const world = project(APP_AND_DB);
    const {registry, advance, runs, reads, logs} = scene(argv =>
      argv[0] === 'inspect' && argv[3] === DB_ID
        ? {status: 0, stdout: 'paused\n'}
        : world.answer(argv),
    );
    composeConnect(registry, 1, 'a', ['app', 'db'], {containerId: APP_ID});
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(
      [runs.slice(1), reads, logs, world.running()],
      [
        [`10s kill ${APP_ID}`],
        [
          `10s inspect -f {{.State.Status}} ${APP_ID}`,
          `10s inspect -f {{.State.Status}} ${DB_ID}`,
        ],
        [`container ${DB_ID} is paused and stays as it is`],
        ['db'],
      ],
    );
  });

  it('F-0417 AC-4, BR-12: a Compose connection whose action is none runs no docker command', async () => {
    const world = project([['app', APP_ID]]);
    const {registry, advance, runs} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app'], {
      containerId: APP_ID,
      action: 'none',
    });
    registry.leasesChanged([]);
    await advance(10 * CHECK_MILLISECONDS);
    deepStrictEqual(runs, []);
  });

  it('F-0417 AC-13, AC-63, AC-59: a service outside the scope, a depends_on one or one started by hand, stays running', async () => {
    deepStrictEqual(
      await runningAfter(
        [
          ['app', APP_ID],
          ['db', DB_ID],
          ['hand', 'h1'],
        ],
        [['app']],
        [[]],
      ),
      [['db', 'hand']],
    );
  });

  it('F-0417 AC-16, AC-38: the close of one of two connections of a project stops nothing, and the last close stops every container', async () => {
    deepStrictEqual(
      await runningAfter(
        APP_AND_DB,
        [
          ['app', 'db'],
          ['app', 'db'],
        ],
        [[1], []],
      ),
      [['app', 'db'], []],
    );
  });

  it('F-0417 AC-39, AC-40: with disjoint scopes each close stops its own service only', async () => {
    deepStrictEqual(
      await runningAfter(APP_AND_DB, [['app'], ['db']], [[2], []]),
      [['db'], []],
    );
  });

  /** Three services, a window of all three and one of two of them, closed in the order of `steps`. */
  function threeServices(steps: ReadonlyArray<readonly number[]>) {
    return runningAfter(
      [
        ['py', 'p1'],
        ['node', 'n1'],
        ['db', DB_ID],
      ],
      [
        ['py', 'node', 'db'],
        ['py', 'node'],
      ],
      steps,
    );
  }

  it('F-0417 AC-48: the first close stops the service only it ran, and the last close stops what the first one skipped', async () => {
    deepStrictEqual(await threeServices([[2], []]), [['node', 'py'], []]);
  });

  it('F-0417 AC-49: when the smaller scope closes first nothing stops, and the last close stops all three', async () => {
    deepStrictEqual(await threeServices([[1], []]), [['db', 'node', 'py'], []]);
  });

  it('F-0417 AC-53: a container an attach window holds stays up through both closes, and the last close stops it with the rest', async () => {
    const world = project([
      ['app', APP_ID],
      ['db', DB_ID],
      ['web', 'w1'],
    ]);
    const {registry, advance} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app', 'db']);
    composeConnect(registry, 2, 'b', ['web', 'app']);
    connect(registry, 3, 'attached', OTHER_IDENTITY, {
      containerId: DB_ID,
      action: 'none',
    });
    const seen: string[][] = [];
    for (const live of [[2, 3], [2], []]) {
      registry.leasesChanged(live);
      await advance(CHECK_MILLISECONDS);
      seen.push(world.running());
    }
    deepStrictEqual(seen, [['app', 'db', 'web'], ['app', 'db', 'web'], []]);
  });

  /** A closing window of `app` and `db`, an attach window on the container `held`, and a second window of `db` alone. */
  async function attachScene(held: string): Promise<string[][]> {
    const world = project(APP_AND_DB);
    const {registry, advance} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app', 'db']);
    connect(registry, 2, 'attached', OTHER_IDENTITY, {
      containerId: held,
      action: 'none',
    });
    composeConnect(registry, 3, 'c', ['db']);
    const seen: string[][] = [];
    for (const live of [[2, 3], [3], []]) {
      registry.leasesChanged(live);
      await advance(CHECK_MILLISECONDS);
      seen.push(world.running());
    }
    return seen;
  }

  /** The services running after window 1's close, and after window 2's close that follows it. */
  async function runningAfterEach(
    world: ReturnType<typeof project>,
    registry: ShutdownRegistry,
    advance: (milliseconds: number) => Promise<void>,
  ): Promise<string[][]> {
    const seen: string[][] = [];
    for (const live of [[2], []]) {
      registry.leasesChanged(live);
      await advance(CHECK_MILLISECONDS);
      seen.push(world.running());
    }
    return seen;
  }

  it('F-0417 AC-15, BR-7: an attach window on the primary and a window whose scope names db keep both up; the project’s last close stops what was left', async () => {
    deepStrictEqual(await attachScene(APP_ID), [
      ['app', 'db'],
      ['app', 'db'],
      [],
    ]);
  });

  it('F-0417 AC-15, BR-7: an attach window on the primary keeps the primary up while the close kills every other container of the scope, and the attach window’s later close stops nothing', async () => {
    const world = project(APP_AND_DB);
    const {registry, advance} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app', 'db'], {containerId: APP_ID});
    connect(registry, 2, 'attached', OTHER_IDENTITY, {
      containerId: APP_ID,
      action: 'none',
    });
    deepStrictEqual(await runningAfterEach(world, registry, advance), [
      ['app'],
      ['app'],
    ]);
  });

  it('F-0417 AC-15: the project’s containers are listed with their whole ids, as the windows tell them, so a window’s container is told from the rest', async () => {
    const world = project(APP_AND_DB);
    const asked: string[][] = [];
    const {registry, advance} = scene(argv => {
      asked.push([...argv]);
      return world.answer(argv);
    });
    composeConnect(registry, 1, 'a', ['app', 'db']);
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    const listings = asked.filter(argv => argv[0] === 'ps');
    deepStrictEqual(
      [
        listings.length > 0,
        listings.every(argv => argv.includes('--no-trunc')),
      ],
      [true, true],
    );
  });

  it('F-0417 AC-15: an attach window on a container that is not the primary keeps only that container up', async () => {
    deepStrictEqual(await attachScene(DB_ID), [['db'], ['db'], []]);
  });

  it('F-0417 BR-7: a second window on the same primary service keeps the primary up while the first close kills db, and the last close kills the primary', async () => {
    const world = project(APP_AND_DB);
    const {registry, advance} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app', 'db'], {containerId: APP_ID});
    composeConnect(registry, 2, 'b', ['app'], {containerId: APP_ID});
    deepStrictEqual(await runningAfterEach(world, registry, advance), [
      ['app'],
      [],
    ]);
  });

  /** The services running after a window of `app` and `db` ends while a reloaded window of the same folder, on `engine`, has not yet said which project it holds. */
  async function reloadedAfter(engine: typeof ENGINE): Promise<string[]> {
    const world = project(APP_AND_DB);
    const {registry, advance} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app', 'db']);
    void registry.register(2, {
      type: 'register',
      connectionId: 'reloaded',
      identity: {
        hostPath: '/home/user/a',
        configFile: '/home/user/a/devcontainer.json',
      },
      engine,
    });
    registry.leasesChanged([2]);
    await advance(CHECK_MILLISECONDS);
    return world.running();
  }

  it('F-0417 AC-24, BR-7: a reloaded window of the same folder and configuration on the same engine holds the project before it says which, so the old connection’s end stops nothing', async () => {
    deepStrictEqual(await reloadedAfter(ENGINE), ['app', 'db']);
  });

  it('F-0417 BR-7: a window of the same folder on another engine holds nothing of this one', async () => {
    deepStrictEqual(
      await reloadedAfter({
        dockerPath: 'docker',
        environment: {DOCKER_HOST: 'ssh://far'},
      }),
      [],
    );
  });

  it('F-0417 AC-18: a connection whose action is none still counts as using its services', async () => {
    const world = project([['app', APP_ID]]);
    const {registry, advance} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app'], {
      containerId: APP_ID,
      action: 'none',
    });
    composeConnect(registry, 2, 'b', ['app'], {containerId: APP_ID});
    registry.leasesChanged([1]);
    await advance(3 * CHECK_MILLISECONDS);
    deepStrictEqual(world.running(), ['app']);
  });

  it('F-0417 AC-52, BR-8: a connection that ended does not count, and its own obligation runs at its end', async () => {
    const world = project(APP_AND_DB);
    const {registry, advance} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app', 'db']);
    composeConnect(registry, 2, 'b', ['app', 'db']);
    registry.leave({type: 'leave', connectionId: 'b'});
    await advance(CHECK_MILLISECONDS);
    const afterLost = world.running();
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual([afterLost, world.running()], [['app', 'db'], []]);
  });

  it('F-0417 BR-7: a service a close skipped is stopped at the last close even when its container was recreated, and a project of another engine does not count', async () => {
    const world = project(APP_AND_DB);
    const {registry, advance} = scene(world.answer);
    composeConnect(registry, 1, 'a', ['app', 'db']);
    composeConnect(registry, 2, 'b', ['app'], {
      engine: {dockerPath: 'docker', environment: {DOCKER_HOST: 'ssh://far'}},
    });
    composeConnect(registry, 3, 'c', ['db']);
    registry.leasesChanged([1, 3]);
    await advance(CHECK_MILLISECONDS);
    const afterB = world.running();
    world.recreate('db', NEW_DB_ID);
    registry.leasesChanged([1]);
    await advance(CHECK_MILLISECONDS);
    const afterC = world.running();
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual([afterB, afterC, world.running()], [['db'], ['db'], []]);
  });

  it('F-0417 BR-10, BR-11, AC-64: a failing listing or kill is one log line each and is not tried again', async () => {
    const failing = scene(argv =>
      argv[0] === 'ps' ? {status: 1, stdout: ''} : {status: 0, stdout: ''},
    );
    composeConnect(failing.registry, 1, 'a', ['app']);
    failing.registry.leasesChanged([]);
    await failing.advance(10 * CHECK_MILLISECONDS);
    const killing = scene(argv =>
      argv[0] === 'ps'
        ? {status: 0, stdout: `${listedIds(argv, [APP_ID])}\tapp`}
        : {status: 125, stdout: ''},
    );
    composeConnect(killing.registry, 1, 'a', ['app']);
    killing.registry.leasesChanged([]);
    await killing.advance(10 * CHECK_MILLISECONDS);
    deepStrictEqual(
      [failing.logs, failing.runs.length, killing.logs, killing.runs.length],
      [
        ['docker ps for the project proj failed with status 1'],
        1,
        [`docker kill ${APP_ID} failed with status 125`],
        2,
      ],
    );
  });

  it('F-0417 AC-9, BR-4: an image connection still stops with docker stop, and a Compose message for an unknown connection is refused', async () => {
    const {registry, advance, runs} = scene();
    connect(registry, 1, 'a', IDENTITY, STOP);
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(
      [
        runs,
        registry.setCompose({
          type: 'compose',
          connectionId: 'nobody',
          compose: {project: 'proj', service: 'app', scope: ['app']},
        }),
      ],
      [
        [`10s stop ${COFFEE_ID}`],
        {accepted: false, problem: 'unknown connection'},
      ],
    );
  });

  it('F-0417 AC-44 (c163-non-owning): a connection that does not own stops nothing when it ends, and while it lives another connection to the same container stops nothing either', async () => {
    const alone = scene();
    void alone.registry.register(1, {
      type: 'register',
      connectionId: 'attached',
      identity: {containerName: 'web'},
      engine: ENGINE,
      owning: false,
    });
    alone.registry.setContainer({
      type: 'container',
      connectionId: 'attached',
      containerId: COFFEE_ID,
      action: 'none',
    });
    alone.registry.leasesChanged([]);
    await alone.advance(10 * CHECK_MILLISECONDS);
    const shared = scene();
    connect(shared.registry, 1, 'owner', IDENTITY, STOP);
    void shared.registry.register(2, {
      type: 'register',
      connectionId: 'attached',
      identity: {containerName: 'web'},
      engine: ENGINE,
      owning: false,
    });
    shared.registry.setContainer({
      type: 'container',
      connectionId: 'attached',
      containerId: COFFEE_ID,
      action: 'none',
    });
    shared.registry.leasesChanged([2]);
    await shared.advance(CHECK_MILLISECONDS);
    deepStrictEqual([alone.runs, shared.runs], [[], []]);
  });

  it('F-0417 AC-14 (c163-non-owning-end-part): the owner stops the container when the non-owning connection has gone too', async () => {
    const {registry, advance, runs} = scene();
    connect(registry, 1, 'owner', IDENTITY, STOP);
    void registry.register(2, {
      type: 'register',
      connectionId: 'attached',
      identity: {containerName: 'web'},
      engine: ENGINE,
      owning: false,
    });
    registry.setContainer({
      type: 'container',
      connectionId: 'attached',
      containerId: COFFEE_ID,
      action: 'none',
    });
    registry.leasesChanged([]);
    await advance(CHECK_MILLISECONDS);
    deepStrictEqual(runs, [`10s stop ${COFFEE_ID}`]);
  });
});

describe('the shutdown registry, a register while a stop runs (card #2645)', () => {
  /** A registry whose `docker stop` ends only when the test says, with its timers fired by hand. */
  function heldStop() {
    const timers: Array<() => void> = [];
    const stop = {end: (): void => undefined};
    const runs: string[] = [];
    const registry = createShutdownRegistry({
      runDocker: (engine, argv) => {
        if (argv[0] !== 'inspect') {
          runs.push(argv.join(' '));
        }
        return argv[0] === 'stop'
          ? new Promise<DockerResult>(resolve => {
              stop.end = () => {
                resolve({status: 0, stdout: ''});
              };
            })
          : Promise.resolve({status: 0, stdout: ''});
      },
      setTimer: (milliseconds, callback) => {
        timers.push(callback);
        return () => undefined;
      },
      logLine: () => undefined,
      logDecision: () => undefined,
    });
    /** Ends connection `a` and fires its check, which starts the stop of c0ffee0000000000000000000000000000000000000000000000000000000000 and holds it. */
    async function stopStarted(): Promise<void> {
      connect(registry, 1, 'a', IDENTITY, STOP);
      registry.leave({type: 'leave', connectionId: 'a'});
      for (const timer of timers.splice(0)) {
        timer();
      }
      await new Promise(resolve => setImmediate(resolve));
    }
    return {
      registry,
      runs,
      stopStarted,
      endStop: () => {
        stop.end();
      },
    };
  }

  it('F-0417 BR-5, F-0701 AC-14: a register for the identity whose container is being stopped is answered once the stop has ended', async () => {
    const {registry, runs, stopStarted, endStop} = heldStop();
    await stopStarted();
    let answered = false;
    const reply = Promise.resolve(
      registry.register(2, {
        type: 'register',
        connectionId: 'b',
        identity: IDENTITY,
        engine: ENGINE,
      }),
    ).then(given => {
      answered = true;
      return given;
    });
    await new Promise(resolve => setImmediate(resolve));
    const beforeEnd = answered;
    endStop();
    deepStrictEqual(
      [runs, beforeEnd, await reply],
      [[`stop ${COFFEE_ID}`], false, {accepted: true}],
    );
  });

  it('F-0417 BR-5: a register for another identity while a stop runs is answered at once', async () => {
    const {registry, stopStarted, endStop} = heldStop();
    await stopStarted();
    const reply = registry.register(2, {
      type: 'register',
      connectionId: 'b',
      identity: OTHER_IDENTITY,
      engine: ENGINE,
    });
    endStop();
    deepStrictEqual(reply, {accepted: true});
  });
});
