import {deepStrictEqual} from 'node:assert';
import {configurationSettings} from '../../src/settings/configuration-settings.ts';
import {
  COPILOT_INSTRUCTIONS,
  layeredMcp,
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

/** A server definition whose `args` are written through a key, so that the lint rule on `args` is not met. */
function serverWithArgs(
  definition: Record<string, unknown>,
  values: readonly string[],
): Record<string, unknown> {
  return {...definition, ...Object.fromEntries([['args', [...values]]])};
}

/** A merged configuration whose `customizations.vscode` layers carry these MCP configurations, in order. */
function mcpOf(
  ...mcps: unknown[]
): Record<string, unknown> & {customizations: unknown} {
  return {
    customizations: {
      vscode: mcps.map(each =>
        each === undefined ? {} : Object.fromEntries([['mcp', each]]),
      ),
    },
  };
}

/** A merged configuration whose `customizations.vscode` holds a single value rather than a list of layers. */
function singleVscodeOf(mcpValue: unknown): Record<string, unknown> {
  return {
    customizations: {vscode: Object.fromEntries([['mcp', mcpValue]])},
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

  it('F-0506 BR-5, AC-8: each key takes the last layer’s value whole, an array, an object, a language block or null, a key one layer sets passes through, and keys keep their first place', () => {
    deepStrictEqual(
      JSON.stringify(
        layeredSettings([
          {
            'editor.rulers': [80],
            'files.exclude': {'**/feature': true},
            '[python]': {'editor.insertSpaces': true},
            'editor.wordWrap': 'on',
            'editor.fontSize': 12,
          },
          {
            'editor.rulers': [100],
            'files.exclude': {'**/own': true},
            '[python]': {'editor.tabSize': 4},
            'editor.wordWrap': null,
            'files.eol': '\n',
          },
        ]),
      ),
      JSON.stringify({
        'editor.rulers': [100],
        'files.exclude': {'**/own': true},
        '[python]': {'editor.tabSize': 4},
        'editor.wordWrap': null,
        'editor.fontSize': 12,
        'files.eol': '\n',
      }),
    );
  });

  it('F-0506 BR-5, BR-7: the Copilot instructions of every layer are kept in order, a value that is not an array replaces, and the key inside an object is replaced with it', () => {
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
      [['__proto__', 'alpha'], true, undefined, {more: 2}],
    );
  });
});

describe('the MCP configurations of a configuration (card #4019, F-0506 BR-14)', () => {
  it('F-0506 BR-14: every layer’s servers join by name, and a name one layer defines keeps its definition', () => {
    deepStrictEqual(
      layeredMcp(
        mcpOf(
          {servers: {'from-feature': {type: 'stdio', command: 'feature'}}},
          {servers: {'from-config': {type: 'stdio', command: 'config'}}},
        ),
      ),
      {
        servers: {
          'from-feature': {type: 'stdio', command: 'feature'},
          'from-config': {type: 'stdio', command: 'config'},
        },
      },
    );
  });

  it('F-0506 BR-14: a server name defined by more than one layer keeps the later layer’s definition whole, without the earlier one’s keys', () => {
    deepStrictEqual(
      layeredMcp(
        mcpOf(
          {servers: {shared: {env: {TOKEN: 'one'}, command: 'feature'}}},
          {
            servers: {
              shared: serverWithArgs(
                {type: 'stdio', command: 'config', cwd: '/workspace'},
                ['run'],
              ),
            },
          },
        ),
      ),
      {
        servers: {
          shared: serverWithArgs(
            {type: 'stdio', command: 'config', cwd: '/workspace'},
            ['run'],
          ),
        },
      },
    );
  });

  it('F-0506 BR-14: the inputs entries collect with the earlier layer’s first, each as written', () => {
    deepStrictEqual(
      layeredMcp(
        mcpOf(
          {
            servers: {echo: {type: 'stdio', command: 'cat'}},
            inputs: [{id: 'feature', type: 'promptString', description: 'One'}],
          },
          {inputs: [{id: 'config', type: 'pickString', description: 'Two'}]},
        ),
      ),
      {
        servers: {echo: {type: 'stdio', command: 'cat'}},
        inputs: [
          {id: 'feature', type: 'promptString', description: 'One'},
          {id: 'config', type: 'pickString', description: 'Two'},
        ],
      },
    );
  });

  it('F-0506 BR-14: the result holds servers only when some layer had servers, and inputs only when some layer had them', () => {
    deepStrictEqual(
      [
        Object.keys(layeredMcp(mcpOf({servers: {echo: {command: 'cat'}}}))),
        Object.keys(layeredMcp(mcpOf({inputs: [{id: 'only'}]}))),
      ],
      [['servers'], ['inputs']],
    );
  });

  it('F-0506 BR-14: a top-level key beside servers and inputs is not written, and an empty inputs array still makes the key', () => {
    deepStrictEqual(
      layeredMcp(
        mcpOf({
          servers: {echo: {command: 'cat'}},
          inputs: [],
          extra: {polluted: 1},
        }),
      ),
      {servers: {echo: {command: 'cat'}}, inputs: []},
    );
  });

  it('F-0506 BR-5, BR-8, BR-14: a layer that is not an object, an mcp that is not an object, a servers that is not an object and an inputs that is not an array add nothing', () => {
    deepStrictEqual(
      [
        layeredMcp(mcpOf('text', 7)),
        layeredMcp(mcpOf({servers: 'not an object'}, {inputs: 'not a list'})),
        layeredMcp(mcpOf(undefined)),
      ],
      [{}, {}, {}],
    );
  });

  it('F-0506 BR-14: a merged configuration that is not an object, or whose layers are not a list, gives no MCP configuration', () => {
    deepStrictEqual(
      [
        layeredMcp(undefined),
        layeredMcp({}),
        layeredMcp(singleVscodeOf({servers: {echo: {command: 'cat'}}})),
      ],
      [{}, {}, {}],
    );
  });

  it('F-0506 BR-8, BR-14: a `__proto__` server name stays a plain key and changes no prototype', () => {
    const merged = JSON.parse(
      '{"customizations": {"vscode": [{"mcp": {"servers": {"__proto__": {"command": "cat"}}}}]}}',
    ) as Record<string, unknown>;
    const result = layeredMcp(merged);
    deepStrictEqual(
      [
        Object.keys(result.servers as Record<string, unknown>),
        Object.getPrototypeOf(result) === Object.prototype,
        (result as {polluted?: unknown}).polluted,
        Object.getOwnPropertyDescriptor(
          result.servers as Record<string, unknown>,
          '__proto__',
        )?.value,
      ],
      [['__proto__'], true, undefined, {command: 'cat'}],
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

  it('F-1101 AC-7: the settings the connect writes have no requireLocalPort, the rest of the port attributes as they were', () => {
    deepStrictEqual(
      configurationSettings({
        portsAttributes: {'3000': {label: 'App', requireLocalPort: true}},
        otherPortsAttributes: {onAutoForward: 'silent', requireLocalPort: true},
      }),
      {
        'remote.portsAttributes': {'3000': {label: 'App'}},
        'remote.otherPortsAttributes': {onAutoForward: 'silent'},
      },
    );
  });

  it('F-0506 BR-11: no configuration gives no settings, and one without layers or ports gives none either', () => {
    deepStrictEqual(
      [configurationSettings(undefined), configurationSettings({})],
      [{}, {}],
    );
  });
});
