# Brief: the WSL Targets view and the nested route (F-6501, F-6502, F-6503, F-6701)

Part of `brief-remote-wsl.md` (#2348), whose §2 rulings apply here. Owner components: `wsl.targets-view` (area B), D9a
exec-spawner and D9b outer-context (D9, no longer provisional).

## 1. Recent folders (F-6503)

- **Parts of `wsl.targets-view`:**
  - `wsl.recent-folders` (pure): core's entries to rows (BR-2 filter, BR-3 grouping, BR-4 order, BR-7 presentation,
    BR-8 active mark);
  - the recent-list port, lifted from remote-containers' `recent-editor.ts` into lib-authority, with a recording fake (it
    reads core's list; there is no store of ours, BR-10, AC-27);
  - the tree adapter and the three handlers.
- **Which entries a window shows:** a local window shows entries with no outer hop; a window whose outer is `<h>` shows
  entries whose raw outer text after `@` equals `<h>`, never re-encoded. The active mark compares the whole authority. An
  entry whose distro doesn't match the live list is hidden (BR-5).
- **Opening:** the entry's authority text goes to the opener unchanged; D6's match is the one place that folds case.
  Nothing passes `isTrusted` (BR-13, AC-25).
- **The handlers** accept only a node of the current model; a string or a missing argument does nothing (BR-11, AC-19),
  and the out-of-context policy is `silent`. "Remove" changes core's list for every window of the user, so it runs only
  on the user's own action.
