#!/usr/bin/env python3
"""Validate conformance cases and profiles (the case format: the suite's README.md).

usage: schema.py [path ...]        files or folders; default: every case and profile of the suite
Prints one line per error and exits 1 if there is any. Importable: validate_case(), validate_profile(),
case_validity() (a valid case: schema clean, recorded twice, with its expectation).
"""
import json
import os
import re
import sys

import caselib
import clientlisteners
import clientports
import langpack
import narrowing
import redact

WRITER_KEYS = ("id", "feature", "title", "ac", "atoms", "kind", "covers", "profile", "fixtures", "fixture", "steps", "notes",
               "locale", "reference-only", "issue", "ac_issue_refs")   # the last two are added when a case is published
# locale (kit #328, #426): the window's display language (langpack.spec: a pinned pack's language or a regional form of one,
# or {name, packs?, via?}); none: English
VERBS = ("cmd", "palette", "pick", "check", "type", "key", "button", "link", "remote", "view", "rowmenu", "rowaction",
         "viewaction", "menu", "focus", "hover", "window", "wait", "observe", "engine", "settings", "restart", "target",
         "goto", "open", "settings_search", "setting_input", "client_ports", "extension", "file", "target_file",
         "gallery", "wsl", "askpass", "wsl_file", "row", "extension_tab", "walkthrough", "keybinding", "terminal", "cli", "uri", "section", "viewselect", "apple_container")   # goto/open: the editor helpers of the lab driver
# (remote-ssh-edit, 2026-10-02); settings_search/setting_input: the Settings editor's search and a row's box (kit #289, K6);
# client_ports: free, the case's held client ports unbound mid-case (kit #289, F-2104 AC-16); viewselect: an entry of the
# select box in a view container's title (kit #329)
FILE_TEXT_SSH = re.compile(r"~/\.ssh/(?!\.\.?$)[A-Za-z0-9._+@-]+")   # file_text's one place outside the case folder
LOG_REL = re.compile(r"[A-Za-z0-9._ -]+(/[A-Za-z0-9._ -]+)*")   # a path in the window's log session folder (logs)
SETTING_ID = re.compile(r"[A-Za-z][\w-]*(\.[\w-]+)+")
# extension: a user's action on an extension in the window under test (F-2007, F-2004), naming it only by placeholder:
# ${EXT_ID} (the extension under test) or ${COMPANION_<n>_ID} (the n-th companion), never an id (identity rule)
EXTENSION_ACTIONS = ("open", "install", "uninstall", "disable", "enable")
# fixture.user_askpass (F-2309, operator 2026-12-03): the window's SSH_ASKPASS is the kit's own askpass program (value
# program), a missing file, empty or a single space; require sets SSH_ASKPASS_REQUIRE. The program answers each question
# kind as the plan says; the `askpass` step changes the plan mid-case; askpass_calls observes its calls.
ASKPASS_PLAN = {"password": ("right", "wrong", "fail"), "passphrase": ("right", "wrong", "fail"),
                "hostkey": ("yes", "no", "fail")}


def askpass_plan_errors(where, plan, keys=("password", "passphrase", "hostkey", "delay")):
    if not isinstance(plan, dict) or not plan or set(plan) - set(keys):
        return [f"{where} wants a mapping of {', '.join(keys)}"]
    errs = [f"{where}: {k} is one of {', '.join(ASKPASS_PLAN[k])}" for k, v in plan.items()
            if k in ASKPASS_PLAN and v not in ASKPASS_PLAN[k]]
    if "delay" in plan and not (isinstance(plan["delay"], int) and not isinstance(plan["delay"], bool)
                                and 0 <= plan["delay"] <= 120):
        errs.append(f"{where}: delay is whole seconds, 0 to 120")
    return errs
# wsl: the run's own distro (a wsl environment of the profile, by its id) stopped, started, deleted, or made WSL's
# default distro (remote-wsl, 2026-12-03). `default` makes the recorder hold the WSL host lock for the case; teardown
# restores the host's default before the run's distros are removed.
WSL_ACTIONS = ("stop", "start", "delete", "default")
# cli / uri (F-2504): the editor's own command line (`code <args>`) and a vscode:// link, as a
# user or the desktop hands them to the running editor. Declarative words only: these options, then paths and URIs
CLI_FLAGS = ("-n", "--new-window", "-r", "--reuse-window", "-a", "--add", "-g", "--goto", "-d", "--diff")
CLI_VALUE_FLAGS = ("--remote", "--folder-uri", "--file-uri")
CLI_WORD = re.compile(r"[\w.@+%:/,=~#?&${}-]*")   # placeholders allowed; no spaces, quotes or shell characters
CLI_MAX_ARGS = 12


def cli_errors(where, args):
    """[] when `args` is a `cli` step's word list: CLI_FLAGS, CLI_VALUE_FLAGS with their value (next word or =), and
    positional paths: inside the case folder (relative, or under ${WORKSPACE}), or absolute after --remote (a folder on
    that host; R-63 judges it at run time)."""
    usage = (f"{where}: cli wants a list of 1..{CLI_MAX_ARGS} words: options {', '.join(CLI_FLAGS + CLI_VALUE_FLAGS)} "
             "(a value next or after =), then paths (relative inside the case folder, ${WORKSPACE}/..., or a folder on the "
             "--remote host) or vscode-remote:// / file:// URIs; letters, digits, placeholders and ._@+%:/,=~#?&- only")
    if not (isinstance(args, list) and 1 <= len(args) <= CLI_MAX_ARGS and all(isinstance(a, str) for a in args)):
        return [usage]
    remote, want_value = False, None
    for a in args:
        if not CLI_WORD.fullmatch(a) or "\n" in a or ".." in a.split("/"):
            return [usage]
        if want_value:
            if a.startswith("-"):
                return [usage]
            remote = remote or want_value == "--remote"
            want_value = None
            continue
        flag, eq, value = a.partition("=")
        if flag in CLI_VALUE_FLAGS:
            if eq:
                remote = remote or flag == "--remote"
            else:
                want_value = flag
            continue
        if a in CLI_FLAGS:
            continue
        if a.startswith("-") or a.startswith("~"):
            return [usage]
        if a.startswith(("/", "vscode-remote://", "file://")):
            if a.startswith("/") and not remote:
                return [usage]
            continue
        if not (a.startswith("${WORKSPACE}") or _inside(a.split(":")[0] if "--goto" in args or "-g" in args else a)):
            return [usage]
    return [usage] if want_value else []


EXTENSION_REF = re.compile(r"\$\{(?:EXT_ID|COMPANION_[1-9]\d*_ID)\}")
TARGET_ACTIONS = ("cut", "heal", "rekey", "free")
TARGET_MTIME = re.compile(r"-([1-9]\d{0,5})([smhd])")   # target_file mtime: that long ago (at most 999999 units)
JUMP_ACTIONS = ("stop", "start", "cut", "heal", "rekey")   # target: {jump: ...} (2026-12-03, F-2310)
ENGINE_CONTAINER_ACTIONS = ("pause", "unpause", "stop", "start", "kill", "remove")
RESTART_TEMP_ROOTS = ("first", "second")
ENGINE_ACTIONS = ENGINE_CONTAINER_ACTIONS + ("rename", "create_volume", "remove_volume", "run", "file")
# a file inside one of the case's containers (F-0410 AC-30 edits the cloned volume's working
# tree, F-0803 reads a value written there): under /workspaces only, never the server or the extension's own folders
CONTAINER_PATH = re.compile(r"/workspaces(?:/[A-Za-z0-9._+@-]+)+")


def container_ref_errors(where, ref):
    """`container:` of a container file step or observation: a container name, or {name | label: ...}."""
    if isinstance(ref, str):
        ok = bool(NAME_RE.match(ref) or ref.startswith("${bind."))
        return [] if ok and not INFRA_NAME.match(ref) else [f"{where}: container: a container name of the case, or {{name | label: ...}}"]
    return _filter_errors(f"{where} container", ref if isinstance(ref, dict) and set(ref) <= {"name", "label"} else {"bad": 1}) \
        + ([f"{where}: container: lab infrastructure, never a case's"] if isinstance(ref, dict) and INFRA_NAME.match(str(ref.get("name", ""))) else [])


def container_path_ok(path):
    return isinstance(path, str) and bool(CONTAINER_PATH.fullmatch(path)) \
        and not any(x in (".", "..") for x in path.split("/")[1:])
INFRA_NAME = re.compile(r"^(labdind-|encode-registry|lab-k8s-)")
STRING_VERBS = ("cmd", "palette", "pick", "check", "type", "key", "button", "link", "view", "menu", "focus", "window")
FORBIDDEN_VERBS = ("sleep", "shell", "sh", "bash", "run", "exec", "docker", "kubectl", "typeraw", "script", "pause")
SIMPLE_WHATS = ("title", "dialogs", "notifications", "statusbar", "contextmenu", "banner", "editors", "welcome",
                "sidebar", "quickpick", "notification_center", "windows", "files", "opened_urls", "wsl_distros", "askpass_calls",
                "apple_containers")
WAIT_KINDS = ("quickpick", "dialog", "no_dialog", "no_notification", "notification", "notification_seen", "statusbar", "title", "windows", "view", "container",
              "volume", "quiet")
STATUSES = ("recorded", "flaky", "failed", "unconfirmed")
# identity rule (D-14, R-29, F-1401): nothing the writer writes may name the reference's identity
REFERENCE_ID = redact.ROOM_RULES.get("REFERENCE_ID") or re.compile(redact.NOTHING)
REFERENCE_PUBLISHER = redact.ROOM_RULES.get("REFERENCE_PUBLISHER") or re.compile(redact.NOTHING)
IDENTITY_PATTERNS = [
    (REFERENCE_ID, "the reference extension id / publisher"),
    (re.compile(r"\bpublisher\b", re.I), "publisher"),
    (re.compile(r"marketplace", re.I), "marketplace listing"),
    (REFERENCE_PUBLISHER, "the reference publisher's name"),
    (re.compile(r"\bdisplayName\b"), "the extension display name"),
    (re.compile(r"\bicon\.png\b|dev-containers\.png", re.I), "the extension icon"),
]
COVERS_RE = re.compile(r"^(7\.E\d+|\d+(\.\d+)*|(8\.)?BR-\d+|observed: \S.*)$")
ID_RE = re.compile(r"^(F-\d{4})-AC(\d+)-(\d+)$")
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
HOSTS = ("local",)


def _filter_errors(where, flt):
    if not isinstance(flt, dict) or len(flt) != 1 or next(iter(flt)) not in ("name", "name_prefix", "label"):
        return [f"{where}: a filter is exactly one of name / name_prefix / label (the case's own objects only)"]
    if not str(next(iter(flt.values()))).strip():
        return [f"{where}: empty filter"]
    return []


def _wait_errors(where, arg):
    errs = []
    if not isinstance(arg, dict) or set(arg) - {"until", "timeout"} or "until" not in arg or "timeout" not in arg:
        return [f"{where}: wait needs exactly `until` and `timeout` (never a bare sleep)"]
    t = arg["timeout"]
    if not isinstance(t, (int, float)) or not 1 <= t <= 600:
        errs.append(f"{where}: timeout must be a number of seconds, 1..600")
    conds = arg["until"] if isinstance(arg["until"], list) else [arg["until"]]
    if not conds:
        errs.append(f"{where}: empty until")
    for c in conds:
        if not isinstance(c, dict) or len(c) != 1 or next(iter(c)) not in WAIT_KINDS:
            errs.append(f"{where}: condition {c!r} is not one of {', '.join(WAIT_KINDS)}")
            continue
        (k, v), = c.items()
        if k in ("dialog", "notification", "notification_seen", "statusbar", "title") and not (isinstance(v, str) and v):
            errs.append(f"{where}: {k} wants a text")
        elif k == "quickpick" and not (v in ("visible", "hidden", True, False) or (isinstance(v, dict) and set(v) == {"contains"})):
            errs.append(f"{where}: quickpick wants visible | hidden | {{contains: text}}")
        elif k == "no_dialog" and v is not True:
            errs.append(f"{where}: no_dialog: true")
        elif k == "no_notification" and not (v is True or (isinstance(v, dict) and set(v) == {"contains"}
                                                         and isinstance(v["contains"], str) and v["contains"])):
            errs.append(f"{where}: no_notification: true (no toast at all) or {{contains: <text>}} (R-49)")
        elif k == "windows" and not isinstance(v, int):
            errs.append(f"{where}: windows wants a count")
        elif k == "view" and not (isinstance(v, dict) and "name" in v and set(v) <= {"name", "row", "welcome"}):
            errs.append(f"{where}: view wants {{name, row?, welcome?}}")
        elif k in ("container", "volume"):
            if not isinstance(v, dict):
                errs.append(f"{where}: {k} wants a mapping")
                continue
            extra = {"state"} if k == "container" else {"exists"}
            errs += _filter_errors(where + f" {k}", {x: y for x, y in v.items() if x not in extra})
            if k == "container" and v.get("state", "running") not in ("running", "exited", "paused", "created", "absent"):
                errs.append(f"{where}: container state must be running|exited|paused|created|absent")
        elif k == "quiet" and not (isinstance(v, (int, float)) and 1 <= v <= 60):
            errs.append(f"{where}: quiet wants 1..60 seconds")
    return errs


TARGET_FILES_PATH = re.compile(r"(?:~|/tmp)(?:/[A-Za-z0-9._+@-]+)*/?")   # the target's lab HOME (~) or /tmp
# the steps that end the window's connection to its target: closing a window, cutting the target's network, or core's
# Close Remote Connection; a target_files observation comes after one of them (athena on #218, item 3)
CLOSE_REMOTE = "Close Remote Connection"




