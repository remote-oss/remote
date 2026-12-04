import {deepStrictEqual} from 'node:assert';
import {configurationSettings} from '../../src/settings/configuration-settings.ts';
import {
  COPILOT_INSTRUCTIONS,
  layeredSettings,
  layerSettings,
} from '../../src/settings/layer-settings.ts';

/** A merged configuration whose `customizations.vscode` layers carry these settings, in order. */
function mergedOf(
  ...settings: unknown[]
): Record<string, unknown> & {customizations: unknown} {
  return {
    customizations: {
      vscode: settings.map(each =>
        each === undefined ? {} : {settings: each},
      ),
    },
  };
}

describe('the layers’ settings and their merge (card #3990, F-0506 BR-5)', () => {
  it('F-0506 BR-5, BR-8: the settings of each layer in order, a layer without an object of settings skipped', () => {
    deepStrictEqual(
      [
        layerSettings(mergedOf({alpha: 1}, undefined, 'text', {beta: 2})),
        layerSettings({}),
        layerSettings({customizations: {vscode: {settings: {alpha: 1}}}}),
        layerSettings({customizations: {vscode: [7, {settings: {gamma: 3}}]}}),
      ],
      [[{alpha: 1}, {beta: 2}], [], [], [{gamma: 3}]],
    );
  });

  it('F-0506 BR-5: objects merge key by key at every depth, a later layer’s value winning, and keys keep their first place', () => {
    deepStrictEqual(
      JSON.stringify(
        layeredSettings([
          {'editor.fontSize': 12, '[python]': {alpha: 1, nested: {xray: 1}}},
          {'[python]': {beta: 2, nested: {yank: 2}}, 'editor.fontSize': 14},
        ]),
      ),
      JSON.stringify({
        'editor.fontSize': 14,
        '[python]': {alpha: 1, nested: {xray: 1, yank: 2}, beta: 2},
      }),
    );
  });

  it('F-0506 BR-5 (arrays replaced until remote-containers#60 says): an array, a scalar or an object of a later layer replaces any other kind whole', () => {
    deepStrictEqual(
      layeredSettings([
        {list: [1, 2], swap: {alpha: 1}, back: 'text'},
        {list: [3], swap: [1], back: {alpha: 1}},
      ]),
      {list: [3], swap: [1], back: {alpha: 1}},
    );
  });

  it('F-0506 BR-7 (the Copilot instructions add up until remote-containers#60 says): every layer’s entries are kept in order, and a value that is not an array replaces', () => {
    deepStrictEqual(
      [
        layeredSettings([
          {[COPILOT_INSTRUCTIONS]: [{text: 'feature'}]},
          {[COPILOT_INSTRUCTIONS]: [{text: 'own'}]},
        ]),
        layeredSettings([
          {[COPILOT_INSTRUCTIONS]: [{text: 'feature'}]},
          {[COPILOT_INSTRUCTIONS]: 'not a list'},
        ]),
        layeredSettings([
          {nested: {[COPILOT_INSTRUCTIONS]: [1]}},
          {nested: {[COPILOT_INSTRUCTIONS]: [2]}},
        ]),
      ],
      [
        {[COPILOT_INSTRUCTIONS]: [{text: 'feature'}, {text: 'own'}]},
        {[COPILOT_INSTRUCTIONS]: 'not a list'},
        {nested: {[COPILOT_INSTRUCTIONS]: [2]}},
      ],
    );
  });

  it('F-0506 BR-8: a `__proto__` key of a configuration stays a plain key and changes no prototype', () => {
    const layers = [
      JSON.parse('{"__proto__": {"polluted": 1}, "alpha": 1}') as Record<
        string,
        unknown
      >,
      JSON.parse('{"__proto__": {"more": 2}}') as Record<string, unknown>,
    ];
    const merged = layeredSettings(layers);
    deepStrictEqual(
      [
        Object.keys(merged),
        Object.getPrototypeOf(merged) === Object.prototype,
        (merged as {polluted?: unknown}).polluted,
        Object.getOwnPropertyDescriptor(merged, '__proto__')?.value,
      ],
      [['__proto__', 'alpha'], true, undefined, {polluted: 1, more: 2}],
    );
  });
});

describe('the machine settings of a configuration (card #3990, F-0506 BR-11)', () => {
  it('F-0506 BR-11: the Copilot instructions first, then the layers’ other settings, then the port attributes by their own rule', () => {
    const merged = {
      ...mergedOf(
        {
          'editor.fontSize': 17,
          'remote.portsAttributes': {'3000': {label: 'Layer'}},
        },
        {[COPILOT_INSTRUCTIONS]: [{text: 'feature'}], 'files.eol': '\n'},
      ),
      portsAttributes: {'3000': {label: 'Top'}, '4000': {label: 'Other'}},
      otherPortsAttributes: {onAutoForward: 'silent'},
    };
    deepStrictEqual(
      JSON.stringify(configurationSettings(merged)),
      JSON.stringify({
        [COPILOT_INSTRUCTIONS]: [{text: 'feature'}],
        'editor.fontSize': 17,
        'files.eol': '\n',
        'remote.portsAttributes': {
          '3000': {label: 'Layer'},
          '4000': {label: 'Other'},
        },
        'remote.otherPortsAttributes': {onAutoForward: 'silent'},
      }),
    );
  });

  it('F-0506 BR-11: no configuration gives no settings, and one without layers or ports gives none either', () => {
    deepStrictEqual(
      [configurationSettings(undefined), configurationSettings({})],
      [{}, {}],
    );
  });
});
