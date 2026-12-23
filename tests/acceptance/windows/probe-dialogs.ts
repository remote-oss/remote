/**
 * @fileoverview Probe only, never merged (#5671): mocha root hooks of the trust launches that read every page's open
 * dialog every 150 ms while the launch's rows run, and append each change to `<run>/<label>/probe-dialogs.log`, one
 * JSON line with its time: the page's id and title, and the dialog's message, detail and buttons in order, or `null`
 * when the page's dialog closed. A page that is gone is written once as `gone`.
 */

import {appendFileSync} from 'node:fs';
import path from 'node:path';
import {dialogsByPage, rendererAvailable} from './renderer.ts';

/** How long the probe waits between two reads of the pages. */
const POLL_MILLISECONDS = 150;

/** The probe's state: whether it runs, and each page's last reading by its id. */
const probe = {
  running: false,
  last: new Map<string, string>(),
  errors: new Set<string>(),
};

/** The probe's file, beside the launch's agent folder. */
function probeFile(): string {
  const pids = process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS ?? '';
  return path.join(path.dirname(path.dirname(pids)), 'probe-dialogs.log');
}

/** Appends one line with its times; a probe never fails the launch, so a line that cannot be written is dropped. */
function write(line: Record<string, unknown>): void {
  const now = Date.now();
  try {
    appendFileSync(
      probeFile(),
      `${JSON.stringify({time: now, isoTime: new Date(now).toISOString(), ...line})}\n`,
    );
  } catch {
    // the probe's record is lost, and the rows run on
  }
}

/** One read of every page, written where it changed. */
async function readOnce(): Promise<void> {
  if (!rendererAvailable()) {
    return;
  }
  const seen = new Set<string>();
  for (const each of await dialogsByPage()) {
    seen.add(each.page);
    if (each.dialog === undefined) {
      continue;
    }
    const reading = JSON.stringify({title: each.title, dialog: each.dialog});
    if (probe.last.get(each.page) !== reading) {
      probe.last.set(each.page, reading);
      write({page: each.page, title: each.title, dialog: each.dialog});
    }
  }
  for (const page of [...probe.last.keys()].filter(known => !seen.has(known))) {
    probe.last.delete(page);
    write({page, gone: true});
  }
}

/** Reads until the hooks stop it; a read that fails is written once per message. */
async function poll(): Promise<void> {
  while (probe.running) {
    await readOnce().catch((caught: unknown) => {
      const message = caught instanceof Error ? caught.message : String(caught);
      if (!probe.errors.has(message)) {
        probe.errors.add(message);
        write({error: message});
      }
    });
    await new Promise<void>(resolve => {
      setTimeout(resolve, POLL_MILLISECONDS).unref();
    });
  }
}

/** The root hooks, in the form mocha's root-hook plugins take. */
export const mochaHooks = {
  beforeAll(): void {
    probe.running = true;
    write({started: true, file: probeFile()});
    void poll();
  },
  afterAll(): void {
    probe.running = false;
    write({stopped: true});
  },
};