def target_files_errors(case, profile):
    """A target_files observation needs the case's own SSH target and an earlier step that ended the connection."""
    errs, ended = [], False
    variant = caselib.ssh_variant(profile) if profile is not None else "?"
    for i, st in enumerate(case.get("steps") or []):
        if not isinstance(st, dict) or len(st) != 1:
            continue
        (verb, arg), = st.items()
        if (verb == "window" and isinstance(arg, dict) and "close" in arg) or (verb == "target" and arg == "cut") \
                or (verb in ("cmd", "palette") and isinstance(arg, str) and CLOSE_REMOTE in arg):
            ended = True
        if verb == "target_file" and not variant:
            errs.append(f"steps[{i}]: target_file needs a profile with the case's own SSH target")
        if verb == "observe" and isinstance(arg, dict) and any(isinstance(w, dict) and "target_files" in w
                                                               for w in arg.get("what") or []):
            if not variant:
                errs.append(f"steps[{i}]: target_files needs a profile with the case's own SSH target")
            elif not ended:
                errs.append(f"steps[{i}]: target_files only after a step that ends the connection (window: {{close}}, "
                            f"target: cut, or {CLOSE_REMOTE})")
    return errs


def _observe_errors(where, arg, seen):
    errs = []
    if not isinstance(arg, dict) or not {"id", "what"} <= set(arg) or set(arg) - {"id", "what", "bind"}:
        return [f"{where}: observe wants {{id, what}} and optionally bind"]
    for name, spec in (arg.get("bind") or {}).items():
        if not re.fullmatch(r"[a-z][a-z0-9_]*", str(name)):
            errs.append(f"{where}: bind name {name!r} must be lower-case letters, digits, _")
        path = spec if isinstance(spec, str) else spec.get("path") if isinstance(spec, dict) else None
        if not path or (isinstance(spec, dict) and set(spec) - {"path", "match"}):
            errs.append(f"{where}: bind {name}: a path into the observation, or {{path, match: <regex>}}")
        elif isinstance(spec, dict) and spec.get("match"):
            try:
                re.compile(spec["match"])
            except re.error as e:
                errs.append(f"{where}: bind {name}: bad regex: {e}")
    oid = arg["id"]
    if not (isinstance(oid, str) and re.fullmatch(r"[a-z0-9][a-z0-9-]*", oid)):
        errs.append(f"{where}: observe id {oid!r} must be lower-case words joined by '-'")
    elif oid in seen:
        errs.append(f"{where}: observe id {oid!r} used twice")
    seen.add(oid)
    what = arg["what"]
    if not isinstance(what, list) or not what:
        return errs + [f"{where}: what must be a non-empty list"]
    for w in what:
        if isinstance(w, str):
            if w not in SIMPLE_WHATS:
                errs.append(f"{where}: unknown observation {w!r} (known: {', '.join(SIMPLE_WHATS)}, view, hover, docker, "
                            f"{', '.join(EDITOR_WHATS)})")
        elif isinstance(w, dict) and len(w) == 1:
            (k, v), = w.items()
            if k == "view" and not (isinstance(v, str) and v):
                errs.append(f"{where}: view wants a view title")
            elif k == "hover" and not (isinstance(v, dict) and set(v) == {"view", "row"}):
                errs.append(f"{where}: hover wants {{view, row}}")
            elif k == "docker":
                if not isinstance(v, dict) or not set(v) - {"ids", "restarts"} or set(v) - {"containers", "volumes", "images", "ids", "restarts"}:
                    errs.append(f"{where}: docker wants containers / volumes / images filters (and optionally ids: true, restarts: true)")
                else:
                    if "restarts" in v and "containers" not in v:
                        errs.append(f"{where}: docker restarts: true marks containers; it needs a containers filter")
                    for kind, flt in v.items():
                        if kind == "ids":
                            if flt is not True:
                                errs.append(f"{where}: docker ids: true (adds container ids, for bind)")
                        elif kind == "restarts":   # kit #511
                            if flt is not True:
                                errs.append(f"{where}: docker restarts: true (marks each container restarted since the "
                                            "previous docker observation: true/false, null when first seen)")
                        else:
                            errs += _filter_errors(f"{where} docker {kind}", flt)
            elif k == "user_settings":   # athena on kit #227 (item 3): the named keys only
                # scope (F-2506): user (the window's profile, the default) or machine (the
                # remote's Machine settings on the case's own SSH target)
                ok_shape = isinstance(v, dict) and "keys" in v and set(v) <= {"keys", "scope"} \
                    and v.get("scope", "user") in ("user", "machine")
                keys = v.get("keys") if ok_shape else None
                if not (isinstance(keys, list) and keys and all(isinstance(x, str) and x.strip() for x in keys)):
                    errs.append(f"{where}: user_settings wants {{keys: [<setting key>, ...], scope?: user|machine}}")
            elif k == "notification_order":   # athena on #241 (option (2)): [A, B], two texts, one per observe
                if not (isinstance(v, list) and len(v) == 2 and all(isinstance(x, str) and x.strip() for x in v)
                        and v[0] != v[1]):
                    errs.append(f"{where}: notification_order wants [<first text>, <second text>], two different texts")
                elif sum(1 for x in what if isinstance(x, dict) and "notification_order" in x) > 1:
                    errs.append(f"{where}: one notification_order per observe")
            elif k == "panel" and v != {}:
                errs.append(f"{where}: panel takes no arguments (panel: {{}})")
            elif k == "target_logins" and v != {}:   # kit #289, K3: a count of accepted logins, as a delta
                errs.append(f"{where}: target_logins takes no arguments (target_logins: {{}})")
            elif k == "client_listeners" and not (
                    isinstance(v, dict) and set(v) <= {"holder", "address"}
                    and ("holder" not in v or (isinstance(v["holder"], str) and v["holder"]))
                    and ("address" not in v or clientlisteners.is_address(v["address"]))):
                # kit #289, K2: the window's listeners and their holders; {holder} keeps one holder's, {address} the
                # listeners on one IP literal (F-2104 AC-3's loopback the client dials)
                errs.append(f"{where}: client_listeners takes {{}}, {{holder: <editor, ssh or a process name>}}, "
                            "{address: <an IPv4 or IPv6 literal>} or both")
            elif k == "extension_page" and not (isinstance(v, dict) and set(v) <= {"lists", "content"}
                                                and all(x is True for x in v.values())):
                # the open extension page (F-2007); content: what the tab in front shows (F-6005)
                errs.append(f"{where}: extension_page takes {{}}, {{lists: true}}, {{content: true}} or both")
            elif k == "walkthrough" and v != {}:   # F-6004: the open Welcome editor
                errs.append(f"{where}: walkthrough takes no arguments (walkthrough: {{}})")
            elif k == "settings_editor" and v not in ({}, {"tabs": "all"}):   # kit #289, K6
                errs.append(f"{where}: settings_editor takes {{}} or {{tabs: all}}")
            elif k == "target_files":   # athena on #218 (item 3): names, size changes, executable names; never contents
                if not (isinstance(v, dict) and "path" in v and not set(v) - {"path", "interval"}
                        and isinstance(v["path"], str) and TARGET_FILES_PATH.fullmatch(v["path"])
                        and not any(p in (".", "..") for p in v["path"].split("/"))
                        and (v.get("interval") is None or (isinstance(v["interval"], (int, float))
                                                           and not isinstance(v["interval"], bool) and 1 <= v["interval"] <= 30))):
                    errs.append(f"{where}: target_files wants {{path: <~, ~/... or /tmp/... (letters, digits, ._+@-)>, "
                                f"interval?: 1-30 s}}")
            elif k == "file_text":   # a file of the case folder (or ~/.ssh/<name>), as text
                # or, with `container`, a file under /workspaces inside one of the case's containers
                path = v.get("path") if isinstance(v, dict) else None
                ptrs = v.get("pointers") if isinstance(v, dict) else None
                inside = isinstance(v, dict) and "container" in v
                path_ok = isinstance(path, str) and path and (
                    container_path_ok(path) if inside else
                    FILE_TEXT_SSH.fullmatch(path) if path.startswith("~") else _inside(path))
                if inside:
                    errs += container_ref_errors(f"{where}: file_text", v["container"])
                if not (isinstance(v, dict) and path_ok and not set(v) - {"path", "pointers", "container"}
                        and (ptrs is None or (isinstance(ptrs, list) and ptrs
                                              and all(isinstance(x, str) and (x == "" or x.startswith("/")) for x in ptrs)))):
                    errs.append(f"{where}: file_text wants {{path: <a file of the case folder, or ~/.ssh/<name>; with "
                                "container: </workspaces/...>>, container?: <name or {name | label: ...}>, "
                                "pointers?: [<RFC 6901 JSON pointer, e.g. /features/x/version>, ...]}")
            elif k == "logs":   # the window's log files (names, empty), never their text
                rel = (v.get("folder") if "folder" in v else v.get("file")) if isinstance(v, dict) else None
                cont = v.get("contains") if isinstance(v, dict) else None
                cnt = v.get("count") if isinstance(v, dict) else None   # kit #437: lines per given text
                if isinstance(v, dict) and "output_channel" in v:   # F-2202 AC-25..30: a channel's log, by its name
                    ch, win = v.get("output_channel"), v.get("window", 1)
                    rel = "x" if isinstance(ch, str) and ch.strip() and len(ch) <= 100 and not re.search(r"[/\\\n]", ch) \
                        and isinstance(win, int) and not isinstance(win, bool) and 1 <= win <= 99 else None
                    shape_ok = set(v) <= {"output_channel", "window", "contains", "count"}
                else:
                    shape_ok = isinstance(v, dict) and (set(v) == {"folder"} or (set(v) <= {"file", "contains", "count", "matches"} and "file" in v))
                # kit #473: which of several files a `*` matched (all: counts summed; each: per file; newest: the last)
                if shape_ok and "matches" in v and not (v["matches"] in ("all", "each", "newest") and isinstance(rel, str) and "*" in rel):
                    shape_ok = False
                # one `*` in a file's own name (F-0807 AC-25: remoteContainers-<stamp>.log); never in a folder
                if isinstance(rel, str) and "*" in rel:
                    folder = rel.rsplit("/", 1)[0] if "/" in rel else ""
                    if "folder" in v or rel.count("*") != 1 or "*" in folder:
                        rel = None
                rel_ok = isinstance(rel, str) and (rel == "." or LOG_REL.fullmatch(rel.replace("${EXT_ID}", "x.y").replace("*", "x"))) \
                    and ".." not in rel.split("/")
                cont_ok = cont is None or (isinstance(cont, list) and cont and all(
                    isinstance(x, str) and x.strip() and "\n" not in x for x in cont) and len(set(cont)) == len(cont))
                cnt_ok = cnt is None or (isinstance(cnt, list) and 0 < len(cnt) <= 8 and all(
                    isinstance(x, str) and x.strip() and "\n" not in x for x in cnt) and len(set(cnt)) == len(cnt))
                if not (shape_ok and rel_ok and cont_ok and cnt_ok):
                    errs.append(f"{where}: logs wants {{folder: <path in the window's log folder, e.g. window1/exthost/"
                                "${EXT_ID}, or .>}}, {file: <path, one * allowed in the file's name>, contains?: [<one-line text>, ...], count?: [<one-line "
                                "text>, at most 8], matches?: all | each | newest (with a *, when several files match)} or {output_channel: <channel name, e.g. Remote - SSH>, window?: <n>, contains?: [...], count?: [...]}")
            elif k == "statusbar":
                core = v.get("core") if isinstance(v, dict) and set(v) == {"core"} else None
                if not (isinstance(core, list) and core and all(isinstance(x, str) and STATUS_ID.match(x) for x in core)):
                    errs.append(f"{where}: statusbar wants {{core: [<status bar item id>, ...]}} (VS Code core's items to "
                                f"keep, e.g. status.editor.mode), or the plain form `statusbar`")
            # the context menu restricted to the rows a case is about (remote-ssh-edit, F-4002 review)
            elif k == "contextmenu":
                labels = v.get("labels") if isinstance(v, dict) and set(v) == {"labels"} else None
                if not (isinstance(labels, list) and labels and all(isinstance(x, str) and x for x in labels)):
                    errs.append(f"{where}: contextmenu wants {{labels: [<row label>, ...]}} (the rows to keep), or the "
                                f"plain form `contextmenu`")
            elif k in EDITOR_WHATS:
                errs += _editor_arg_errors(where, k, v)
            elif k not in ("view", "hover", "docker", "panel", "statusbar", "contextmenu", "notification_order",
                           "target_logins", "client_listeners", "settings_editor", "extension_page", "file_text",
                           "walkthrough", "logs"):
                errs.append(f"{where}: unknown observation {k!r}")
        else:
            errs.append(f"{where}: bad observation {w!r}")
    return errs


# kit #491: the driver records each entry under one key; two entries with one key kept only the last (two docker
# entries lost a room seven cases' container and volume records). Docker entries of different kinds (containers in one,
# volumes in another) now merge into one result; every other repeat still loses one. These kinds record under their name.
ONE_KEY_KINDS = ("docker", "statusbar", "contextmenu", "panel", "target_logins", "client_listeners", "settings_editor",
                 "extension_page", "walkthrough", "notification_order")


def observe_once_findings(case):
    """[(step index, kind, "refused"|"rerecord")]: "refused", two entries that record under one key (two docker entries
    of one kind, two identical entries, statusbar and {statusbar: ...}); "rerecord", docker entries of different kinds,
    which the driver merges since kit #491 (a recording made before that has only the last one)."""
    out = []
    for i, st in enumerate(case.get("steps") or []):
        what = (st.get("observe") or {}).get("what") if isinstance(st, dict) and isinstance(st.get("observe"), dict) else None
        if not isinstance(what, list):
            continue
        seen, docker_kinds = set(), []
        for w in what:
            if isinstance(w, str):
                key, kind = w, w
            elif isinstance(w, dict) and len(w) == 1:
                (kind, v), = w.items()
                if kind == "docker" and isinstance(v, dict):
                    docker_kinds.append(set(v) - {"ids", "restarts"})
                    continue
                key = kind if kind in ONE_KEY_KINDS else json.dumps(w, sort_keys=True, default=str)
            else:
                continue
            if key in seen:
                out.append((i, kind, "refused"))
            seen.add(key)
        if len(docker_kinds) > 1:
            overlap = any(a & b for n, a in enumerate(docker_kinds) for b in docker_kinds[n + 1:])
            out.append((i, "docker", "refused" if overlap else "rerecord"))
    return out


