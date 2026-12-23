/**
 * @fileoverview The conformance replay workflow's scripts: the case names of a recorded suite that are valid on the
 * platform of the machine that lists them, split into shards; the shards' summaries merged into one verdict; and the
 * check that the VS Code the workflow pins is the one the suite was recorded on; and the transcripts of a shard's
 * failing cases.
 *
 * usage: node tools/conformance-shards.ts list <suite tests/conformance> <shards> <pinned VS Code version> <feature>...
 *          prints {"shards": [[names], ...], "count": n, "platform": p} as JSON (the replay matrix), where p is this
 *          machine's platform, and writes to stderr a line for each key a case repeats within one mapping
 *        node tools/conformance-shards.ts merge <folder holding one results folder per shard>
 *          prints the merged table as Markdown; exit 1 when any case failed or was not comparable, or a shard was cut
 *        node tools/conformance-shards.ts transcripts <shard's results folder> <runner's work folder> <out folder>
 *          copies each failing case's transcript to <out folder>/<case>.json and prints a line for each; writes to
 *          stderr a line for each transcript that is missing
 */
import {copyFileSync, mkdirSync, readdirSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {isMap, parse, parseDocument, visit} from 'yaml';
import {isMainModule} from './repository.ts';

/** The platforms of Linux machines by Node's name of their architecture, as the runner names them by `uname -m`. */
const PLATFORM_OF_ARCH: ReadonlyMap<string, string> = new Map([
  ['x64', 'linux/x86_64'],
  ['arm64', 'linux/arm64'],
]);

/** The platform of a Linux machine of architecture `arch` (Node's name): a recorded case counts on it only for it. */
export function platformOfArch(arch: string): string {
  return PLATFORM_OF_ARCH.get(arch) ?? `linux/${arch}`;
}

/** What the workflow reads of a recorded case. */
export interface SuiteCase {
  readonly name: string;
  readonly status: string | undefined;
  readonly platforms: readonly string[];
  readonly vscodeVersion: string | undefined;
}

/** The platforms a case's expect is valid for: `recorded.platform` plus each platform `recorded.confirmed` lists. */
export function casePlatforms(recorded: unknown): string[] {
  if (typeof recorded !== 'object' || recorded === null) {
    return [];
  }
  const record = recorded as {platform?: unknown; confirmed?: unknown};
  const platforms: string[] =
    typeof record.platform === 'string' ? [record.platform] : [];
  const confirms: unknown[] = Array.isArray(record.confirmed)
    ? record.confirmed
    : [];
  for (const confirm of confirms) {
    const platform = (confirm as {platform?: unknown} | null)?.platform;
    if (typeof platform === 'string' && !platforms.includes(platform)) {
      platforms.push(platform);
    }
  }
  return platforms;
}

/** The keys `text` repeats within one of its mappings, each once: a mapping's own before those of the ones in it. */
export function repeatedKeys(text: string): string[] {
  const repeated = new Set<string>();
  visit(parseDocument(text, {uniqueKeys: false}), (nodeKey, node) => {
    if (isMap(node)) {
      const seen = new Set<string>();
      for (const pair of node.items) {
        const name = String(pair.key);
        if (seen.has(name)) {
          repeated.add(name);
        }
        seen.add(name);
      }
    }
  });
  return [...repeated];
}

/**
 * The cases of `feature` in a suite's `tests/conformance` folder, in name order. A key that a case repeats within one
 * mapping keeps its last value, as the runner's YAML reader (PyYAML's `safe_load`) keeps it, and `warn` gets a line
 * that names the file and the key, so the replay's log shows the repeat.
 */
export function readCases(
  suite: string,
  feature: string,
  warn: (text: string) => void,
): SuiteCase[] {
  const folder = join(suite, 'suite', feature);
  return readdirSync(folder)
    .filter(file => file.endsWith('.yaml'))
    .sort()
    .map(file => {
      const text = readFileSync(join(folder, file), 'utf8');
      for (const repeated of repeatedKeys(text)) {
        warn(
          `${join('suite', feature, file)} repeats the key "${repeated}": its last value is read, as the runner reads it\n`,
        );
      }
      const parsed = (parse(text, {uniqueKeys: false}) ?? {}) as {
        id?: string;
        status?: string;
        recorded?: {vscode_version?: string};
      };
      return {
        name: parsed.id ?? file.slice(0, -'.yaml'.length),
        status: parsed.status,
        platforms: casePlatforms(parsed.recorded),
        vscodeVersion: parsed.recorded?.vscode_version,
      };
    });
}

/** The names the runners replay: recorded or flaky cases valid on `platform`; the others are not-applicable. */
export function replayable(
  cases: readonly SuiteCase[],
  platform: string,
): string[] {
  return cases
    .filter(
      suiteCase =>
        (suiteCase.status === 'recorded' || suiteCase.status === 'flaky') &&
        suiteCase.platforms.includes(platform),
    )
    .map(suiteCase => suiteCase.name)
    .sort();
}

/** `names` dealt round-robin into `count` shards, in name order; no names gives one empty shard. */
export function shard(names: readonly string[], count: number): string[][] {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(
      `shards must be a whole number of at least 1: ${String(count)}`,
    );
  }
  if (names.length === 0) {
    return [[]];
  }
  const shards: string[][] = Array.from(
    {length: Math.min(count, names.length)},
    () => [],
  );
  [...names]
    .sort()
    .forEach((name, index) => shards[index % shards.length]?.push(name));
  return shards;
}

