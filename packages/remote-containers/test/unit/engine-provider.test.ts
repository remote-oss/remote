import {deepStrictEqual} from 'node:assert';
import {
  answerOffer,
  type OfferFacts,
  type OfferKind,
  type OfferPorts,
  offerOf,
  providerInUseOf,
  type ProviderFacts,
} from '../../src/engine/engine-provider.ts';

/** Facts of a host with Docker Desktop installed and the Docker CLI on its default context. */
function providerFacts(overrides: Partial<ProviderFacts> = {}): ProviderFacts {
  return {
    platform: 'darwin',
    dockerPath: 'docker',
    context: 'default',
    dockerHost: undefined,
    dockerDesktopInstalled: true,
    linuxContext: 'desktop-linux',
    rancherMarks: {
      contexts: ['rancher-desktop'],
      addresses: ['/.rd/docker.sock'],
    },
    ...overrides,
  };
}

/** Facts of a failed check with no provider in use, Podman installed and Rancher Desktop absent unless said. */
function offerFacts(overrides: Partial<OfferFacts> = {}): OfferFacts {
  return {
    provider: undefined,
    daemonDown: true,
    dockerCliAvailable: true,
    dockerDesktopLinuxInstalled: false,
    rancher: 'absent',
    podmanInstalled: false,
    dismissed: new Set<OfferKind>(),
    ...overrides,
  };
}

/** Ports that note what an answer did. */
function notingPorts(): {ports: OfferPorts; notes: string[]} {
  const notes: string[] = [];
  return {
    notes,
    ports: {
      startDockerDesktopLinux: () => {
        notes.push('start linux');
        return Promise.resolve();
      },
      startRancher: () => {
        notes.push('start');
        return Promise.resolve();
      },
      setUserDockerPath: value => {
        notes.push(`path ${value}`);
        return Promise.resolve();
      },
      openRancherPage: () => {
        notes.push('page');
        return Promise.resolve();
      },
      remember: kind => {
        notes.push(`remember ${kind}`);
        return Promise.resolve();
      },
      report: line => {
        notes.push(`log ${line}`);
      },
    },
  };
}

describe('the engine provider in use (card #3743, F-0202 6.4 step 1)', () => {
  it('F-0202 AC-64, BR-14: dockerPath naming podman is Podman, in any spelling of the program and before every other provider', () => {
    deepStrictEqual(
      [
        'podman',
        '/usr/bin/podman',
        'C:\\Program Files\\RedHat\\Podman\\podman.exe',
        'PODMAN',
      ].map(dockerPath =>
        providerInUseOf(
          providerFacts({dockerPath, context: 'rancher-desktop'}),
        ),
      ),
      ['podman', 'podman', 'podman', 'podman'],
    );
  });

  it('F-0202 AC-64, BR-14: the CLI context or DOCKER_HOST at Rancher Desktop is Rancher Desktop, even with Docker Desktop installed', () => {
    deepStrictEqual(
      [
        providerInUseOf(providerFacts({context: 'rancher-desktop'})),
        providerInUseOf(
          providerFacts({dockerHost: 'unix:///home/someone/.rd/docker.sock'}),
        ),
        providerInUseOf(providerFacts({context: 'desktop-linux'})),
      ],
      ['rancher', 'rancher', 'dockerDesktop'],
    );
  });

  it('F-0202 AC-64, BR-14: a program that only contains podman, or a context that only resembles Rancher’s, is not that provider', () => {
    deepStrictEqual(
      [
        providerInUseOf(providerFacts({dockerPath: 'podman-wrapper'})),
        providerInUseOf(providerFacts({dockerPath: 42})),
        providerInUseOf(providerFacts({context: 'rancher-desktop-2'})),
        providerInUseOf(
          providerFacts({dockerHost: 'tcp://rancher-desktop:2375'}),
        ),
      ],
      ['dockerDesktop', 'dockerDesktop', 'dockerDesktop', 'dockerDesktop'],
    );
  });

  it('F-0202 AC-64, BR-14: with neither of them, Docker Desktop when it is installed and no provider when it is not', () => {
    deepStrictEqual(
      [
        providerInUseOf(providerFacts()),
        providerInUseOf(providerFacts({dockerDesktopInstalled: false})),
      ],
      ['dockerDesktop', undefined],
    );
  });
});