def observe_once_errors(case):
    """The refusals, for a case not recorded yet (a recorded one gets a note: schema.py prints them)."""
    return [f"steps[{i}]: {kind} is observed twice in one step; the record keeps only one: merge them"
            + (" (one docker entry, or entries of different kinds: containers, volumes, images)" if kind == "docker" else "")
            + " or split the step" for i, kind, what in observe_once_findings(case) if what == "refused"]


# Editor observations (lab verbs of the same name, remote-ssh-edit 2026-10-02): kind -> (required keys, optional keys).
# `file` is relative to the case workspace (opened through Quick Open); without it the active editor. Lines and columns
# are 1-based model positions, as in Go to Line/Column.
# Every editor observation also takes `timeout` (seconds the verb may take, default 120; whole-line tokens of very long
# lines), and suggest takes `fields` (the item fields kept besides `order`). The recorder reads both itself.
EDITOR_WHATS = {
    "suggest": (set(), {"file", "line", "col", "type", "fields"}),
    "hovertext": ({"line", "col"}, {"file"}),
    "markers": (set(), {"file"}),
    "tokens": ({"line"}, {"file", "col"}),
    "folds": (set(), {"file"}),
    "outline": (set(), {"file"}),
    "breadcrumbs": ({"line", "col"}, {"file"}),
    "codelens": (set(), {"file"}),   # F-0810 AC-38: the active editor's CodeLens rows
}
EDITOR_MAX_TIMEOUT = 1800
SUGGEST_FIELDS = ("label", "kind", "preselected", "detail", "documentation", "links", "labelDetail", "qualifier",
                  "description", "deprecated")   # driver.SUGGEST_FIELDS
STATUS_ID = re.compile(r"^[A-Za-z][\w.-]*$")


def _editor_arg_errors(where, kind, v, observation=True):
    need, opt = EDITOR_WHATS[kind]
    opt = opt | {"timeout"} if observation else opt - {"fields"}
    if not isinstance(v, dict) or not need <= set(v) or set(v) - need - opt:
        return [f"{where}: {kind} wants {{{', '.join(sorted(need) + [k + '?' for k in sorted(opt)])}}}"]
    bad = [k for k in ("line", "col") if k in v and not (isinstance(v[k], int) and v[k] >= 1)]
    bad += [k for k in ("file", "type") if k in v and not (isinstance(v[k], str) and v[k])]
    errs = [f"{where}: {kind}: {k} must be {'a positive integer' if k in ('line', 'col') else 'a non-empty string'}" for k in bad]
    if "timeout" in v and not (isinstance(v["timeout"], int) and 1 <= v["timeout"] <= EDITOR_MAX_TIMEOUT):
        errs.append(f"{where}: {kind}: timeout must be a whole number of seconds, 1..{EDITOR_MAX_TIMEOUT}")
    if "fields" in v and not (isinstance(v["fields"], list) and v["fields"] and len(set(v["fields"])) == len(v["fields"])
                              and set(v["fields"]) <= set(SUGGEST_FIELDS)):
        errs.append(f"{where}: suggest: fields is a non-empty list of {', '.join(SUGGEST_FIELDS)} (order is always kept)")
    return errs


def _step_errors(i, step, seen):
    where = f"steps[{i}]"
    if not isinstance(step, dict) or len(step) != 1:
        return [f"{where}: a step is one `verb: argument` mapping"]
    (verb, arg), = step.items()
    if verb in FORBIDDEN_VERBS:
        return [f"{where}: verb {verb!r} is forbidden (no sleeps, no shell steps; only fixture/state scripts touch Docker)"]
    if verb not in VERBS:
        return [f"{where}: unknown verb {verb!r} (lab verbs only: {', '.join(VERBS)})"]
    if verb == "window" and isinstance(arg, dict) and "close" in arg:   # athena: close one of the run's own windows
        t = arg.get("timeout")
        if set(arg) - {"close", "timeout"} or not (isinstance(arg["close"], str) and (re.fullmatch(r"#\d+", arg["close"]) or len(arg["close"]) >= 2)) \
                or not (isinstance(t, int) and 1 <= t <= 600):
            return [f"{where}: window wants {{close: #<n> (the lab's window index, from 0) or a title text, timeout: 1..600}}"]
        return []
    if verb == "window" and isinstance(arg, dict):   # the waiting form; nth picks by open order (athena on #227 items 6, 8)
        bad = set(arg) - {"title", "timeout", "count", "nth"}
        t, n, nth = arg.get("timeout"), arg.get("count"), arg.get("nth")
        title_ok = isinstance(arg.get("title"), str) and (re.fullmatch(r"#\d+", arg["title"]) or len(arg["title"]) >= 2)
        nth_ok = nth is None or nth in ("first", "last") or (isinstance(nth, int) and not isinstance(nth, bool) and nth >= 1)
        if bad or not (title_ok or ("title" not in arg and nth is not None)) or not nth_ok \
                or (nth is not None and str(arg.get("title", "")).startswith("#")) \
                or not (isinstance(t, int) and 1 <= t <= 600) or not (n is None or (isinstance(n, int) and n >= 1)):
            return [f"{where}: window wants #<n> or a title text, or {{title?, nth?: first|last|<k>, timeout: 1..600, "
                    f"count?: <n>}} (nth: by the order windows opened; title may be left out only with nth)"]
        return []
    if verb == "button" and isinstance(arg, dict):   # athena on #227 item 1: the modal dialog's own close X
        return [] if arg == {"dialog_close": True} else [f"{where}: button wants a button text, or {{dialog_close: true}}"]
    if verb == "type" and isinstance(arg, dict):   # F-2308: into the active terminal
        ok = set(arg) - {"enter"} == {"terminal"} and isinstance(arg["terminal"], str) and arg["terminal"].strip() \
            and arg.get("enter", True) is True
        return [] if ok else [f"{where}: type wants a text, or {{terminal: <text>, enter?: true}} (keystrokes into the "
                              "panel's active terminal; enter: the Enter key in the same moment)"]
    if verb in STRING_VERBS:
        if not (isinstance(arg, str) and arg.strip()):
            return [f"{where}: {verb} wants a non-empty text"]
        if verb == "window" and not (re.fullmatch(r"#\d+", arg) or len(arg) >= 2):
            return [f"{where}: window wants #<n> or a title text"]
        return []
    if verb == "open":
        return [] if isinstance(arg, str) and arg and not arg.startswith("/") else [f"{where}: open wants a workspace-relative file"]
    if verb == "cli":
        return cli_errors(where, arg)
    if verb == "uri":
        ok = isinstance(arg, str) and arg.startswith("vscode://") and len(arg) <= 2048 and CLI_WORD.fullmatch(arg)
        return [] if ok else [f"{where}: uri wants a vscode:// link (letters, digits, placeholders and ._@+%:/,=~#?&- only; "
                              "the desktop hands it to the running editor)"]
    if verb == "goto":
        return _editor_arg_errors(where, "breadcrumbs", arg, observation=False)   # {line, col, file?}
    if verb == "remote":
        return [] if arg in (None, True, {}) else [f"{where}: remote takes no argument (remote: true)"]
    if verb in ("rowmenu", "hover", "row"):   # row (kit #329): activates the row (a single click)
        ok = isinstance(arg, dict) and set(arg) == {"view", "row"} and all(isinstance(v, str) and v.strip() for v in arg.values())
        return [] if ok else [f"{where}: {verb} wants {{view, row}} (row: its accessible name, its text (<text>#<n>: the "
                              "n-th), or @<n>, the n-th row)"]
    if verb == "viewselect":   # kit #329
        ok = isinstance(arg, dict) and set(arg) == {"view", "entry"} and all(isinstance(v, str) and v.strip() for v in arg.values())
        return [] if ok else [f"{where}: viewselect wants {{view, entry}} (the view container's title and the option's text)"]
    if verb == "extension_tab":   # F-6005: a tab of the open extension page, and with feature a Features row
        ok = (isinstance(arg, str) and arg.strip()) or (
            isinstance(arg, dict) and "tab" in arg and set(arg) <= {"tab", "feature"}
            and all(isinstance(v, str) and v.strip() for v in arg.values())
            and ("feature" not in arg or arg["tab"] == "Features"))
        return [] if ok else [f"{where}: extension_tab wants a tab's label, or {{tab: Features, feature: <row>}}"]
    if verb == "walkthrough":   # F-6004: one user action on the open Welcome editor
        keys = ("open", "step", "button", "done", "link", "startup")
        ok = isinstance(arg, dict) and len(arg) == 1 and next(iter(arg)) in keys and (
            isinstance(arg.get("startup"), bool) if "startup" in arg
            else isinstance(next(iter(arg.values())), str) and next(iter(arg.values())).strip())
        return [] if ok else [f"{where}: walkthrough wants one of {{open: <walkthrough title>}}, {{step: <step title>}}, "
                              "{button: <text>}, {done: <step title>}, {link: <text>}, {startup: true|false}"]
    if verb == "rowaction":
        return [] if isinstance(arg, dict) and set(arg) == {"view", "row", "action"} else [f"{where}: rowaction wants {{view, row, action}}"]
    if verb == "section":   # kit #335: a state, not a toggle (F-0903 AC-26: a collapsed Details section)
        ok = isinstance(arg, dict) and set(arg) == {"view", "expanded"} and isinstance(arg["view"], str) \
            and arg["view"].strip() != "" and isinstance(arg["expanded"], bool)
        return [] if ok else [f"{where}: section wants {{view, expanded: true|false}} (the section's header title)"]
    if verb == "viewaction":
        ok = isinstance(arg, dict) and set(arg) == {"view", "action"} and all(isinstance(v, str) and v.strip() for v in arg.values())
        return [] if ok else [f"{where}: viewaction wants {{view, action}} (the view's title and the action's name)"]
    if verb == "wait":
        return _wait_errors(where, arg)
    if verb == "observe":
        return _observe_errors(where, arg, seen)
    if verb == "engine":
        return _engine_errors(where, arg)
    if verb == "apple_container":   # kit #481: a run-owned Apple container on the macOS window host
        return _apple_container_errors(where, arg)
    if verb == "settings":
        if not isinstance(arg, dict) or not arg or not all(isinstance(k, str) and k.strip() for k in arg):
            return [f"{where}: settings wants {{<setting key>: <value or null to remove>}}"]
        return []
    if verb == "extension":
        ok = isinstance(arg, dict) and len(arg) == 1 and next(iter(arg)) in EXTENSION_ACTIONS \
            and isinstance(next(iter(arg.values())), str) and EXTENSION_REF.fullmatch(next(iter(arg.values())))
        return [] if ok else [f"{where}: extension wants {{<{'|'.join(EXTENSION_ACTIONS)}>: ${{EXT_ID}} or "
                              f"${{COMPANION_<n>_ID}}}} (an extension by its placeholder, never by its id)"]
    if verb == "wsl":
        if isinstance(arg, dict) and set(arg) == {"online"}:   # F-6102 AC-15, 7.E4
            return [] if arg["online"] in ("cut", "heal") else [f"{where}: wsl online is cut or heal"]
        ok = isinstance(arg, dict) and len(arg) == 1 and next(iter(arg)) in WSL_ACTIONS \
            and isinstance(next(iter(arg.values())), str) and next(iter(arg.values())).strip()
        return [] if ok else [f"{where}: wsl wants {{<{'|'.join(WSL_ACTIONS)}>: <the id of one of the profile's wsl "
                              "environments>} or {online: cut|heal}"]
    if verb == "wsl_file":   # F-6002 AC-15: a file inside the run's own distro
        path = arg.get("path") if isinstance(arg, dict) else None
        body = {k: v for k, v in arg.items() if k not in ("env", "path", "mode")} if isinstance(arg, dict) else {}
        ok = (isinstance(arg, dict) and isinstance(arg.get("env"), str) and isinstance(path, str)
              and re.fullmatch(r"(?:~|/tmp)(?:/[A-Za-z0-9._+@-]+)+", path)
              and not any(x in (".", "..") for x in path.split("/")[1:])
              and ("mode" not in arg or (isinstance(arg["mode"], str) and re.fullmatch(r"0?[0-7]{3}", arg["mode"])
                                         and "delete" not in body))
              and ((set(body) == {"text"} and isinstance(body["text"], str) and len(body["text"].encode()) <= 65536)
                   or body == {"dir": True} or body == {"delete": True}))
        return [] if ok else [f"{where}: wsl_file wants {{env: <a wsl environment id>, path: <~/... or /tmp/... (letters, "
                              "digits, ._+@-)>, and text: <content, up to 64 KiB> | dir: true | delete: true, mode?: <octal>}"]
    if verb == "keybinding":   # F-6004 AC-25, F-6102 AC-17: a user binding added mid-case
        if not isinstance(arg, dict):
            return [f"{where}: keybinding wants {{key, command, when?, args?}} (one user keybinding)"]
        return [e.replace("fixture.keybindings[0]", f"{where}: keybinding") for e in keybinding_errors([arg])]
    if verb == "terminal":   # F-6002: one of the panel's terminals killed by its tab name
        ok = isinstance(arg, dict) and set(arg) == {"kill"} and isinstance(arg["kill"], str) and arg["kill"].strip() \
            and "\n" not in arg["kill"]
        return [] if ok else [f"{where}: terminal wants {{kill: <the terminal's name as its tab shows it>}}"]
    if verb == "askpass":
        return askpass_plan_errors(f"{where}: askpass", arg)
    if verb == "gallery":   # F-2007 7.E3: the editor's extension gallery fails, then not;
        # {fail: <extension placeholder or a list>}: only those extensions unknown to the gallery (2026-12-03)
        ids = arg.get("fail") if isinstance(arg, dict) and set(arg) == {"fail"} else None
        ids = [ids] if isinstance(ids, str) else ids
        if arg in ("fail", "restore") or (isinstance(ids, list) and ids and all(
                isinstance(x, str) and EXTENSION_REF.fullmatch(x) for x in ids)):
            return []
        return [f"{where}: gallery: fail | restore | {{fail: ${{EXT_ID}}, ${{COMPANION_<n>_ID}} or a list of them}} (the "
                "window's gallery unreachable, reachable again, or without those extensions from that step on)"]
    if verb == "target_file":   # F-2413: seed or remove a file on the case's own target
        # 2026-12-03 (F-2413 AC-29, AC-30): `mtime: -<n><s|m|h|d>` sets its modification time that long ago (alone, or
        # after text or dir); `lock: hold | release` holds an exclusive flock on the file by a process on the target
        ok = isinstance(arg, dict) and isinstance(arg.get("path"), str) \
            and TARGET_FILES_PATH.fullmatch(arg["path"].replace("${EDITOR_COMMIT}", "c0ffee")) \
            and arg["path"].rstrip("/") not in ("~", "/tmp") and not any(p in (".", "..") for p in arg["path"].split("/")) \
            and (("mode" not in arg) or (isinstance(arg["mode"], str) and re.fullmatch(r"0?[0-7]{3}", arg["mode"]))) \
            and (("mtime" not in arg) or (isinstance(arg["mtime"], str) and TARGET_MTIME.fullmatch(arg["mtime"])))
        if isinstance(arg, dict) and "owner" in arg:   # kit #495 (F-2408): another user's file directly in /tmp, as root
            root_ok = ok and arg["owner"] == "root" and re.fullmatch(r"/tmp/[^/]+", arg["path"]) and (
                (set(arg) - {"mode"} == {"path", "owner", "text"} and isinstance(arg.get("text"), str))
                or (set(arg) == {"path", "owner", "delete"} and arg.get("delete") is True))
            return [] if root_ok else [f"{where}: target_file owner: root takes a file directly in /tmp (/tmp/<name>) with "
                                       "text (and mode?) or delete: true; nothing else"]
        forms = [set(arg) - {"path", "mode", "mtime"} == {"text"} and isinstance(arg.get("text"), str),
                 set(arg) - {"path", "mode", "mtime"} == {"dir"} and arg.get("dir") is True,
                 set(arg) == {"path", "mtime"},
                 set(arg) == {"path", "lock"} and arg.get("lock") in ("hold", "release"),
                 set(arg) == {"path", "delete"} and arg.get("delete") is True] if isinstance(arg, dict) else []
        return [] if ok and any(forms) else [
            f"{where}: target_file wants {{path: <~/... or /tmp/... (letters, digits, ._+@-; ${{EDITOR_COMMIT}} allowed)>, "
            "and text: <content> | dir: true | delete: true | lock: hold | release, mode?: <octal, with text or dir>, "
            "mtime?: -<n>s|m|h|d (its modification time that long ago; alone, or with text or dir), "
            "owner?: root (a file directly in /tmp, with text or delete)}"]
    if verb == "file":   # a file of the case folder edited mid-case, as outside the editor
        # `~/<path>`: the run's own lab HOME (its .ssh, say), never the recorder's; `mode` (F-2307: an SSH key at 0644,
        # a config at 0666) with text or append
        path = arg.get("path") if isinstance(arg, dict) else None
        # ${SSH_IDENTITY} (the run's client key) and ${SSH_KNOWN_HOSTS} (its known hosts file) are the placeholders a
        # path may be; no other in a path
        where_ok = isinstance(path, str) and (path in ("${SSH_IDENTITY}", "${SSH_KNOWN_HOSTS}") or ("${" not in path and (
            _inside(path[2:]) if path.startswith("~/") else not path.startswith("~") and _inside(path))))
        body = {k: v for k, v in arg.items() if k not in ("path", "mode")} if isinstance(arg, dict) else {}
        mode_ok = "mode" not in (arg or {}) or (isinstance(arg["mode"], str) and re.fullmatch(r"0?[0-7]{3}", arg["mode"])
                                                and "delete" not in body)
        ok = where_ok and mode_ok and (
            (set(body) == {"text"} and isinstance(body["text"], str))
            or (set(body) == {"append"} and isinstance(body["append"], str))
            or (set(body) == {"delete"} and body["delete"] is True)
            or (set(body) == {"dir"} and body["dir"] is True and "${" not in path)   # a folder (F-0503): made, then its mode
            or (not body and "mode" in arg))   # mode only: an existing file's or folder's mode (F-2307)
        return [] if ok else [f"{where}: file wants {{path: <relative path inside the case folder, or ~/<path> in the run's "
                              "lab HOME>, and text: <the whole new content> | append: <text> | delete: true | dir: true, "
                              "mode?: <octal, with text, append or dir>}"]
    if verb == "settings_search":
        return [] if isinstance(arg, str) else [f"{where}: settings_search wants the search text (\"\" clears it)"]
    if verb == "setting_input":
        ok = isinstance(arg, dict) and set(arg) == {"id", "value"} and isinstance(arg["id"], str) \
            and SETTING_ID.fullmatch(arg["id"]) and isinstance(arg["value"], str)
        return [] if ok else [f"{where}: setting_input wants {{id: <dotted setting id>, value: <text>}}"]
    if verb == "client_ports":   # kit #289, F-2104 AC-16: every held client port unbound from here to the case's end
        return [] if arg == "free" else [f"{where}: client_ports: free (unbinds every port the case's fixture holds)"]
    if verb == "restart":
        if arg is True:
            return []
        # temp_root (F-0410 AC-28): from this restart on the window's private TMPDIR is a
        # second, new one (another host temp root for the extension); `first` goes back to the run's first one
        if isinstance(arg, dict) and arg and set(arg) <= {"env", "temp_root"} \
                and ("env" not in arg or (isinstance(arg["env"], dict) and arg["env"])) \
                and arg.get("temp_root", "first") in RESTART_TEMP_ROOTS:
            # F-0416 AC-17: window variables changed from this restart on; null unsets one
            env = arg.get("env") or {}
            return [f"{where}: restart {e.replace('fixture.env: ', '')}"
                    for e in caselib.window_env_errors({k: v for k, v in env.items() if v is not None})
                    + caselib.window_env_errors({k: "" for k, v in env.items() if v is None})]
        return [f"{where}: restart: true, or {{env?: {{NAME: value | null}}, temp_root?: first | second}} (restarts the "
                "window on the same profile, folder and daemon; env changes window variables the room allows, as "
                "fixture.env; temp_root second gives the window a second, new private TMPDIR from then on)"]
    # athena on #198: rekey = new host keys on the per-case target, ${SSH_TARGET_FINGERPRINT_NEW} bound to them; on #218:
    # cut / heal = drop / restore its network, two separate steps (cut never heals on a timer)
    if verb == "target" and isinstance(arg, dict) and "jump" in arg:   # 2026-12-03, F-2310: the route's first bastion
        ok = set(arg) == {"jump"} and arg["jump"] in JUMP_ACTIONS
        return [] if ok else [f"{where}: target: {{jump: {'|'.join(JUMP_ACTIONS)}}} (the first bastion of the case's "
                              "jump route stopped, started again, its network dropped / restored, or new host keys)"]
    if verb == "target" and isinstance(arg, dict) and "agent" in arg:   # {agent: {socket?, confirm?}} (F-2307 AC-29, AC-31)
        spec = arg.get("agent") if set(arg) == {"agent"} else None
        ok = isinstance(spec, dict) and not set(spec) - {"socket", "confirm"} \
            and ("socket" not in spec or (isinstance(spec["socket"], str) and re.fullmatch(r"[a-z][a-z0-9-]{0,20}", spec["socket"]))) \
            and ("confirm" not in spec or spec["confirm"] is True)
        return [] if ok else [f"{where}: target: {{agent: {{socket?: <name: ~/.ssh/agent-<name>.sock>, confirm?: true}}}} "
                              "(an agent holding the run's keys, started now)"]
    if verb == "target":
        return [] if arg in TARGET_ACTIONS else [f"{where}: target: {'|'.join(TARGET_ACTIONS)} (new host keys on, or "
                                                 "drop / restore the network of, the case's own SSH target)"]
    return []