/** Throws unless every case in `names` was recorded on `pinned`, the workflow's VS Code. */
export function checkVscodePin(
  cases: readonly SuiteCase[],
  names: readonly string[],
  pinned: string,
): void {
  const versions = new Set(
    cases
      .filter(suiteCase => names.includes(suiteCase.name))
      .map(suiteCase => suiteCase.vscodeVersion ?? 'none'),
  );
  if ([...versions].some(version => version !== pinned)) {
    throw new Error(
      `the workflow pins VS Code ${pinned}, the suite's cases were recorded on ${[...versions].sort().join(', ')}`,
    );
  }
}

/** One case's outcome in a shard's `summary.json`. */
export interface CaseOutcome {
  readonly result: string;
  readonly reason?: string | null;
  /** The settings the package's identity gave the slot that the case's expect reads: never compared, so named. */
  readonly readsIdentity?: readonly string[];
}

/** Where the runner names, in a case's outcome, the identity's settings its expect reads. */
const READS_IDENTITY = 'reads_identity_settings';

/** A case's outcome as the runner writes it, in `summary.json` or in the case's own result file. */
export function outcomeOf(
  written: Readonly<Record<string, unknown>>,
): CaseOutcome {
  const result = written.result;
  const reason = written.reason;
  const read = written[READS_IDENTITY];
  return {
    result: typeof result === 'string' ? result : 'fail',
    reason: typeof reason === 'string' ? reason : null,
    ...(Array.isArray(read) && read.length > 0
      ? {readsIdentity: read.map(String)}
      : {}),
  };
}

/**
 * One shard's `summary.json`, as the runner writes it at the shard's end; or, for a shard its job's time limit cut,
 * the outcomes of its cases' own result files and `cutFolder`, its folder.
 */
export interface ShardSummary {
  readonly cases: Readonly<Record<string, CaseOutcome>>;
  readonly cutFolder?: string;
}

/** A failed or not-comparable case and its first difference. */
export interface FailingCase {
  readonly name: string;
  readonly result: string;
  readonly first: string;
}

/** A case whose expect reads settings the package's identity gave its slot, and those settings. */
export interface IdentityReader {
  readonly name: string;
  readonly keys: readonly string[];
}

/**
 * The merged verdict: counts per feature and result, the failing cases, the cut shards, the cases that read the
 * identity's settings, and whether the run passed.
 */
export interface Merged {
  readonly counts: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly failing: readonly FailingCase[];
  readonly cutShards: readonly string[];
  readonly identityReaders: readonly IdentityReader[];
  readonly passed: boolean;
}

/** The feature a case name belongs to: its leading `F-` and four digits. */
function featureOf(name: string): string {
  return /^F-\d{4}/.exec(name)?.[0] ?? name;
}

/**
 * The shards' summaries merged. `firstDifference` gives a failing case's first mismatch line. A failed or
 * not-comparable case makes the whole run fail, as the runner's own exit rule does, and so does a run where no case
 * applied or a shard was cut: a cut shard's cases after its last finished one never ran.
 */
