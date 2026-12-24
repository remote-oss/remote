/**
 * @fileoverview The wizard that adds a dev container configuration to a folder (C14): the catalogue is fetched, the
 * stages ask what the configuration starts from, and the template is written. It never reloads, never opens an editor
 * and never starts a container: each caller goes on from its outcome.
 */

import {hostPathOfFolder} from '../host-path.ts';
import {applyEdits, modify} from 'jsonc-parser';
import {fetchCatalogue, showCatalogueFailure} from './catalogue.ts';
import {type PickChain, pickChainOf} from './pick-chain.ts';
import {readFolderFacts} from './folder-facts.ts';
import {tildePath, writeMarker} from './user-data-store.ts';
import {
  type StageMemory,
  stagesOf,
  type WizardOutcome,
  type WizardPorts,
  type WizardStage,
  type WizardState,
  NO_TEMPLATE,
  type WizardTarget,
} from './wizard-stages.ts';
import type {WriteOutcome} from './write.ts';
import {withServiceKey} from './compose-service.ts';
import {
  parseConfiguration,
  decodeConfiguration,
} from '../config/configuration-text.ts';

/** The file the template writes the configuration into, relative to the folder. */
const CONFIGURATION_FILE = '.devcontainer/devcontainer.json';

/** What a walk through the stages gives: the state they built, or the end one of them chose. */
type Walked =
  {kind: 'state'; state: WizardState} | {kind: 'ended'; outcome: WizardOutcome};

/** The record of a stage that showed something: the state it was entered with and the one it gave. */
interface Visit {
  index: number;
  entered: WizardState;
}

/**
 * Walks the stages from `initial`. A stage that returns Back sends the walk to the last stage that showed something,
 * which gets the state it was entered with, and its last answer when `keep` says so; Back from the first stage that
 * showed something runs that stage again.
 */
export async function walkStages(
  stages: readonly WizardStage[],
  initial: WizardState,
  cancellation: AbortSignal,
): Promise<Walked> {
  const memory = new Map<number, StageMemory>();
  const visits: Visit[] = [];
  let index = 0;
  let state = initial;
  let previous: StageMemory | undefined = undefined;
  for (let stage = stages[index]; stage !== undefined; stage = stages[index]) {
    const entered = state;
    const result = await stage.execute(state, previous, cancellation);
    previous = undefined;
    if (result.kind === 'next') {
      memory.set(index, {state: result.state});
      if (result.shown) {
        visits.push({index, entered});
      }
      state = result.state;
      index += 1;
    } else if (result.kind === 'back') {
      const last = visits.pop();
      index = last?.index ?? index;
      state = last?.entered ?? state;
      previous = result.keep ? memory.get(index) : undefined;
    } else if (result.kind === 'cancelled') {
      return {kind: 'ended', outcome: {kind: 'cancelled'}};
    } else {
      return {kind: 'ended', outcome: result.outcome};
    }
  }
  return {kind: 'state', state};
}

/** The folder the configuration is written into. */
function targetFolderOf(state: WizardState, ports: WizardPorts): string {
  return state.target.kind === 'workspace'
    ? state.folder
    : ports.slotFolder(state.target.slot);
}

/**
 * Makes the written configuration refer to the Dockerfile-family entry the user picked: the template's own default
 * may name another file, so the entry is written into `build.dockerfile` after the copy, relative to the folder of the
 * configuration.
 */
async function referToEntry(
  folder: string,
  entry: string,
  ports: WizardPorts,
): Promise<void> {
  const file = hostPathOfFolder(folder).join(folder, CONFIGURATION_FILE);
  const wanted = `../${entry}`;
  const text = decodeConfiguration(await ports.files.read(file));
  const parsed = parseConfiguration(text);
  const build = parsed?.build;
  const named =
    typeof build === 'object' && build !== null
      ? (build as Record<string, unknown>).dockerfile
      : undefined;
  if (named !== wanted) {
    const base = parsed === undefined ? '{}' : text;
    await ports.files.write(
      file,
      new TextEncoder().encode(edited(base, ['build', 'dockerfile'], wanted)),
    );
    ports.record(`the configuration now refers to ${entry}`);
  }
}

/** The generated compose file beside the configuration, which the template names second. */
const GENERATED_COMPOSE_FILE = '.devcontainer/docker-compose.yml';

/** `text` with `value` at `keys`, in the configuration's own formatting. */
function edited(text: string, keys: string[], value: unknown): string {
  return applyEdits(
    text,
    modify(text, keys, value, {
      formattingOptions: {insertSpaces: true, tabSize: 4},
    }),
  );
}

/**
 * Makes the written configuration use the Compose-family entry the user picked: the entry first and
 * the generated file second in `dockerComposeFile`, the service as `service`, and the same service as the key of the
 * generated file's service.
 */
async function referToCompose(
  folder: string,
  entry: string,
  service: string,
  ports: WizardPorts,
): Promise<void> {
  const file = hostPathOfFolder(folder).join(folder, CONFIGURATION_FILE);
  const text = decodeConfiguration(await ports.files.read(file));
  const base = parseConfiguration(text) === undefined ? '{}' : text;
  const configuration = edited(
    edited(base, ['dockerComposeFile'], [`../${entry}`, 'docker-compose.yml']),
    ['service'],
    service,
  );
  await ports.files.write(file, new TextEncoder().encode(configuration));
  const composeFile = hostPathOfFolder(folder).join(
    folder,
    GENERATED_COMPOSE_FILE,
  );
  const compose = decodeConfiguration(await ports.files.read(composeFile));
  await ports.files.write(
    composeFile,
    new TextEncoder().encode(withServiceKey(compose, service)),
  );
  ports.record(
    `the configuration now refers to ${entry}, service '${service}'`,
  );
}