def _engine_errors(where, arg):
    """Declarative actions on the case's own private daemon only (never a shell line)."""
    if not isinstance(arg, dict) or len(arg) != 1 or next(iter(arg)) not in ENGINE_ACTIONS:
        return [f"{where}: engine wants exactly one of {', '.join(ENGINE_ACTIONS)}"]
    (kind, v), = arg.items()
    errs = []
    if kind in ENGINE_CONTAINER_ACTIONS:
        if isinstance(v, str):
            if not NAME_RE.match(v) and not v.startswith("${bind."):
                errs.append(f"{where}: {kind}: a container name, or {{name | label: ...}}")
            name = v
        else:
            errs += _filter_errors(f"{where} {kind}", v if isinstance(v, dict) and set(v) <= {"name", "label"} else {"bad": 1})
            name = (v or {}).get("name", "") if isinstance(v, dict) else ""
        if INFRA_NAME.match(str(name)):
            errs.append(f"{where}: {kind}: {name} is lab infrastructure, never a case's")
    elif kind == "rename":   # F-0901 AC-53: one of the case's containers gets a new name
        if not isinstance(v, dict) or "to" not in v or not set(v) - {"to"} or set(v) - {"name", "label", "to"}:
            errs.append(f"{where}: rename wants {{name | label: ..., to: <new name>}}")
        else:
            errs += _filter_errors(f"{where} rename", {k: x for k, x in v.items() if k != "to"})
            for n in (v.get("name", ""), v["to"]):
                if INFRA_NAME.match(str(n)):
                    errs.append(f"{where}: rename: {n} is lab infrastructure, never a case's")
            if not NAME_RE.match(str(v["to"])) and not str(v["to"]).startswith("${"):
                errs.append(f"{where}: rename: to must be a container name")
    elif kind == "create_volume":
        if not isinstance(v, dict) or set(v) - {"name", "labels"} or not NAME_RE.match(str(v.get("name", ""))):
            errs.append(f"{where}: create_volume wants {{name, labels?}}")
        elif not isinstance(v.get("labels") or {}, dict):
            errs.append(f"{where}: create_volume labels must be a mapping")
    elif kind == "remove_volume":
        if not isinstance(v, str) or not (NAME_RE.match(v) or v.startswith("${bind.")) or INFRA_NAME.match(v):
            errs.append(f"{where}: remove_volume wants the name of one of the case's volumes")
    elif kind == "file":   # F-0410 AC-30: a file inside one of the case's containers
        body = {k: x for k, x in v.items() if k not in ("container", "path", "mode")} if isinstance(v, dict) else {}
        if not (isinstance(v, dict) and "container" in v and container_path_ok(v.get("path"))
                and ("mode" not in v or (isinstance(v["mode"], str) and re.fullmatch(r"0?[0-7]{3}", v["mode"])
                                         and "delete" not in body))
                and ((set(body) == {"text"} and isinstance(body["text"], str) and len(body["text"].encode()) <= 65536)
                     or body == {"delete": True})):
            errs.append(f"{where}: file wants {{container: <name or {{name | label: ...}}>, path: </workspaces/...>, "
                        "text: <content, up to 64 KiB> | delete: true, mode?: <octal, with text>}")
        else:
            errs += container_ref_errors(f"{where} file", v["container"])
    elif kind == "run":
        if not isinstance(v, dict) or set(v) - {"name", "image", "labels", "command", "state"} or not NAME_RE.match(str(v.get("name", ""))) or not v.get("image"):
            errs.append(f"{where}: run wants the fixture container form {{name, image, labels?, command?, state?}}")
        elif v.get("state", "running") not in ("running", "exited", "paused"):
            errs.append(f"{where}: run state running | exited | paused")
        elif INFRA_NAME.match(v["name"]):
            errs.append(f"{where}: run: {v['name']} is a lab infrastructure name")
    return errs


END_STATE_KINDS = ("dialog", "title", "notification", "statusbar")


def _waits_for_end_state(step):
    """A wait step with at least one condition on what the window shows: a dialog, a title or a text."""
    arg = step.get("wait") if isinstance(step, dict) else None
    if not isinstance(arg, dict):
        return False
    conds = arg.get("until") if isinstance(arg.get("until"), list) else [arg.get("until")]
    return any(isinstance(c, dict) and len(c) == 1 and next(iter(c)) in END_STATE_KINDS for c in conds)


