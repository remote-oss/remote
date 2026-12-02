import {deepStrictEqual} from 'node:assert';
import {homeRunFolderOf} from '../tests/acceptance/windows/home-folder.ts';

describe('the folders of a run under the home folder (card #3623, H5)', () => {
  it('#3623: the folder of a run is under the home, in a folder of its own named by the run, and never the home itself', () => {
    deepStrictEqual(
      [
        homeRunFolderOf('/home/runner', '2468-1-77'),
        homeRunFolderOf('/home/runner', 'local-4242'),
        homeRunFolderOf('/home/runner/', 'local-4242'),
      ],
      [
        '/home/runner/.remote-oss-acceptance/2468-1-77',
        '/home/runner/.remote-oss-acceptance/local-4242',
        '/home/runner/.remote-oss-acceptance/local-4242',
      ],
    );
  });

  it('#3623: two runs get two folders', () => {
    deepStrictEqual(
      homeRunFolderOf('/h', 'a') === homeRunFolderOf('/h', 'b'),
      false,
    );
  });
});
