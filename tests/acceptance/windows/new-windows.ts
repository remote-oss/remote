/**
 * @fileoverview Which of the open windows an attach opened. A window is named for its folder, and a name is given
 * again once the window that held it has closed, so a window the attach opens can carry a name the launch has seen
 * before (an attach file whose `workspaceFolder` is `/root` opens a window named `root` each time); a name that is
 * not among the names seen is not the only sign of a new window (#4802).
 */

/**
 * The names in `open` of the windows an attach opened: those whose name is not among `before`, the names seen before
 * the attach, and those that were not open when the attach began (`openAtStart`), whose name an earlier, closed window
 * held, and those whose name holds more live incarnations than at the start (`holdsMore`), the name of a window whose
 * page is gone and whose agent never deactivated. A window that was open at the start and only reloaded keeps its name and is not new.
 */
export function newlyOpenWindows(
  open: readonly string[],
  before: readonly string[],
  openAtStart: readonly string[],
  holdsMore: (name: string) => boolean = () => false,
): string[] {
  return open.filter(
    name =>
      !before.includes(name) || !openAtStart.includes(name) || holdsMore(name),
  );
}

/**
 * How many incarnations of a window's name are live by its `events`: its activations less its deactivations. A reload
 * deactivates and activates, so it leaves the number as it was; a window that takes the name of one whose page is gone
 * and whose agent never deactivated raises it (#5587).
 */
export function liveIncarnationsOf(
  events: ReadonlyArray<{event: string}>,
): number {
  return (
    events.filter(each => each.event === 'activated').length -
    events.filter(each => each.event === 'deactivated').length
  );
}

/**
 * The `activated` and `deactivated` events of the window named `name` among its `events`, as one line each in the order
 * they came: the name, the event and its time of day in UTC to the millisecond. A name whose activations do not outnumber
 * its deactivations is not open; the times say which incarnation of a name came when.
 */
export function activationLines(
  name: string,
  events: ReadonlyArray<{event: string; time: number}>,
): string[] {
  return events
    .filter(each => each.event === 'activated' || each.event === 'deactivated')
    .map(
      each =>
        `${name} ${each.event} ${new Date(each.time).toISOString().slice(11, 23)}`,
    );
}