describe('Docker Desktop for Linux as the provider in use (card #3743, F-0202 6.4 step 1)', () => {
  it('F-0202 AC-70, BR-14: on Linux the current context desktop-linux is Docker Desktop for Linux, after Podman and Rancher Desktop', () => {
    const linux = {platform: 'linux', dockerDesktopInstalled: false};
    deepStrictEqual(
      [
        providerInUseOf(providerFacts({...linux, context: 'desktop-linux'})),
        providerInUseOf(
          providerFacts({
            ...linux,
            context: 'desktop-linux',
            dockerPath: 'podman',
          }),
        ),
        providerInUseOf(
          providerFacts({
            ...linux,
            context: 'desktop-linux',
            dockerHost: 'unix:///home/someone/.rd/docker.sock',
          }),
        ),
      ],
      ['dockerDesktopLinux', 'podman', 'rancher'],
    );
  });

  it('F-0202 AC-71, BR-14: on Linux another context is no provider in use whatever is installed, and on macOS the context never names Docker Desktop', () => {
    deepStrictEqual(
      [
        providerInUseOf(
          providerFacts({
            platform: 'linux',
            context: 'default',
            dockerDesktopInstalled: true,
          }),
        ),
        providerInUseOf(
          providerFacts({
            platform: 'linux',
            context: undefined,
            dockerDesktopInstalled: true,
          }),
        ),
        providerInUseOf(
          providerFacts({
            platform: 'darwin',
            context: 'desktop-linux',
            dockerDesktopInstalled: false,
          }),
        ),
      ],
      [undefined, undefined, undefined],
    );
  });
});

describe('the message a failed check shows (card #3743, F-0202 6.4 step 4)', () => {
  it('F-0202 AC-71: no provider, the daemon down and Docker Desktop for Linux installed shows offerDockerDesktopLinux, before Rancher Desktop and Podman', () => {
    deepStrictEqual(
      [
        offerOf(offerFacts({dockerDesktopLinuxInstalled: true})),
        offerOf(
          offerFacts({
            dockerDesktopLinuxInstalled: true,
            rancher: 'dockerd',
            podmanInstalled: true,
            dockerCliAvailable: false,
          }),
        ),
        offerOf(
          offerFacts({dockerDesktopLinuxInstalled: true, daemonDown: false}),
        ),
        offerOf(
          offerFacts({
            dockerDesktopLinuxInstalled: true,
            dismissed: new Set<OfferKind>(['offerDockerDesktopLinux']),
          }),
        ),
      ],
      [
        'offerDockerDesktopLinux',
        'offerDockerDesktopLinux',
        undefined,
        undefined,
      ],
    );
  });

  it('F-0202 AC-66: no provider, the daemon down and Rancher Desktop in dockerd mode shows offerRancher', () => {
    deepStrictEqual(offerOf(offerFacts({rancher: 'dockerd'})), 'offerRancher');
  });

  it('F-0202 AC-67: Rancher Desktop in containerd mode shows rancherContainerd, not the offer to start it', () => {
    deepStrictEqual(
      offerOf(offerFacts({rancher: 'containerd'})),
      'rancherContainerd',
    );
  });

  it('F-0202 AC-68: Podman installed and no Docker CLI shows offerPodman, and a Docker CLI that answers keeps it away', () => {
    deepStrictEqual(
      [
        offerOf(
          offerFacts({
            podmanInstalled: true,
            dockerCliAvailable: false,
            daemonDown: false,
          }),
        ),
        offerOf(offerFacts({podmanInstalled: true, dockerCliAvailable: true})),
      ],
      ['offerPodman', undefined],
    );
  });

  it('F-0202 AC-66, AC-68: Rancher Desktop comes before Podman when both match', () => {
    deepStrictEqual(
      offerOf(
        offerFacts({
          rancher: 'dockerd',
          podmanInstalled: true,
          dockerCliAvailable: false,
        }),
      ),
      'offerRancher',
    );
  });

  it('F-0202 BR-14: a provider in use shows no message, and a host with no match is left to 7.E1', () => {
    deepStrictEqual(
      [
        offerOf(offerFacts({provider: 'dockerDesktop', rancher: 'dockerd'})),
        offerOf(offerFacts({provider: 'podman', podmanInstalled: true})),
        offerOf(offerFacts()),
        offerOf(offerFacts({rancher: 'dockerd', daemonDown: false})),
      ],
      [undefined, undefined, undefined, undefined],
    );
  });

  it('F-0202 AC-66: a message the user chose Don’t Ask Again for is not shown, and the next kind is not shown in its place', () => {
    deepStrictEqual(
      [
        offerOf(
          offerFacts({
            rancher: 'dockerd',
            dismissed: new Set<OfferKind>(['offerRancher']),
          }),
        ),
        offerOf(
          offerFacts({
            rancher: 'dockerd',
            podmanInstalled: true,
            dockerCliAvailable: false,
            dismissed: new Set<OfferKind>(['offerPodman']),
          }),
        ),
      ],
      [undefined, 'offerRancher'],
    );
  });
});

