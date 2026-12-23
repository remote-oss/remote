# Brief: the connect commands and the distro picker (F-6202)

Part of `brief-remote-wsl.md` (#2348), whose §2 rulings apply here. Item 2 (`validDistroName`) and item 4 (neutralised
text) bind everything below. F-6202 is `spec:reviewed` (remote-wsl#21, 25 criteria since Q2's answer), and so is F-6101. This brief
replaces every "provisional on F-6202" line in the WSL briefs. Owner component: D12 wsl-commands. Contributors: D2
distro-inventory, `wsl.resolver-front` and B's window opener (lib-authority's `openRemote`). Card: #5656.

## 1. One picker, three callers (D12 `pickDistro`)

`pickDistro(inventory, ports)` is the one D12 function behind the picker. It serves F-6202's two "using Distro"
commands, F-6204's "Reopen Folder in WSL" (a drive path) and, through F-6701's brief, the nested SSH case.

- **The list** is `inventory.distros({includeDockerDesktop: false})`, read at every call. It's D2's rule that every
  call reads fresh (contracts.md D2), which is what gives BR-4 and AC-7, so the picker keeps no cache of its own.
  - **The filter:** D2's contract removes `docker-desktop*`, but F-6101 BR-3 and F-6202 BR-1 name only
    `docker-desktop`. This brief follows the specs: the picker drops exactly `docker-desktop`, case-insensitively,
    and lists every other registered distro, running or stopped (AC-6). D2's contract line is corrected to the
    exact name in the same PR.
- **The order** (BR-2, AC-4): WSL's default distro first, then every other distro sorted by the code units of
  `name.toLowerCase()`, with ties broken by the code units of the registered name.
  - **Our choice:** BR-2 fixes only letters ("a name starting with "b" before names starting with "l" and "U""), and
    `validDistroName` admits punctuation, digits and non-ASCII. So the order of `_`, `-`, `.` and digits is ours.
  - **Why code units:** they give the same order in every runtime, where a collator's punctuation order depends on
    the ICU data the editor and Node carry.
  - **A unit row pins it:** `Alpine`, `debian`, `Ubuntu`, `Ubuntu-20.04`, `ubuntu-22.04`, `Ubuntu-x`, `Ubuntu.2`,
    `Ubuntu2`, `Ubuntu_x`, in that order, with none of them the default.
