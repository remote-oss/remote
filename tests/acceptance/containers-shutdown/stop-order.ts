/**
 * @fileoverview A container's lifecycle in the engine's own clock: a row that compares the engine's event times with
 * the harness's clock fails a correct product when the engine's clock is not the harness's (a Windows engine in its own
 * virtual machine), so the boundary and the events are both read from the engine.
 */

/** One event Docker gave a container, with its time in milliseconds of the engine's clock. */
export interface TimedEvent {
  action: string;
  time: number;
}

/** The engine's clock in milliseconds from Docker's `SystemTime` (RFC 3339, nanoseconds), or a thrown error. */
export function engineMillisecondsOf(systemTime: string): number {
  const time = Date.parse(systemTime.trim().replace(/(\.\d{3})\d+/u, '$1'));
  if (Number.isNaN(time)) {
    throw new Error(`the engine gave no time: ${JSON.stringify(systemTime)}`);
  }
  return time;
}

/** The events of Docker's `{{.TimeNano}} {{.Action}}` lines, each with its time in milliseconds. */
export function timedEventsOf(lines: string): TimedEvent[] {
  return lines
    .split('\n')
    .filter(line => /^\d+ \S/u.test(line))
    .map(line => {
      const [nanoseconds = '0', ...action] = line.split(' ');
      return {
        action: action.join(' '),
        time: Number(BigInt(nanoseconds) / 1_000_000n),
      };
    });
}

/** Whether `action` ends or starts a container: the kill, the stop, the die and the start. */
export function isLifecycleAction(action: string): boolean {
  return ['kill', 'stop', 'die', 'start'].includes(action);
}

/**
 * Whether the container was stopped and then started once, from `sinceMilliseconds` on, both in the engine's clock:
 * a `die`, then exactly one `start`, which is the last of its kill, stop, die and start events.
 */
export function stoppedThenStartedOnce(
  events: readonly TimedEvent[],
  sinceMilliseconds: number,
): boolean {
  const actions = events
    .filter(
      each => each.time >= sinceMilliseconds && isLifecycleAction(each.action),
    )
    .map(each => each.action);
  return (
    actions.filter(action => action === 'start').length === 1 &&
    actions.includes('die') &&
    actions.indexOf('die') < actions.indexOf('start') &&
    actions.at(-1) === 'start'
  );
}
