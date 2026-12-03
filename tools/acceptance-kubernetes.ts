/**
 * @fileoverview The run's Kubernetes cluster, for a launch that asks for one: a kind cluster in the run's own Docker,
 * with the pod of `K8S_POD`, whose one container runs the run's dev container image doing nothing, and the pinned
 * `kubectl` that the launch's editor finds first on its PATH. kind, kubectl and the cluster's node image are pinned. The
 * run deletes the cluster at its end; its clean-up and the stale sweep remove a node container that a killed run left
 * (acceptance-run.ts).
 */

import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {type Download, pinnedFileOf} from './acceptance-downloads.ts';
import {K8S_POD, KUBERNETES_FOLDER} from './acceptance-launches.ts';
import {clusterNameOf, RUN_LABEL} from './acceptance-run.ts';
import {checked, type CommandRunner} from './command-runner.ts';

/** The version of kind, which makes the cluster. */
export const KIND_VERSION = 'v0.33.0';

/** The version of kubectl: the node image's Kubernetes version. */
export const KUBECTL_VERSION = 'v1.37.0';

/** The cluster's node image: kind v0.33.0's default, Kubernetes v1.37.0, by the digest its release notes give. */
export const NODE_IMAGE =
  'kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5';

/** A machine's architecture as the downloads name it, and the sha256 of each pinned program for it. */
export interface PinnedPlatform {
  download: string;
  /** As kind's release gives it in `kind-linux-<arch>.sha256sum`. */
  kind: string;
  /** As dl.k8s.io gives it in `kubectl.sha256`. */
  kubectl: string;
}

/** The pins of each machine, as `<platform>-<arch>` in Node's names. */
export type PinnedPlatforms = Readonly<Record<string, PinnedPlatform>>;

/** The pinned programs, by the machine as `<platform>-<arch>` in Node's names: kind's node runs Linux. */
export const PINNED_PLATFORMS: PinnedPlatforms = {
  'linux-x64': {
    download: 'amd64',
    kind: 'aee6151561422756b764a4ae28e7f44cda5af5a9eead3cc9985112b1de8d8e0d',
    kubectl: '6129359f4e1f3848a5572ccb0b26cf28b8ca08cef38c95a765b2f64a2c961a2f',
  },
  'linux-arm64': {
    download: 'arm64',
    kind: '20022bee6cfcd5086cb7234d218e3454e6090022f2a8f55d1fa7fcf42c3867a2',
    kubectl: '922df28df248cc00a9e025f947704f1d1482de64ece54cfe57e61f19eaf1eef3',
  },
};

/** How long kind waits for the control plane, and the run for the pod, in seconds. */
const READY_SECONDS = 180;

/** How long one step of the cluster may take, in milliseconds: the node image's first pull and the waits above. */
const STEP_MILLISECONDS = 600_000;

/** The pinned programs, as files of the download cache. */
export interface KubernetesPrograms {
  kind: string;
  kubectl: string;
}

/** What the cluster needs of the run. */
export interface ClusterRequest {
  runId: string;
  runFolder: string;
  /** The run's download cache, where the pinned programs are kept between runs. */
  cacheFolder: string;
  /** The image of the pod's container: the run's dev container image, which a run with a Dev Containers launch builds. */
  image: string | undefined;
  /** The machine, as `<platform>-<arch>` in Node's names. */
  machine: string;
}

/** The run's cluster, which `stop` deletes. */
export interface RunCluster {
  stop(): Promise<void>;
}

/** The pins of `pins` for `machine`; another machine has none. */
function pinnedPlatformOf(
  machine: string,
  pins: PinnedPlatforms,
): PinnedPlatform {
  const pinned = pins[machine];
  if (pinned === undefined) {
    throw new Error(
      `kind and kubectl are pinned for ${Object.keys(pins).join(' and ')}, not ${machine}`,
    );
  }
  return pinned;
}

/** The program `name` at `version` in `cacheFolder`, executable, downloaded from `address` unless it matches `sha256`. */
async function pinnedProgramOf(
  cacheFolder: string,
  name: string,
  version: string,
  sha256: string,
  address: string,
  download: Download,
): Promise<string> {
  const file = await pinnedFileOf(
    path.join(cacheFolder, `${name}-${version}-${sha256.slice(0, 12)}`),
    address,
    sha256,
    {download, writeFile: writeFileSync},
    `${name} ${version} from ${address} does not match its pinned sha256`,
  );
  chmodSync(file, 0o755);
  return file;
}