- **Texts:** labels and tooltips are plain strings with controls dropped (`withoutControls`, brief-remote-wsl §2 item
  4's tree rule); STR:S004, the active folder row's tooltip, takes the row's label as its `{0}`, as F-6503 says,
  under the same rule. The icon is the `folder-active` codicon. The menu groups are quoted verbatim
  (`2_folder@`, `inline@1`, `inline@2`).
- **A deleted folder (AC-26), `reading-2348-deleted-folder`:** the extension doesn't stat folders (R-60), so the row goes
  only when core has removed the entry; a spec question asks which was meant.
- **An already-open folder (AC-8):** the card checks on the Windows launch whether core's existing-window check runs
  before the force flags; if it doesn't, the handler uses the opener's "core decides" target.
- **Expanded state:** decided in §2.1: item ids `distro:<registered name>`, and `Expanded` when a distro has folder rows.

## 2. The view itself and its distro actions (F-6501, F-6502)

Both specs are `spec:reviewed` (remote-wsl#34, 18 criteria; remote-wsl#35, 15 criteria). Card #5681, built after
#5454 and #5656. Owner: `wsl.targets-view` (area B) for the tree, its items, the welcome and Refresh; D12 for the four
row actions, through D2 and B's window opener.

### 2.1 The tree (`wsl.targets-view`)

- **One `TreeDataProvider` for `targetsWsl`**, registered once. Its roots are the distro rows. A distro row's children
  are F-6503's folder rows from `wsl.recent-folders` (§1), so one provider and one change event serve both.
- **The model** is the window's last read of `inventory.distros({includeDockerDesktop: false})` (D2), held in memory.
  It's read again only on these triggers (BR-7):
  1. the provider's first `getChildren` in this window;
  2. `remote-wsl.explorer.refresh`;
  3. after this window's own Set as Default Distro or Delete Distro, whatever its outcome (F-6502 BR-4, 7.E3).

  A reload or a new window starts a new model, which is AC-12.
  - **Never a trigger:** a timer, F-6202's picker reading the list, F-6102's install finishing (F-6102 AC-7), or D2's
    `onDidChange`. The view doesn't subscribe to `onDidChange`. If nothing else consumes it when #5681 lands, the card
    removes it from D2 and lib-wsl (no dead code).
  - **No progress** and no dialog while it reads (BR-8, AC-13). A read that fails leaves an empty tree and writes one
    log line, with no notification.
- **Which rows:** every distro D2 gives, whatever its state, without exactly `docker-desktop` (BR-1, AC-9). That is
  D2's filter, as the picker has it. Q2 (`docker-desktop-data`) is open, and only `docker-desktop` is left out.
- **The order** (BR-2, AC-4): the picker's comparator, D12's one function, with **no** default-first move. That is
  the code units of `name.toLowerCase()`, ties broken by the registered name's code units (`brief-wsl-picker` §1). The
  default distro keeps its name-order place (AC-5, F-6502 BR-3).
- **Each distro item:**
  - **id:** `distro:<registered name>`, stable across reads, so the expanded state survives a Refresh;
  - **label:** the registered name, controls dropped (`withoutControls`), as §1's folder rows do;
  - **description:** the picker's function: `default distro` (STR:S066) on the default distro, else `wsl1` (STR:S067)
    on a WSL 1 distro, else none. A WSL 1 default shows `default distro` (BR-3 [inferred]);
  - **tooltip,** plain text (BR-4): `<name> (WSL <n>) Connected` (STR:S011) or `<name> (WSL <n>) Not Connected`
    (STR:S035), with `<n>` = `1` or `2`. If D2's row has `version: 'unknown'`, BR-4 gives `<name> Connected` or
    `<name> Not Connected`: no version is invented. The name has its controls dropped (`withoutControls`);
  - **connected** (BR-5, AC-7, AC-8): only when this window's `env.remoteName` is `wsl` and its authority's distro part,
    through D2's `match`, gives this row's registered name. A connected row has icon `vm-active`, context value
    `activeDistro` and no inline buttons. Every other row has `vm` and `inactiveDistro`. The view never looks at other
    windows. In a nested window (F-6701) the whole authority is compared, as §1's active mark does;
  - **no running state** (BR-6, AC-11): nothing in the item depends on WSL's state column;
  - **collapsible state:** `Expanded` when the distro has folder rows (§1), else `None`. This closes §1's open item.
- **The welcome views** are declarative and drawn by core.
  - **`targetsWsl#0`** (AC-15): core's `wslFeatureInstalled` decides it, and its "help view" link is core's. Nothing
    of ours.
  - **`targetsWsl#1`** (7.E2, Q1): the observed reference showed an empty view with no welcome, so we never set
    `wsl.noWSLDistrosInstalled`, and STR:S034 is unused. This corrects decision 5016: F-6101 doesn't say the key is set
    at the view's first read. Its unconsumed-allowlist entry stays, and now names F-6501 Q1 rather than this card.
    The `wsl-nodistro` launch's row reads the empty view.
- **Refresh** (`remote-wsl.explorer.refresh`) reads the model again and fires the change event. It's the same from the
  title button, a key binding or `executeCommand`: a read again is harmless (AC-17, 7.E5, F-6001 §19), and it writes
  nothing. Refresh also reads the recent folders (§1).

### 2.2 The row actions (D12)

Every handler accepts only a distro node of the current model. A missing argument, a string or any other value does
nothing and writes one log line, with the `silent` out-of-context policy (F-6502 AC-13, 7.E5), as §1's folder actions
have it. No handler asks for workspace trust (F-6502 BR-8, AC-14).

| Command | What it does | Spec |
|---|---|---|
| `remote-wsl.explorer.openDistroInCurrentWindow` | `openRemote(opener, `wsl+${registeredName}`, {pathKind: 'folder', target: 'current'})` with no path, as `brief-wsl-picker` §2; a stale row gets the resolver's "Unknown distro: {0}" (STR:S053), with no check of ours (7.E4) | 5.0, AC-4 |
| `remote-wsl.explorer.openDistroInNewWindow` | the same with `target: 'new'` | 6.1, AC-5 |
| `remote-wsl.explorer.setDefaultDistro` | D2's `setDefault(registeredName)`, called also on the row that already shows `default distro`, since the model may be stale (6.5: WSL's default stays the same); then the model is read again. No question (BR-1; STR:S016 and STR:S008 stay unused on this path, F-6502 Q1), no notification (BR-5) | 6.2, 6.5, AC-6, AC-7, AC-15 |
| `remote-wsl.explorer.deleteDistro` | the modal first, always (BR-2); on "Delete", D2's new `unregister(registeredName)`, then the model is read again | 6.3, AC-8 to AC-11 |

- **The delete dialog** (AC-8): an information-severity modal whose only text, in the detail position, is STR:S006
  "Are you sure you want to permanently delete the distro `{0}` including all its data?". `{0}` is the registered
  name as the row shows it, and the backticks are literal. The buttons are "Delete" (primary) and core's "Cancel".
  Escape or "Cancel" changes nothing (AC-9). How the text reaches the detail position is the builder's choice; the
  row reads the dialog's message (empty), its detail and its buttons.
- **After "Delete"** (AC-10, AC-15): no further question and no notification. The row leaves because the model is read
  again.
  - **A failure,** a stale row's included: if `unregister` or `setDefault` fails (7.E3, 7.E4), the view shows nothing of
    ours, writes one log line with WSL's exit status, and reads the model again, so it matches WSL's list.
  - **A deleted connected distro:** its WSL window's reconnect and failure dialog are F-6201's and F-6208's (7.E1,
    AC-11). From the distro's own window (7.E2) it's the same dialog, and nothing of ours follows.
