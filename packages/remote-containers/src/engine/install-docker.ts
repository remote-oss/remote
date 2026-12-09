/**
 * @fileoverview Install Docker: what the command does on each platform, as data and one flow over ports. Linux opens
 * Docker's install page and nothing else. Windows and macOS download Docker Desktop's installer into the extension's
 * own storage, start it, and say so. The download, the process and the editor's surfaces are ports, so every branch is
 * a unit row.
 */

import {filled} from '../surfaces/filled.ts';
import {ENGINE_LINKS} from '../surfaces/engine-dialogs.ts';

/** The English template of each text of the command, by its string id. */
const INSTALL_TEMPLATES = {
  S137: 'Docker Desktop installation failed. ({0})',
  S138: 'Docker Desktop is already installed. Would you like to reinstall?',
  S139: 'Docker Install',
  S141: 'Docker has been installed. {0}',
  S155: 'Downloading Docker installer...',
  S156: 'Downloading the Docker Desktop installer failed. Do you want to manually download and install?',
  S205: 'Install Instruction',
  S288: 'Reinstall',
  S340: 'The Docker Desktop installation is started. Complete the installation and then start Docker Desktop.',
  Download: 'Download',
  Cancel: 'Cancel',
} as const;

/** What one platform downloads, starts and falls back to. */
export interface InstallerPlan {
  /** The installer for the host's CPU, from Docker's own download location. */
  url: string;
  /** The name of the file in the extension's storage; the download is complete only when it carries this name. */
  fileName: string;
  /** What the download's failure offers to open: Docker's own page for the platform. */
  manualLink: string;
  /** What the installer's failure offers to open: the platform's instructions. */
  instructionLink: string;
}

/** The pages of Docker's own documentation that the failures offer. */
const DESKTOP_PAGES = {
  win32: 'https://docs.docker.com/desktop/setup/install/windows-install/',
  darwin: 'https://docs.docker.com/desktop/setup/install/mac-install/',
} as const;

/** The page a failed download offers on macOS: Docker Desktop's own product page, as the criterion quotes it. */
const MAC_DOWNLOAD_PAGE = 'https://www.docker.com/products/docker-desktop';

/** The four installers, by platform and CPU as Docker names them: data, from Docker's documentation. */
const INSTALLER_URLS = {
  win32: {
    amd64:
      'https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe',
    arm64:
      'https://desktop.docker.com/win/main/arm64/Docker%20Desktop%20Installer.exe',
  },
  darwin: {
    amd64: 'https://desktop.docker.com/mac/main/amd64/Docker.dmg',
    arm64: 'https://desktop.docker.com/mac/main/arm64/Docker.dmg',
  },
} as const;

/** The names the downloaded installers carry in the extension's storage. */
const INSTALLER_FILES = {
  win32: 'DockerDesktopInstaller.exe',
  darwin: 'Docker.dmg',
} as const;

/** The plan of `platform` on `architecture`, or none for a platform that has no installer to download. */
export function installerOf(
  platform: string,
  architecture: string,
): InstallerPlan | undefined {
  if (platform !== 'win32' && platform !== 'darwin') {
    return undefined;
  }
  return {
    url: INSTALLER_URLS[platform][architecture === 'arm64' ? 'arm64' : 'amd64'],
    fileName: INSTALLER_FILES[platform],
    manualLink:
      platform === 'darwin' ? MAC_DOWNLOAD_PAGE : DESKTOP_PAGES[platform],
    instructionLink: DESKTOP_PAGES[platform],
  };
}

/** The installer that is running: it ends with the exit code of the process. */
export interface InstallerRun {
  exited: Promise<number>;
}

/** What the command needs of the editor, the disk, the network and the processes. */
export interface InstallPorts {
  /** The client's platform, as `process.platform` names it. */
  platform: string;
  /** The client's CPU, as `process.arch` names it. */
  architecture: string;
  /** The extension's own storage folder, which only the user can write. */
  storageFolder: string;
  /** Whether the configured Docker CLI resolves to a program that starts. */
  dockerResolves(): Promise<boolean>;
  /** Opens `address` in the browser. */
  openExternal(address: string): Promise<unknown>;
  /** Shows a progress notification with `title`, with no button, while `work` runs. */
  withProgress<Result>(
    title: string,
    work: () => Promise<Result>,
  ): Promise<Result>;
  /** Shows an information notification with no button. */
  inform(message: string): void;
  /** Shows an error notification with `buttons` and gives the one that was pressed, or none once it closed. */
  fail(
    message: string,
    buttons: readonly string[],
  ): Promise<string | undefined>;
  /** Shows a modal question with `buttons`, the first of them primary, and gives the one that was pressed. */
  question(
    message: string,
    buttons: readonly string[],
  ): Promise<string | undefined>;
  /** Downloads `url` to `destination`, a complete file with that name or no file; a failure rejects. */
  download(url: string, destination: string): Promise<void>;
  /** Starts the installer at `file`, Windows' own program, and gives its run once it started; a program that cannot start rejects the run's exit. */
  startInstaller(file: string): Promise<InstallerRun>;
  /** Mounts the disk image at `file` and opens it, as a task the editor lists under `taskName`. */
  openDiskImage(file: string, taskName: string): Promise<void>;
  /** Writes one line to the log. */
  report(line: string): void;
  /** Turns an English template into the text for the display language. */
  translate: (template: string) => string;
  /** A name no other run of the command has, for the folder one run downloads into. */
  uniqueName(): string;
  /** Joins a folder and a file name by the rules of the client's platform. */
  join(folder: string, file: string): string;
}