def _fixture_errors(fx, case, profile):
    errs = []
    if fx is None:
        return errs
    if not isinstance(fx, dict):
        return ["fixture must be a mapping"]
    errs += caselib.window_env_errors(fx.get("env"))   # fixture.env: names the room allows, ${WORKSPACE}/${HOME} only
    if "default_title" in fx and fx["default_title"] is not True:
        errs.append("fixture.default_title: true (the window keeps the editor's default title; select it with window: {nth})")
    if fx.get("default_title") is True and "window.title" in (fx.get("settings") or {}):
        errs.append("fixture.default_title and fixture.settings window.title contradict each other")
    if fx.get("default_title") is True and not _waits_for_end_state((case.get("steps") or [None])[0]):
        # athena on kit #232 (B): ready() then accepts the folder's name without [SSH: <alias>], so the case says what
        # the window must reach before anything else
        errs.append("fixture.default_title: the first step must be a wait for the end state (until: dialog, title, "
                    "notification or statusbar)")
    bad = set(fx) - {"workspace", "files", "settings", "keybindings", "challenges", "default_title", "containers", "volumes", "extensions",
                     "workspace_fixture", "workspace_paths", "links", "modes", "env", "window_start", "client_ports", "ssh_options",
                     "wsl_stopped", "user_askpass", "oci_registry", "http_stub", "wayland"}
    if bad:
        errs.append(f"fixture: unknown keys {sorted(bad)}")
    if fx.get("workspace", "folder") not in ("folder", "empty-window"):
        errs.append("fixture.workspace: folder | empty-window")
    if "oci_registry" in fx:   # the run's own registry of lab templates and Features (kit/fixtures/oci-registry)
        reg = fx["oci_registry"]
        if not (isinstance(reg, dict) and not set(reg) - {"login", "credentials"}
                and reg.get("login", False) in (True, False)
                and reg.get("credentials", "config" if reg.get("login") else "none") in ("config", "wrong", "none")
                and (reg.get("login") or reg.get("credentials", "none") == "none")):
            errs.append("fixture.oci_registry wants {} or {login: true, credentials?: config | wrong | none} (the run's "
                        "own registry at localhost:${PORT_REGISTRY}; credentials: what the window's Docker configuration "
                        "holds for its login, config by default)")
    if "wayland" in fx and fx["wayland"] != {}:   # the run's own Wayland socket (kit/fixtures/wayland-stub, F-1008)
        errs.append("fixture.wayland wants {} (the window gets WAYLAND_DISPLAY=wayland-0 and the run's own XDG_RUNTIME_DIR "
                    "with a listening wayland-0)")
    if "http_stub" in fx and fx["http_stub"] != {}:   # the run's download-failure stub (kit/fixtures/http-stub)
        errs.append("fixture.http_stub wants {} (the run's own stub at ${HTTP_STUB_URL}: /404/, /500/, /403/, /truncate/, "
                    "/stall/, /garbage/, /empty/, /redirect/)")
    # athena on F-2409: where the window starts. remote (default): on the SSH target, connected; local: on the case folder
    # on this machine, and the case's own steps open the SSH window (to observe the first resolve). local needs a
    # per-case SSH target to open, and a folder to start on
    start = fx.get("window_start", "remote")
    if isinstance(start, dict):   # {host}: the window starts on an SSH host the case names from its own target (F-2503)
        h = start.get("host")
        if set(start) != {"host"} or not (isinstance(h, str) and re.fullmatch(r"[\w.@${}-]+", h)
                                         and re.search(r"\$\{(SSH_HOST|SSH_TARGET_ADDR)\}", h)):
            errs.append("fixture.window_start: {host: <an SSH host made from the run's own target: ${SSH_HOST} or "
                        "${SSH_TARGET_ADDR} in it, e.g. ${SSH_HOST}-alias (the case's own Host block) or lab@${SSH_TARGET_ADDR}>}")
        elif profile is not None and not caselib.ssh_variant(profile):
            errs.append(f"fixture.window_start: {{host}} needs a profile with a per-case SSH target (sshtarget variant); "
                        f"{case.get('profile')} has none")
    elif start not in ("local", "remote"):
        errs.append("fixture.window_start: local | remote | {host: ...}")
    elif start == "local":
        if profile is not None and not caselib.ssh_variant(profile):
            errs.append(f"fixture.window_start: local needs a profile with a per-case SSH target (sshtarget variant); "
                        f"{case.get('profile')} has none to open")
        if fx.get("workspace", "folder") == "empty-window":
            errs.append("fixture.window_start: local opens the case folder; not with fixture.workspace: empty-window")
    for rel, content in (fx.get("files") or {}).items():
        if not _inside(rel):
            errs.append(f"fixture.files: {rel!r} must be a relative path inside the workspace")
        if not isinstance(content, (str, dict, list)):
            errs.append(f"fixture.files: {rel!r} content must be text (or a JSON-like mapping)")
    errs += _workspace_fixture_errors(fx)
    links = fx.get("links") or {}
    if not isinstance(links, dict):
        errs.append("fixture.links: a mapping {<link path>: <relative target>}")
        links = {}
    for rel, target in links.items():
        if not _inside(rel):
            errs.append(f"fixture.links: {rel!r} must be a relative path inside the workspace")
        elif rel in (fx.get("files") or {}):
            errs.append(f"fixture.links: {rel!r} is also in fixture.files")
        if not (isinstance(target, str) and target and not target.startswith("/")
                and _inside(os.path.normpath(os.path.join(os.path.dirname(str(rel)), target)))):
            errs.append(f"fixture.links: {rel!r} -> {target!r}: the target is a relative path that stays inside the workspace")
    modes = fx.get("modes") or {}
    if not isinstance(modes, dict):
        errs.append("fixture.modes: a mapping {<path>: \"<octal mode>\"}")
        modes = {}
    for rel, mode in modes.items():
        if not (rel == "." or _inside(rel)):
            errs.append(f"fixture.modes: {rel!r} must be a relative path inside the workspace (or . for the folder itself)")
        elif rel in links:
            errs.append(f"fixture.modes: {rel!r} is a link (a mode would change its target)")
        if not (isinstance(mode, str) and re.fullmatch(r"0?[0-7]{3}", mode)):
            errs.append(f"fixture.modes: {rel!r}: the mode is a quoted octal string such as \"0444\" (unquoted, YAML reads "
                        f"0444 as a number)")
    if not isinstance(fx.get("settings") or {}, dict):
        errs.append("fixture.settings must be a mapping of user settings")
    errs += keybinding_errors(fx.get("keybindings"))
    if "images" in fx:
        errs.append("fixture.images: images come from the profile's engine fixture (pulled by digest from the mirror)")
    seeded = engine_images(case, profile)
    for j, c in enumerate(fx.get("containers") or []):
        w = f"fixture.containers[{j}]"
        if not isinstance(c, dict) or set(c) - {"name", "image", "labels", "state", "command"}:
            errs.append(f"{w}: keys name, image, labels, state, command")
            continue
        if not NAME_RE.match(str(c.get("name", ""))):
            errs.append(f"{w}: bad or missing name")
        if c.get("state", "running") not in ("running", "exited", "paused", "absent"):
            errs.append(f"{w}: state running | exited | paused | absent")
        if c.get("state", "running") != "absent" and c.get("image") not in seeded:
            errs.append(f"{w}: image {c.get('image')!r} is not in the engine fixture ({sorted(seeded)})")
    for j, v in enumerate(fx.get("volumes") or []):
        w = f"fixture.volumes[{j}]"
        if not isinstance(v, dict) or set(v) - {"name", "labels", "state"} or not NAME_RE.match(str(v.get("name", ""))):
            errs.append(f"{w}: keys name, labels, state (present | absent)")
        elif v.get("state", "present") not in ("present", "absent"):
            errs.append(f"{w}: state present | absent")
    for ext in fx.get("extensions") or []:
        if ext not in caselib.FIXTURE_EXTENSIONS:
            errs.append(f"fixture.extensions: {ext} is not a fixture AGENTS.md permits")
        elif caselib.FIXTURE_EXTENSIONS[ext][1] and caselib.FIXTURE_EXTENSIONS[ext][1] != case.get("feature"):
            errs.append(f"fixture.extensions: {ext} is only for {caselib.FIXTURE_EXTENSIONS[ext][1]}")
    return errs


PORT_PLACEHOLDER = re.compile(r"\$\{(PORT_[A-Z0-9_]+)\}")


def client_port_errors(case):
    """fixture.client_ports (kit #289, K1) and the ${PORT_<NAME>} placeholders: each one a case uses names a port of
    its own fixture.client_ports."""
    fx = case.get("fixture") if isinstance(case.get("fixture"), dict) else {}
    ports = fx.get("client_ports")
    errs = clientports.fixture_errors(ports) if ports is not None else []
    named = {clientports.placeholder(p["name"]) for p in ports or [] if isinstance(p, dict) and isinstance(p.get("name"), str)}
    used = set(PORT_PLACEHOLDER.findall(json.dumps(case)))
    if "http_stub" in fx:   # the run's download-failure stub's port (fixture.http_stub)
        named.add("PORT_HTTP_STUB")
    if "oci_registry" in fx:   # the run's own registry's port (fixture.oci_registry), never a client port's name
        named.add("PORT_REGISTRY")
        if any(isinstance(p, dict) and str(p.get("name", "")).lower() == "registry" for p in ports or []):
            errs.append("fixture.client_ports: registry is the name of fixture.oci_registry's port")
    errs += [f"${{{name}}} names no port of fixture.client_ports" + (" (or fixture.oci_registry's, ${PORT_REGISTRY})"
                                                                     if name == "PORT_REGISTRY" else
                                                                     " (or fixture.http_stub's, ${PORT_HTTP_STUB})"
                                                                     if name == "PORT_HTTP_STUB" else "")
             for name in sorted(used - named)]
    held = [p for p in ports or [] if isinstance(p, dict) and p.get("kind") in clientports.PLACES]
    if not held and any(isinstance(st, dict) and "client_ports" in st for st in case.get("steps") or []):
        errs.append("client_ports: free needs a port the fixture holds (fixture.client_ports of kind v4, v6, both, any or "
                    "stalled)")
    return errs


def ssh_option_errors(case, profile):
    """fixture.ssh_options (kit #289, K4): the case's own SSH options for its per-case target, checked as sshtarget
    checks them at up, with each ${PORT_<NAME>} standing for one of the case's client ports."""
    fx = case.get("fixture") if isinstance(case.get("fixture"), dict) else {}
    if fx.get("ssh_options") is None:
        return []
    errs = [] if profile is None or caselib.ssh_variant(profile) else [
        "fixture.ssh_options needs a per-case SSH target (an sshtarget environment's variant)"]
    try:
        import sshtarget
    except ImportError:   # a runner staged without the sshtarget plugin: there a variant case is not-applicable
        return errs
    names = [clientports.placeholder(p["name"]) for p in fx.get("client_ports") or []
             if isinstance(p, dict) and isinstance(p.get("name"), str)]
    stand_in = {n: 40000 + i for i, n in enumerate(names)}
    text = PORT_PLACEHOLDER.sub(lambda m: str(stand_in.get(m.group(1), m.group(0))), json.dumps(fx["ssh_options"]))
    return errs + sshtarget.host_option_errors(json.loads(text), list(stand_in.values()))


SECRET_PLACEHOLDERS = {"SSH_PASSWORD": {"password", "otp", "pwchange"}, "SSH_PASSPHRASE": {"passphrase", "passphrase2", "passcert"}, "SSH_OTP": {"otp"},
                       "SSH_PASSWORD_NEW": {"pwchange"},   # athena on #218: pwchange's new password; challenges' answers
                       # a jumppw / jumpotp bastion's own password, and a jumpotp bastion's code (2026-12-03, F-2310)
                       "SSH_JUMP_PASSWORD": {"jumppw", "jumpotp"}, "SSH_JUMP_OTP": {"jumpotp"},
                       **{f"SSH_ANSWER_{n}": {"challenges"} for n in range(1, 17)}}


def challenge_errors(fx, profile):
    """fixture.challenges (athena on kit #218): [{text, echo}], 1 to 16, for a profile whose target variant is
    `challenges` (and only there); each text 1-512 bytes, no NUL, kept byte for byte."""
    chal = (fx or {}).get("challenges")
    variant = set((caselib.ssh_variant(profile) or "").split("+")) if profile is not None else None
    if chal is None:
        return ["fixture.challenges: a challenges target asks the case's texts; name them"] \
            if variant is not None and "challenges" in variant else []
    if variant is not None and "challenges" not in variant:
        return [f"fixture.challenges: profile's target is not a challenges variant ({'+'.join(sorted(variant)) or 'none'})"]
    if not isinstance(chal, list) or not 1 <= len(chal) <= 16:
        return ["fixture.challenges must be a list of 1 to 16 {text, echo}"]
    return [f"fixture.challenges[{i}]: {{text: <1-512 bytes, no NUL>, echo: true|false}}" for i, c in enumerate(chal)
            if not (isinstance(c, dict) and set(c) == {"text", "echo"} and isinstance(c["text"], str) and c["text"]
                    and "\0" not in c["text"] and len(c["text"].encode()) <= 512 and isinstance(c["echo"], bool))]


KEYBINDING_KEYS = {"key", "command", "when", "args"}   # args: the command's argument


def command_owners():
    """(the extension under test's command ids, {command id: companion id}), from the room's inventory (CMD atoms of
    the reference package), the under-test entry's `runtime_commands` in project.toml (ids the spec names that the
    extension registers at runtime, so no manifest declares them), and the companions' declarative extractions (R-52);
    empty where the room has none of them."""
    ours = {c for e in caselib.kitlib.cfg("reference.extensions", []) or [] if e.get("role") == "under-test"
            for c in e.get("runtime_commands") or [] if isinstance(c, str)}
    try:
        with open(os.path.join(caselib.ROOT, "inventory", "atoms.jsonl")) as fh:
            for line in fh:
                a = json.loads(line)
                if a.get("kind") == "CMD":
                    ours.add(a["key"])
    except (OSError, ValueError):
        pass
    theirs = {}
    for c in caselib.kitlib.companion_sources():
        try:
            with open(os.path.join(c["link"], "package.json")) as fh:
                pkg = json.load(fh)
        except (OSError, ValueError):
            continue
        for cmd in (pkg.get("contributes") or {}).get("commands") or []:
            theirs.setdefault(cmd.get("command"), c["id"])
    return ours, theirs