- **Pending handlers:** the five ids of this section leave `PENDING_COMMANDS`. They're `openDistroInCurrentWindow`,
  `openDistroInNewWindow`, `setDefaultDistro`, `deleteDistro` and `refresh`. F-6503's `connectInCurrentWindow`,
  `explorerConnectInNewWindow` and `removeFolder` are different ids, which tgt-2 takes.
- **Only on the user's action:** both D2 writes change WSL for the whole Windows user (BR-6). They run from a node
  handler and nowhere else (contracts D2 "Never").

### 2.3 What needs no code

The manifest already holds the view (`targetsWsl` in `remote`, group `targets@3`, `contribViewsRemote`, F-7903), the
title actions, the inline and context menus with their groups, and the palette entries set to `when: false`, verbatim
per F-7901. That covers F-6501 AC-1, AC-2, AC-14 and AC-16, F-6502 AC-1 to AC-3 and AC-12, and the Restricted Mode
sameness of F-6501 AC-18. Each gets a row and no code.

### 2.4 Rows and launches

| Criteria | Launch, state |
|---|---|
| F-6501 AC-1 to AC-6, AC-9 to AC-14, AC-17; F-6502 AC-1, AC-2, AC-4 to AC-10, AC-12, AC-13, AC-15 | `wsl`, over fixture distros imported for the rows: names that differ in case and in WSL's order, a default that's not first by name, the WSL 1 fixture, one named `docker-desktop` (AC-9). A delete row deletes a disposable fixture of its own. AC-10 and AC-12 register and unregister with `wsl --import` and `wsl --unregister` outside VS Code; AC-11 starts and stops with `wsl -d <fixture> -- true` and `wsl --terminate`. |
| F-6501 AC-7, AC-8; F-6502 AC-3, AC-11 | `wsl`, with a connected WSL window, after #5454 |
| F-6501 AC-15 | `wsl-absent` |
| the empty view of 7.E2 | `wsl-nodistro` |
| F-6501 AC-16 | `wsl-linux`, `wsl-linux-web` |
| F-6501 AC-18; F-6502 AC-14 | `wsl-trust` (`brief-wsl-picker` §6) |
| F-6102 AC-7's Refresh clause | `wsl`: #5678's `c5666-install-finished-part` gains its last clause here, and the line moves to `acceptance` |

F-6501 Q3 (vscode.dev over a tunnel) needs the hosted tunnel service, which ADR-0014 rules out, so no row reads it.
F-6501 Q1 and Q2, F-6502 Q2's failure half and Q4 are open on the spec issues. The readings above stand until they're
answered.

## 3. The nested route (F-6701): D9a and D9b

