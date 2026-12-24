import {deepStrictEqual} from 'node:assert';
import {pickChainOf} from '../../src/authoring/pick-chain.ts';
import {FakeQuickPick} from './quick-pick.fixture.ts';

/** A row of a fake pick. */
interface Row {
  label: string;
}

/** A chain, the fake picks it made, and the factory over them. */
function chainOver(): {
  chain: ReturnType<typeof pickChainOf>;
  made: Array<FakeQuickPick<Row>>;
  create: () => FakeQuickPick<Row>;
} {
  const chain = pickChainOf();
  const made: Array<FakeQuickPick<Row>> = [];
  const create = chain.chained(() => {
    const picker = new FakeQuickPick<Row>();
    made.push(picker);
    return picker;
  });
  return {chain, made, create};
}

describe('the picks of one run of the wizard (card #5902)', () => {
  it('F-0413 7.E2, F-0801 7.E4: a pick its step hides stays shown, and shows kept open on focus out whatever its screen set', () => {
    const {made, create} = chainOver();
    const picker = create();
    picker.ignoreFocusOut = false;
    picker.items = [{label: 'web'}];
    picker.show();
    picker.hide();
    deepStrictEqual(
      [made[0]?.shown, made[0]?.hidden, made[0]?.ignoreFocusOut, picker.items],
      [true, false, true, [{label: 'web'}]],
    );
  });

  it('F-0413 7.E2: the run’s outcome hides the pick still shown, the last one made', () => {
    const {chain, made, create} = chainOver();
    create().show();
    create().show();
    chain.ended();
    deepStrictEqual(
      made.map(each => each.hidden),
      [false, true],
    );
  });

  it('F-0413 7.E2: a failed run leaves its pick shown, and the user’s close then hides it', () => {
    const {chain, made, create} = chainOver();
    const picker = create();
    picker.show();
    chain.failed();
    const before = made[0]?.hidden;
    picker.hide();
    deepStrictEqual([before, made[0]?.hidden], [false, true]);
  });

  it('F-0413 7.E2: an accept runs its step while the run goes on, and only disposes the pick once the run has failed', () => {
    const {chain, made, create} = chainOver();
    const picker = create();
    const accepted: string[] = [];
    picker.onDidAccept(() => {
      accepted.push('step');
    });
    picker.items = [{label: 'web'}];
    picker.accept('web');
    chain.failed();
    picker.accept('web');
    deepStrictEqual([accepted, made[0]?.disposed], [['step'], true]);
  });
});
