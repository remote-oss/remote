import {deepStrictEqual} from 'node:assert';
import {workspaceSuffixOf} from '../../src/connect/window-identity.ts';

function suffix(name: string | undefined, context?: string): string {
  return workspaceSuffixOf({name, context}, template => template);
}

describe('the suffix of a dev container window (card containers-08)', () => {
  it('F-0504 AC-1, AC-3: the name, then no name, then an empty name', () => {
    deepStrictEqual(
      [suffix('Proj'), suffix(undefined), suffix('')],
      ['Dev Container: Proj', 'Dev Container', 'Dev Container'],
    );
  });

  it('F-0504 AC-29, AC-30, AC-22: spaces count as a name, and the name is kept as it is', () => {
    deepStrictEqual(
      [suffix('   '), suffix('weird ] name [test'), suffix('{1} {0}')],
      [
        'Dev Container:    ',
        'Dev Container: weird ] name [test',
        'Dev Container: {1} {0}',
      ],
    );
  });

  it('F-0504 AC-31: a context follows the name, or the plain text when there is no name', () => {
    deepStrictEqual(
      [suffix('Ctx Test', 'f0504ctx'), suffix(undefined, 'f0504ctx')],
      ['Dev Container: Ctx Test @ f0504ctx', 'Dev Container @ f0504ctx'],
    );
  });

  it('F-1302 AC-23: the SSH host follows the name like a context, and wins over the Docker context of a Docker Desktop host', () => {
    function named(identity: Parameters<typeof workspaceSuffixOf>[0]): string {
      return workspaceSuffixOf(identity, template => template);
    }
    deepStrictEqual(
      [
        named({name: 'Proj', context: undefined, sshHost: 'devbox'}),
        named({name: undefined, context: undefined, sshHost: 'devbox'}),
        named({name: 'Proj', context: 'f0504ctx', sshHost: 'devbox'}),
      ],
      [
        'Dev Container: Proj @ devbox',
        'Dev Container @ devbox',
        'Dev Container: Proj @ devbox',
      ],
    );
  });

  it('F-0504 BR-2: before the first connect there is no identity, and the text is plain', () => {
    deepStrictEqual(
      workspaceSuffixOf(undefined, template => template),
      'Dev Container',
    );
  });

  it('F-0504 BR-1: the templates are translated', () => {
    deepStrictEqual(
      workspaceSuffixOf({name: 'P', context: undefined}, template =>
        template.replace('Dev Container', 'Conteneur'),
      ),
      'Conteneur: P',
    );
  });

  it('F-0705 AC-7 (card containers-155): a window that explores a volume says Inspect Volume, in the user’s language, whatever the configuration’s name or the context', () => {
    deepStrictEqual(
      [
        workspaceSuffixOf(
          {name: 'Inspect Volume', context: 'ctx', explored: true},
          template => template,
        ),
        workspaceSuffixOf(
          {name: undefined, context: undefined, explored: true},
          template => template.replace('Inspect', 'Examiner'),
        ),
      ],
      ['Inspect Volume', 'Examiner Volume'],
    );
  });

  it('F-0410 AC-16 (card #4403): a recovery window says Recovery Container, in the user’s language, whatever the name or the context, and before an exploring window’s label', () => {
    deepStrictEqual(
      [
        workspaceSuffixOf(
          {name: 'P', context: 'ctx', recovery: true},
          template => template,
        ),
        workspaceSuffixOf(
          {name: undefined, context: undefined, recovery: true, explored: true},
          template => template.replace('Recovery', 'Récupération'),
        ),
      ],
      ['Recovery Container', 'Récupération Container'],
    );
  });
});
