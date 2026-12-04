import {throws} from 'node:assert';
import {guardRunHome} from './run-home-guard.ts';

describe('the run-home guard', () => {
  it("the home at the run's own home folder passes", () => {
    guardRunHome('/run-4046/home', '/run-4046');
  });

  it("the home outside the run's folder is refused, naming both paths", () => {
    throws(
      () => {
        guardRunHome('/home/account', '/run-4046');
      },
      /the home is \/home\/account, not \/run-4046\/home/,
    );
  });

  it('an unset run folder is refused, naming the home it would act on', () => {
    throws(
      () => {
        guardRunHome('/home/account', '');
      },
      /the run's folder is not set; the rows would act on the home \/home\/account/,
    );
  });
});
