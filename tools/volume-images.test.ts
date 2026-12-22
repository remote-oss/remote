/**
 * @fileoverview volume-images (#5195): the javascript-node images the containers-volume rows name, and platform.yml's
 * step that pulls them before the macOS launches, run as the workflow runs it, in bash -e, over a stand-in for docker.
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {VOLUME_FOLDER, volumeNodeImages} from './volume-images.ts';
import {
  runStepScript,
  stepScript,
  workflowText,
  type StepEnd,
} from './workflow-steps.ts';

/** The pull step's script in platform.yml. */
const PULL_SCRIPT = stepScript(
  workflowText('platform.yml'),
  'The images of the containers-volume rows',
);

/** The images the volume rows name, as the tool reads them. */
function rowImages(): string[] {
  return volumeNodeImages(VOLUME_FOLDER);
}

/**
 * Stand-ins for docker, whose `pull -q <image>` prints the image as its quiet pull does or fails for the image
 * $PROBE_FAILING names, and for node, which fails when $PROBE_NODE is `fails` and else runs node.
 */
const STAND_INS = [
  'docker() {',
  '  printf \'%s\\n\' "$*" >>"$PROBE_CALLS"',
  '  [ "$3" != "$PROBE_FAILING" ] || { echo "error pulling $3" >&2; return 1; }',
  '  echo "$3"',
  '}',
  'node() {',
  '  [ "$PROBE_NODE" != fails ] || return 1',
  '  command node "$@"',
  '}',
].join('\n');

/** Runs the pull step over the stand-ins: the pull of `failing` fails (none when empty), and node fails if `nodeFails`. */
function runPulls(failing: string, nodeFails: boolean): StepEnd {
  return runStepScript(STAND_INS, PULL_SCRIPT, {
    PROBE_FAILING: failing,
    PROBE_NODE: nodeFails ? 'fails' : 'runs',
  });
}

/** Runs `body` with a scratch folder holding `files` (relative path to text), then removes the folder. */
function withSources<Result>(
  files: Record<string, string>,
  body: (folder: string) => Result,
): Result {
  const folder = mkdtempSync(path.join(tmpdir(), 'volume-images-'));
  try {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(folder, file)), {recursive: true});
      writeFileSync(path.join(folder, file), text);
    }
    return body(folder);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** A folder's sources: images named twice, in another file below, beside another image, and in a file not TypeScript. */
const SOURCES = {
  'a.test.ts':
    "const image = 'registry.example/devcontainers/javascript-node:5-26-trixie';\n" +
    "const again = 'registry.example/devcontainers/javascript-node:5-26-trixie';\nconst other = 'alpine:3.20';\n",
  'notes.md': 'registry.example/devcontainers/javascript-node:18\n',
  'sub/b.ts':
    '{"image": "registry.example/devcontainers/javascript-node:22"}\n',
};

/** What the tool, run as a program on `folder`, exits with and prints on each stream. */
function runTool(folder: string): {
  status: number | null;
  output: string;
  error: string;
} {
  const ended = spawnSync('node', ['tools/volume-images.ts', folder], {
    encoding: 'utf8',
  });
  return {status: ended.status, output: ended.stdout, error: ended.stderr};
}

describe('volume-images (#5195)', function () {
  this.timeout(30_000);

  it("names each javascript-node image under a folder's TypeScript sources once, sorted, and no other", () => {
    deepStrictEqual(withSources(SOURCES, volumeNodeImages), [
      'registry.example/devcontainers/javascript-node:22',
      'registry.example/devcontainers/javascript-node:5-26-trixie',
    ]);
  });

  it('the volume rows name the two tags the clone rows run on', () => {
    deepStrictEqual(
      rowImages().map(image => image.split(':')[1]),
      ['22', '5-26-trixie'],
    );
  });

  it('as a program, prints the images a line each, and fails naming the folder when it holds none', () => {
    deepStrictEqual(
      [withSources(SOURCES, runTool), withSources({}, runTool).status],
      [
        {
          status: 0,
          output:
            'registry.example/devcontainers/javascript-node:22\nregistry.example/devcontainers/javascript-node:5-26-trixie\n',
          error: '',
        },
        1,
      ],
    );
  });

  it("the step pulls each image the rows name, in the tool's order, each followed by its time in seconds", () => {
    const end = runPulls('', false);
    deepStrictEqual(
      {...end, lines: end.lines.map(line => line.replace(/ \d+ s$/u, ' N s'))},
      {
        status: 0,
        lines: rowImages().flatMap(image => [image, `${image} pulled in N s`]),
        calls: rowImages().map(image => `pull -q ${image}`),
      },
    );
  });

  it('a failed pull fails the step before the next image is pulled', () => {
    const first = rowImages()[0] ?? '';
    deepStrictEqual(runPulls(first, false), {
      status: 1,
      lines: [],
      calls: [`pull -q ${first}`],
    });
  });

  it('a tool that names no image fails the step before any pull', () => {
    deepStrictEqual(runPulls('', true), {status: 1, lines: [], calls: []});
  });
});
