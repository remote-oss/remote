"""Drive one lab slot for the encode tools: `lab` calls in JSON mode (LAB_JSON=1), waits with explicit conditions,
observations, and Docker queries against the run's PRIVATE daemon.

Nothing here opens its own CDP or WebSocket connection: every UI interaction goes through the `lab` command.
Docker is only ever asked for state, labels and mounts (never command lines, never exec into anything).
"""
import base64
import json
import signal
import os
import re
import shlex
import subprocess
import time

import caselib
import caserules
import normalize
import redact

# environment for subprocesses that must talk to the HOST's Docker / lab tooling, never to some DOCKER_HOST of ours
BASE_ENV = {k: v for k, v in os.environ.items()
            if k not in ("DOCKER_HOST", "DOCKER_CONTEXT", "LAB_DOCKER_SOCK", "LAB_HOME", "LAB_WINDOW", "LAB_JSON",
                         "LAB_HOST", "LAB_SLOT", "LAB_PASSENV", "LAB_AGENT", "LAB_RUN_TARGET", "LAB_CMD_EXACT")}

STATE_WHATS = ("title", "dialogs", "notifications", "statusbar", "contextmenu", "banner", "editors", "welcome",
               "sidebar")
SIMPLE_WHATS = STATE_WHATS + ("quickpick", "notification_center", "windows", "files", "opened_urls", "wsl_distros", "askpass_calls", "apple_containers")
DICT_WHATS = ("view", "hover", "docker", "panel", "statusbar", "contextmenu", "suggest", "hovertext", "markers", "tokens", "folds", "outline",
              "breadcrumbs", "target_files", "user_settings", "notification_order", "target_logins",
              "client_listeners", "settings_editor", "extension_page", "file_text", "walkthrough", "logs", "codelens")
TARGET_FILES_INTERVAL = 2   # seconds between the two reads of a target_files observation (the case may say 1 to 30)
# Editor observations (lab verbs of the same name, remote-ssh-edit 2026-10-02): the payload keys kept from the verb's
# JSON output. Expectation key: <kind>:<file or "active">[@line[:col]].
EDITOR_PAYLOAD = {
    "suggest": ("items", "total", "message"),
    "hovertext": ("text", "parts", "actions"),
    "markers": ("items",),
    "tokens": ("text", "length", "language", "tokenType", "scopes"),
    "folds": ("items",),
    "outline": ("items",),
    "breadcrumbs": ("items",),
    "codelens": ("items",),   # F-0810 AC-38: each lens's line and texts
}
# Arguments of an editor observation that the recorder reads itself and never hands to the lab verb (2026-10-03):
# `timeout`, the seconds the verb may take (default EDITOR_TIMEOUT); `fields`, for suggest, the item fields kept
# (`order` always), so a case records only what its AC asserts (a list whose documentation is not the contract).
EDITOR_TIMEOUT = 120
RECORDER_ARGS = ("timeout", "fields")
SUGGEST_FIELDS = ("label", "kind", "preselected", "detail", "documentation", "links", "labelDetail", "qualifier",
                  "description", "deprecated")


def editor_key(kind, arg):
    pos = f"@{arg['line']}" + (f":{arg['col']}" if "col" in arg else "") if "line" in arg else ""
    return f"{kind}:{arg.get('file') or 'active'}{pos}"
WAIT_KINDS = ("quickpick", "dialog", "no_dialog", "no_notification", "notification", "statusbar", "title", "windows", "view", "container",
              "volume", "quiet")



_SCALE = []


def wait_scale():
    """Every case wait times this factor: ENCODE_WAIT_SCALE, else the package's identity file (runner: wait_scale),
    else 1. remote-ssh-edit runs at 2 (remote-oss/remote#72 triage: 22 timeouts passed at twice the wait)."""
    if not _SCALE:
        v = os.environ.get("ENCODE_WAIT_SCALE")
        if not v:
            try:
                v = ((normalize.identity_config() or {}).get("runner") or {}).get("wait_scale")
            except Exception:
                v = None
        _SCALE.append(float(v or 1))
    return _SCALE[0]


class Docker:
    """docker CLI against one daemon (DOCKER_HOST=tcp://...)."""

    def __init__(self, docker_host, remote=None):
        self.docker_host, self.remote = docker_host, remote
        self.started = {}   # kit #511: container id -> State.StartedAt at the previous docker observation of the run

    def run(self, args, check=False, timeout=180):
        p = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=timeout,
                           env=dict(BASE_ENV, DOCKER_HOST=self.docker_host))
        if check and p.returncode != 0:
            raise RuntimeError(f"docker {' '.join(args[:3])} failed: {p.stderr.strip()[:300]}")
        return p

    def containers(self, ids=False, restarts=False):
        """State, labels and mounts of every container (with ids=True also its id, for `bind`). restarts=True (kit #511,
        F-0705 AC-32): also `restarted`, whether the container started again since the previous docker observation of
        the run (State.StartedAt by container id): true or false, null for a container no earlier observation saw.
        Every call remembers the start times, so the previous observation need not have asked for restarts."""
        want_ids = ids
        ids = self.run(["ps", "-aq", "--no-trunc"]).stdout.split()
        if not ids:
            return []
        out = []
        for c in json.loads(self.run(["inspect", *ids]).stdout or "[]"):
            mounts = []
            for m in c.get("Mounts") or []:
                rec = {"type": m.get("Type"), "destination": m.get("Destination"), "rw": m.get("RW")}
                if m.get("Type") == "volume":
                    rec["name"] = m.get("Name")
                else:
                    rec["source"] = m.get("Source")
                mounts.append(rec)
            mounts.sort(key=lambda r: (r.get("destination") or ""))
            out.append({"name": (c.get("Name") or "").lstrip("/"), "image": (c.get("Config") or {}).get("Image"),
                        "state": (c.get("State") or {}).get("Status"),
                        "labels": (c.get("Config") or {}).get("Labels") or {}, "mounts": mounts})
            if want_ids:
                out[-1]["id"] = c.get("Id")
            started = (c.get("State") or {}).get("StartedAt")
            if restarts:
                prev = self.started.get(c.get("Id"))
                out[-1]["restarted"] = None if prev is None else prev != started
            self.started[c.get("Id")] = started
        return out

    def volumes(self, containers=None):
        names = self.run(["volume", "ls", "-q"]).stdout.split()
        if not names:
            return []
        containers = self.containers() if containers is None else containers
        out = []
        for v in json.loads(self.run(["volume", "inspect", *names]).stdout or "[]"):
            users = sorted(c["name"] for c in containers if any(m.get("name") == v["Name"] for m in c["mounts"]))
            out.append({"name": v["Name"], "driver": v.get("Driver"), "labels": v.get("Labels") or {}, "used_by": users})
        return out

    def images(self):
        ids = sorted(set(self.run(["images", "-q", "--no-trunc"]).stdout.split()))
        if not ids:
            return []
        out = []
        for i in json.loads(self.run(["image", "inspect", *ids]).stdout or "[]"):
            out.append({"tags": sorted(i.get("RepoTags") or []), "labels": (i.get("Config") or {}).get("Labels") or {}})
        return out


