/**
 * @fileoverview The README of a sample fork (#3971): upstream's README with the rules of #1980's README ruling
 * applied. The credit paragraph comes first; each line that opens the editor on one of upstream's remote extensions
 * is removed, with the blank line before it; each link to upstream's remote documentation or to one of its remote
 * extensions on the Marketplace leads to our extension's page on Open VSX; every other byte stays, and the README's
 * line ends are kept.
 */

/** The samples kept as forks, by the name in their repository, each with the label our sample list shows. */
export const SAMPLE_LABELS: ReadonlyMap<string, string> = new Map([
  ['cpp', 'C++'],
  ['go', 'Go'],
  ['java', 'Java'],
  ['dotnet', '.NET'],
  ['node', 'Node'],
  ['php', 'PHP'],
  ['python', 'Python'],
  ['rust', 'Rust'],
]);

/** Where a rewritten link leads: our Dev Containers extension on Open VSX. */
export const OPEN_VSX_PAGE =
  'https://open-vsx.org/extension/remote-oss/remote-containers';

/** How the credit paragraph starts: a README that starts so has it already. */
const CREDIT_START = 'This repository is a fork of';

/** What a line that opens the editor on one of upstream's remote extensions holds. */
const EDITOR_LINK = 'vscode://ms-vscode-remote.';

/**
 * A link to upstream's remote documentation or to one of its remote extensions on the Marketplace, up to the first
 * space, closing bracket, angle bracket or quote.
 */
const DOCUMENT_LINK =
  /https?:\/\/(?:aka\.ms\/vscode-remote|code\.visualstudio\.com\/docs\/(?:remote|devcontainers)\/|marketplace\.visualstudio\.com\/items\?itemName=ms-vscode-remote\.)[^\s)\]>"']*/gu;

/** The credit paragraph of the fork of `language`, whose sample is `label`, ended by a blank line. */
function creditOf(language: string, label: string, lineEnd: string): string {
  const upstream = `microsoft/vscode-remote-try-${language}`;
  return (
    `${CREDIT_START} [${upstream}](https://github.com/${upstream}), kept as the "${label}" sample of remote-oss's ` +
    "Dev Containers extension (Dev Containers: Try a Dev Container Sample...). The original's license and " +
    `copyright notices apply unchanged.${lineEnd}${lineEnd}`
  );
}

/**
 * The README of the fork of `language` made from `upstream`, its upstream's README. Its lines end as upstream's do:
 * the README is split at CRLF when it holds one and at LF otherwise, and joined again with the same. Applied to its
 * own output, it gives that output again.
 */
export function forkReadme(language: string, upstream: string): string {
  const label = SAMPLE_LABELS.get(language);
  if (label === undefined) {
    throw new Error(`${language} is not one of the sample forks`);
  }
  const lineEnd = upstream.includes('\r\n') ? '\r\n' : '\n';
  const kept: string[] = [];
  for (const line of upstream.split(lineEnd)) {
    if (line.includes(EDITOR_LINK)) {
      if (kept.at(-1)?.trim() === '') {
        kept.pop();
      }
      continue;
    }
    kept.push(line);
  }
  const rewritten = kept.join(lineEnd).replace(DOCUMENT_LINK, OPEN_VSX_PAGE);
  return rewritten.startsWith(CREDIT_START)
    ? rewritten
    : `${creditOf(language, label, lineEnd)}${rewritten}`;
}