- **The items:**
  - **label:** the registered spelling, through `quickPickText` (item 4's quick-pick rule);
  - **description:** `default distro` (STR:S066) on the default distro, else `wsl1` (STR:S067) on a WSL 1 distro,
    else none. A WSL 1 default shows `default distro` only, as BR-3 reads and F-6501 BR-3 does for the view (AC-5);
  - **no detail line,** and no running or stopped mark;
  - **the last item** is F-6102's "Install New..." item, `$(plus) Install New...` (STR:S069).
- **The quick pick:** placeholder `Select WSL distro` (STR:S043), no title, no Back button, first item focused, single
  select (AC-3).
- **The outcome** is one of three:
  - `{kind: 'picked', registeredName}`;
  - `{kind: 'installNew'}`: the caller runs F-6102's add-a-distro flow, D12's existing one (brief-wsl-commands §1);
  - `{kind: 'cancelled'}`, for Escape or a click outside: nothing else happens, with no window, reload or
    notification (AC-13).
- **Before the picker,** `inventory.presence()` decides (§3):
  - `absent` → F-6101's not-detected notification (STR:S063, "Install Now" | "Documentation");
  - `noDistro` → the shared no-distro notice (STR:S033), with no button for the "using Distro" commands (AC-19);
  - `present` → the picker.

  Nothing is shown while the list is read: no progress and no notification (5.0 step 2).
- **The log:** the list read writes its D2 lines to `wsl.log` at info. That's what F-6002 AC-8 reads ("new lines
  appear in the terminal") when the picker opens.

## 2. The four commands (D12)

| Command | Distro | Window | Spec |
|---|---|---|---|
| `remote-wsl.connect` | in a local window, WSL's default at the moment it runs, from `inventory.distros` (no picker); in a WSL window (`remoteName === 'wsl'`), `pickDistro` | `current` | 6.2, 6.5 step 4, BR-8, AC-10, AC-25 |
| `remote-wsl.connectInNewWindow` | the default, as above | `new` | 6.3, AC-11 |
| `remote-wsl.connectUsingDistro` | `pickDistro` | `current` | 5.0, AC-8 |
| `remote-wsl.connectUsingDistroInNewWindow` | `pickDistro` | `new` | 6.1, AC-9 |

- **The open:** each command ends in exactly one call,
  `openRemote(opener, `wsl+${registeredName}`, {pathKind: 'folder', target})`, with **no `path`**. lib-authority
  turns a request with no path into `vscode.newWindow` with `remoteAuthority` and `reuseWindow: target === 'current'`
  (`opener/arguments.ts`). `pathKind` is required by `OpenRequest` and unused without a path; `'folder'` is the fixed
  value.
  - **The current window** loses its folder, which is never carried over (BR-6). A new window leaves the first one
    unchanged (BR-5).
  - **The authority** uses the registered spelling, and the name passes `validDistroName` first. A name that fails
    it opens nothing and logs one line, per brief-remote-wsl item 2.
- **No questions** (BR-7, AC-14, AC-15): no confirmation, no trust request and no prompt for a stopped distro. A
  stopped distro is started by F-6201's connect, under its "Starting Linux Subsystem" stage.
- **A distro gone between the pick and the open** (7.E4) gets no check of ours. The resolver's `match` gives
  F-6201's "Unknown distro: {0}" (STR:S053) in the window that got the authority.
- **The plain connect with no distro** (7.E2) shows the no-distro notice *with* its STR:S005 "Add Distro" button,
  since the "using Distro" commands show it without (F-6102 7.E1, 7.E2). The new-window twins behave as their
  current-window commands.
- **The default distro** comes from D2's rows (`isDefault`). The empty authority `wsl+` is not used here: we name
  the distro, so the progress title names it (6.2 step 2).
- **Pending handlers:** the four ids leave `PENDING_COMMANDS` (`commands/pending-handlers.ts`,
  `commands/presence-gate.ts`, `web-activation.ts`). The new-window connect's generated key there is
  `remoteWslConnectInNewWindow`. A unit row asserts that it is `remote-wsl.connectInNewWindow` in
  `identifiers.generated.ts`, so the handler lands on the manifest's id.
- **`connectToWSLDefault`** (brief-wsl-package, the walkthrough) runs `remote-wsl.connect`'s function and has no
  path of its own.

## 3. What needs no code of its own

- **Restricted Mode** (PRE-3, AC-15): the manifest's `capabilities.untrustedWorkspaces.supported: true` is already
  there, and no step above asks for trust.
- **The menus** (AC-1, AC-2, AC-12, AC-18's menu half, AC-22): the manifest's palette and `statusBar/remoteIndicator`
  entries, groups and `when` clauses, verbatim per F-7901, with `&& !wsl.standingDown`. The product never sets
  `wsl.openInNewWindow` (BR-10). AC-22's row sets it with core's `setContext`.
- **Outside their context** (7.E5, AC-20): F-6001 §19's existing contract (registered and silent on Linux and macOS;
  the browser build's F-6001 7.E2 message for `connect` and `connectUsingDistro`).
- **The legacy ids** `remote-wsl.newWindow` and `remote-wsl.newWindowForDistro` stay registered and silent (BR-11,
  AC-21, F-7901 2.1).
- **POST-4** (AC-23): nothing in §1 or §2 writes a setting or changes WSL's default or list. `setDefault` is never
  called on these paths.

## 4. From a WSL window (6.5, AC-16, AC-24, AC-25)

Q2 is closed (remote-wsl#45), and the answer is the reading this brief gave.

- **A pick** from "Connect to WSL using Distro..." in a WSL window is the same call as from a local window (AC-24).
  `current` reloads this window onto `wsl+<picked>`, the window's own distro included, since lib-authority's
  `openRemote` reloads on the same target too. No second window opens and no dialog of ours appears.
- **"Connect to WSL"** in a WSL window runs `pickDistro` instead of opening the default distro (AC-25). The window stays
  connected until a pick: `cancelled` changes nothing, and `picked` is AC-24's call. The test is
  `vscode.env.remoteName === 'wsl'`, whichever entry point runs the command [inferred: 6.5 step 4 observed the palette only].
- **"Connect to WSL in New Window"** in a WSL window keeps 6.3 (the default distro in one new window): 6.5 names no
  other behaviour for it.

## 5. The nested route (F-6701)

Over a Windows SSH host the same `pickDistro` runs on the SSH host's inventory: D2 over the outer hop, as
brief-wsl-targets-and-interop §3 places it. A pick opens `wsl+<distro>@ssh-remote+<host>`. Building that source is
F-6701's card's work. This brief fixes only that the picker, its order and its texts are the same function.

## 6. Rows, by criterion

| AC | Row, launch | Note |
|---|---|---|
| 1, 2, 12, 22 | the palette and remote-menu reads, `wsl-win` | 22 sets the key with `setContext` |
| 3, 4, 13, 16 | the picker's reads, `wsl-win`, over fixture distros registered by `wsl --import` under names that differ in case and in WSL's order, with a default that's not first by name | 16 from a connected WSL window |
| 5 | as 3, with `tools/acceptance-wsl.ts`'s WSL 1 fixture (`acceptance-<run>-wsl1`, `runDistros(runId).wsl1`) | |
| 6 | a fixture registered under the name `docker-desktop` with `wsl --import` | the picker reads names only, so an imported stand-in is the case |
| 7 | open, `wsl --unregister` a fixture outside VS Code, open again | |
| 8, 9, 10, 11, 14 | the connect reads, `wsl-win`, after #5454 | 14 with the fixture stopped by `wsl --terminate` |
| 15 | 8 and 9 from a Restricted Mode window, on the `wsl-trust` launch | no trust prompt in the dialog log. AC-1's "also in Restricted Mode" clause is read there too |
| 17 | a fixture whose server can't start (an Alpine rootfs without its libraries) | F-6208's dialog belongs to #5454's line. If the rootfs can't be fetched on the runner, a limitation issue |
| 18 | a Windows client with WSL absent, on the `wsl-absent` launch (its job runs `wsl --uninstall` first) | |
| 19 | no distro, on the `wsl-nodistro` launch (the hosted image with no distro installed) | |
| 20, 21 | F-6001 §19's rows on Linux and in the web build; 21 on `wsl-win` | |
| 23 | a read of `wsl --list --verbose` and the settings files before and after 8 | |
| 24, 25 | from a connected WSL window, `wsl-win`, after #5454: a pick of another fixture and of the window's own; then "Connect to WSL" shows the picker and Escape leaves the window connected | |

**The launches:** `wsl` (fixture distros), `wsl-absent`, `wsl-nodistro`, and a new namedOnly `wsl-trust` (`TRUST_LAUNCH`,
`wslDistros: true`, `security.workspace.trust.startupPrompt: never`) for the Restricted Mode reads.

A criterion the runner can't give is never skipped. It gets an in-repo limitation issue that names the covering
row, flagged to the user.
