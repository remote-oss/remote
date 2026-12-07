/**
 * @fileoverview What every host channel shares to keep the channel contract: the program piece that joins a script's
 * standard error to its standard output, the POSIX script that ends a cancelled script's whole process tree, and the
 * line splitter that bounds a pending line.
 */

/**
 * The front of a POSIX shell's program that joins the script's standard error to its standard output, in order. The
 * shell's own standard error stays open on descriptor 3 until it exits: `kubectl exec` ends a session's input once the
 * process closes its standard error. A process a script leaves running closes descriptor 3 (`3>&-`), so that it doesn't
 * hold the session open after the shell ends.
 */
export const JOINED_ERRORS = 'exec 3>&2 2>&1; ';

/** A process id as a shell's first line reports it. */
export const PROCESS_ID = /^[1-9][0-9]*$/;

/** The command before a shell's prelude: its own process id, on a line of its own, so that a cancel can end its tree. */
export const REPORT_PROCESS_ID = 'printf "%s\\n" "$$"; ';

/** The most characters a channel holds of a line with no line end yet, before it hands them on as a line. */
export const LONGEST_PENDING_LINE = 64 * 1024;

/**
 * A POSIX shell script that ends the process tree of the process `$1`. It first stops the process, then its descendants
 * parents first, reading the tree again until it no longer grows (at most three times), so that no member runs or forks
 * while the others are signalled. It then sends TERM to every member and continues them in the reverse order, each
 * process before its parent and the process last: a member with no handler ends as it continues, so no shell sees its
 * child end and runs its next command. A HUP, INT or TERM to the script itself before that continues what it stopped
 * and ends it, so it never leaves a frozen tree. KILL follows after 5 s, and the script ends once they have gone, or 1 s
 * after the KILL. It reads the tree from `ps -A -o pid= -o ppid=`, which procps, busybox and macOS share, so it needs
 * no job control. A process that left the tree by being re-parented is not in it, and is untouched.
 */
export const TREE_KILL_SCRIPT = [
  'root=$1',
  'parentsFirst() {',
  '  for child in $(printf \'%s\\n\' "$table" | awk -v parent="$1" \'$2 == parent { print $1 }\'); do',
  '    printf \'%s\\n\' "$child"',
  '    parentsFirst "$child"',
  '  done',
  '}',
  'kill -s STOP "$root" 2>/dev/null',
  "trap 'kill -s CONT $root $stopped 2>/dev/null; exit 1' HUP INT TERM",
  'stopped=',
  'rounds=0',
  'while [ "$rounds" -lt 3 ]; do',
  '  table=$(ps -A -o pid= -o ppid=)',
  '  found=$(parentsFirst "$root")',
  '  [ "$found" = "$stopped" ] && break',
  '  stopped=$found',
  '  kill -s STOP $stopped 2>/dev/null',
  '  rounds=$((rounds + 1))',
  'done',
  "members=\"$(printf '%s\\n' $stopped | awk '{ order[NR] = $1 } END { for (line = NR; line > 0; line--) print order[line] }') $root\"",
  'kill -s TERM $members 2>/dev/null',
  'kill -s CONT $members 2>/dev/null',
  'trap - HUP INT TERM',
  'waited=0',
  'while [ "$waited" -lt 50 ]; do',
  '  alive=',
  '  for member in $members; do',
  '    kill -0 "$member" 2>/dev/null && alive=yes',
  '  done',
  '  [ -z "$alive" ] && exit 0',
  '  sleep 0.1',
  '  waited=$((waited + 1))',
  'done',
  'kill -s KILL $members 2>/dev/null',
  'waited=0',
  'while [ "$waited" -lt 10 ]; do',
  '  alive=',
  '  for member in $members; do',
  '    kill -0 "$member" 2>/dev/null && alive=yes',
  '  done',
  '  [ -z "$alive" ] && exit 0',
  '  sleep 0.1',
  '  waited=$((waited + 1))',
  'done',
  'exit 0',
].join('\n');

/** The lines of a stream of text, each told without its line end, and any line longer than `LONGEST_PENDING_LINE` told in parts of that length. */
export class BoundedLines {
  private pending = '';
  private readonly onLine: (line: string) => void;

  /** Lines told to `onLine`. */
  constructor(onLine: (line: string) => void) {
    this.onLine = onLine;
  }

  /** Takes the next piece of the stream, telling each line it completes and each full pending part. */
  push(piece: string): void {
    const text = this.pending + piece;
    const lastEnd = text.lastIndexOf('\n');
    for (const line of lastEnd < 0 ? [] : text.slice(0, lastEnd).split('\n')) {
      this.tell(line.replace(/\r$/u, ''));
    }
    let rest = text.slice(lastEnd + 1);
    while (rest.length > LONGEST_PENDING_LINE) {
      this.onLine(rest.slice(0, LONGEST_PENDING_LINE));
      rest = rest.slice(LONGEST_PENDING_LINE);
    }
    this.pending = rest;
  }

  /** Tells the last line, when the stream ended without a line end. */
  flush(): void {
    if (this.pending !== '') {
      this.tell(this.pending.replace(/\r$/u, ''));
      this.pending = '';
    }
  }

  /** Tells `line`, cut into parts of at most `LONGEST_PENDING_LINE` characters. */
  private tell(line: string): void {
    for (let start = 0; start < line.length; start += LONGEST_PENDING_LINE) {
      this.onLine(line.slice(start, start + LONGEST_PENDING_LINE));
    }
    if (line === '') {
      this.onLine('');
    }
  }
}