def keybinding_errors(kbs, owners=None):
    """fixture.keybindings (athena on kit #218, item 2): [{key, command, when?}], written at provision to the slot
    profile's keybindings.json; declarative strings only. A command is a core one or one of the extension under test's,
    by the id the spec names, never another extension's: a companion's command, or an id in the extension's own
    namespace that it does not contribute, is refused. The key press itself is a `key` step."""
    if kbs is None:
        return []
    if not isinstance(kbs, list) or not kbs:
        return ["fixture.keybindings must be a non-empty list of {key, command, when?}"]
    ours, theirs = owners if owners is not None else command_owners()
    spaces = {c.split(".", 1)[0] for c in ours if "." in c}
    errs = []
    for i, kb in enumerate(kbs):
        w = f"fixture.keybindings[{i}]"
        if not isinstance(kb, dict) or set(kb) - KEYBINDING_KEYS or not {"key", "command"} <= set(kb):
            errs.append(f"{w}: {{key, command, when?, args?}} only")
            continue
        if not all(isinstance(kb[k], str) and kb[k].strip() and "\n" not in kb[k] for k in kb if k != "args"):
            errs.append(f"{w}: key, command and when are one-line strings")
            continue
        if "args" in kb:   # F-2302 AC-27, F-2303 AC-19: a string or an object such as {host: ...}; plain JSON, small
            import json as _json
            try:
                ok = isinstance(kb["args"], (str, dict, list)) and len(_json.dumps(kb["args"])) <= 2048
            except (TypeError, ValueError):
                ok = False
            if not ok:
                errs.append(f"{w}: args is a string, list or object (plain JSON, up to 2 KiB)")
                continue
        cmd = kb["command"]
        if cmd in theirs:
            errs.append(f"{w}: {cmd} is {theirs[cmd]}'s command; a binding names a core command or one of the "
                        "extension under test's")
        elif cmd not in ours and cmd.split(".", 1)[0] in spaces:
            errs.append(f"{w}: the extension under test contributes no command {cmd} (use the id the spec names; one "
                        f"it registers at runtime goes in project.toml's runtime_commands)")
    return errs


def secret_placeholder_errors(case, profile):
    """athena on kit #209: ${SSH_PASSWORD}, ${SSH_PASSPHRASE} and ${SSH_OTP} only as a `type` step's whole value (never
    in a check, wait, observe, setting, file or expectation, so a case can never assert a secret), and only on a per-case
    target whose variant makes that secret."""
    import json as _json
    errs = []
    variant = set((caselib.ssh_variant(profile) or "").split("+")) if profile is not None else None
    for i, st in enumerate(case.get("steps") or []):
        if not isinstance(st, dict) or len(st) != 1:
            continue
        (verb, arg), = st.items()
        text = _json.dumps(arg)
        for name, makes in SECRET_PLACEHOLDERS.items():
            if "${" + name + "}" not in text:
                continue
            if verb != "type" or arg not in ("${" + name + "}", {"terminal": "${" + name + "}"},
                                             {"terminal": "${" + name + "}", "enter": True}):
                errs.append(f"steps[{i}]: ${{{name}}} only as a type step's whole value (type: \"${{{name}}}\" or "
                            f"type: {{terminal: \"${{{name}}}\"}})")
            elif variant is not None and not (variant & makes):
                errs.append(f"steps[{i}]: ${{{name}}}: profile {case.get('profile')}'s target makes no such secret "
                            f"(variant {'+'.join(sorted(variant)) or 'none'})")
    rest = _json.dumps({k: v for k, v in case.items() if k != "steps"})
    for name in SECRET_PLACEHOLDERS:
        if "${" + name + "}" in rest:
            errs.append(f"${{{name}}} only in a type step, never in {', '.join(k for k in case if k != 'steps' and '${' + name + '}' in _json.dumps(case[k]))}")
    return errs


def user_askpass_errors(case):
    """fixture.user_askpass's shape; the askpass step and the askpass_calls observation need it."""
    fx = case.get("fixture") if isinstance(case.get("fixture"), dict) else {}
    ua, errs = fx.get("user_askpass"), []
    if ua is not None:
        if not isinstance(ua, dict):
            return ["fixture.user_askpass must be a mapping"]
        if ua.get("value", "program") not in ("program", "missing", "empty", "space"):
            errs.append("fixture.user_askpass: value is program, missing, empty or space")
        if "require" in ua and ua["require"] not in ("force", "prefer", "never"):
            errs.append("fixture.user_askpass: require is force, prefer or never (SSH_ASKPASS_REQUIRE)")
        plan = {k: v for k, v in ua.items() if k not in ("value", "require")}
        if plan:
            errs += askpass_plan_errors("fixture.user_askpass", plan)
    for i, st in enumerate(case.get("steps") or []):
        if not isinstance(st, dict) or len(st) != 1:
            continue
        (verb, arg), = st.items()
        uses = verb == "askpass" or (verb == "observe" and isinstance(arg, dict)
                                     and "askpass_calls" in (arg.get("what") or []))
        if uses and ua is None:
            errs.append(f"steps[{i}]: {verb} needs fixture.user_askpass")
    return errs


def _apple_container_errors(where, arg):
    """kit #481: {create: {name, image, state?: running|stopped}} (image by digest, already on the host) or {remove: name}."""
    want = (f"{where}: apple_container wants {{create: {{name, image: <name>@sha256:<digest>, state?: running|stopped}}}} "
            f"or {{remove: <name>}}")
    if not (isinstance(arg, dict) and len(arg) == 1):
        return [want]
    (k, v), = arg.items()
    if k == "remove":
        ok = isinstance(v, str) and NAME_RE.match(v) and not INFRA_NAME.match(v)
    elif k == "create":
        ok = (isinstance(v, dict) and {"name", "image"} <= set(v) <= {"name", "image", "state"}
              and isinstance(v["name"], str) and NAME_RE.match(v["name"]) and not INFRA_NAME.match(v["name"])
              and isinstance(v["image"], str) and caselib.APPLE_IMAGE_RE.match(v["image"])
              and v.get("state", "running") in ("running", "stopped"))
    else:
        ok = False
    return [] if ok else [want]


def apple_use_errors(case, profile):
    """kit #481: apple_container steps and the apple_containers observation need a profile whose editor names the
    apple-container host service (host_services)."""
    has = any(isinstance(e, dict) and e.get("kind") == "editor" and "apple-container" in (e.get("host_services") or {})
              for e in (profile or {}).get("environments") or [])
    errs = []
    for i, st in enumerate(case.get("steps") or []):
        if not isinstance(st, dict) or len(st) != 1 or has:
            continue
        (verb, arg), = st.items()
        if verb == "apple_container" or (verb == "observe" and isinstance(arg, dict)
                                         and "apple_containers" in (arg.get("what") or [])):
            errs.append(f"steps[{i}]: {verb} needs a profile with host_services: {{apple-container: ...}}")
    return errs


def wsl_use_errors(case, profile):
    """`wsl` steps, fixture.wsl_stopped and the wsl_distros observation need a wsl profile, and each names one of its
    wsl environments by id (remote-wsl, 2026-12-03). A fixed distro (kit #501) takes none of them: those act on the
    run's own per-run distros."""
    envs = [e for e in (profile or {}).get("environments") or [] if isinstance(e, dict) and e.get("kind") == "wsl"]
    ids = {e["id"] for e in envs if not e.get("fixed")}
    errs = []
    per_run_variants = [e.get("variant") for e in envs if not e.get("fixed")]
    errs += [f"profile {case.get('profile')}: the fixed distro {e['id']}'s variant {e.get('variant')!r} is also a per-run "
             "distro's" for e in envs if e.get("fixed") and e.get("variant") in per_run_variants]
    stopped = ((case.get("fixture") or {}) if isinstance(case.get("fixture"), dict) else {}).get("wsl_stopped")
    if stopped is not None:
        if not (isinstance(stopped, list) and stopped and all(isinstance(x, str) for x in stopped)):
            errs.append("fixture.wsl_stopped wants a list of the profile's wsl environment ids")
        else:
            errs += [f"fixture.wsl_stopped: {x!r} is not a wsl environment of profile {case.get('profile')}"
                     for x in stopped if x not in ids]
    for i, st in enumerate(case.get("steps") or []):
        if not isinstance(st, dict) or len(st) != 1:
            continue
        (verb, arg), = st.items()
        if verb == "wsl" and isinstance(arg, dict) and len(arg) == 1:
            (act, env), = arg.items()
            if act != "online" and env not in ids:   # online: the Windows host's, not a distro's
                errs.append(f"steps[{i}]: wsl {act}: {env!r} is not a wsl environment of profile {case.get('profile')}")
        elif verb == "wsl_file" and isinstance(arg, dict) and arg.get("env") not in ids:
            errs.append(f"steps[{i}]: wsl_file: {arg.get('env')!r} is not a wsl environment of profile {case.get('profile')}")
        elif verb == "observe" and isinstance(arg, dict) and "wsl_distros" in (arg.get("what") or []) and not ids:
            errs.append(f"steps[{i}]: a wsl_distros observation needs a wsl profile")
    return errs


def _engine_use_errors(case, profile):
    """A profile without an engine environment (an editor-only profile): nothing in the case may need a daemon."""
    if profile is None or any(isinstance(e, dict) and e.get("kind") == "engine" for e in profile.get("environments") or []):
        return []
    errs = []
    fx = case.get("fixture") if isinstance(case.get("fixture"), dict) else {}
    for k in ("containers", "volumes"):
        if fx.get(k):
            errs.append(f"fixture.{k}: profile {case.get('profile')} has no engine")
    for i, s in enumerate(case.get("steps") or []):
        if not isinstance(s, dict) or len(s) != 1:
            continue
        (verb, arg), = s.items()
        if verb == "engine":
            errs.append(f"steps[{i}]: engine: profile {case.get('profile')} has no engine")
        elif verb == "wait" and isinstance(arg, dict):
            conds = arg.get("until") if isinstance(arg.get("until"), list) else [arg.get("until")]
            if any(isinstance(c, dict) and set(c) & {"container", "volume"} for c in conds):
                errs.append(f"steps[{i}]: a container or volume wait needs an engine (profile {case.get('profile')} has none)")
        elif verb == "observe" and isinstance(arg, dict):
            if any(isinstance(w, dict) and "docker" in w for w in arg.get("what") or []):
                errs.append(f"steps[{i}]: a docker observation needs an engine (profile {case.get('profile')} has none)")
            if any(isinstance(w, dict) and isinstance(w.get("file_text"), dict) and "container" in w["file_text"]
                   for w in arg.get("what") or []):
                errs.append(f"steps[{i}]: a container's file_text needs an engine (profile {case.get('profile')} has none)")
    return errs


def _inside(rel):
    """A relative path that stays inside the case folder."""
    rel = str(rel or "")
    return bool(rel.strip()) and not os.path.isabs(rel) and ".." not in rel.split("/") and os.path.normpath(rel) != "."


def _workspace_fixture_errors(fx):
    """fixture.workspace_fixture: <name>@<sha12> of a `workspace` fixture in the catalogue (fixture.py pin updates
    it); fixture.workspace_paths: the members to extract (default all), a list or a {source: destination} mapping."""
    import fixture  # noqa: E402 (catalogue)
    ref, paths = fx.get("workspace_fixture"), fx.get("workspace_paths")
    if ref is None:
        return ["fixture.workspace_paths: only with fixture.workspace_fixture"] if paths is not None else []
    name, sha12 = fixture.parse_ref(ref)
    if not name:
        return [f"fixture.workspace_fixture: want <name>@<12 hex digits of its sha256> (fixture.py pin), not {ref!r}"]
    errs = []
    if fixture.REFERENCE_CATALOG:   # the published suite: the pin names a published fixture, the local build is resolved
        entry = fixture.find("workspace", name, sha12, json.load(open(fixture.REFERENCE_CATALOG)))
        if not entry:
            return [f"fixture.workspace_fixture: {ref} is not in the published catalogue"]
    else:
        entry = fixture.find("workspace", name, sha12)
        if not entry:
            have = fixture.find("workspace", name)
            return [f"fixture.workspace_fixture: {ref} is not in fixtures/CATALOG.json"
                    + (f" (the catalogue has {name}@{have['sha256'][:12]}: re-pin and re-record)" if have else " (missing)")]
        f = fixture.fixture_file(entry)
        if not os.path.exists(f) or os.path.getsize(f) != entry.get("size"):
            errs.append(f"fixture.workspace_fixture: tarball {entry['file']} missing or not the catalogued size")
    if paths is not None:
        if not (isinstance(paths, (list, dict)) and paths):
            return errs + ["fixture.workspace_paths: a non-empty list of fixture paths, or a {source: destination} mapping"]
        pairs = fixture.workspace_paths(paths)
        for src, dst in pairs:
            if not (_inside(src) and _inside(dst)):
                errs.append(f"fixture.workspace_paths: {src!r} -> {dst!r}: relative paths inside the fixture and the workspace")
        if not errs:
            missing, _ = fixture.workspace_selection(entry, paths)
            errs += [f"fixture.workspace_paths: {name} has no file, link or folder {m!r}" for m in missing]
    return errs


# an sshtarget environment's variant (kit #170)
def sshtarget_spec_error(spec):
    """None when `spec` names exactly one sshtarget target (`debian`, `alpine+password` ...), else why not. The plugin's
    own parser (sshtarget.parse_specs / classify) decides; nothing is started."""
    import sshtarget
    try:
        specs = sshtarget.parse_specs(str(spec).split())
        if len(specs) != 1:
            return f"{len(specs)} targets; an SSH window reaches one"
        sshtarget.classify(specs[0][1])
    except SystemExit as e:
        return str(e.code).replace("sshtarget: ", "")
    return None


def _identity_errors(path):
    """Scan the writer's part of the file (atoms and covers excluded) for identity assertions."""
    with open(path, encoding="utf-8") as f:
        body = caselib.split_case_text(f.read())
    errs = []
    for n, line in enumerate(body.splitlines(), 1):
        if re.match(r"\s*(atoms|covers)\s*:", line) or re.match(r"\s*-\s*(CMD|STR|SET|VIEW|WELCOME|MENU|TEL|KEY|CTX):", line):
            continue
        for rx, what in IDENTITY_PATTERNS:
            if rx.search(line):
                errs.append(f"line {n}: names {what} (identity rule: cases assert nothing about the reference's identity)")
    return errs


R34 = "unredacted command line (R-34: write <docker command> and assert only the message around it)"


def command_line_errors(text, captured=False, where="line"):
    """R-34: command lines the reference ran (on screen or described with their flags) must be redacted."""
    find = redact.find_captured if captured else redact.find_prose
    return [f"{where} {n}: {R34}: ...{hit}..." for n, line in enumerate(text.splitlines(), 1) for hit in find(line)]


