import type {
  CloneTrustAnswer,
  CloneTrustPorts,
} from '../../src/volumes/clone-command.ts';

/** The trust confirmation of a clone command, answering as `answers` says and recording what it was asked in `calls`. */
export function trustPortsOf(
  answers: {accepted: boolean; trust: CloneTrustAnswer},
  calls: string[],
): CloneTrustPorts {
  return {
    accepted: () => answers.accepted,
    confirm: () => {
      calls.push('trust');
      return Promise.resolve(answers.trust);
    },
    remember: () => {
      calls.push('remember');
      return Promise.resolve();
    },
    learnMore: () => {
      calls.push('learnMore');
    },
    takeSample: () => Promise.resolve(false),
  };
}
