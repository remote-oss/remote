import {
  closeWindow,
  connectedWithin,
  onHostAs,
  openWindow,
  recordLines,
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
  await openWindow('harness', name);
  let outcome = 'connected';
  try {
    await connectedWithin(name, 120_000);
  } catch (error) {
    outcome = `not connected: ${String(error).slice(0, 300)}`;
  } finally {
    active.on = false;
    await looper;
  }
  say(`${label} outcome`, {outcome, at: Date.now() - begin});
  for (const look of looks) {
    say(`${label} look`, look);
  }
  say(
    `${label} centre`,
    (await centreNotifications(name).catch(() => [])).map(each => each.message),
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
    say(
      'hosts-before',
      await host('root', 'cat /etc/hosts; id; getent hosts downloads'),
    );
    await host(
      'root',
      "cp /etc/hosts /tmp/hosts.keep; getent hosts downloads | awk '{print $1}' > /tmp/dl.ip",
    );
    say('downloads-ip-known', await host('root', 'cat /tmp/dl.ip | wc -l'));
    try {
      await host(
        'root',
        "echo '127.0.0.1 downloads' >> /etc/hosts; getent hosts downloads; (wget -q -T 3 -O /dev/null http://downloads/ || echo wget-failed)",
      );
      say(
        'blocked',
        await host(
          'root',
          'getent hosts downloads; (wget -T 3 -O /dev/null http://downloads:1/x || echo wget-failed)',
        ),
      );
      await round('unset', undefined);
      await round('off', 'off');
    } finally {
      await host('root', 'cat /tmp/hosts.keep > /etc/hosts');
    }
  });
});