def match_filter(rec, flt, kind):
    """Case-scoped filters: {name: x} exact, {name_prefix: x}, {label: k} or {label: k=v}."""
    names = rec.get("tags") if kind == "images" else [rec.get("name")]
    names = [n for n in names or [] if n]
    if "name" in flt and flt["name"] not in names:
        return False
    if "name_prefix" in flt and not any(n.startswith(flt["name_prefix"]) for n in names):
        return False
    if "label" in flt:
        k, _, v = str(flt["label"]).partition("=")
        labels = rec.get("labels") or {}
        if k not in labels or ("=" in str(flt["label"]) and labels[k] != v):
            return False
    return True


BOOKKEEPING = {"ok", "command", "args", "messages", "error", "errorDetail"}
NAVIGATION_ERRORS = ("Execution context was destroyed", "Target page, context or browser has been closed",
                     "frame was detached", "Target closed", "navigation", "has been closed")


def shown_has(shown, want):
    """Whether `shown` holds `want`, or core's cut of it: a label longer than 40 characters shows as its first 40 plus "…"
    (F-2502 BR-9; [oss] remoteIndicator.ts REMOTE_STATUS_LABEL_MAX_LENGTH). `want` is the whole host label, such as
    "SSH: ${SSH_HOST}" substituted; no other cut matches (athena on #229)."""
    return want in shown or (len(want) > 40 and want[:40] + "\u2026" in shown)


def dialog_text(dialog):
    """A dialog's text as the waits read it: its message, its detail and its body lines."""
    return " ".join(filter(None, [dialog.get("message"), dialog.get("detail")] + dialog.get("body", [])))


def screen_only(st):
    """What `quiet` compares: the screen, without how long the `lab` call took (`_seconds`) or other bookkeeping;
    on a busy host the timing changed on every poll and the quiet timer never settled (F-0419, 2026-10-01)."""
    if isinstance(st, dict):
        return {k: screen_only(v) for k, v in st.items() if not k.startswith("_") and k not in BOOKKEEPING}
    if isinstance(st, list):
        return [screen_only(v) for v in st]
    return st


def jsonc_to_json(text):
    """JSON with comments (// and /* */) and trailing commas, as VS Code writes devcontainer.json and settings.json,
    turned into plain JSON. Strings are kept as they are."""
    out, i, n, in_str = [], 0, len(text), False
    while i < n:
        c = text[i]
        if in_str:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if c == '"':
                in_str = False
            i += 1
        elif c == '"':
            in_str = True
            out.append(c)
            i += 1
        elif text.startswith("//", i):
            j = text.find("\n", i)
            i = n if j < 0 else j
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            i = n if j < 0 else j + 2
        else:
            out.append(c)
            i += 1
    # trailing commas, outside strings only: a comma whose next non-space character closes an object or array
    s, res, in_str, k = "".join(out), [], False, 0
    while k < len(s):
        c = s[k]
        if in_str:
            res.append(c)
            if c == "\\" and k + 1 < len(s):
                res.append(s[k + 1])
                k += 2
                continue
            in_str = c != '"'
        elif c == '"':
            in_str = True
            res.append(c)
        elif c == "," and s[k + 1:].lstrip()[:1] in ("}", "]"):
            pass
        else:
            res.append(c)
        k += 1
    return "".join(res)


def json_pointer(doc, ptr):
    """The value at an RFC 6901 pointer ("" is the whole document), or {"absent": true}."""
    cur = doc
    for part in ptr.split("/")[1:] if ptr else []:
        part = part.replace("~1", "/").replace("~0", "~")
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return {"absent": True}
    return {"value": cur}


