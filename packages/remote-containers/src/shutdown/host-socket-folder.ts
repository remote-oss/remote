/**
 * @fileoverview The folder of the shutdown helper's socket on an SSH host (brief-remote-ssh-engines §3 item 6): the
 * host's runtime folder when its environment names one, else a folder of the user's own in the host's temporary
 * folder. One script of ours makes the folder when it is missing and checks it before the helper binds and before any
 * lease connects; it prints its verdict as a marker line of our own (ADR-0010), and a refusal means no helper, no lease
 * and one log line.
 */

/** The marker line's name: a new family starts with `remote-oss-` (ADR-0010 rule 1). */
const MARKER = 'remote-oss-shutdown-folder';

/** Why the folder or the socket in it was refused, as the script prints it. */
type SocketFolderRefusal =
  | 'cannot-create'
  | 'not-a-directory'
  | 'not-owned'
  | 'not-private'
  | 'bad-socket';

const REFUSALS: readonly SocketFolderRefusal[] = [
  'cannot-create',
  'not-a-directory',
  'not-owned',
  'not-private',
  'bad-socket',
];

/**
 * The script, run as `sh -c <script> remote-oss-shutdown <runtime folder or empty> <temporary folder> <socket name>`.
 * `find` with `-prune` tells the kind, the owner and the mode of the path itself and follows no link, so a link is
 * neither a directory nor a socket; `-perm 700` is the exact mode.
 */
export const SOCKET_FOLDER_SCRIPT = `
runtime=$1
temporary=$2
name=$3
user=$(id -u)
if [ -n "$runtime" ]; then
  folder=$runtime
else
  folder=$temporary/remote-oss-$user
  if [ ! -e "$folder" ] && [ ! -L "$folder" ]; then
    (umask 077 && mkdir "$folder") 2>/dev/null
  fi
fi
refuse() { printf '%s refused %s\\n' ${MARKER} "$1"; exit 0; }
[ -e "$folder" ] || refuse cannot-create
[ -n "$(find "$folder" -prune -type d -print)" ] || refuse not-a-directory
[ -n "$(find "$folder" -prune -user "$user" -print)" ] || refuse not-owned
[ -n "$(find "$folder" -prune -perm 700 -print)" ] || refuse not-private
if [ -n "$name" ] && { [ -e "$folder/$name" ] || [ -L "$folder/$name" ]; }; then
  [ -n "$(find "$folder/$name" -prune -type s -user "$user" -print)" ] || refuse bad-socket
fi
printf '%s ok %s\\n' ${MARKER} "$folder"
`;

/** What the script's output gave. */
export type SocketFolderVerdict =
  | {kind: 'ready'; folder: string}
  | {kind: 'refused'; reason: SocketFolderRefusal}
  | {kind: 'noMarker'};

/**
 * The verdict of the script's output: the last marker line whole, matched exactly after one trailing `\r`; every other
 * line is the host's and is ignored (ADR-0010). A path that is not absolute, or a reason we do not know, is no marker.
 */
export function socketFolderVerdictOf(output: string): SocketFolderVerdict {
  let verdict: SocketFolderVerdict = {kind: 'noMarker'};
  for (const rawLine of output.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const [name, kind, ...rest] = line.split(' ');
    const value = rest.join(' ');
    if (name !== MARKER) {
      continue;
    }
    if (kind === 'ok' && value.startsWith('/')) {
      verdict = {kind: 'ready', folder: value};
    } else if (
      kind === 'refused' &&
      REFUSALS.includes(value as SocketFolderRefusal)
    ) {
      verdict = {kind: 'refused', reason: value as SocketFolderRefusal};
    }
  }
  return verdict;
}

/** The line the window's log gets when the helper's folder is not usable. */
export function socketFolderRefusalLine(verdict: SocketFolderVerdict): string {
  const reason =
    verdict.kind === 'refused'
      ? verdict.reason
      : 'the check printed no verdict';
  return `the shutdown helper's socket folder on the SSH host was refused (${reason}): this window's container on the host won't be stopped when it closes`;
}

/**
 * The arguments the script takes: the host's runtime folder or none, its temporary folder, and the socket's name, or
 * none for the check that runs before the socket's name is known.
 */
export function socketFolderArguments(
  hostEnvironment: Readonly<Record<string, string>>,
  socketName: string,
): string[] {
  return [
    hostEnvironment.XDG_RUNTIME_DIR ?? '',
    hostEnvironment.TMPDIR ?? '/tmp',
    socketName,
  ];
}
