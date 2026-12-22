import {throws} from 'node:assert';
import path from 'node:path';
import {guardRunHome} from './run-home-guard.ts';

/** The folder of a run and the home folder the guard expects below it, in the platform's form. */
const RUN_FOLDER = '/run-4046';
const RUN_HOME = path.join(RUN_FOLDER, 'home');

describe('the run-home guard', () => {
  it("the home at the run's own home folder passes", () => {
    guardRunHome(RUN_HOME, RUN_FOLDER);
  });

  it("the home outside the run's folder is refused, naming both paths", () => {
    throws(
      () => {
        guardRunHome('/home/account', RUN_FOLDER);
      },
      (error: Error) =>
        error.message ===
        `the rows need the run's own home: the home is /home/account, not ${RUN_HOME}`,
    );
  });

  it('an unset run folder is refused, naming the home it would act on', () => {
    throws(() => {
      guardRunHome('/home/account', '');
    }, /the run's folder is not set; the rows would act on the home \/home\/account/);
  });
});
