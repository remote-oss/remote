import {deepStrictEqual} from 'node:assert';
import {composeWorkspaceMountOf} from '../../src/volumes/compose-workspace.ts';

const WORKSPACE = {
  workspaceMount: 'type=volume,source=clone-volume,target=/workspaces',
  workspaceFolder: '/workspaces/app',
};

describe('the workspace of a Compose clone in a volume (card #6068)', () => {
  it('F-0413 AC-48: a Compose configuration gets the volume at /workspaces as an external mount', () => {
    deepStrictEqual(
      composeWorkspaceMountOf(
        '{"dockerComposeFile": "docker-compose.yml", "service": "app", // a comment\n}',
        WORKSPACE,
      ),
      'type=volume,source=clone-volume,target=/workspaces,external=true',
    );
  });

  it('F-0413 AC-48: an image configuration, a Compose file with no service and a text that holds no object get no mount', () => {
    deepStrictEqual(
      [
        composeWorkspaceMountOf('{"image": "alpine"}', WORKSPACE),
        composeWorkspaceMountOf(
          '{"dockerComposeFile": "docker-compose.yml"}',
          WORKSPACE,
        ),
        composeWorkspaceMountOf('[]', WORKSPACE),
      ],
      [undefined, undefined, undefined],
    );
  });
});
