/**
 * @fileoverview Try a Dev Container Sample: the table of the eight sample repositories, which is data of the extension
 * and fetches nothing, and the command that picks one and clones it into a volume. A window in Restricted Mode is asked
 * first, every time; a trusted one is not. Nothing here touches the editor or the engine itself.
 */

/** The English template of each text of the command, by its string id. */
const SAMPLE_TEMPLATES = {
  S305: 'Select a sample repository to clone in a container volume',
  S131: 'Do you want to continue with trying a sample Dev Container?',
  S092: 'Continue',
  S048: 'Cancel',
} as const;

/** One sample repository: the language it shows, and the address it is cloned from. */
export interface Sample {
  /** The row's label: the language. */
  language: string;
  /** The repository's address, which the row shows beneath its label. */
  url: string;
}

/** The sample repositories of the `remote-oss` organization, in the order of the picker: data, so the addresses change without code. */
export const SAMPLES: readonly Sample[] = [
  {
    language: 'C++',
    url: 'https://github.com/remote-oss/vscode-remote-try-cpp',
  },
  {language: 'Go', url: 'https://github.com/remote-oss/vscode-remote-try-go'},
  {
    language: 'Java',
    url: 'https://github.com/remote-oss/vscode-remote-try-java',
  },
  {
    language: '.NET',
    url: 'https://github.com/remote-oss/vscode-remote-try-dotnet',
  },
  {
    language: 'Node',
    url: 'https://github.com/remote-oss/vscode-remote-try-node',
  },
  {language: 'PHP', url: 'https://github.com/remote-oss/vscode-remote-try-php'},
  {
    language: 'Python',
    url: 'https://github.com/remote-oss/vscode-remote-try-python',
  },
  {
    language: 'Rust',
    url: 'https://github.com/remote-oss/vscode-remote-try-rust',
  },
];

/** One row of the picker: the language on its first line and its address on the second, with no description and no icon. */
export interface SampleRow {
  label: string;
  detail: string;
}

/** The rows of the picker, in the order of the table. */
export function sampleRows(): SampleRow[] {
  return SAMPLES.map(sample => ({label: sample.language, detail: sample.url}));
}

/** What the command needs of the editor and the engine. */
export interface TrySamplePorts {
  /** The engine check, which shows its own dialog when the engine isn't ready. */
  engineReady(): Promise<boolean>;
  /** Whether the window is trusted, or Workspace Trust is off. */
  trusted(): boolean;
  /** Shows the picker of `rows` with `placeholder`, the first row focused, and gives the row picked, or none once it was left. */
  pick(
    rows: readonly SampleRow[],
    placeholder: string,
  ): Promise<SampleRow | undefined>;
  /** Shows a modal warning with `buttons`, the first of them primary, and gives the one pressed; none when it was closed. */
  confirm(
    message: string,
    buttons: readonly string[],
  ): Promise<string | undefined>;
  /** Clones the repository at `address` into its volume and reloads the window there. */
  clone(address: string): Promise<void>;
  /** Turns an English template into the text for the display language. */
  translate(template: string): string;
}

/**
 * Runs the command once. The engine is checked first, then the sample is picked; in Restricted Mode only, a modal
 * question follows, which is never remembered. Every way out before the clone leaves the window as it was.
 */
export async function trySample(ports: TrySamplePorts): Promise<void> {
  if (!(await ports.engineReady())) {
    return;
  }
  const picked = await ports.pick(
    sampleRows(),
    ports.translate(SAMPLE_TEMPLATES.S305),
  );
  const sample = SAMPLES.find(each => each.url === picked?.detail);
  if (sample === undefined) {
    return;
  }
  if (!ports.trusted()) {
    const proceed = ports.translate(SAMPLE_TEMPLATES.S092);
    const answer = await ports.confirm(ports.translate(SAMPLE_TEMPLATES.S131), [
      proceed,
      ports.translate(SAMPLE_TEMPLATES.S048),
    ]);
    if (answer !== proceed) {
      return;
    }
  }
  await ports.clone(sample.url);
}
