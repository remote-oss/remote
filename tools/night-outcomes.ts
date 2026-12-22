/**
 * @fileoverview night-outcomes: the reds of a scheduled run of ci.yml, read from the records its parts upload (#4706).
 *
 * Each launch of a part leaves a record in the outcomes folder (known-reds.ts, `REMOTE_OSS_OUTCOMES_FOLDER`): its label,
 * its kind, its exit code and, for a plain launch, its outcome. The nightly judge (tools/nightly-judge.ts) files the
 * reds, and the pre-release plan (tools/prerelease-night.ts) builds a night's commit only when each red is a listed known
 * red (ADR-0017, decision 2); both read a night here, so they read it the same way. The pre-release plan loads this
 * file, so it has code owners (.github/CODEOWNERS).
 */

import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import type {LaunchOutcome} from './known-reds.ts';

/** The platform of the night's client: ci.yml runs on linux, so only a linux entry of the list names a row of it. */
export const NIGHT_PLATFORM = 'linux';

/** What a launch of a part leaves in the outcomes folder. */
export interface LaunchRecord {
  label: string;
  kind?: string;
  exitCode: number;
  outcome?: LaunchOutcome;
}

/** A red of the night: a row of a launch, or a launch (no file and no title) that left no row to judge. */
export interface Red {
  launch: string;
  file?: string;
  title?: string;
  message: string;
}

/** A record when `value` is one, otherwise nothing. */
function recordOf(value: unknown): LaunchRecord | undefined {
  const record = value as Partial<LaunchRecord> | null;
  return record !== null &&
    typeof record === 'object' &&
    typeof record.label === 'string' &&
    typeof record.exitCode === 'number'
    ? (record as LaunchRecord)
    : undefined;
}

/** Every launch record in `folder` and its subfolders (one per downloaded artifact); unreadable files are skipped. */
export function readRecords(folder: string): LaunchRecord[] {
  return readdirSync(folder, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .flatMap(entry => {
      try {
        const record = recordOf(
          JSON.parse(
            readFileSync(path.join(entry.parentPath, entry.name), 'utf8'),
          ),
        );
        return record === undefined ? [] : [record];
      } catch {
        return [];
      }
    });
}

/** The reds of the night's records: each failed row, or the launch itself when it failed and left no row to judge. */
export function redsOf(records: readonly LaunchRecord[]): Red[] {
  return records.flatMap((record): Red[] => {
    if (record.exitCode === 0) {
      return [];
    }
    const outcome = record.outcome;
    const hook = outcome?.failures.find(failure => failure.kind === 'hook');
    const reason =
      outcome === undefined
        ? `the launch failed (exit code ${String(record.exitCode)}) and left no outcome`
        : !outcome.ended
          ? 'the launch failed before its run ended'
          : hook !== undefined
            ? `a hook failed: ${hook.title}: ${hook.message}`
            : outcome.failures.length === 0
              ? `the launch failed (exit code ${String(record.exitCode)}) with no failed row`
              : undefined;
    if (reason !== undefined || outcome === undefined) {
      return [{launch: record.label, message: String(reason)}];
    }
    return outcome.failures.map(failure => ({
      launch: record.label,
      file: failure.file,
      title: failure.title,
      message: failure.message,
    }));
  });
}
