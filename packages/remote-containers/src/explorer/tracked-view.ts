/**
 * @fileoverview What the views of the Remote Explorer that list the engine's objects share: one rebuild at a time, the
 * Docker events that run while the view is visible, and the reads again after a change of the engine, of the Docker
 * program or of the workspace's trust.
 */

import type {Logger} from 'lib-log';
import type {HeldConnection} from '../connect/connector.ts';
import {dockerConnectionOf} from './docker-connection.ts';
import type {ContainerEventsSource} from './targets-events.ts';

/** The tree view the editor made. */
export interface EditorTreeView {
  onDidChangeVisibility(listener: (visible: boolean) => void): {
    dispose(): void;
  };
  dispose(): void;
}

/** What the sharing needs of the view's surroundings. */
export interface TrackedPorts {
  /** The Docker events of the window, shared with the other views. */
  events: ContainerEventsSource;
  /** The connection the window holds, from the connector. */
  held(): HeldConnection | undefined;
  /** Calls the listener when the effective engine changes; the watch behind it runs only while there is a listener. */
  onEngineChange(listener: () => void): {dispose(): void};
  /** Calls the listener when `dev.containers.dockerPath` changes. */
  onDockerPathChange(listener: () => void): {dispose(): void};
  /** Calls the listener when the window's workspace is granted trust. */
  onTrustGranted(listener: () => void): {dispose(): void};
  logger: Logger;
}

/** A view kept current. */
export interface Tracked<Result> {
  /** Ends when the view is disposed. */
  signal: AbortSignal;
  /** Rebuilds now, or joins the rebuild that is running. */
  rebuild: () => Promise<Result>;
  /** Rebuilds for a change that has been made: a rebuild that is running may have read before it, so another follows. */
  changed: () => Promise<Result>;
  /** Registers a listener of the editor for the rows that were replaced. */
  onDidChangeTreeData: (listener: () => void) => {dispose(): void};
  /** Calls every registered listener. */
  fire: () => void;
  /** Follows the tree view's visibility, and the changes of the engine, the Docker program and the trust. */
  follow: (treeView: EditorTreeView) => void;
  dispose: () => void;
}

/**
 * The view called `name` in the log, whose rows `build` makes; the first build is the caller's. A build gets the
 * cancellation of its own run: it ends when the view is disposed, and when a change of `dev.containers.dockerPath`
 * supersedes the run, which a build that is hung on the old program must not outlast.
 */
export function trackedOf<Result>(
  ports: TrackedPorts,
  name: string,
  build: (cancellation: AbortSignal) => Promise<Result>,
): Tracked<Result> {
  const listeners = new Set<() => void>();
  const stopping = new AbortController();
  let run = new AbortController();
  /** The number of the latest rebuild or supersession: a rebuild that is no longer the latest leaves `reading` alone. */
  let sequence = 0;
  stopping.signal.addEventListener('abort', () => {
    run.abort();
  });
  let reading: Promise<Result> | undefined;
  let visible = false;
  let engineChange: {dispose(): void} | undefined;
  let subscriptions: Array<{dispose(): void}> = [];
  let followed: EditorTreeView | undefined;

  const events = ports.events.watch(() => rebuild());

  /** Whether a change came while a rebuild ran, which the rebuild may have read before. */
  let changedWhileReading = false;

  function rebuild(): Promise<Result> {
    if (reading !== undefined) {
      return reading;
    }
    const cancellation = run.signal;
    sequence += 1;
    const mine = sequence;
    const started = (async () => {
      try {
        let result = await build(cancellation);
        while (changedWhileReading && !cancellation.aborted) {
          changedWhileReading = false;
          result = await build(cancellation);
        }
        if (visible && !stopping.signal.aborted) {
          events.start();
        }
        return result;
      } finally {
        if (sequence === mine) {
          reading = undefined;
        }
      }
    })();
    reading = started;
    return started;
  }

  function rebuildLogged(): void {
    rebuild().catch((caught: unknown) => {
      ports.logger.error(
        `the ${name} view could not be rebuilt: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    });
  }

  /** The window may have another engine now: the events start again and the rows are read again, unless it holds one. */
  function engineMayHaveChanged(): void {
    if (dockerConnectionOf(ports.held()) !== undefined) {
      return;
    }
    events.stop();
    const stale = reading;
    if (stale === undefined) {
      rebuildLogged();
    } else {
      stale.then(rebuildLogged, rebuildLogged);
    }
  }

  /** The Docker program changed: the run that reads with the old one is ended, and the rows are read again at once. */
  function dockerPathChanged(): void {
    if (dockerConnectionOf(ports.held()) !== undefined) {
      return;
    }
    events.stop();
    run.abort();
    run = new AbortController();
    if (stopping.signal.aborted) {
      run.abort();
    }
    sequence += 1;
    reading = undefined;
    changedWhileReading = false;
    rebuildLogged();
  }

  return {
    signal: stopping.signal,
    rebuild,
    changed: () => {
      changedWhileReading = reading !== undefined;
      return rebuild();
    },
    onDidChangeTreeData: listener => {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    fire: () => {
      listeners.forEach(listener => {
        listener();
      });
    },
    follow: treeView => {
      followed = treeView;
      subscriptions = [
        treeView.onDidChangeVisibility(isVisible => {
          visible = isVisible;
          if (isVisible) {
            events.start();
            rebuildLogged();
            // A switch of the Docker context is followed only while the view is shown.
            engineChange ??= ports.onEngineChange(engineMayHaveChanged);
          } else {
            events.stop();
            engineChange?.dispose();
            engineChange = undefined;
          }
        }),
        ports.onDockerPathChange(dockerPathChanged),
        ports.onTrustGranted(engineMayHaveChanged),
      ];
    },
    dispose: () => {
      if (stopping.signal.aborted) {
        return;
      }
      stopping.abort();
      events.stop();
      engineChange?.dispose();
      subscriptions.forEach(subscription => {
        subscription.dispose();
      });
      followed?.dispose();
      listeners.clear();
    },
  };
}