export function merge(
  summaries: readonly ShardSummary[],
  firstDifference: (name: string) => string,
): Merged {
  const counts: Record<string, Record<string, number>> = {};
  const failing: FailingCase[] = [];
  const identityReaders: IdentityReader[] = [];
  let applied = 0;
  for (const summary of summaries) {
    for (const [name, outcome] of Object.entries(summary.cases)) {
      if (outcome.readsIdentity !== undefined) {
        identityReaders.push({name, keys: outcome.readsIdentity});
      }
      const perFeature = (counts[featureOf(name)] ??= {});
      perFeature[outcome.result] = (perFeature[outcome.result] ?? 0) + 1;
      if (
        outcome.result !== 'not-applicable' &&
        outcome.result !== 'not-comparable'
      ) {
        applied += 1;
      }
      if (outcome.result === 'fail' || outcome.result === 'not-comparable') {
        failing.push({
          name,
          result: outcome.result,
          first: firstDifference(name) || (outcome.reason ?? ''),
        });
      }
    }
  }
  failing.sort((left, right) => left.name.localeCompare(right.name));
  identityReaders.sort((left, right) => left.name.localeCompare(right.name));
  const cutShards = summaries.flatMap(summary =>
    summary.cutFolder === undefined ? [] : [summary.cutFolder],
  );
  return {
    counts,
    failing,
    cutShards,
    identityReaders,
    passed: applied > 0 && failing.length === 0 && cutShards.length === 0,
  };
}

/** The merged verdict as the job summary's Markdown. */
export function markdown(merged: Merged): string {
  const results = ['pass', 'fail', 'not-applicable', 'not-comparable'];
  const lines = [
    `| feature | ${results.join(' | ')} |`,
    `|---|${results.map(() => '---|').join('')}`,
  ];
  for (const feature of Object.keys(merged.counts).sort()) {
    const cells = results.map(result =>
      String(merged.counts[feature]?.[result] ?? 0),
    );
    lines.push(`| ${feature} | ${cells.join(' | ')} |`);
  }
  if (merged.failing.length > 0) {
    lines.push('', '| case | result | first difference |', '|---|---|---|');
    for (const failed of merged.failing) {
      lines.push(
        `| ${failed.name} | ${failed.result} | ${failed.first.replaceAll('|', '\\|').slice(0, 300)} |`,
      );
    }
  }
  if (merged.cutShards.length > 0) {
    lines.push(
      '',
      `**Cut before their end:** ${merged.cutShards.join(', ')}. Their finished cases are counted above; the rest never ran.`,
    );
  }
  if (merged.identityReaders.length > 0) {
    const named = merged.identityReaders.map(
      reader => `${reader.name} (${reader.keys.join(', ')})`,
    );
    lines.push(
      '',
      `**Read the settings the package's identity gave their slot, which are never compared:** ${named.join(', ')}.`,
    );
  }
  lines.push('', merged.passed ? '**Result: pass**' : '**Result: fail**');
  return lines.join('\n');
}

/** A case's own result file, as the runner writes it when the case ends: `F-<feature>-AC<n>-<n>.json`. */
const CASE_FILE = /^F-\d{4}-AC\d+[a-z]?-\d+\.json$/;

/** A shard's results folder: whether the runner wrote its `summary.json`, which a cut shard lacks. */
interface ResultFolder {
  readonly folder: string;
  readonly summarized: boolean;
}

/** Every folder under `root` that holds a `summary.json`, or only its cases' own result files. */
function resultFolders(root: string): ResultFolder[] {
  const entries = readdirSync(root, {withFileTypes: true});
  const below = entries
    .filter(entry => entry.isDirectory())
    .flatMap(entry => resultFolders(join(root, entry.name)));
  if (entries.some(entry => entry.name === 'summary.json')) {
    return [{folder: root, summarized: true}, ...below];
  }
  if (entries.some(entry => CASE_FILE.test(entry.name))) {
    return [{folder: root, summarized: false}, ...below];
  }
  return below;
}

/** A cut shard's summary: its cases' own result files, a file that is not JSON failing its case. */
function cutSummary(root: string, folder: string): ShardSummary {
  const cases: Record<string, CaseOutcome> = {};
  for (const file of readdirSync(folder).filter(name => CASE_FILE.test(name))) {
    try {
      cases[file.slice(0, -5)] = outcomeOf(
        JSON.parse(readFileSync(join(folder, file), 'utf8')) as Record<
          string,
          unknown
        >,
      );
    } catch {
      cases[file.slice(0, -5)] = {
        result: 'fail',
        reason: 'its result file is not JSON',
      };
    }
  }
  return {cases, cutFolder: relative(root, folder)};
}