/** The dialog of the editor that the reinstall question is shown with. */
export interface QuestionWindow {
  showInformationMessage(
    message: string,
    options: {modal: true},
    ...items: Array<{title: string; isCloseAffordance: boolean}>
  ): PromiseLike<{title: string} | undefined>;
}

/**
 * Asks `message` in core's modal information message, with the info icon and not a warning's, and gives the title of
 * the button pressed. The last button is the close affordance, so that core adds no Cancel of its own beside ours.
 */
export async function questionIn(
  window: QuestionWindow,
  message: string,
  buttons: readonly string[],
): Promise<string | undefined> {
  const pressed = await window.showInformationMessage(
    message,
    {modal: true},
    ...buttons.map((title, index) => ({
      title,
      isCloseAffordance: index === buttons.length - 1,
    })),
  );
  return pressed?.title;
}

/** What `{0}` of S137 says of an installer that ended with `code`: the process and its code, then the error output, which is none. */
function exitDetail(file: string, code: number): string {
  return `Process '"${file}"' exited with code ${String(code)}\nError: `;
}

/** The notifications after the installer of Windows ended: S141 for a clean exit, S137 and its button otherwise. */
async function afterInstaller(
  ports: InstallPorts,
  plan: InstallerPlan,
  file: string,
  running: InstallerRun,
): Promise<void> {
  let outcome: string;
  try {
    const code = await running.exited;
    if (code === 0) {
      ports.inform(filled(ports.translate, INSTALL_TEMPLATES.S141, ['']));
      return;
    }
    outcome = exitDetail(file, code);
  } catch (caught) {
    outcome = caught instanceof Error ? caught.message : String(caught);
  }
  const instruction = ports.translate(INSTALL_TEMPLATES.S205);
  const pressed = await ports.fail(
    filled(ports.translate, INSTALL_TEMPLATES.S137, [outcome]),
    [instruction],
  );
  if (pressed === instruction) {
    await ports.openExternal(plan.instructionLink);
  }
}

/**
 * Install Docker. Linux opens Docker's install page and nothing else. Windows asks first when the configured Docker CLI
 * resolves, since Docker Desktop is then installed; both Windows and macOS then download the installer afresh, start it,
 * and tell the user. A failed download offers Docker's own page and fails the command.
 */
export async function installDocker(ports: InstallPorts): Promise<void> {
  const plan = installerOf(ports.platform, ports.architecture);
  if (plan === undefined) {
    await ports.openExternal(ENGINE_LINKS.install);
    return;
  }
  if (ports.platform === 'win32' && (await ports.dockerResolves())) {
    const reinstall = ports.translate(INSTALL_TEMPLATES.S288);
    const answer = await ports.question(
      ports.translate(INSTALL_TEMPLATES.S138),
      [reinstall, ports.translate(INSTALL_TEMPLATES.Cancel)],
    );
    if (answer !== reinstall) {
      return;
    }
  }
  // Each run has a folder of its own, so that two overlapping runs never write into or start each other's file.
  const file = ports.join(
    ports.join(ports.storageFolder, ports.uniqueName()),
    plan.fileName,
  );
  try {
    await ports.withProgress(ports.translate(INSTALL_TEMPLATES.S155), () =>
      ports.download(plan.url, file),
    );
  } catch (caught) {
    ports.report(
      `the Docker installer could not be downloaded: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
    const download = ports.translate(INSTALL_TEMPLATES.Download);
    const message = ports.translate(INSTALL_TEMPLATES.S156);
    void ports.fail(message, [download]).then(pressed => {
      if (pressed === download) {
        return ports.openExternal(plan.manualLink);
      }
      return undefined;
    });
    throw new Error(message, {cause: caught});
  }
  if (ports.platform === 'win32') {
    ports.report(`starting the Docker Desktop installer ${file}`);
    const running = await ports.startInstaller(file);
    ports.inform(ports.translate(INSTALL_TEMPLATES.S340));
    void afterInstaller(ports, plan, file, running).catch((caught: unknown) => {
      ports.report(
        `the end of the Docker installer could not be reported: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    });
    return;
  }
  await ports.openDiskImage(file, ports.translate(INSTALL_TEMPLATES.S139));
  ports.inform(ports.translate(INSTALL_TEMPLATES.S340));
}