/** The outcome of the wizard from the write's. */
function outcomeOf(
  written: WriteOutcome,
  folder: string,
  state: WizardState,
): WizardOutcome {
  if (written.kind === 'written') {
    return {
      kind: 'written',
      files: written.files,
      target: folder,
      place: state.target.kind,
      ...(state.name === undefined ? {} : {name: state.name.text}),
    };
  }
  return written.kind === 'cancelled'
    ? {kind: 'cancelled'}
    : {kind: 'failed', detail: written.detail};
}

/**
 * Runs the wizard for `request.folder`: the catalogue is fetched (a failure is shown and ends it), the stages run, and
 * the template is written with what they chose. Its picks are one chain: the outcome hides the pick still shown, and a
 * failure leaves it shown.
 */
export async function runWizard(
  request: WizardRequest,
  ports: WizardPorts,
  cancellation: AbortSignal,
): Promise<WizardOutcome> {
  const chain = pickChainOf();
  try {
    const outcome = await wizardOutcome(
      request,
      chainedPorts(ports, chain),
      cancellation,
    );
    chain.ended();
    return outcome;
  } catch (caught) {
    chain.failed();
    throw caught;
  }
}

/** What a run of the wizard is asked for. */
interface WizardRequest {
  title: string;
  folder: string;
  target?: WizardTarget;
  /** The listed roots of a saved multi-root workspace whose file `folder` holds; none for a single folder. */
  roots?: readonly string[];
}

/** `ports`, whose three quick picks join `chain`. */
function chainedPorts(ports: WizardPorts, chain: PickChain): WizardPorts {
  const {location} = ports;
  return {
    ...ports,
    pick: {
      ...ports.pick,
      createQuickPick: chain.chained(() => ports.pick.createQuickPick()),
    },
    options: {
      ...ports.options,
      createQuickPick: chain.chained(() => ports.options.createQuickPick()),
    },
    ...(location === undefined
      ? {}
      : {
          location: {
            ...location,
            createQuickPick: chain.chained(() => location.createQuickPick()),
          },
        }),
  };
}

/** The run of the wizard, from the catalogue to the written template. */
async function wizardOutcome(
  request: WizardRequest,
  ports: WizardPorts,
  cancellation: AbortSignal,
): Promise<WizardOutcome> {
  const catalogue = await fetchCatalogue(ports.catalogue, cancellation);
  if (catalogue.kind === 'failed') {
    await showCatalogueFailure(ports.dialogs, ports.translate, catalogue.cause);
    return {kind: 'failed', detail: catalogue.cause};
  }
  const facts = await readFolderFacts(ports.files, request.folder);
  const walked = await walkStages(
    stagesOf(catalogue, {
      ...ports,
      title: request.title,
      facts,
      roots: request.roots ?? [],
    }),
    {
      folder: request.folder,
      target: request.target ?? {kind: 'workspace'},
      template: NO_TEMPLATE,
      templateArgs: {},
      features: [],
      featureMode: 'defaults',
      omitPaths: [],
      metadataMissing: false,
      composeService: '',
    },
    cancellation,
  );
  if (walked.kind === 'ended') {
    return walked.outcome;
  }
  const {state} = walked;
  const folder = targetFolderOf(state, ports);
  if (state.target.kind === 'userData') {
    const refusal = ports.location?.refuseStore;
    if (refusal !== undefined) {
      throw refusal(folder);
    }
  }
  const entry = state.reuseEntry;
  const home = ports.location?.home;
  const written = await ports.write(
    {
      targetFolder: folder,
      templateId: state.template.id,
      templateArgs: state.templateArgs,
      features: state.features,
      omitPaths: state.omitPaths,
      ...(state.target.kind === 'workspace' || home === undefined
        ? {}
        : {
            displayPath: (relative: string) =>
              tildePath(hostPathOfFolder(folder).join(folder, relative), home),
          }),
      ...(entry === undefined
        ? {}
        : {
            adjust: scratch =>
              state.reuseFamily === 'compose'
                ? referToCompose(scratch, entry, state.composeService, ports)
                : referToEntry(scratch, entry, ports),
          }),
    },
    cancellation,
  );
  if (written.kind === 'written' && state.target.kind === 'userData') {
    await writeMarker(folder, state.folder, async (file, text) => {
      await ports.files.write(file, new TextEncoder().encode(text));
    });
  }
  return outcomeOf(written, folder, state);
}

/** The English templates of the wizard's own text, by their string ids. */
const WIZARD_TEMPLATES = {
  S024: 'Add Dev Container Configuration Files',
} as const;

/** The wizard as the commands start it: for a folder, titled S024, and never cancelled from outside. */
export function wizardRunnerOf(
  ports: WizardPorts,
): (folder: string, roots: readonly string[]) => Promise<WizardOutcome> {
  return (folder, roots) =>
    runWizard(
      {title: ports.translate(WIZARD_TEMPLATES.S024), folder, roots},
      ports,
      new AbortController().signal,
    );
}
