import {deepStrictEqual} from 'node:assert';
import {displayText} from '../../src/relays/display-strings.ts';

describe('the texts of display forwarding', () => {
  it('F-1008 AC-12: the notice of an unreachable display names the service, the kind of host and the display', () => {
    deepStrictEqual(
      displayText('S097', template => template, [
        displayText('x11Display', template => template),
        displayText('localHost', template => template),
        ':99',
      ]),
      'Could not connect to X11 display on local host (:99). Make sure the service is running.',
    );
  });

  it('F-1004 AC-21: the notice of an unreachable GnuPG agent of an SSH host names the agent, the SSH host and the socket', () => {
    deepStrictEqual(
      displayText('S097', template => template, [
        displayText('gpgAgent', template => template),
        displayText('sshHost', template => template),
        '/home/engine/.gnupg/S.gpg-agent.extra',
      ]),
      'Could not connect to gpg-agent on SSH host (/home/engine/.gnupg/S.gpg-agent.extra). Make sure the service is running.',
    );
  });

  it('F-1008 AC-12: the button of the notice is Dismiss, and the texts go through the translation first', () => {
    deepStrictEqual(
      [
        displayText('S122', template => template),
        displayText('S122', template => `<${template}>`),
      ],
      ['Dismiss', '<Dismiss>'],
    );
  });
});
