import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  type ClusterRequest,
  KIND_VERSION,
  KUBECTL_VERSION,
  kubernetesProgramsOf,
  NODE_IMAGE,
  PINNED_PLATFORMS,
  type PinnedPlatforms,
  podManifestOf,
  startRunCluster,
} from './acceptance-kubernetes.ts';
import {K8S_POD} from './acceptance-launches.ts';
import {clusterNameOf} from './acceptance-run.ts';
import type {CommandResult, CommandRunner} from './command-runner.ts';
import {KEEPS_MODES} from './platform-scope.ts';
import {messageOf} from './repository.ts';

/** The bytes the rows serve for each program, and pins that match them, for both machines. */
const KIND_BYTES = 'the kind program';
const KUBECTL_BYTES = 'the kubectl program';

/** The sha256 of `text`. */
function sha256Of(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** The name the cache gives the pinned kind of these rows. */
const KIND_FILE = `kind-${KIND_VERSION}-${sha256Of(KIND_BYTES).slice(0, 12)}`;

const PINS: PinnedPlatforms = {
  'linux-x64': {
    download: 'amd64',
    kind: sha256Of(KIND_BYTES),
    kubectl: sha256Of(KUBECTL_BYTES),
  },
  'linux-arm64': {
    download: 'arm64',
    kind: sha256Of(KIND_BYTES),
    kubectl: sha256Of(KUBECTL_BYTES),
  },
};

/** A download that records each address and answers a program's bytes by its name in the address, or `served`. */
function recording(
  asked: string[],
  served?: string,
): (address: string) => Promise<Uint8Array> {
  return address => {
    asked.push(address);
    const bytes =
      served ?? (address.includes('kubectl') ? KUBECTL_BYTES : KIND_BYTES);
    return Promise.resolve(new TextEncoder().encode(bytes));
  };
}

/** What `pending` rejects with, as its message; empty when it resolves. */
async function failure(pending: Promise<unknown>): Promise<string> {
  try {
    await pending;
    return '';
  } catch (caught) {
    return messageOf(caught);
  }
}

/** A runner that records each call, as the program's base name and its arguments, and fails the call `failing` names. */
function commands(failing?: string): {
  command: CommandRunner;
  calls: string[][];
} {
  const calls: string[][] = [];
  function command(
    program: string,
    programArguments: readonly string[],
  ): CommandResult {
    const call = [path.basename(program), ...programArguments];
    calls.push(call);
    return call.join(' ').startsWith(failing ?? '\u0000')
      ? {status: 1, stdout: '', stderr: `${failing ?? ''} failed`}
      : {status: 0, stdout: '', stderr: ''};
  }
  return {command, calls};
}

describe("the run's Kubernetes cluster", () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'acceptance-kubernetes-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  /** The request of a run in the scratch folder on `machine`, whose dev container image is `devcontainer:77-2`. */
  function requestOf(machine = 'linux-x64'): ClusterRequest {
    return {
      runId: '77-2',
      runFolder: path.join(folder, 'run'),
      cacheFolder: path.join(folder, 'cache'),
      image: 'devcontainer:77-2',
      machine,
    };
  }

  it('#3773: kind and kubectl come from their Linux releases for the machine’s architecture, executable, and a cached one that matches is kept', async () => {
    const asked: string[] = [];
    const amd64 = await kubernetesProgramsOf(
      path.join(folder, 'x64'),
      'linux-x64',
      recording(asked),
      PINS,
    );
    const arm64 = await kubernetesProgramsOf(
      path.join(folder, 'arm64'),
      'linux-arm64',
      recording(asked),
      PINS,
    );
    const again = await kubernetesProgramsOf(
      path.join(folder, 'x64'),
      'linux-x64',
      recording(asked),
      PINS,
    );
    deepStrictEqual(
      [
        asked,
        again,
        [amd64.kind, amd64.kubectl, arm64.kind, arm64.kubectl].map(file => [
          readFileSync(file, 'utf8'),
          KEEPS_MODES ? (statSync(file).mode & 0o777).toString(8) : undefined,
        ]),
      ],
      [
        [
          `https://github.com/kubernetes-sigs/kind/releases/download/${KIND_VERSION}/kind-linux-amd64`,
          `https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/amd64/kubectl`,
          `https://github.com/kubernetes-sigs/kind/releases/download/${KIND_VERSION}/kind-linux-arm64`,
          `https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/arm64/kubectl`,
        ],
        amd64,
        [
          [KIND_BYTES, KEEPS_MODES ? '755' : undefined],
          [KUBECTL_BYTES, KEEPS_MODES ? '755' : undefined],
          [KIND_BYTES, KEEPS_MODES ? '755' : undefined],
          [KUBECTL_BYTES, KEEPS_MODES ? '755' : undefined],
        ],
      ],
    );
  });

  it('#3773: a download that does not match its pin fails and writes nothing, and a machine of another platform or architecture has no pins', async () => {
    const cache = path.join(folder, 'cache');
    deepStrictEqual(
      [
        await failure(
          kubernetesProgramsOf(
            cache,
            'linux-x64',
            recording([], 'other'),
            PINS,
          ),
        ),
        existsSync(cache) ? readdirSync(cache) : [],
        await failure(
          kubernetesProgramsOf(cache, 'darwin-arm64', recording([])),
        ),
        await failure(kubernetesProgramsOf(cache, 'linux-ia32', recording([]))),
      ],
      [
        `kind ${KIND_VERSION} from https://github.com/kubernetes-sigs/kind/releases/download/${KIND_VERSION}/kind-linux-amd64 does not match its pinned sha256`,
        [],
        'kind and kubectl are pinned for linux-x64 and linux-arm64, not darwin-arm64',
        'kind and kubectl are pinned for linux-x64 and linux-arm64, not linux-ia32',
      ],
    );
  });

  it('#3773: both Linux machines are pinned by sha256, and the node image by digest', () => {
    deepStrictEqual(
      [
        Object.entries(PINNED_PLATFORMS).map(([machine, pinned]) => [
          machine,
          pinned.download,
          /^[0-9a-f]{64}$/u.test(pinned.kind),
          /^[0-9a-f]{64}$/u.test(pinned.kubectl),
        ]),
        /^kindest\/node:v[\d.]+@sha256:[0-9a-f]{64}$/u.test(NODE_IMAGE),
        NODE_IMAGE.startsWith(`kindest/node:${KUBECTL_VERSION}@`),
      ],
      [
        [
          ['linux-x64', 'amd64', true, true],
          ['linux-arm64', 'arm64', true, true],
        ],
        true,
        true,
      ],
    );
  });

  it("#3773: the manifest kubectl applies is the pod's own namespace and the pod, labelled with the run, whose one container runs the run's image, never pulled, doing nothing", () => {
    deepStrictEqual(
      JSON.stringify(podManifestOf('77-2', 'devcontainer:77-2')),
      '{"apiVersion":"v1","kind":"List","items":[' +
        '{"apiVersion":"v1","kind":"Namespace","metadata":{"name":"acceptance"}},' +
        '{"apiVersion":"v1","kind":"Pod","metadata":{"name":"pod-window","namespace":"acceptance",' +
        '"labels":{"remote-oss.acceptance.run":"77-2"}},"spec":{"terminationGracePeriodSeconds":0,' +
        '"containers":[{"name":"main","image":"devcontainer:77-2","imagePullPolicy":"Never",' +
        '"command":["sleep","infinity"]}]}}]}',
    );
  });

  it("#3773: the cluster is made for the run, the run's image loaded for the machine's platform, the pod applied in the current namespace and awaited, and stop deletes it", async () => {
    const {command, calls} = commands();
    const request = requestOf('linux-arm64');
    const cluster = await startRunCluster(
      command,
      recording([]),
      request,
      PINS,
    );
    const made = calls.length;
    await cluster.stop();
    const kubernetes = path.join(request.runFolder, 'kubernetes');
    const kubeconfig = path.join(kubernetes, 'kubeconfig');
    const kubectl = path.join(kubernetes, 'bin', 'kubectl');
    const name = clusterNameOf('77-2');
    deepStrictEqual(
      [
        calls.slice(0, made),
        calls.slice(made),
        readFileSync(kubectl, 'utf8'),
        KEEPS_MODES ? (statSync(kubectl).mode & 0o777).toString(8) : undefined,
        JSON.parse(readFileSync(path.join(kubernetes, 'pod.json'), 'utf8')),
        existsSync(path.join(kubernetes, 'image.tar')),
      ],
      [
        [
          [
            KIND_FILE,
            'create',
            'cluster',
            '--name',
            name,
            '--image',
            NODE_IMAGE,
            '--kubeconfig',
            kubeconfig,
            '--wait',
            '180s',
          ],
          [
            'docker',
            'save',
            '--platform',
            'linux/arm64',
            '--output',
            path.join(kubernetes, 'image.tar'),
            'devcontainer:77-2',
          ],
          [
            KIND_FILE,
            'load',
            'image-archive',
            path.join(kubernetes, 'image.tar'),
            '--name',
            name,
          ],
          [
            'kubectl',
            '--kubeconfig',
            kubeconfig,
            'apply',
            '--filename',
            path.join(kubernetes, 'pod.json'),
          ],
          [
            'kubectl',
            '--kubeconfig',
            kubeconfig,
            'config',
            'set-context',
            '--current',
            `--namespace=${K8S_POD.namespace}`,
          ],
          [
            'kubectl',
            '--kubeconfig',
            kubeconfig,
            'wait',
            '--namespace',
            K8S_POD.namespace,
            '--for=condition=Ready',
            `pod/${K8S_POD.name}`,
            '--timeout=180s',
          ],
        ],
        [
          [
            KIND_FILE,
            'delete',
            'cluster',
            '--name',
            name,
            '--kubeconfig',
            kubeconfig,
          ],
        ],
        KUBECTL_BYTES,
        KEEPS_MODES ? '755' : undefined,
        podManifestOf('77-2', 'devcontainer:77-2'),
        false,
      ],
    );
  });

  it("#3773: a step that fails once the cluster exists deletes it, and the step's error is the one that goes on", async () => {
    const {command, calls} = commands('kubectl --kubeconfig');
    const failed = await failure(
      startRunCluster(command, recording([]), requestOf(), PINS),
    );
    deepStrictEqual(
      [
        failed.includes('kubectl --kubeconfig failed'),
        calls.map(call => call.slice(1, 3)),
      ],
      [
        true,
        [
          ['create', 'cluster'],
          ['save', '--platform'],
          ['load', 'image-archive'],
          [
            '--kubeconfig',
            path.join(folder, 'run', 'kubernetes', 'kubeconfig'),
          ],
          ['delete', 'cluster'],
        ],
      ],
    );
  });

  it('#3773: a run with no dev container image makes no cluster', async () => {
    const {command, calls} = commands();
    mkdirSync(path.join(folder, 'cache'));
    writeFileSync(path.join(folder, 'cache', 'marker'), '');
    deepStrictEqual(
      [
        await failure(
          startRunCluster(
            command,
            recording([]),
            {...requestOf(), image: undefined},
            PINS,
          ),
        ),
        calls,
        readdirSync(path.join(folder, 'cache')),
      ],
      [
        "the Kubernetes cluster's pod runs the run's dev container image, and this run builds none",
        [],
        ['marker'],
      ],
    );
  });
});