/** kind and kubectl for `machine` in `cacheFolder`, each kept when it matches its sha256, else downloaded and checked. */
export async function kubernetesProgramsOf(
  cacheFolder: string,
  machine: string,
  download: Download,
  pins: PinnedPlatforms = PINNED_PLATFORMS,
): Promise<KubernetesPrograms> {
  const pinned = pinnedPlatformOf(machine, pins);
  return {
    kind: await pinnedProgramOf(
      cacheFolder,
      'kind',
      KIND_VERSION,
      pinned.kind,
      `https://github.com/kubernetes-sigs/kind/releases/download/${KIND_VERSION}/kind-linux-${pinned.download}`,
      download,
    ),
    kubectl: await pinnedProgramOf(
      cacheFolder,
      'kubectl',
      KUBECTL_VERSION,
      pinned.kubectl,
      `https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${pinned.download}/kubectl`,
      download,
    ),
  };
}

/**
 * The namespace and the pod of `K8S_POD` as one list for `kubectl apply`: the pod carries the run's label, and its one
 * container runs `image`, which the node has and never pulls, doing nothing.
 */
export function podManifestOf(runId: string, image: string): object {
  return {
    apiVersion: 'v1',
    kind: 'List',
    items: [
      {
        apiVersion: 'v1',
        kind: 'Namespace',
        metadata: {name: K8S_POD.namespace},
      },
      {
        apiVersion: 'v1',
        kind: 'Pod',
        metadata: {
          name: K8S_POD.name,
          namespace: K8S_POD.namespace,
          labels: {[RUN_LABEL]: runId},
        },
        spec: {
          terminationGracePeriodSeconds: 0,
          containers: [
            {
              name: K8S_POD.container,
              image,
              imagePullPolicy: 'Never',
              command: ['sleep', 'infinity'],
            },
          ],
        },
      },
    ],
  };
}

/**
 * Starts the run's cluster: the pinned programs, kubectl into `<run>/kubernetes/bin`, a kind cluster named for the run
 * whose kubeconfig is `<run>/kubernetes/kubeconfig`, the dev container image loaded into its node, and the pod running,
 * in the kubeconfig's current namespace. A step that fails after the cluster exists deletes it before the error goes on.
 */
export async function startRunCluster(
  command: CommandRunner,
  download: Download,
  request: ClusterRequest,
  pins: PinnedPlatforms = PINNED_PLATFORMS,
): Promise<RunCluster> {
  const image = request.image;
  if (image === undefined) {
    throw new Error(
      "the Kubernetes cluster's pod runs the run's dev container image, and this run builds none",
    );
  }
  const programs = await kubernetesProgramsOf(
    request.cacheFolder,
    request.machine,
    download,
    pins,
  );
  const folder = path.join(request.runFolder, KUBERNETES_FOLDER);
  const kubectl = path.join(folder, 'bin', 'kubectl');
  mkdirSync(path.dirname(kubectl), {recursive: true});
  copyFileSync(programs.kubectl, kubectl);
  chmodSync(kubectl, 0o755);
  const kubeconfig = path.join(folder, 'kubeconfig');
  const name = clusterNameOf(request.runId);
  function onCluster(...programArguments: string[]): void {
    checked(
      command,
      kubectl,
      ['--kubeconfig', kubeconfig, ...programArguments],
      STEP_MILLISECONDS,
    );
  }
  const deletion = [
    'delete',
    'cluster',
    '--name',
    name,
    '--kubeconfig',
    kubeconfig,
  ];
  checked(
    command,
    programs.kind,
    [
      'create',
      'cluster',
      '--name',
      name,
      '--image',
      NODE_IMAGE,
      '--kubeconfig',
      kubeconfig,
      '--wait',
      `${String(READY_SECONDS)}s`,
    ],
    STEP_MILLISECONDS,
  );
  try {
    // An archive of the image for the machine's platform: kind's load of a Docker image reads every platform the image
    // names, which the containerd image store may not hold.
    const archive = path.join(folder, 'image.tar');
    checked(
      command,
      'docker',
      [
        'save',
        '--platform',
        `linux/${pinnedPlatformOf(request.machine, pins).download}`,
        '--output',
        archive,
        image,
      ],
      STEP_MILLISECONDS,
    );
    checked(
      command,
      programs.kind,
      ['load', 'image-archive', archive, '--name', name],
      STEP_MILLISECONDS,
    );
    rmSync(archive, {force: true});
    const manifest = path.join(folder, 'pod.json');
    writeFileSync(
      manifest,
      JSON.stringify(podManifestOf(request.runId, image)),
    );
    onCluster('apply', '--filename', manifest);
    onCluster(
      'config',
      'set-context',
      '--current',
      `--namespace=${K8S_POD.namespace}`,
    );
    onCluster(
      'wait',
      '--namespace',
      K8S_POD.namespace,
      '--for=condition=Ready',
      `pod/${K8S_POD.name}`,
      `--timeout=${String(READY_SECONDS)}s`,
    );
  } catch (caught) {
    // The step's error is the one the run reports: a deletion that fails too is left to the clean-up.
    command(programs.kind, deletion, STEP_MILLISECONDS);
    throw caught;
  }
  return {
    stop: () => {
      checked(command, programs.kind, deletion, STEP_MILLISECONDS);
      return Promise.resolve();
    },
  };
}
