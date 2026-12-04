import {
  closeWindow,
  connectedWithin,
  onHostAs,
  openWindow,
  recordLines,
  variable,
  userSettings,
} from '../windows/harness.ts';
import {closeAllButLocal, DATA_FOLDER} from '../windows/maintenance.ts';
import {
  centreNotifications,
  dialogOf,
  notificationPercent,
  notificationProgress,
  notifications,
} from '../windows/renderer.ts';
import {PLATFORMS} from '../windows/tunnel-support.ts';
import {freshExecHost} from './exec-layout.ts';

function say(tag: string, value: unknown) {
  console.log(
    `M4059 ${tag} ${typeof value === 'string' ? value : JSON.stringify(value)}`,
  );
}

async function host(user: string, script: string): Promise<string> {
  return onHostAs(user, 'sh', '-c', `(${script}) 2>&1; true`);
}

async function round(label: string, setting: string | undefined) {
  await closeAllButLocal();
  await host(
    'harness',
    `pkill -f '${DATA_FOLDER.replace('/.', '/[.]')}/' || true`,
  );
  await host(
    'harness',
    `sleep 2; rm -rf '${DATA_FOLDER}/cli/servers'; rm -f '${DATA_FOLDER}'/.cli.*.log '${DATA_FOLDER}'/cli/agent-host-*.log`,
  );
  await userSettings({
    ...PLATFORMS,
    'remote.SSH.localServerDownload': setting ?? null,
  });
  const name = `m-${label}`;
  const begin = Date.now();
  const looks: unknown[] = [];
  let last = '';
  const active = {on: true};
  const looper = (async () => {
    while (active.on) {
      const at = Date.now() - begin;
      const toast = await notificationProgress(
        name,
        'Downloading VS Code Server...',
      ).catch(() => undefined);
      const percent = await notificationPercent(
        name,
        'Downloading VS Code Server...',
      ).catch(() => undefined);
      const all = await notifications(name).catch(() => []);
      const dialog = await dialogOf(name).catch(() => undefined);
      const stages = recordLines('progress', name).map(line => line.question);
      const key = JSON.stringify([
        toast === undefined,
        percent,
        all,
        dialog?.details,
        stages,
      ]);
      if (key !== last) {
        last = key;
        looks.push({
          at,
          s045: toast === undefined ? 'none' : (percent ?? 'indeterminate'),
          all,
          dialog:
            dialog === undefined
              ? undefined
              : {
                  message: dialog.message,
                  details: dialog.details,
                  buttons: dialog.buttons,
                },
          stages,
        });
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  })();
  const seen = new Set<string>();
  const sampler = (async () => {
    while (active.on) {
      for (const line of (
        await host('root', 'netstat -tnp 2>/dev/null | grep -v " 127.0.0.1:"')
      ).split('\n')) {
        if (line.includes('ESTAB') || line.includes('SYN')) {
          seen.add(line.replace(/\s+/gu, ' '));
        }
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  })();
  await openWindow('harness', name);
  let outcome = 'connected';
  try {
    await connectedWithin(name, 120_000);
  } catch (error) {
    outcome = `not connected: ${String(error).slice(0, 300)}`;
  } finally {
    active.on = false;
    await Promise.all([looper, sampler]);
  }
  say(`${label} outcome`, {outcome, at: Date.now() - begin});
  for (const look of looks) {
    say(`${label} look`, look);
  }
  say(
    `${label} centre`,
    (await centreNotifications(name).catch(() => [])).map(each => each.message),
  );
  say(`${label} connections`, [...seen]);
  say(`${label} hosts`, await host('root', 'cat /etc/hosts'));
  say(
    `${label} supervisor-head`,
    await host(
      'harness',
      `cat '${DATA_FOLDER}'/cli/agent-host-*.log | head -n 12`,
    ),
  );
  say(
    `${label} supervisor`,
    await host(
      'harness',
      `cat '${DATA_FOLDER}'/cli/agent-host-*.log | tail -n 40`,
    ),
  );
  say(
    `${label} serve`,
    await host('harness', `cat '${DATA_FOLDER}'/.cli.*.log | tail -n 60`),
  );
  say(
    `${label} servers`,
    await host('harness', `ls -la '${DATA_FOLDER}/cli/servers'`),
  );
  await closeWindow(name).catch(() => undefined);
}

describe('measure 4059', function () {
  this.timeout(900_000);
  it('measures', async () => {
    await freshExecHost();
    await userSettings({...PLATFORMS});
    await openWindow('harness', 'm-prime');
    await connectedWithin('m-prime', 180_000);
    await closeWindow('m-prime').catch(() => undefined);
    const ip =
      (await host('root', 'getent hosts downloads')).trim().split(/\s+/u)[0] ??
      '';
    const port = variable('HARNESS_DOWNLOADS_PORT');
    say('downloads-ip-known', [ip !== '', port]);
    try {
      say(
        'block',
        await host(
          'root',
          `iptables -I OUTPUT -p tcp --syn ! -o lo ! -d 172.16.0.0/12 -j REJECT; iptables -L OUTPUT -n | head -5`,
        ),
      );
      say(
        'blocked',
        await host(
          'harness',
          'wget -T 3 -O /dev/null http://downloads:' +
            port +
            '/ 2>&1 | tail -2; echo done',
        ),
      );
      await round('unset', undefined);
      await round('off', 'off');
    } finally {
      await host(
        'root',
        `iptables -D OUTPUT -p tcp --syn ! -o lo ! -d 172.16.0.0/12 -j REJECT`,
      );
    }
  });
});
