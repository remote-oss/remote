import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {WizardOutcome} from '../../src/authoring/wizard-stages.ts';
import {
  newDevContainer,
  type NewDevContainerPorts,
} from '../../src/volumes/new-dev-container.ts';
import type {TemplateVolumeOutcome} from '../../src/volumes/template-volume.ts';
import {volumeTargetOf} from '../../src/volumes/volume-payload.ts';

const WRITTEN: WizardOutcome = {
  kind: 'written',
  files: ['.devcontainer/devcontainer.json'],
  target: '/scratch',
  place: 'workspace',
  name: 'alpine',
};

/** The command over fakes: what the wizard ends with, what the volume's creation ends with, and whether the engine is ready. */
async function sceneOf(
  options: {
    ready?: boolean;
    wizard?: WizardOutcome;
    fill?: TemplateVolumeOutcome;
  } = {},
): Promise<{record: string[]; log: string[]; rejection: string | undefined}> {
  const sink = new MemorySink();
  const record: string[] = [];
  const ports: NewDevContainerPorts = {
    engineReady: () => {
      record.push('engine check');
      return Promise.resolve(options.ready ?? true);
    },
    makeScratch: () => {
      record.push('make scratch');
      return Promise.resolve('/scratch');
    },
    removeScratch: folder => {
      record.push(`remove ${folder}`);
      return Promise.resolve();
    },
    wizard: folder => {
      record.push(`wizard in ${folder}`);
      return Promise.resolve(options.wizard ?? WRITTEN);
    },
    fill: (name, folder) => {
      record.push(`fill ${name} from ${folder}`);
      return Promise.resolve(options.fill ?? {kind: 'filled'});
    },
    record: payload => {
      const target = volumeTargetOf(payload);
      record.push(
        `record ${JSON.stringify([target?.repositoryPath, target?.volumeName, target?.folder, target?.inspectVolume])}`,
      );
      return Promise.resolve();
    },
    engine: () => ({}),
    reload: uri => {
      const authority =
        /^vscode-remote:\/\/dev-container\+([0-9a-f]+)(\/.*)$/.exec(uri);
      const target = volumeTargetOf(authority?.[1] ?? '');
      record.push(
        `reload ${authority?.[2] ?? uri} ${JSON.stringify([target?.repositoryPath, target?.volumeName, target?.folder, target?.inspectVolume, target?.cloneInfo])}`,
      );
      return Promise.resolve();
    },
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
  };
  const rejection = await newDevContainer(ports).then(
    () => undefined,
    (caught: unknown) => (caught as Error).message,
  );
  return {record, log: sink.lines.map(line => line.message), rejection};
}

describe('New Dev Container up to the reload (F-0806, card #1979)', () => {
  it('F-0806 BR-4, BR-5, BR-10: the template is written into the scratch folder, the volume is made and filled, the scratch goes, and only then the same window reloads onto /workspaces/<name> with no source', async () => {
    const scene = await sceneOf();
    deepStrictEqual(scene.record, [
      'engine check',
      'make scratch',
      'wizard in /scratch',
      'fill alpine from /scratch',
      'remove /scratch',
      'record ["","alpine","alpine",false]',
      'reload /workspaces/alpine ["","alpine","alpine",false,null]',
    ]);
  });

  it('F-0201: with the engine not ready nothing else happens', async () => {
    deepStrictEqual((await sceneOf({ready: false})).record, ['engine check']);
  });

  it('F-0806 6.6, 7.E4: a wizard that was cancelled or failed, or wrote with no name, makes no volume and no reload, and the scratch goes', async () => {
    const scenes = await Promise.all([
      sceneOf({wizard: {kind: 'cancelled'}}),
      sceneOf({wizard: {kind: 'failed', detail: 'no route'}}),
      sceneOf({
        wizard: {
          kind: 'written',
          files: [],
          target: '/scratch',
          place: 'workspace',
        },
      }),
    ]);
    deepStrictEqual(
      scenes.map(scene => scene.record.slice(3)),
      Array.from({length: 3}, () => ['remove /scratch']),
    );
  });

  it('F-0806 BR-10: a volume that can’t be filled rejects with why, with no reload, and the scratch goes', async () => {
    const scene = await sceneOf({fill: {kind: 'failed', detail: 'no space'}});
    deepStrictEqual(
      [scene.rejection, scene.record.slice(3), scene.log.at(-1)],
      [
        'no space',
        ['fill alpine from /scratch', 'remove /scratch'],
        'the volume alpine could not be filled',
      ],
    );
  });
});
