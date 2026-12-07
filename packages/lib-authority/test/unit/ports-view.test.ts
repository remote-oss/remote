import {deepStrictEqual} from 'node:assert';
import {createLogger, type Level, type LogLine} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {enablePortsViewAtActivation, PORTS_VIEW_KEY} from '../../src/index.ts';

/** The Ports view host that counts, refuses on demand with an error or any other value, and the log it warns to. */
function portsRowWith(refusal?: unknown) {
  let enabled = 0;
  const sink = new MemorySink();
  enablePortsViewAtActivation(
    {
      enablePortsView: () => {
        enabled += 1;
        // The editor's refusal may be any value, so the fake is a thenable that refuses with it.
        return refusal === undefined
          ? Promise.resolve()
          : ({
              then: (
                fulfilled: unknown,
                reject?: ((reason: unknown) => unknown) | null,
              ) => reject?.(refusal),
            } as unknown as PromiseLike<never>);
      },
    },
    createLogger(sink, {minimumLevel: (): Level => 'info'}),
  );
  return {
    enabledCount: (): number => enabled,
    warnings: (): LogLine[] => sink.lines.filter(line => line.level === 'warn'),
  };
}

/** The Ports view ports that refuses with an error. */
function portsRow(refusal?: Error) {
  return portsRowWith(refusal);
}

/** Lets the promises that are ready run. */
async function turn(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    await Promise.resolve();
  }
}

describe("core's Ports view of the window (card connect-33, card #4517)", () => {
  it('connect-33, containers-85: the window enables the Ports view once, as it registers, with no resolve settled', () => {
    deepStrictEqual(portsRow().enabledCount(), 1);
  });

  it("connect-33: the Ports view's enabling failure is logged and nothing else changes", async () => {
    const ports = portsRow(new Error('no such context'));
    await turn();
    deepStrictEqual(
      ports.warnings().map(line => line.message),
      ['the Ports view could not be enabled: no such context'],
    );
  });

  it('connect-33: a refusal that is not an error is logged by its text', async () => {
    const ports = portsRow();
    const failing = portsRowWith('plain refusal');
    await turn();
    deepStrictEqual(
      [ports.warnings().length, failing.warnings().map(line => line.message)],
      [0, ['the Ports view could not be enabled: plain refusal']],
    );
  });

  it("connect-33: the key core's Ports view reads is forwardedPortsViewEnabled", () => {
    deepStrictEqual(PORTS_VIEW_KEY, 'forwardedPortsViewEnabled');
  });
});