class Session:
    """One run's view of its slot: lab calls, waits, observations."""

    def __init__(self, slot, host, ph, docker=None, known_names=(), log=None, run_target=None):
        self.slot, self.host, self.ph, self.docker = slot, host, ph, docker
        self.run_target = run_target   # "<alias>:<case folder>": the run's narrower R-63 rule (fixture.window_start: local)
        self.exact = False             # cmd matches the exact palette title only (LAB_CMD_EXACT; window: {close})
        self.row_expect = None         # kit #475: the checked row a row verb must still resolve to (LAB_ROW_EXPECT)
        self.known_names = set(known_names)
        self.target_files = None   # the run's `sshtarget files` on its per-case target (record sets it), else None
        self.target_logins = None  # the run's `sshtarget logins` on its per-case target (record sets it), else None
        self.wsl_states = None     # the run's `wsldistro states` on its Windows host (record sets it), else None
        self.apple_containers = None   # kit #481: the run's Apple containers on its macOS window host (record sets it)
        self.askpass_calls = None  # the calls of the case's user askpass program (fixture.user_askpass; record sets it)
        self.logins_seen = None    # the target's accepted logins at the case's start, then at the last target_logins
        self.user_settings = None  # the run's reader of its slot profile's settings.json (record sets it), else None
        self.client_listeners = None   # the run's reader of its window's listeners (record sets it), else None
        self.setup_dialog = None   # the text of the dialog the identity's global state keeps away (record sets it), else None
        self.link_prompt = None    # the package's answer to the editor's link prompt (caserules.link_prompt; record sets it)
        self.link_armed = False    # whether this wait may answer it: only the wait right after a button step (record)
        self.url_handler_error = None   # why the window's URL handler is not the recording shim, else None (record sets it)
        self.link_answers = []     # each link prompt answered: {url, answer, why} (answer_link_prompt)
        self.host_key_prompt = None   # the package's host-key pick (caserules.host_key_prompt; record sets it), else None
        self.host_key_answers = []    # each host-key answer: {step, said, answer, why} (answer_host_key)
        self.urls_start = 0        # how many URLs the slot's log held when the case began (mark_urls); older ones are not its
        self.window = None
        self.log = log or (lambda *_: None)

    # ---- lab
    def lab(self, *args, timeout=180, stdin=None):
        """A lab verb; stdin (text) goes to the process's standard input, never its command line."""
        env = dict(BASE_ENV, LAB_SLOT=str(self.slot), LAB_JSON="1")
        if self.window:
            env["LAB_WINDOW"] = self.window
        if self.run_target:
            env["LAB_RUN_TARGET"] = self.run_target
        if self.exact:
            env["LAB_CMD_EXACT"] = "1"
        if self.row_expect:
            env["LAB_ROW_EXPECT"] = self.row_expect
        t0 = time.time()
        try:
            p = subprocess.run([caselib.LAB, *map(str, args)], capture_output=True, text=True, env=env, timeout=timeout,
                               input=stdin)
            out = p.stdout.strip().splitlines()
            try:
                res = json.loads(out[-1]) if out else {"ok": False, "error": "no output: " + p.stderr.strip()[:300]}
            except json.JSONDecodeError:
                res = {"ok": False, "error": "unparseable lab output", "raw": p.stdout[-2000:]}
        except subprocess.TimeoutExpired:
            res = {"ok": False, "error": f"lab {args[0]} timed out after {timeout}s"}
        if isinstance(res, dict) and "ok" not in res:
            res["ok"] = True
        res["_seconds"] = round(time.time() - t0, 1)
        # R-34: a command line shown on screen is redacted the moment it is captured, so waits, observations, step
        # outputs and failure observations never hold one
        return redact.redact_obj(res)

    def state(self):
        st = self.lab("state", timeout=60)
        return st if st.get("ok") and "title" in st else None

    def act(self, *args, timeout=180, stdin=None):
        """An action verb. When its own action reloads or navigates the window, `lab` loses the page before it can
        print the state ("Execution context was destroyed"); the action happened, so it counts as done as soon as a
        fresh state read works (F-0419-AC14-13, 2026-10-01)."""
        res = self.lab(*args, timeout=timeout, stdin=stdin)
        err = str(res.get("error") or "") + " " + str(res.get("errorDetail") or "")
        if res.get("ok") or not any(n in err for n in NAVIGATION_ERRORS):
            return res
        deadline = time.time() + 60
        while time.time() < deadline:
            time.sleep(2)
            st = self.state()
            if st:
                return {"ok": True, "navigated": True, "lostPage": str(res.get("error"))[:200], "state": st}
        return res

    # ---- waits
    def wait(self, until, timeout):
        conds = until if isinstance(until, list) else [until]
        conds = [caselib.subst(c, self.ph) for c in conds]
        timeout = float(timeout) * wait_scale()
        deadline = time.time() + timeout
        quiet = next((float(c["quiet"]) for c in conds if "quiet" in c), None)
        if any("notification_seen" in c for c in conds) and not self.keeper_alive():
            # athena on kit #241 (A): a gap in the log must never pass as "not shown"
            return {"ok": False, "error": "notification_seen: the notification log keeper (lab notification-log-keep) is "
                                          "not running for this window", "polls": 0, "conditions": {}}
        last, since, polls = None, time.time(), 0
        detail = {}
        while True:
            polls += 1
            st = self.state()
            if self.setup_dialog and st and any(self.setup_dialog in dialog_text(d) for d in st.get("dialogs") or []):
                return {"ok": False, "setup": True, "polls": polls, "state": st,
                        "error": f"a dialog shows {self.setup_dialog!r}: the identity's global state did not take"}
            if self.link_armed and st:
                answered = self.answer_link_prompt(st)
                if answered and answered.get("setup"):
                    return {"ok": False, "setup": True, "polls": polls, "state": st, "error": answered["error"]}
                if answered:   # the prompt is gone: read the screen again at once
                    last, since = None, time.time()
                    continue
            snap = json.dumps(screen_only(st), sort_keys=True) if st else None
            if snap != last:
                last, since = snap, time.time()
            ok_all = True
            for c in conds:
                (kind, arg), = c.items()
                if kind == "quiet":
                    ok = st is not None and time.time() - since >= quiet
                else:
                    ok = self._cond(kind, arg, st)
                detail[kind] = ok
                ok_all = ok_all and ok
            if ok_all:
                return {"ok": True, "polls": polls, "conditions": detail}
            if time.time() > deadline:
                return {"ok": False, "error": f"wait timed out after {timeout}s: " + json.dumps(conds)[:300],
                        "polls": polls, "conditions": detail, "state": st}
            time.sleep(1.0)

    def answer_link_prompt(self, st):
        """The package's answer to the editor's prompt before it opens one of the package's own links (LINK_PROMPT):
        when the state's only dialog has exactly its message, one of its links as the detail and its answer among the
        buttons, presses that button once and records it; anything else is left to the case. A window whose URL handler
        is not the recording shim gets no answer: {setup, error}."""
        p, dialogs = self.link_prompt, st.get("dialogs") or []
        if len(dialogs) != 1 or not isinstance(dialogs[0], dict):
            return None
        d = dialogs[0]
        if d.get("message") != p["message"] or d.get("detail") not in p["urls"] or p["answer"] not in (d.get("buttons") or []):
            return None
        self.link_armed = False
        why = self.url_handler_error() if self.url_handler_error else "the run did not say which URL handler it has"
        if why:
            return {"setup": True, "error": f"the editor asks before opening {d['detail']}: not answered, as {why}"}
        res = self.act("button", p["answer"])
        self.link_answers.append({"url": d["detail"], "answer": p["answer"], "why": p["why"],
                                  **({} if res.get("ok") else {"error": str(res.get("error"))[:300]})})
        return {"answered": bool(res.get("ok"))}

    def host_key_pick_shown(self):
        """Whether the screen shows the package's host-key pick (HOST_KEY_PROMPT) for the run's own host and
        fingerprint: its exact title with them filled in, its placeholder, and its two answers as the only items."""
        p = self.host_key_prompt
        q = (self.state() or {}).get("quickInput") or {}
        if not p or not q.get("visible"):
            return False
        title = caselib.subst(p["pick"]["title"], self.ph)
        if q.get("title") != title:   # before reading the items: most quick inputs are not the pick
            return False
        items = self.lab("items", "400", timeout=120)
        return bool(items.get("ok")) and caserules.is_host_key_pick(p, dict(q, items=items.get("items")), title)

    def answer_host_key(self, step, said, answer):
        """Chooses `answer` on the host-key pick for what the case's step `said` to the reference's box, and records
        it."""
        res = self.act("pick", answer)
        self.host_key_answers.append({"step": step, "said": said, "answer": answer, "why": self.host_key_prompt["why"],
                                      **({} if res.get("ok") else {"error": str(res.get("error"))[:300]})})
        return res

    def _lab_env(self):
        env = dict(BASE_ENV, LAB_SLOT=str(self.slot), LAB_JSON="1")
        return env

    def start_keeper(self):
        """athena on kit #241 (A): the resident `lab notification-log-keep` of this window (CDP init scripts live only
        while their session stays attached). The provisioner starts it with the window and again on restart."""
        self.stop_keeper()
        self._keeper = subprocess.Popen([caselib.LAB, "notification-log-keep"], env=self._lab_env(), stdin=subprocess.DEVNULL,
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)

    def stop_keeper(self):
        k = getattr(self, "_keeper", None)
        self._keeper = None
        if k and k.poll() is None:
            try:
                os.killpg(k.pid, signal.SIGTERM)
                k.wait(timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                k.kill()

    def keeper_alive(self):
        k = getattr(self, "_keeper", None)
        return bool(k) and k.poll() is None

    def notifications_seen(self):
        """{epoch, seen: [{seq, text}]}: every notification appearance since the log began (lab.mjs keeps it in the page),
        or None when the window cannot be read."""
        r = self.lab("notifications-seen", timeout=60)
        return r if r.get("ok") and isinstance(r.get("seen"), list) else None

    def begin_step(self, i):
        """athena on kit #241 (A): notification_seen counts appearances since its step began: from window start for the
        first step (a remote start's short stages happen while provisioning), from the log's length at the step's start
        for every later one (a new epoch, after a reload, counts whole)."""
        if i == 0:
            self._seen_mark = None
            return
        r = self.notifications_seen()
        self._seen_mark = (r["epoch"], len(r["seen"])) if r else None

    def _seen_since_mark(self, text):
        r = self.notifications_seen()
        if r is None:
            return False
        mark = getattr(self, "_seen_mark", None)
        entries = [e for e in r["seen"] if not (mark and mark[0] == r.get("epoch") and e.get("seq", 0) < mark[1])]
        return any(text in str(e.get("text") or "") for e in entries)

    def _cond(self, kind, arg, st):
        if kind == "notification_seen":   # a stage shorter than a poll counts: any appearance since the step began
            return self._seen_since_mark(arg)
        if kind in ("quickpick", "dialog", "no_dialog", "no_notification", "notification", "statusbar", "title") and st is None:
            return False
        if kind == "quickpick":
            vis = bool(st["quickInput"].get("visible"))
            if arg in ("visible", True):
                return vis
            if arg in ("hidden", False):
                return not vis
            q = st["quickInput"]
            text = " ".join(str(x) for x in [q.get("title"), q.get("placeholder")] + [i["label"] for i in q.get("items", [])] if x)
            return vis and str(arg.get("contains", "")) in text
        if kind == "dialog":
            return any(arg == "*" or arg in dialog_text(d) for d in st["dialogs"])
        if kind == "no_dialog":
            return not st["dialogs"]
        if kind == "no_notification":   # R-49: no visible toast at all, or none whose text contains the given text
            return not st["notifications"] if arg is True else not any(arg["contains"] in (n.get("text") or "") for n in st["notifications"])
        if kind == "notification":
            return any(arg in (n.get("text") or "") for n in st["notifications"])
        if kind == "statusbar":
            return any(shown_has(i.get("text") or "", arg) or shown_has(i.get("aria") or "", arg) for i in st["statusBar"])
        if kind == "title":
            return arg in st["title"]
        if kind == "windows":
            w = self.lab("windows", timeout=60)
            return w.get("ok") and len([x for x in w.get("windows", []) if not x["auxiliary"]]) == int(arg)
        if kind == "view":
            v = self.lab("view", arg["name"], timeout=60)
            if not v.get("ok") or "rows" not in v:
                return False
            if "row" in arg and not any(r["label"] == arg["row"] for r in v["rows"]):
                return False
            if "welcome" in arg and not any(arg["welcome"] in w for w in v["welcome"]):
                return False
            return True
        if kind == "container":
            recs = [c for c in self.docker.containers() if match_filter(c, arg, "containers")]
            if arg.get("state") == "absent":
                return not recs
            return any(c["state"] == arg.get("state", "running") for c in recs)
        if kind == "volume":
            recs = [v for v in self.docker.volumes() if match_filter(v, arg, "volumes")]
            return bool(recs) == bool(arg.get("exists", True))
        raise ValueError(f"unknown wait condition {kind}")

    # ---- observations
    def observe(self, what):
        what = caselib.subst(what, self.ph)
        st = self.state() or {}
        out = {}
        for w in what:
            if w == "askpass_calls":   # F-2309: the user askpass program's calls (kinds and display variables only)
                out[w] = self.askpass_calls() if self.askpass_calls else {"error": "askpass_calls needs fixture.user_askpass"}
            elif w == "apple_containers":   # kit #481: the run's Apple containers (name, state, image), others counted
                out[w] = self.apple_containers() if self.apple_containers else {"error": "apple_containers needs a profile with host_services apple-container"}
            elif w == "wsl_distros":   # remote-wsl, 2026-12-03: the run's own distros by environment id, state and default
                out[w] = self.wsl_states() if self.wsl_states else {"error": "wsl_distros needs a wsl profile"}
            elif isinstance(w, str):
                out[w] = self._observe_simple(w, st)
            else:
                (kind, arg), = w.items()
                if kind == "view":
                    v = self.lab("view", arg, timeout=60)
                    out[f"view:{arg}"] = {k: v.get(k) for k in ("expanded", "titleActions", "welcome", "welcomeLinks", "messages", "rows")} \
                        if v.get("ok") and "rows" in v else {"visible": False, "error": v.get("error")}
                elif kind == "hover":
                    h = self.lab("hover", arg["view"], arg["row"], timeout=60)
                    out[f"hover:{arg['view']}/{arg['row']}"] = h.get("hovers", []) if h.get("ok") else {"error": h.get("error")}
                elif kind == "docker":
                    got = self._observe_docker(arg)   # kit #491: docker entries of different kinds merge into one result
                    out["docker"] = {**out["docker"], **got} if isinstance(out.get("docker"), dict) and isinstance(got, dict) else got
                # {contextmenu: {labels: [...]}} keeps only the named rows (plain label text) of each open menu, in menu
                # order: VS Code core adds gallery-dependent rows a reimplementation not installed from a gallery lacks
                # (remote-ssh-edit, F-4002 review). Generic, so the public runner replays such cases too.
                elif kind == "contextmenu":
                    keep = set(arg.get("labels") or [])
                    out["contextmenu"] = [[i for i in m if isinstance(i, dict) and i.get("label") in keep]
                                          for m in self._observe_simple("contextmenu", st)]
                elif kind == "statusbar":   # the remote indicator and the extension's items, plus the core items named
                    out["statusbar"] = self._observe_simple("statusbar", st, core=arg.get("core") or [])
                elif kind == "panel":   # R-49: the panel part, its tabs, terminals and Output channel; never their text
                    out["panel"] = self._observe_panel()
                elif kind == "user_settings":   # athena on kit #227 (item 3): the named keys of settings.json only
                    scope = arg.get("scope", "user")
                    out["user_settings" + ("" if scope == "user" else f":{scope}")] = \
                        (self.user_settings(arg["keys"]) if scope == "user" else self.user_settings(arg["keys"], scope)) \
                        if self.user_settings else \
                        {"error": "user_settings needs the run's profile"}
                elif kind == "target_files":
                    out[f"target_files:{arg['path']}"] = self._observe_target_files(arg)
                elif kind == "target_logins":
                    out["target_logins"] = self._observe_target_logins()
                elif kind == "file_text":   # what a file of the case folder holds
                    # the whole text and chosen values of one file can sit side by side in one observation
                    out[f"file_text:{arg['path']}" + (":values" if "pointers" in arg else "")] = self._observe_file_text(arg)
                elif kind == "logs":   # the window's log files, names and emptiness
                    where = f"output:{arg['output_channel']}" if "output_channel" in arg else arg.get('folder', arg.get('file'))
                    out[f"logs:{where}"] = self._observe_logs(arg)
                elif kind == "client_listeners":   # kit #289, K2: the window's listeners, addresses, ports and holder names
                    out["client_listeners"] = self.client_listeners(arg.get("holder"), arg.get("address")) \
                        if self.client_listeners else \
                        {"error": "client_listeners needs the run's window"}
                elif kind == "settings_editor":   # kit #289, K6: the Settings editor's rows the case's search shows
                    out["settings_editor"] = self._observe_settings_editor(arg)
                elif kind == "extension_page":   # F-2007: the open extension page (state, actions, message, lists)
                    out["extension_page"] = self._observe_extension_page(arg)
                elif kind == "walkthrough":   # F-6004: the open Welcome editor (cards, or a walkthrough's steps)
                    out["walkthrough"] = self._observe_walkthrough()
                elif kind == "notification_order":
                    out["notification_order"] = self._observe_order(arg)
                elif kind in EDITOR_PAYLOAD:
                    out[editor_key(kind, arg)] = self._observe_editor(kind, arg)
        return redact.redact_obj(out)

    def _observe_logs(self, arg):
        """`{logs: {folder}}` or `{logs: {file, contains?}}`: the window's newest log session folder (fetched from a lab
        host first), through lab.mjs's logfiles; ${EXT_ID} is the extension under test's own folder. Names and
        emptiness, and for a file whether it holds each text; the text itself is never kept (R-49's spirit)."""
        q = {k: (caselib.subst(v, self.ph) if k in ("folder", "file") else v) for k, v in arg.items()}
        r = self.lab("logfiles", json.dumps(q), timeout=120)
        if not r.get("ok"):
            return {"error": "lab error: logs: " + str(r.get("error"))}
        # without the call's bookkeeping: `_seconds` (how long the call took) made two runs differ (F-2202, 2026-12-03)
        return {k: v for k, v in r.items() if k not in ("ok", "command", "args") and not k.startswith("_")}

    def mark_urls(self):
        """Note how many URLs the slot's log already holds, so `opened_urls` gives only this case's (athena on #228)."""
        u = self.lab("urls", timeout=60)
        self.urls_start = len(u.get("urls", [])) if u.get("ok") else 0

    def _observe_order(self, pair):
        """athena on kit #241 (option (2), F-2403 AC6-1): whether A's first appearance in the window's notification log
        (from the window's start; the log notification_seen reads, matched the same way) comes before B's first. Records
        the pair and `held`, or why not (`A not seen`, `B not seen`, `B before A`); no times, so replays compare equal. An
        observation, never a wait: the case waits for the state that ends the flow first. A notification whose text holds
        both is not an order, so it gives `B before A`."""
        a, b = pair
        if not self.keeper_alive():   # a gap in the log must never pass as "not seen" (athena on #241 (A))
            return {"error": "lab error: notification_order: the notification log keeper is not running for this window"}
        r = self.notifications_seen()
        if r is None:
            return {"error": "lab error: notification_order: the window's notification log cannot be read"}

        def first(text):
            return next((i for i, e in enumerate(r["seen"]) if text in str(e.get("text") or "")), None)
        ia, ib = first(a), first(b)
        result = "A not seen" if ia is None else "B not seen" if ib is None else "held" if ia < ib else "B before A"
        return {"pair": [a, b], "result": result}

    def _observe_target_logins(self):
        """kit #289, K3: how many logins the case's own target accepted since the case started, or since the previous
        target_logins, as a delta. Only the count: never a log line, a user or an address."""
        if not self.target_logins:
            return {"error": "target_logins needs the case's own SSH target"}
        now = self.target_logins()
        if isinstance(now, dict) or not isinstance(self.logins_seen, int):
            return {"error": (now.get("error") if isinstance(now, dict) else None)
                    or "target_logins: the count at the case's start is unknown"}
        accepted, self.logins_seen = now - self.logins_seen, now
        return {"accepted": accepted}

    def _observe_target_files(self, arg):
        """athena on kit #218 (item 3): the per-case target after the connection closed, read twice `interval` seconds
        apart through the kit's own exec. Each entry's size is recorded as its change between the two reads (grew, same,
        shrank, gone, new), never the bytes, so two runs can agree; processes are executable names (comm) from the
        second read. Never contents, argv or environment."""
        if not self.target_files:
            return {"error": "target_files needs the case's own SSH target"}
        first = self.target_files(arg["path"])
        time.sleep(float(arg.get("interval") or TARGET_FILES_INTERVAL))
        second = self.target_files(arg["path"])
        if "error" in first or "error" in second:
            return {"error": first.get("error") or second.get("error")}
        a = {e["name"]: e for e in first["entries"]}
        b = {e["name"]: e for e in second["entries"]}

        def change(name):
            if name not in b:
                return "gone"
            if name not in a:
                return "new"
            if b[name]["type"] != "file":
                return "same"
            return "grew" if b[name]["size"] > a[name]["size"] else "shrank" if b[name]["size"] < a[name]["size"] else "same"
        return {"exists": second["exists"],
                "entries": [{"name": n, "type": (b.get(n) or a[n])["type"], "change": change(n)} for n in sorted(set(a) | set(b))],
                "processes": second["processes"]}

    def _observe_panel(self):
        """`lab panel` without the call's bookkeeping. `_seconds` (how long the call took) stayed in, so a closed panel's
        {"visible": false, "_seconds": 0.2} never agreed with the next run's (F-2304-AC33-1, 2026-10-12)."""
        p = self.lab("panel", timeout=60)
        if not p.get("ok"):
            return {"error": p.get("error")}
        first = {k: v for k, v in p.items() if k not in ("command", "args", "ok") and not k.startswith("_")}
        time.sleep(10)
        again = self.lab("panel", timeout=60)
        if again.get("ok"):
            first["probeAfter10s"] = again.get("probe")
            first["tabsAfter10s"] = [t.get("label") for t in again.get("tabs", [])]
        self.lab("key", "Mod+b", timeout=60)
        self.lab("key", "Mod+Alt+b", timeout=60)
        time.sleep(2)
        hidden = self.lab("panel", timeout=60)
        if hidden.get("ok"):
            first["probeAfterHidingSidebars"] = hidden.get("probe")
            first["tabsAfterHidingSidebars"] = [t.get("label") for t in hidden.get("tabs", [])]
        return first

    def _observe_extension_page(self, arg):
        """`lab extension-page`: the open extension page without the call's bookkeeping. A name beside an id the run
        knows becomes its placeholder: ${EXT_NAME} for the extension under test, ${COMPANION_<n>_NAME} for the n-th
        companion (the ids themselves are normalized: ${EXT_ID}, ${COMPANION_<n>_ID}). The page's own id is the one its
        Installation or Marketplace section shows, else the one the last extension step opened."""
        p = self.lab("extension-page", json.dumps(arg), timeout=120)
        if not p.get("ok"):
            return {"error": p.get("error")}
        out = {k: p[k] for k in ("name", "identifier", "state", "actions", "status", "status_label", "tab", "tabs", "lists",
                                 "content") if k in p}
        names = {str(v).lower(): "${" + k[:-3] + "_NAME}" for k, v in self.ph.items()
                 if re.fullmatch(r"COMPANION_[1-9]\d*_ID", k) and v}
        if self.ph.get("EXT_ID"):
            names[str(self.ph["EXT_ID"]).lower()] = "${EXT_NAME}"
        own = (out.get("identifier") or getattr(self, "extension_page_id", None) or "").lower()
        if out.get("name") and own in names:
            out["name"] = names[own]
        for entries in (out.get("lists") or {}).values():
            for e in entries:
                if e.get("name") and (e.get("id") or "").lower() in names:
                    e["name"] = names[e["id"].lower()]
        return out

    def _observe_walkthrough(self):
        """`lab walkthrough` (F-6004): the open Welcome editor without the call's bookkeeping:
        on its first page the start entries, recent folders and walkthrough cards (title, description, featured, badge,
        progress); in a walkthrough its steps (title, description, buttons, links, done, expanded), its own actions and
        the expanded step's media (an image's alt and file name; a webview's text, headings, images and links)."""
        p = self.lab("walkthrough", timeout=120)
        if not p.get("ok"):
            return {"error": p.get("error")}
        return {k: v for k, v in p.items() if k not in ("command", "args", "ok", "messages") and not k.startswith("_")}

    def _observe_settings_editor(self, arg):
        """`lab settings-editor`: the tab in front, the tabs shown and each row the search shows (with `tabs: all`, the
        row ids of every tab too), without the call's bookkeeping."""
        p = self.lab("settings-editor", json.dumps(arg), timeout=120)
        if not p.get("ok"):
            return {"error": p.get("error")}
        return {k: p[k] for k in ("tab", "tabs", "rows", "by_tab") if k in p}

    def _observe_editor(self, kind, arg):
        """One editor observation through the lab verb of the same name (one JSON argument; LAB_JSON output)."""
        verb_arg = {k: v for k, v in arg.items() if k not in RECORDER_ARGS}
        r = self.lab(kind, json.dumps(verb_arg), timeout=int(arg.get("timeout") or EDITOR_TIMEOUT))
        if not r.get("ok"):
            return {"error": r.get("error")}
        keys = EDITOR_PAYLOAD[kind]
        if kind == "tokens" and "col" not in arg:
            keys = ("tokens",)
        out = {k: r.get(k) for k in keys} if len(keys) > 1 else r.get(keys[0])
        if kind == "suggest" and arg.get("fields") and isinstance(out.get("items"), list):
            want = ("order",) + tuple(f for f in SUGGEST_FIELDS if f in arg["fields"])
            out["items"] = [{k: it[k] for k in want if k in it} if isinstance(it, dict) else it for it in out["items"]]
        return out

    def _observe_simple(self, w, st, core=()):
        if w == "title":
            return st.get("title")
        if w == "dialogs":
            return st.get("dialogs", [])
        if w == "notifications":
            return st.get("notifications", [])
        if w == "statusbar":
            ident = normalize.identity_config()
            ids = [x["extension_id"] for x in (ident.get("reimplementation") or {},) if x.get("extension_id")]
            # `core` (the dict form {statusbar: {core: [ids]}}): VS Code core's items with those ids too, e.g.
            # status.editor.mode (the language), status.editor.eol, status.editor.indentation, status.editor.selection
            return [i for i in st.get("statusBar", []) if i.get("id") == "status.host" or i.get("id") in core
                    or any(e in (i.get("id") or "") for e in ids)]
        if w == "contextmenu":
            return st.get("contextMenus", [])
        if w == "banner":
            return st.get("banner")
        if w == "editors":
            return {"active": st.get("activeEditor"), "groups": st.get("editorTabs", [])}
        if w == "welcome":
            return st.get("welcome", [])
        if w == "sidebar":
            return {"title": st.get("sideBar"), "sections": st.get("sideBarSections", [])}
        if w == "quickpick":
            q = dict(st.get("quickInput") or {"visible": False})
            if q.get("visible"):
                q.pop("items", None)
                it = self.lab("items", "400", timeout=120)
                q["items"] = it.get("items", []) if it.get("ok") else {"error": it.get("error")}
            return q
        if w == "opened_urls":   # athena on kit #227 (item 2): the URLs this case's windows asked to open, in order
            u = self.lab("urls", timeout=60)
            return u.get("urls", [])[self.urls_start:] if u.get("ok") else {"error": u.get("error")}
        if w == "notification_center":
            n = self.lab("notifications", timeout=60)
            return n.get("notifications", []) if n.get("ok") else {"error": n.get("error")}
        if w == "windows":
            ws = self.lab("windows", timeout=60)
            return sorted(({"title": x["title"], "auxiliary": x["auxiliary"]} for x in ws.get("windows", [])),
                          key=lambda x: (x["auxiliary"], x["title"])) if ws.get("ok") else {"error": ws.get("error")}
        if w == "files":
            root = self.ph.get("WORKSPACE")
            files = []
            for d, dirs, fs in os.walk(root):
                rel = os.path.relpath(d, root)
                files += [os.path.join(rel, x).removeprefix("./") + "/" for x in dirs]
                files += [os.path.join(rel, x).removeprefix("./") for x in fs]
            return sorted(files)
        raise ValueError(f"unknown observation {w}")

    FILE_TEXT_MAX = 64 * 1024

    def _observe_file_text(self, arg):
        """A file the user's workspace holds, as a user opening it would read it (the exact
        value an extension wrote into devcontainer.json): a file of the case folder, or ~/.ssh/<name> in the run's lab
        HOME. UTF-8 text up to 64 KiB; with `pointers`, only those values of a JSON or JSONC file (RFC 6901 pointers).
        Never the extension's install, a server folder or the editor's user data (R-05): no other path is read."""
        if "container" in arg:
            return self._observe_container_file_text(arg)
        rel = arg["path"]
        if rel.startswith("~") and not re.fullmatch(r"~/\.ssh/(?!\.\.?$)[A-Za-z0-9._+@-]+", rel):
            return {"error": "file_text: outside the case folder only ~/.ssh/<name>"}
        base = self.ph.get("HOME") if rel.startswith("~/") else self.ph.get("WORKSPACE")
        rel_in = rel[2:] if rel.startswith("~/") else rel
        if not base:
            return {"error": "file_text: the run has no such folder"}
        root = os.path.realpath(base)
        path = os.path.join(base, rel_in)
        if not os.path.lexists(path):
            return {"absent": True}
        real = os.path.realpath(path)
        if not real.startswith(root + os.sep) or not os.path.isfile(real):
            return {"error": f"file_text: {rel} is not a file inside its folder"}
        with open(real, "rb") as f:
            raw = f.read(self.FILE_TEXT_MAX + 1)
        return self._file_text_result(raw, arg)

    def _observe_container_file_text(self, arg):
        """`file_text` with `container`: a file under /workspaces inside one of the case's
        containers, as a user's editor in that container reads it; read as root, never past /workspaces (a link out of
        it is refused). The container is one name or one {name | label} match on the case's private daemon."""
        if not self.docker:
            return {"error": "file_text: the case has no engine"}
        ref = caselib.subst(arg["container"], self.ph)
        flt = {"name": ref} if isinstance(ref, str) else ref
        hits = [c for c in self.docker.containers() if match_filter(c, flt, "containers")]
        if len(hits) != 1:
            return {"error": f"file_text: {len(hits)} containers match {flt}, not one"}
        if hits[0]["state"] != "running":
            return {"error": f"file_text: the container is {hits[0]['state']}, not running"}
        script = ('p=$(readlink -f "$1") || { echo ABSENT; exit 0; }; [ -e "$p" ] || { echo ABSENT; exit 0; }; '
                  'case "$p" in /workspaces/*) ;; *) exit 3;; esac; [ -f "$p" ] || exit 4; '
                  f'echo TEXT; head -c {self.FILE_TEXT_MAX + 1} "$p" | base64')
        p = self.docker.run(["exec", "-u", "0", hits[0]["name"], "sh", "-c", script, "file_text", arg["path"]], timeout=60)
        if p.returncode != 0:
            return {"error": f"file_text: {arg['path']} is not a file under /workspaces in the container"}
        head, _, body = p.stdout.partition("\n")
        if head.strip() == "ABSENT":
            return {"absent": True}
        try:
            raw = base64.b64decode("".join(body.split()), validate=True)
        except ValueError:
            return {"error": "file_text: unreadable output"}
        return self._file_text_result(raw, arg)

    def _file_text_result(self, raw, arg):
        if len(raw) > self.FILE_TEXT_MAX:
            return {"error": "file_text: larger than 64 KiB"}
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            return {"error": "file_text: not UTF-8 text"}
        if "pointers" not in arg:
            return {"text": text}
        try:
            doc = json.loads(jsonc_to_json(text))
        except ValueError as e:
            return {"error": f"file_text: not JSON or JSONC ({str(e)[:120]})"}
        return {"values": {ptr: json_pointer(doc, ptr) for ptr in arg["pointers"]}}

    def _observe_docker(self, spec):
        out = {}
        cons = self.docker.containers(ids=bool(spec.get("ids")), restarts=bool(spec.get("restarts")))
        for c in cons:
            if c["name"] not in self.known_names and normalize.GENERATED_NAME.match(c["name"]):
                c["name"] = "<GENERATED_NAME>"
        if "containers" in spec:
            out["containers"] = sorted((c for c in cons if match_filter(c, spec["containers"], "containers")),
                                       key=lambda c: (c["name"], c["image"] or ""))
        if "volumes" in spec:
            out["volumes"] = sorted((v for v in self.docker.volumes(cons) if match_filter(v, spec["volumes"], "volumes")),
                                    key=lambda v: v["name"])
        if "images" in spec:
            out["images"] = sorted((i for i in self.docker.images() if match_filter(i, spec["images"], "images")),
                                   key=lambda i: i["tags"])
        return out

    def full_observation(self):
        """Everything observable at a failure point (UI plus the run's own daemon), for the transcript."""
        obs = {"state": self.state(), "windows": self.lab("windows", timeout=60).get("windows")}
        if self.docker:
            try:
                cons = self.docker.containers()
                obs["docker"] = {"containers": cons, "volumes": self.docker.volumes(cons)}
            except Exception as e:  # the profile may have taken the daemon away on purpose
                obs["docker"] = {"error": str(e)[:300]}
        return redact.redact_obj(obs)