/** A shard's own `summary.json` in `folder`, each case's outcome as `outcomeOf` reads it. */
function writtenSummary(folder: string): ShardSummary {
  const written = JSON.parse(
    readFileSync(join(folder, 'summary.json'), 'utf8'),
  ) as {cases: Record<string, Record<string, unknown>>};
  return {
    cases: Object.fromEntries(
      Object.entries(written.cases).map(([name, outcome]) => [
        name,
        outcomeOf(outcome),
      ]),
    ),
  };
}

/** The first mismatch line of a case's own result file in `folder`, or empty. */
function firstMismatch(folder: string, name: string): string {
  try {
    const result = JSON.parse(
      readFileSync(join(folder, `${name}.json`), 'utf8'),
    ) as {mismatches?: string[]};
    return result.mismatches?.[0] ?? '';
  } catch {
    return '';
  }
}

/** The shards' results under `root`, merged. */
export function mergeFolder(root: string): Merged {
  const folderOf = new Map<string, string>();
  const summaries = resultFolders(root).map(({folder, summarized}) => {
    const summary = summarized
      ? writtenSummary(folder)
      : cutSummary(root, folder);
    for (const name of Object.keys(summary.cases)) {
      folderOf.set(name, folder);
    }
    return summary;
  });
  return merge(summaries, name =>
    firstMismatch(folderOf.get(name) ?? root, name),
  );
}

/** A failing case's transcript, as its own result file names it: a path relative to the runner's work folder. */
export interface FailingTranscript {
  readonly name: string;
  readonly transcript: string;
}

/**
 * The transcripts that the failing cases' own result files in `folder` name, in case order; a result file that is not
 * JSON, or that names no transcript, gives none.
 */
export function failingTranscripts(folder: string): FailingTranscript[] {
  return readdirSync(folder)
    .filter(file => CASE_FILE.test(file))
    .sort()
    .flatMap((file): FailingTranscript[] => {
      try {
        const written = JSON.parse(
          readFileSync(join(folder, file), 'utf8'),
        ) as Record<string, unknown>;
        return outcomeOf(written).result === 'fail' &&
          typeof written.transcript === 'string'
          ? [{name: file.slice(0, -5), transcript: written.transcript}]
          : [];
      } catch {
        return [];
      }
    });
}

/**
 * Copies each failing case's transcript from the runner's work folder `work` to `outFolder`, as `<case>.json`; writes a line
 * for each copied, and warns of each transcript that is not there.
 */
function copyTranscripts(
  results: string,
  work: string,
  outFolder: string,
  write: (text: string) => void,
  warn: (text: string) => void,
): void {
  mkdirSync(outFolder, {recursive: true});
  for (const {name, transcript} of failingTranscripts(results)) {
    try {
      copyFileSync(join(work, transcript), join(outFolder, `${name}.json`));
      write(`${name}: ${transcript}\n`);
    } catch {
      warn(`${name}: no transcript at ${transcript}\n`);
    }
  }
}

/** The command line; returns the exit status. */
export function main(
  argv: readonly string[],
  write: (text: string) => void,
  warn: (text: string) => void,
  arch: string,
): number {
  const [command, ...rest] = argv;
  if (command === 'list') {
    const [suite, shards, pinned, ...features] = rest;
    if (
      suite === undefined ||
      shards === undefined ||
      pinned === undefined ||
      features.length === 0
    ) {
      throw new Error(
        'usage: list <suite> <shards> <pinned VS Code version> <feature>...',
      );
    }
    const cases = features.flatMap(feature => readCases(suite, feature, warn));
    const platform = platformOfArch(arch);
    const names = replayable(cases, platform);
    checkVscodePin(cases, names, pinned);
    write(
      `${JSON.stringify({shards: shard(names, Number(shards)), count: names.length, platform})}\n`,
    );
    return 0;
  }
  if (command === 'merge' && rest[0] !== undefined) {
    const merged = mergeFolder(rest[0]);
    write(`${markdown(merged)}\n`);
    return merged.passed ? 0 : 1;
  }
  if (command === 'transcripts') {
    const [results, work, outFolder] = rest;
    if (
      results === undefined ||
      work === undefined ||
      outFolder === undefined
    ) {
      throw new Error(
        'usage: transcripts <results folder> <work folder> <out folder>',
      );
    }
    copyTranscripts(results, work, outFolder, write, warn);
    return 0;
  }
  throw new Error('usage: conformance-shards.ts list|merge|transcripts ...');
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main(
    process.argv.slice(2),
    text => process.stdout.write(text),
    text => process.stderr.write(text),
    process.arch,
  );
}