def recording_errors(path):
    """R-34 check of a transcript, result or batch log (captured text)."""
    try:
        text = open(path, encoding="utf-8").read()
    except (OSError, UnicodeDecodeError):
        return []
    if path.endswith(".json"):
        try:
            hits = redact.find_obj(json.loads(text))
        except ValueError:
            hits = redact.find_captured(text)
        return [f"{R34}: ...{h}..." for h in hits[:3]] + ([f"... and {len(hits) - 3} more"] if len(hits) > 3 else [])
    return command_line_errors(text, captured=True)


PROFILE_KEYS = {"name", "version", "description", "os", "arch", "hosts", "state", "environments", "links",
                "state_scripts", "notes"}
ENV_KEYS = {
    "editor": {"id", "kind", "fixture", "extensions", "home", "settings", "path", "host_services", "apple_leftovers"},
    "engine": {"id", "kind", "engine", "fixture", "known_names", "network"},
    "sshtarget": {"id", "kind", "fixture", "variant", "distro", "user", "host"},
    "wsl": {"id", "kind", "fixture", "distro", "wsl_version", "variant", "window", "fixed"},
    "tunnel": {"id", "kind", "fixture", "provider"},
}


def validate_profile(ref_or_path):
    """A profile is a graph: environments (editor, engine, sshtarget, wsl, tunnel) joined by links (docker-socket,
    ssh, tunnel, wsl). Every shape that validates is accepted; what is provisionable (caselib.topology: editor
    -docker-socket-> engine, or an editor alone) runs, the rest is reported
    not-applicable by the runner."""
    path = ref_or_path if ref_or_path.endswith(".yaml") else f"{caselib.PROFILES}/{caselib.parse_profile_ref(ref_or_path)[0]}.yaml"
    if not os.path.exists(path):
        return [f"profile file {path} does not exist"]
    p = caselib.load_yaml(path) or {}
    errs = []
    stem = os.path.basename(path)[:-5]
    if set(p) - PROFILE_KEYS:
        errs.append(f"{stem}: unknown keys {sorted(set(p) - PROFILE_KEYS)}")
    if p.get("name") != stem:
        errs.append(f"{stem}: name must equal the file name")
    if not isinstance(p.get("version"), int):
        errs.append(f"{stem}: version must be an integer")
    for k, allowed in (("os", ("linux", "windows", "macos")), ("state", ("clean", "dirty", "bad"))):
        if p.get(k) not in allowed:
            errs.append(f"{stem}: {k} must be one of {allowed}")
    m = re.match(r"^[a-z]+-[a-z]+-(clean|dirty|bad)(-|$)", stem)
    if not m or m.group(1) != p.get("state"):
        errs.append(f"{stem}: the name must read <os>-<engine>-<state>[-<what>] with state = {p.get('state')}")
    if not set(p.get("hosts") or []) or set(p.get("hosts") or []) - set(HOSTS):
        errs.append(f"{stem}: hosts must be a non-empty subset of {HOSTS}")
    if not p.get("arch"):
        errs.append(f"{stem}: arch missing")
    elif not isinstance(p["arch"], list) or set(p["arch"]) - set(caselib.PROFILE_ARCH.values()):
        errs.append(f"{stem}: arch must be a list of {sorted(caselib.PROFILE_ARCH.values())} (the platforms it may be recorded on)")
    if not p.get("description"):
        errs.append(f"{stem}: description missing")
    for sc in p.get("state_scripts") or []:
        if not os.path.exists(f"{caselib.PROFILES}/{sc}"):
            errs.append(f"{stem}: state script {sc} missing")
    if not p.get("state_scripts"):
        errs.append(f"{stem}: state_scripts missing (every state is a script, even a no-op check)")
    import fixture  # noqa: E402 (catalogue)
    cat = fixture.load_catalog()
    envs = p.get("environments")
    if not isinstance(envs, list) or not envs:
        return errs + [f"{stem}: environments must be a non-empty list"]
    ids = {}
    for j, e in enumerate(envs):
        w = f"{stem}: environments[{j}]"
        if not isinstance(e, dict) or e.get("kind") not in caselib.ENV_KINDS:
            errs.append(f"{w}: kind must be one of {caselib.ENV_KINDS}")
            continue
        if not re.fullmatch(r"[a-z][a-z0-9-]*", str(e.get("id", ""))) or e["id"] in ids:
            errs.append(f"{w}: id missing, malformed or repeated")
            continue
        ids[e["id"]] = e["kind"]
        if set(e) - ENV_KEYS[e["kind"]]:
            errs.append(f"{w}: keys for {e['kind']}: {sorted(ENV_KEYS[e['kind']])}")
        if e["kind"] in ("editor", "engine") and not e.get("fixture"):
            errs.append(f"{w}: an {e['kind']} environment names its golden fixture")
        if e["kind"] == "sshtarget" and e.get("fixture"):
            errs.append(f"{w}: an sshtarget names no catalogue fixture; a per-run target is a `variant` (kit #170)")
        elif e.get("fixture") and not fixture.find(e["kind"], e["fixture"], cat=cat):
            errs.append(f"{w}: fixture {e['kind']}/{e['fixture']} is not in fixtures/CATALOG.json")
        if e["kind"] == "wsl":   # a per-run distro of the room's Windows host (wsldistro)
            if not re.fullmatch(r"[a-z][a-z0-9-]*", str(e.get("variant", ""))):
                errs.append(f"{w}: a wsl environment names its `variant` (a baseline of the room's Windows host)")
            if e.get("window", "folder") not in caselib.WSL_WINDOWS:
                errs.append(f"{w}: window {e.get('window')!r}: one of {', '.join(caselib.WSL_WINDOWS)}")
            if "fixed" in e and not (isinstance(e["fixed"], str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]{0,40}", e["fixed"])
                                     and not e["fixed"].startswith("lab_") and e["fixed"] != "base-default"):
                errs.append(f"{w}: fixed names a host distro the lane lists in wsl_fixed (letters, digits, '.', '-'; "
                            "never a lab_ name or base-default)")
        elif "variant" in e and e["kind"] != "sshtarget":
            errs.append(f"{w}: `variant` is for environments whose plugin makes per-run targets (sshtarget, wsl)")
        elif e.get("variant") and e["kind"] == "sshtarget":   # checked by the plugin's own parser (kit #170)
            bad = sshtarget_spec_error(e["variant"])
            if bad:
                errs.append(f"{w}: variant {e['variant']!r}: {bad}")
        if e["kind"] == "editor" and "path" in e:   # kit #477: the window's PATH on a macOS window host, these folders first
            wp = e["path"]
            if p.get("os") != "macos" or not (isinstance(wp, list) and len(wp) <= 8 and all(
                    isinstance(x, str) and re.fullmatch(r"/[A-Za-z0-9._/-]+", x) and ".." not in x.split("/") for x in wp)):
                errs.append(f"{w}: path is for an os: macos profile: a list of at most 8 absolute folders, put first on "
                            f"the window's PATH (then /usr/bin:/bin:/usr/sbin:/sbin; [] for those alone)")
        if e["kind"] == "editor" and "host_services" in e:   # kit #479: a macOS window host's services, stopped at start
            hs = e["host_services"]
            if p.get("os") != "macos" or not (isinstance(hs, dict) and hs and all(
                    k in caselib.HOST_SERVICES and v in ("stopped", "running") for k, v in hs.items())):
                errs.append(f"{w}: host_services is for an os: macos profile: {{<service>: stopped|running}}, a service of "
                            f"{sorted(caselib.HOST_SERVICES)}")
            elif not e.get("path"):   # kit #485: the service's program is found on the profile's path, nowhere else
                errs.append(f"{w}: host_services needs path: naming the folder that holds the service's program")
        if e["kind"] == "editor" and "apple_leftovers" in e:   # kit #487: a dirty profile's leftover Apple containers
            lo = e["apple_leftovers"]
            ok = (isinstance(lo, list) and 1 <= len(lo) <= 4
                  and all(not _apple_container_errors(w, {"create": x}) for x in lo)
                  and len({x["name"] for x in lo}) == len(lo))
            if not ok:
                errs.append(f"{w}: apple_leftovers wants 1-4 distinct {{name, image: <name>@sha256:<digest>, "
                            f"state?: running|stopped}}")
            if (e.get("host_services") or {}).get("apple-container") != "running":
                errs.append(f"{w}: apple_leftovers needs host_services: {{apple-container: running}}")
            if p.get("state") not in ("dirty", "bad"):
                errs.append(f"{w}: apple_leftovers make a dirty or bad profile (state), never a clean one")
        if e["kind"] == "editor":
            exts = caselib.profile_extensions(e, "under-test")
            for x in exts:
                if x not in ("under-test", "under-test-alone", "companions") and x not in caselib.FIXTURE_EXTENSIONS:
                    errs.append(f"{w}: extension {x} is neither `under-test`, `under-test-alone`, `companions` nor a known "
                                f"fixture extension")
            if "under-test-alone" in exts and len(exts) != 1:   # the extension under test without its companions
                errs.append(f"{w}: extensions [under-test-alone] stands alone (the extension under test, nothing else)")
            if "none" in (e.get("extensions") or []) and len(e["extensions"]) != 1:
                errs.append(f"{w}: extensions [none] stands alone (no extension at all)")
            if e.get("home", "private") not in ("private", "none"):
                errs.append(f"{w}: home private | none")
        if e["kind"] == "engine":
            if e.get("engine", "docker-ce") not in ("docker-ce", "docker-desktop", "podman", "none"):
                errs.append(f"{w}: engine docker-ce | docker-desktop | podman | none")
            if e.get("network", "bridge") not in ("bridge", "offline"):
                errs.append(f"{w}: network bridge | offline")
    if list(ids.values()).count("editor") != 1:
        errs.append(f"{stem}: exactly one editor environment (the window under test)")
    adj = {}
    for j, l in enumerate(p.get("links") or []):
        w = f"{stem}: links[{j}]"
        if not isinstance(l, dict) or set(l) != {"from", "to", "kind"}:
            errs.append(f"{w}: a link is {{from, to, kind}}")
            continue
        if l["kind"] not in caselib.LINK_KINDS:
            errs.append(f"{w}: kind must be one of {caselib.LINK_KINDS}")
            continue
        if l["from"] not in ids or l["to"] not in ids:
            errs.append(f"{w}: from/to must name environments")
            continue
        froms, tos = caselib.LINK_ENDS[l["kind"]]
        if ids[l["from"]] not in froms or ids[l["to"]] not in tos:
            errs.append(f"{w}: a {l['kind']} link goes from {sorted(froms)} to {sorted(tos)}, not {ids[l['from']]} -> {ids[l['to']]}")
        adj.setdefault(l["from"], []).append(l["to"])
    editor = next((i for i, k in ids.items() if k == "editor"), None)
    seen, todo = set(), [editor] if editor else []
    while todo:
        n = todo.pop()
        if n not in seen:
            seen.add(n)
            todo += adj.get(n, [])
    for i in ids:
        if editor and i not in seen:
            errs.append(f"{stem}: environment {i} is not reachable from the editor through links")
    return errs


def _fixture_binding_errors(case, profile):
    """The case names every golden fixture of its profile as <name>@<sha12>; each must be in the catalogue with that
    hash, and its tarball present with the catalogued size (fixture.py verify checks the full hash)."""
    import fixture  # noqa: E402
    errs, cat = [], fixture.load_catalog()
    binds = case.get("fixtures")
    envs = {e["id"]: e for e in (profile or {}).get("environments") or [] if isinstance(e, dict) and e.get("fixture")}
    if not isinstance(binds, dict):
        example = ", ".join(f"{i}: {e['fixture']}@<sha12>" for i, e in envs.items())
        return [f"fixtures: name the profile's fixtures, e.g. {{{example}}} (fixture.py pin)"] if envs else []
    for k in set(binds) - set(envs):
        errs.append(f"fixtures.{k}: the profile has no environment {k} with a fixture")
    for i, e in envs.items():
        name, sha12 = fixture.parse_ref(binds.get(i))
        if not name:
            errs.append(f"fixtures.{i}: want {e['fixture']}@<12 hex digits of its sha256>")
        elif name != e["fixture"]:
            errs.append(f"fixtures.{i}: the profile's {i} uses fixture {e['fixture']}, not {name}")
        else:
            if fixture.REFERENCE_CATALOG:   # the published suite: the pin must name a published fixture; the local
                pub = json.load(open(fixture.REFERENCE_CATALOG))   # build is resolved and checked by the provisioner
                if not fixture.find(e["kind"], name, sha12, pub):
                    errs.append(f"fixtures.{i}: {name}@{sha12} is not in the published catalogue")
                continue
            entry = fixture.find(e["kind"], name, sha12, cat)
            if not entry:
                have = fixture.find(e["kind"], name, cat=cat)
                errs.append(f"fixtures.{i}: {name}@{sha12} is not in fixtures/CATALOG.json"
                            + (f" (the catalogue has {name}@{have['sha256'][:12]}: re-pin and re-record)" if have else " (missing)"))
            elif entry.get("file"):
                f = fixture.fixture_file(entry)
                if not os.path.exists(f) or os.path.getsize(f) != entry.get("size"):
                    errs.append(f"fixtures.{i}: tarball {entry['file']} missing or not the catalogued size")
    return errs


def engine_images(case, profile):
    import fixture  # noqa: E402
    for e in (profile or {}).get("environments") or []:
        if isinstance(e, dict) and e.get("kind") == "engine" and e.get("fixture"):
            name, sha12 = fixture.parse_ref((case.get("fixtures") or {}).get(e["id"]))
            entry = fixture.find("engine", e["fixture"], sha12 if name else None)
            return {i["tag"] for i in (entry or {}).get("contents", {}).get("images", [])}
    return set()