R-89 and F-6701 BR-8 settle dossier question 3, so D9 is final.
- **D9a exec-spawner:** lib-wsl's spawner, files and session ports over a structural `ExecServer` (`spawn`, `fs.stat`,
  `env()`). Everything above D1 is unchanged. `osPlatform === 'win32'` is the "remote is Windows" test; `osRelease`
  feeds D2's build rules.
- **D9b outer-context:** decodes the window's authority, refuses an outer that isn't `ssh-remote` before any spawn, gets
  the exec server afresh at each use and follows its transport loss, and sets `wslFeatureInstalled` to the outer host's
  WSL presence (brief-remote-wsl §2 item 11).
- **`ConnectInput.execServer`** in lib-authority is landed by this brief's card; remote-containers' F-1302 card builds on
  it. remote-wsl registers no `resolveExecServer`: containers' WSL windows aren't nested (AC-26, AC-27 need no code).
- **The server on this route** comes as on the local route (brief-wsl-connect §2): the client resolves the source,
  downloads into its own kept cache (lib-server's cache root for the client's platform), and the stepwise driver streams
  the archive over the exec server; nothing downloads in the remote distro. F-7902's dialogs are the same (BR-8, AC-34,
  AC-35).
- **The proxy, `reading-2348-nested-proxy`:** no helper on this route, since the exec server belongs to the window's
  extension host and a detached helper can't use it. Each window's extension host holds its own listener for the
  window's life, and every relay is a `wsl.exe` spawned on the outer host through its exec server, under brief-wsl-connect
  §4's relay cap. Windows don't share a port, closing one leaves the others connected, and the server ends by its own
  auto-shutdown. D6's session table and D11's record are keyed with the outer authority.
- **AC-19's message** ("Your workspace is on the Linux filesystem and cannot be reopened in Windows.") is a string id
  of ours with that text verbatim (R-27).
- **No exec server** (remote-ssh's direct mode, or no CLI for the host): `wslFeatureInstalled` stays false and the reason
  goes to the log; in a nested window core ends the chain with remote-ssh's message.
- **A lost connection (Q3, AC-22, 7.E2), `reading-2348-nested-reconnect`:** core's own "cannot reconnect" surface with no
  S053 toast (option (b)), since a reconnect that never settles breaks R-79.
- **Commands in an SSH window** act on the outer host's WSL (BR-3). "Add a Distro" types its line into a terminal of the
  window, which opens on the window's remote, so the line runs on the outer host; the card verifies the placement.
- **Texts and phases:** STR:S031 "Installing server in {0}" is the install stage with `{0}` the distro; STR:S013 shows on
  the local route only; STR:S029 and STR:S012 never. `docker-desktop` and `docker-desktop-data` are hidden. The clause
  `(wslFeatureInstalled || wslFeatureInstalled)` is quoted verbatim.
- **AC-25 (Open Recent from a local window):** if remote-ssh's nested resolve shows its own progress where the reference
  showed none, that is remote-ssh's surface, and the row records it.
- **Hosts:** the rows need a Windows SSH host with WSL: `windows-2025` serves SSH to itself with an admin key login
  (brief-remote-wsl §5.2), so they are `acceptance-win`; AC-4 runs on the Linux SSH container (`acceptance-linux`). A
  non-admin login is unmeasured, so a row that needs one is `host:`.

## 4. The cut

| Card | Scope | Test kinds |
|---|---|---|
| tgt-1 | lib-authority's recent-list port | unit |
| tgt-2 | F-6503 (§1) | unit, manifest, acceptance-win |
| tgt-3 | lib-authority's `ConnectInput.execServer` | unit |
| tgt-4 | D9a, D9b, the nested keys, the server over the exec server (§3) | unit, acceptance-win |
| tgt-5 | F-6701's rows: clauses, commands over SSH, the end states (§3) | manifest, acceptance-linux, acceptance-win |
| tgt-6 (#5681) | F-6501 and F-6502 (§2), D2's `unregister` | unit, manifest, acceptance-win, acceptance-linux |
