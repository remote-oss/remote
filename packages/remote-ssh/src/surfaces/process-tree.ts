/**
 * @fileoverview The processes a Windows login terminal leaves behind: its shell's descendants are read while a question
 * is open, and ended when the attempt fails. A jump host's own ssh outlives the outer one there, with no parent to be
 * found by after it, so the tree is kept while the outer ssh is alive. A process is ended only when it still has the
 * creation time it had when it was kept, so an identifier a later process reused is never ended.
 */

/** One process of the machine: its identifier, its parent's, and the time it was created. */
export interface ProcessEntry {
  processId: number;
  parentId: number;
  created: string;
}

/** What the tree of a login terminal needs of the machine. */
export interface ProcessPort {
  /** Every process now running. */
  list(): Promise<readonly ProcessEntry[]>;
  /** Ends the process `processId`. */
  end(processId: number): void;
}

/** The processes kept under a terminal's own. */
export interface RecordedProcesses {
  /** Reads the processes under `rootId` and keeps those not kept yet; a read that fails is told by `endAll`. */
  record(rootId: PromiseLike<number | undefined>): void;
  /** Ends each kept process that still runs with its creation time; the failure's text, none when it went well. */
  endAll(): Promise<string | undefined>;
}

/** The PowerShell program of Windows, which reads the processes with the creation times as ISO text. */
const POWERSHELL = 'powershell.exe';

/** The command that lists every process as JSON. */
const LIST_COMMAND =
  "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{n='Created';e={$_.CreationDate.ToString('o')}} | ConvertTo-Json -Compress";

/** The text of the failure `caught` is. */
function reasonOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** The entries `json` lists: PowerShell gives one process as an object and several as an array. */
function entriesOf(json: string): ProcessEntry[] {
  const parsed = JSON.parse(json) as unknown;
  const rows = (Array.isArray(parsed) ? parsed : [parsed]) as Array<{
    ProcessId: number;
    ParentProcessId: number;
    Created: string;
  }>;
  return rows.map(listed => ({
    processId: listed.ProcessId,
    parentId: listed.ParentProcessId,
    created: listed.Created,
  }));
}

/** The process port of Windows, over a program runner and the kill of a process. */
export function windowsProcessPort(
  run: (program: string, parameters: readonly string[]) => Promise<string>,
  end: (processId: number) => void,
): ProcessPort {
  return {
    list: async () =>
      entriesOf(
        await run(POWERSHELL, [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          LIST_COMMAND,
        ]),
      ),
    end,
  };
}

/** The processes under `rootId` in `entries`, the root not among them. */
function descendantsOf(
  entries: readonly ProcessEntry[],
  rootId: number,
): ProcessEntry[] {
  const found: ProcessEntry[] = [];
  const known = new Set<number>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const entry of entries) {
      if (known.has(entry.parentId) && !known.has(entry.processId)) {
        known.add(entry.processId);
        found.push(entry);
        grew = true;
      }
    }
  }
  return found;
}

/** The processes kept under a terminal, through `port`; with none (off Windows) nothing is read and nothing ended. */
export function recordedProcessesOf(
  port: ProcessPort | undefined,
): RecordedProcesses {
  const kept = new Map<string, ProcessEntry>();
  const reads: Array<Promise<string | undefined>> = [];
  return {
    record: rootId => {
      if (port === undefined) {
        return;
      }
      reads.push(
        (async () => {
          try {
            const root = await rootId;
            if (root === undefined) {
              return undefined;
            }
            for (const entry of descendantsOf(await port.list(), root)) {
              kept.set(`${String(entry.processId)} ${entry.created}`, entry);
            }
            return undefined;
          } catch (caught) {
            return reasonOf(caught);
          }
        })(),
      );
    },
    endAll: async () => {
      if (port === undefined) {
        return undefined;
      }
      const failures = (await Promise.all(reads)).filter(
        detail => detail !== undefined,
      );
      if (kept.size === 0) {
        return failures[0];
      }
      try {
        const running = new Set(
          (await port.list()).map(
            entry => `${String(entry.processId)} ${entry.created}`,
          ),
        );
        for (const [key, entry] of kept) {
          if (running.has(key)) {
            try {
              port.end(entry.processId);
            } catch (caught) {
              failures.push(reasonOf(caught));
            }
          }
        }
      } catch (caught) {
        failures.push(reasonOf(caught));
      }
      return failures[0];
    },
  };
}