def validate_case(path, case=None, for_recording=False):
    """Schema errors of one case file (for_recording: ignore the recorder-owned blocks, the recorder replaces them)."""
    errs = []
    case = case if case is not None else caselib.load_yaml(path)
    if not isinstance(case, dict):
        return ["not a YAML mapping"]
    unknown = set(case) - set(WRITER_KEYS) - set(caselib.RECORDER_KEYS)
    if unknown:
        errs.append(f"unknown top-level keys {sorted(unknown)}")
    m = ID_RE.match(str(case.get("id", "")))
    stem, folder = os.path.basename(path)[:-5], os.path.basename(os.path.dirname(path))
    if not m:
        errs.append("id must read F-XXXX-AC<n>-<k>")
    else:
        if stem != case["id"]:
            errs.append(f"id {case['id']} does not match the file name {stem}")
        if case.get("feature") != m.group(1) or folder != m.group(1):
            errs.append("feature must equal the id's feature and the folder name")
    feat = case.get("feature")
    acs = case.get("ac")
    spec_acs = caselib.spec_acs(feat) if feat else []
    if not isinstance(acs, list) or not acs or not all(isinstance(a, int) for a in acs):
        errs.append("ac must be a non-empty list of AC numbers")
    else:
        if m and int(m.group(2)) not in acs:
            errs.append(f"the id's AC{m.group(2)} is not in ac")
        for a in acs:
            if spec_acs and a not in spec_acs:
                errs.append(f"AC-{a} is not an acceptance criterion of specs/{feat}.md")
    owned = set(caselib.owned_atoms(feat)) if feat else set()
    atoms = case.get("atoms", [])
    if not isinstance(atoms, list):
        errs.append("atoms must be a list (possibly empty)")
    elif os.path.exists(f"{caselib.FEATURES}/{feat}.yaml"):   # the published suite has no inventory to check against
        for at in atoms:
            if at not in owned:
                errs.append(f"atom {at} is not owned by {feat}")
    if "reference-only" in case and not isinstance(case["reference-only"], bool):
        errs.append("reference-only must be true or false")
    if "locale" in case:   # kit #328, #426: a language with a pinned pack (or its base language's), or {name, packs?, via?}
        try:
            if case["locale"] is None:
                raise langpack.LangpackError("locale: null; leave it out for English")
            langpack.spec(case["locale"])
        except langpack.LangpackError as e:
            errs.append(str(e))
    if "issue" in case and not isinstance(case["issue"], int):
        errs.append("issue must be the feature's issue number")
    for r in case.get("ac_issue_refs") or []:
        if not re.fullmatch(r"F-\d{4}\.AC-\d+ #\d+", str(r)):
            errs.append(f"ac_issue_refs: {r!r} must read F-XXXX.AC-n #<issue>")
    if case.get("kind") not in ("positive", "negative"):
        errs.append("kind must be positive or negative")
    errors = caselib.spec_errors(feat) if feat else {}
    for c in case.get("covers") or []:
        if not COVERS_RE.match(str(c)):
            errs.append(f"covers: {c!r} is not an error id (7.En), a section (5.0, 6.2), a BR-n or 'observed: <section>'")
        elif str(c).startswith("7.E") and c not in errors:
            errs.append(f"covers: {c} is not an error of specs/{feat}.md section 7")
    profile = None
    try:
        profile = caselib.load_profile(case.get("profile"))
        errs += [f"profile: {e}" for e in validate_profile(case["profile"])]
    except ValueError as e:
        errs.append(f"profile: {e}")
    if profile is not None:
        errs += _fixture_binding_errors(case, profile)
        # kit #414: a case a Windows or macOS host may record, or recorded off Linux, never starts a platform installer
        off_linux = any(a == "windows" or str(a).startswith("macos") for a in profile.get("arch") or []) \
            or any(not p.startswith("linux/") for p in caselib.case_platforms(case))
        why = caselib.installer_refusal(case, "a Windows or macOS host") if off_linux else None
        if why:
            errs.append(why)
    errs += _fixture_errors(case.get("fixture"), case, profile)
    errs += _engine_use_errors(case, profile)
    errs += wsl_use_errors(case, profile)
    errs += apple_use_errors(case, profile)
    errs += user_askpass_errors(case)
    errs += secret_placeholder_errors(case, profile)
    errs += client_port_errors(case)
    errs += ssh_option_errors(case, profile)
    errs += target_files_errors(case, profile)
    errs += challenge_errors(case.get("fixture") if isinstance(case.get("fixture"), dict) else None, profile)
    n_chal = len(((case.get("fixture") or {}) if isinstance(case.get("fixture"), dict) else {}).get("challenges") or [])
    errs += [f"${{SSH_ANSWER_{n}}}: the case names {n_chal} challenge(s)"
             for n in sorted({int(m) for m in re.findall(r"\$\{SSH_ANSWER_(\d+)\}", json.dumps(case))}) if n > n_chal]
    if profile is not None and not caselib.ssh_variant(profile):   # target: steps act on the case's own SSH target
        errs += [f"steps[{i}]: target: {case.get('profile')} has no per-case SSH target" for i, st in enumerate(case.get("steps") or [])
                 if isinstance(st, dict) and "target" in st]
    # the route's first bastion (2026-12-03, F-2310): its steps and placeholders need a profile whose target has one
    jumped = bool(set((caselib.ssh_variant(profile) or "").split("+")) & {"jump", "jump2", "proxycmd"}) \
        if profile is not None else True
    if not jumped:
        errs += [f"steps[{i}]: target: {{jump: ...}}: {case.get('profile')}'s target has no bastion (jump, jump2, "
                 "proxycmd)" for i, st in enumerate(case.get("steps") or [])
                 if isinstance(st, dict) and isinstance(st.get("target"), dict) and "jump" in st["target"]]
        errs += [f"${{{n}}}: {case.get('profile')}'s target has no bastion (jump, jump2, proxycmd)" for n in
                 sorted(set(re.findall(r"\$\{(SSH_JUMP_(?:ADDR|PORT|FINGERPRINT(?:_NEW)?))\}", json.dumps(case))))]
    steps = case.get("steps")
    seen = set()
    if not case.get("recorded"):   # kit #491: a recorded case gets a note instead (main), never a red gate overnight
        errs += observe_once_errors(case)
    if not isinstance(steps, list) or not steps:
        errs.append("steps must be a non-empty list")
    else:
        bound = set()
        for i, s in enumerate(steps):
            errs += _step_errors(i, s, seen)
            for ref in caselib.bind_refs(s):
                if ref not in bound:
                    errs.append(f"steps[{i}]: ${{bind.{ref}}} is not bound by an earlier observe")
            if isinstance(s, dict) and isinstance(s.get("observe"), dict):
                bound |= set((s["observe"].get("bind") or {}))
            if isinstance(s, dict) and isinstance(s.get("engine"), dict) and isinstance(s["engine"].get("run"), dict):
                images = engine_images(case, profile)
                if images and s["engine"]["run"].get("image") not in images:
                    errs.append(f"steps[{i}]: engine run image {s['engine']['run'].get('image')!r} is not in the engine fixture")
        if not seen:
            errs.append("a case needs at least one observe step (expect is keyed by observe id)")
    errs += _identity_errors(path)
    with open(path, encoding="utf-8") as f:
        whole = f.read()
    errs += command_line_errors(caselib.split_case_text(whole))
    errs += [f"recorder blocks: {R34}: ...{h}..." for h in
             redact.find_obj({k: case.get(k) for k in ("expect", "observations", "failure") if k in case})]
    if not for_recording:
        errs += _recorder_errors(case, seen)
    return errs


def _recorder_errors(case, observe_ids):
    errs = []
    st = case.get("status")
    if st is None:
        if any(k in case for k in caselib.RECORDER_KEYS):
            errs.append("recorder blocks without status (only the recorder, record.py, writes them)")
        return errs
    if st not in STATUSES:
        errs.append(f"status {st!r} unknown")
    rec = case.get("recorded")
    if not isinstance(rec, dict):
        return errs + ["status without a recorded block"]
    for k in ("reference_version", "vscode_version", "platform", "host", "profile", "fixtures", "case_sha256", "date",
              "runs", "normalization"):
        if k not in rec:
            errs.append(f"recorded.{k} missing")
    if rec.get("profile") != case.get("profile"):
        errs.append("recorded.profile differs from the case profile: re-record")
    if (rec.get("fixtures") or {}) != (case.get("fixtures") or {}):
        errs.append("recorded.fixtures differ from the fixtures the case names: re-record")
    if rec.get("case_sha256") != caselib.writer_digest(case):
        errs.append("the case changed since it was recorded (recorded.case_sha256): re-record")
    errs += _platform_errors(case, rec)
    errs += narrowing.entry_errors(case, caselib.writer_digest(case))
    if st == "recorded":
        exp = case.get("expect")
        if not isinstance(exp, dict):
            errs.append("status recorded without expect")
        elif set(exp) != observe_ids:
            errs.append(f"expect keys {sorted(exp)} differ from the observe ids {sorted(observe_ids)}: re-record")
        if REFERENCE_ID.search(str(exp)):
            errs.append("expect contains the reference extension id (normalization missing): re-record")
        bad = caselib.lab_error_in(exp)
        if bad:
            errs.append(f"expect contains a lab driver error ({bad!r}): the recording failed to observe; reshape and re-record")
    elif "expect" in case:
        errs.append(f"expect present with status {st}")
    return errs


def _platform_errors(case, rec):
    """recorded.platform: the one platform the expect was recorded on; recorded.confirmed: platforms added later by
    runs that matched the expect (record.py --confirm), each another platform, with its runs."""
    errs = []
    plats = set(caselib.PROFILE_ARCH)
    if rec.get("platform") not in plats:
        errs.append(f"recorded.platform {rec.get('platform')!r} is not one of {sorted(plats)}")
    try:
        arch = caselib.load_profile(case.get("profile")).get("arch") or []
    except ValueError:
        arch = None
    if arch is not None and rec.get("platform") in plats and caselib.PROFILE_ARCH[rec["platform"]] not in arch:
        errs.append(f"recorded.platform {rec['platform']} is not in the profile's arch {arch}")
    conf = rec.get("confirmed")
    if conf is None:
        return errs
    if not isinstance(conf, list):
        return errs + ["recorded.confirmed must be a list"]
    seen = {rec.get("platform")}
    for j, c in enumerate(conf):
        w = f"recorded.confirmed[{j}]"
        if not isinstance(c, dict) or c.get("platform") not in plats:
            errs.append(f"{w}: platform one of {sorted(plats)}")
            continue
        if c["platform"] in seen:
            errs.append(f"{w}: {c['platform']} is already the recorded or a confirmed platform")
        seen.add(c["platform"])
        if not c.get("runs") or any(r.get("result") != "ok" for r in c["runs"]):
            errs.append(f"{w}: confirmation runs missing or not all ok")
        if case.get("status") != "recorded":
            errs.append(f"{w}: only a recorded case carries confirmations")
    return errs


def case_validity(path):
    """(valid, reasons): valid = schema clean, status recorded, at least two recorded runs whose transcripts exist,
    and an expect block."""
    case = caselib.load_yaml(path) or {}
    reasons = validate_case(path, case)
    st = case.get("status")
    runs = (case.get("recorded") or {}).get("runs") or []
    if st != "recorded":
        reasons.append(f"status {st or 'not recorded'}")
    if len([r for r in runs if r.get("result") == "ok"]) < 2:
        reasons.append("fewer than two recorded runs")
    for r in runs + [x for c in (case.get("recorded") or {}).get("confirmed") or [] for x in c.get("runs") or []]:
        tp = os.path.join(caselib.ROOT, r.get("transcript", "") or "/nonexistent")
        if not os.path.exists(tp):
            reasons.append(f"transcript missing: {r.get('transcript')}")
        else:
            reasons += [f"transcript {r.get('transcript')}: {e}" for e in recording_errors(tp)]
    if case.get("expect") and not runs:
        reasons.append("expect without transcripts")
    return (not reasons), reasons




def once_notes(f):
    """kit #491: a recorded case whose observe step repeats a key is noted (not an error): edit then re-record
    ("refused" kinds), or re-record ("rerecord": docker entries of different kinds, merged since #491)."""
    try:
        case = caselib.load_yaml(f) or {}
    except Exception:
        return
    if not isinstance(case, dict) or not case.get("recorded"):
        return
    for i, kind, what in observe_once_findings(case):
        print(f"note: {os.path.relpath(f, caselib.ROOT)}: steps[{i}]: {kind} observed twice in one step; "
              + ("edit the case (one entry per key), then re-record" if what == "refused" else
                 "re-record: the recording has only the last docker entry (they merge since kit #491)"))


def main(argv):
    targets = argv or [caselib.TESTS]
    files = []
    notes, recs = [], []
    for t in targets:
        if os.path.isdir(t):
            for d, _, fs in os.walk(t):
                if "/recordings" in d or "/results" in d:
                    recs += [os.path.join(d, f) for f in fs if f.endswith((".json", ".log"))]
                    continue
                files += [os.path.join(d, f) for f in fs if f.endswith(".yaml")]
                if "/profiles" not in d:   # the state scripts are the lab's own commands, not the reference's
                    notes += [os.path.join(d, f) for f in fs if f.endswith(".md") and f != "README.md"]
        else:
            files.append(t)
    n_err = 0
    for f in sorted(files):
        f = os.path.abspath(f)
        if f.startswith(caselib.PROFILES + "/"):
            errs = validate_profile(f)
        else:
            errs = validate_case(f)
            once_notes(f)
        for e in errs:
            print(f"{os.path.relpath(f, caselib.ROOT)}: {e}")
        n_err += len(errs)
    for f in sorted(notes) + sorted(recs):   # R-34 in notes (prose) and in recordings and results (captured)
        errs = command_line_errors(open(f, encoding="utf-8").read()) if f.endswith(".md") else recording_errors(f)
        for e in errs:
            print(f"{os.path.relpath(f, caselib.ROOT)}: {e}")
        n_err += len(errs)
    print(f"{len(files)} file(s), {len(notes)} note(s), {len(recs)} recording file(s); {n_err} error(s)")
    return 1 if n_err else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
