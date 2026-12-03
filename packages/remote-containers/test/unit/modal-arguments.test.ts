import {deepStrictEqual} from 'node:assert';
import {modalArguments} from '../../src/surfaces/modal-arguments.ts';

describe('the arguments of a modal dialog (conformance #3697)', () => {
  it('conformance #3697: a dialog with no message shows its detail as the message, with no detail', () => {
    deepStrictEqual(modalArguments('', 'X'), ['X', {modal: true}]);
  });

  it('conformance #3697: a dialog with a message keeps its message and detail', () => {
    deepStrictEqual(
      [modalArguments('M', 'D'), modalArguments('M', undefined)],
      [
        ['M', {modal: true, detail: 'D'}],
        ['M', {modal: true}],
      ],
    );
  });

  it('conformance #3697: an empty message and an empty detail stay as they are', () => {
    deepStrictEqual(modalArguments('', ''), ['', {modal: true, detail: ''}]);
  });

  it('conformance #3697: an empty message with no detail stays empty, with no detail', () => {
    deepStrictEqual(modalArguments('', undefined), ['', {modal: true}]);
  });
});