describe('answering a message (card #3743, F-0202 6.4 step 4)', () => {
  it('F-0202 AC-66: Start Rancher Desktop starts it and nothing else', async () => {
    const {ports, notes} = notingPorts();
    deepStrictEqual(
      [await answerOffer('offerRancher', 'accept', ports), notes],
      ['started', ['start']],
    );
  });

  it('F-0202 AC-71: Start Docker Desktop starts it through its own port and not Rancher Desktop', async () => {
    const {ports, notes} = notingPorts();
    deepStrictEqual(
      [await answerOffer('offerDockerDesktopLinux', 'accept', ports), notes],
      ['started', ['start linux']],
    );
  });

  it('F-0202 AC-68: Use Podman writes the user’s dockerPath as podman, says so in the log and starts nothing', async () => {
    const {ports, notes} = notingPorts();
    deepStrictEqual(
      [await answerOffer('offerPodman', 'accept', ports), notes],
      [
        'podman',
        [
          'path podman',
          'log dev.containers.dockerPath set to podman in the user settings',
        ],
      ],
    );
  });

  it('F-0202 AC-66, AC-67, AC-68: Not Now and a closed message store and change nothing, whatever the message', async () => {
    const {ports, notes} = notingPorts();
    const kinds: OfferKind[] = [
      'offerDockerDesktopLinux',
      'offerRancher',
      'rancherContainerd',
      'offerPodman',
    ];
    const outcomes: string[] = [];
    for (const kind of kinds) {
      outcomes.push(await answerOffer(kind, 'notNow', ports));
      outcomes.push(await answerOffer(kind, undefined, ports));
    }
    deepStrictEqual(
      [outcomes, notes],
      [Array.from({length: 8}, () => 'unchanged'), []],
    );
  });

  it('F-0202 AC-66, AC-67, AC-68: Don’t Ask Again stores the flag of that message only', async () => {
    const {ports, notes} = notingPorts();
    await answerOffer('offerDockerDesktopLinux', 'dontAsk', ports);
    await answerOffer('offerRancher', 'dontAsk', ports);
    await answerOffer('rancherContainerd', 'dontAsk', ports);
    await answerOffer('offerPodman', 'dontAsk', ports);
    deepStrictEqual(notes, [
      'remember offerDockerDesktopLinux',
      'remember offerRancher',
      'remember rancherContainerd',
      'remember offerPodman',
    ]);
  });

  it('F-0202 AC-67: Learn More opens the page, and the containerd message never starts anything or writes a setting', async () => {
    const {ports, notes} = notingPorts();
    const outcomes = [
      await answerOffer('rancherContainerd', 'learnMore', ports),
      await answerOffer('rancherContainerd', 'accept', ports),
    ];
    deepStrictEqual([outcomes, notes], [['unchanged', 'unchanged'], ['page']]);
  });

  it('F-0202 AC-68: a button the message does not have changes nothing', async () => {
    const {ports, notes} = notingPorts();
    deepStrictEqual(
      [await answerOffer('offerPodman', 'learnMore', ports), notes],
      ['unchanged', []],
    );
  });
});
