#!/usr/bin/env python3
"""Record conformance cases against the reference (a program, not an agent; D-22).

usage: record.py <case.yaml>... [--runs 2] [--host H] [--slot N] [--allow-platform-change]
       record.py --replay <case.yaml> --slot N [--host H] --result <file.json>   (one run compared to `expect`; suite.py)
       record.py --confirm <case.yaml>... [--runs 2] --host H [--slot N]      (add H's platform to recorded cases)

Platforms: a recording's runs all run on one host; recorded.platform is that host's platform, and the expect is valid
for it alone (plus every platform recorded.confirmed lists, after a --confirm whose runs all matched). A replay on any
other platform is not-applicable.

For each run: provision (private Docker + HOME, fresh slot profile, fixture, state script), drive the steps through
`lab` with LAB_JSON=1, capture every observe, tear everything down, and write one transcript
<recordings>/<case-id>/<run-id>.json. Then compare the runs' normalized observations:
  all equal         -> status: recorded, expect: <observations>, recorded: <metadata>
  different         -> status: flaky, flaky: true, observations: {<run-id>: ...}
  a step failed     -> status: failed, failure: {run, step, error, observation}
Exit status: 0 when every case was recorded (or the replay passed), 1 otherwise.
"""
import argparse
import contextlib
import datetime
import fcntl
import json
import os
import re
import sys
import threading
import time
import traceback

import caselib
import caserules
import driver
import fixture
import narrowing
import normalize
import redact
import provision
import schema

CMD_WAIT = 30  # seconds a cmd step waits for its command to appear in the Command Palette
SINGLE = {"cmd", "palette", "pick", "check", "type", "key", "button", "link", "menu", "focus", "view"}


SECRET_PH = re.compile(r"\$\{(SSH_PASSWORD|SSH_PASSPHRASE|SSH_OTP|SSH_PASSWORD_NEW|SSH_JUMP_PASSWORD|SSH_JUMP_OTP"
                       r"|SSH_ANSWER_(?:[1-9]|1[0-6]))\}")
OTP_NAMES = ("SSH_OTP", "SSH_JUMP_OTP")   # six digits: redacted as whole tokens only

class StepFailure(Exception):
    def __init__(self, index, step, error):
        super().__init__(error)
        self.index, self.step, self.error = index, step, error


# The per-case target's secrets the run has typed (athena on #209): every text the run writes passes write_text, which
# redacts them to their placeholders and refuses to write a password or passphrase that is still there.
SECRETS = {}   # value -> placeholder name; filled by type_secret, emptied after each run


class SecretLeak(RuntimeError):
    pass


def redact_secrets(text):
    """Every typed secret value to its placeholder: a password or passphrase anywhere; a one-time code as a whole token
    only (six digits collide with ports and process ids)."""
    for value, name in sorted(SECRETS.items(), key=lambda kv: -len(kv[0])):
        if name in OTP_NAMES:
            text = re.sub(r"(?<!\d)" + re.escape(value) + r"(?!\d)", "${" + name + "}", text)
        else:
            text = text.replace(value, "${" + name + "}")
    return text


def write_text(path, text):
    """The one place the run writes a file: redacted, then scanned; a password or passphrase still present means the file
    is not written and the run fails (fail closed)."""
    text = redact_secrets(redact.redact_captured(text))
    leaked = [n for v, n in SECRETS.items() if n not in OTP_NAMES and v in text]
    if leaked:
        raise SecretLeak(f"refusing to write {os.path.basename(path)}: {', '.join(sorted(set(leaked)))} still in it")
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def write_json(path, obj):
    """Writes obj through write_text and returns it as written (redacted), so what a caller keeps is clean too."""
    text = json.dumps(redact.redact_obj(obj), indent=1, ensure_ascii=False)
    write_text(path, text)
    return json.loads(redact_secrets(redact.redact_captured(text)))


def type_secret(run, sess, name, terminal=False, enter=False):
    """A `type` step whose whole value is ${SSH_PASSWORD}, ${SSH_PASSPHRASE} or ${SSH_OTP}: the value comes from the run's
    private map (the code computed now, with time to spare), is registered for redaction first, then typed."""
    if name not in run.secrets:
        return {"ok": False, "error": f"${{{name}}}: this run's target has no such secret"}
    if run.remote:   # a per-case target runs on this machine only; a secret never takes a remote host's path
        return {"ok": False, "error": f"${{{name}}}: typed only on this machine's lab"}
    jump = {"jump": True} if name == "SSH_JUMP_OTP" else {}   # the bastion's code (F-2310)
    value = provision.otp_now(run.ssh_run, run.ssh_variant.split("+")[0], **jump) if name in OTP_NAMES \
        else run.secrets[name]
    SECRETS[value] = name
    return sess.act("type", *(["--terminal"] if terminal else []), *(["--enter"] if enter else []), "--stdin", stdin=value)   # never in a command line (athena on #210)


def row_step(sess, run, largs):
    """kit #475: a row, rowmenu or rowaction step. The row the name resolves to is read first (lab rowinfo, read-only);
    one that names a WSL distro or container the run does not own is refused (run.row_refusal), and the act must then
    land on that same row (LAB_ROW_EXPECT), or it refuses instead of acting on another."""
    info = sess.lab("rowinfo", largs[1], largs[2], timeout=60)
    row = info.get("row") if info.get("ok") else None
    if not isinstance(row, dict):
        return {"ok": False, "error": info.get("error") or "rowinfo: no row"}
    why = run.row_refusal(row)
    if why:
        return {"ok": False, "error": why}
    sess.row_expect = json.dumps({k: row.get(k) for k in ("aria", "label", "text")}, ensure_ascii=False)
    try:
        return sess.act(*largs)
    finally:
        sess.row_expect = None


def lab_args(verb, arg):
    if verb == "type" and isinstance(arg, dict):   # {terminal: <text>}: into the panel's active terminal (F-2308)
        return ["type", "--terminal", *(["--enter"] if arg.get("enter") else []), str(arg["terminal"])]
    if verb == "button" and arg == {"dialog_close": True}:   # athena on #227 item 1
        return ["button", "--dialog-close"]
    if verb in SINGLE:
        return [verb, str(arg)]
    if verb == "remote":
        return ["remote"]
    if verb == "open":
        return ["open", arg]
    if verb == "goto":
        return ["goto", f"{arg['line']}:{arg['col']}"] + (["--file", arg["file"]] if arg.get("file") else [])
    if verb in ("rowmenu", "hover", "row"):   # row (kit #329): a single click activates the row
        return [verb, arg["view"], arg["row"]]
    if verb == "viewselect":   # kit #329: an entry of the select box in a view container's title
        return ["viewselect", arg["view"], arg["entry"]]
    if verb == "extension_tab":   # F-6005: a tab of the open extension page (and a Features row)
        return ["extension-tab", json.dumps(arg if isinstance(arg, dict) else {"tab": arg})]
    if verb == "walkthrough":   # F-6004: one user action on the open Welcome editor
        return ["walkthrough", json.dumps(arg)]
    if verb == "rowaction":
        return ["rowaction", arg["view"], arg["row"], arg["action"]]
    if verb == "viewaction":
        return ["viewaction", arg["view"], arg["action"]]
    if verb == "section":   # kit #335: a view section's state by its header title
        return ["section", arg["view"], "true" if arg["expanded"] else "false"]
    if verb == "settings_search":
        return ["settings-search", arg]
    if verb == "setting_input":
        return ["setting-input", json.dumps(arg)]
    raise ValueError(verb)


def pick_by_open_order(windows, nth):
    """The one window of `windows` at `nth` (first, last or the k-th, from 1) in the order they opened, by the lab's
    `opened` id; [] when there is none, or when a window has no id (its order is unknown). The pick records its rank, not
    the id, so two runs compare."""
    if not windows or any(w.get("opened") is None for w in windows):
        return []
    ranked = sorted(windows, key=lambda w: w["opened"])
    k = 0 if nth == "first" else len(ranked) - 1 if nth == "last" else int(nth) - 1
    if not 0 <= k < len(ranked):
        return []
    return [dict(ranked[k], opened_rank=k + 1)]


RECORDING_LOCK = "recording.lock"   # under the room's pipeline/ (athena on kit #247)


def recording_lock_path():
    return os.path.join(caselib.ROOT, "pipeline", RECORDING_LOCK)


# Runs that overlap without a break can keep the lock shared for hours, and the follower,
# which only tries it, starves. The follower then writes MOVE_NOTICE beside the lock (its MOVE_NOTICE too): a
# move is due. A new hold waits while that notice is fresh, so the runs in flight end and the follower's next tick takes
# the lock. A notice the follower has not refreshed for MOVE_NOTICE_STALE seconds (its ticks are 5 minutes apart: it
# stopped), or one holding runs for MOVE_HOLD_HOURS (the move is stuck behind something that is not a run), is ignored.
MOVE_NOTICE = "kit-move.pending"
MOVE_NOTICE_STALE = 15 * 60
MOVE_HOLD_HOURS = 3
MOVE_POLL = 5
_holds = threading.local()   # this thread's holds: one nested inside another (case_runs, then run_once) never waits


def move_notice_path():
    return os.path.join(caselib.ROOT, "pipeline", MOVE_NOTICE)


def move_pending(now=None):
    """The head a pending kit move waits for, while its notice holds new runs back; None otherwise."""
    now = time.time() if now is None else now
    path = move_notice_path()
    try:
        mtime = os.stat(path).st_mtime
        with open(path) as f:
            notice = json.load(f)
        head, since = notice["head"], float(notice["since"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if now - mtime > MOVE_NOTICE_STALE or now - since > MOVE_HOLD_HOURS * 3600:
        return None
    return str(head)


def wait_for_move():
    """Before a run's first hold: wait while a kit move is pending (the follower then holds the lock itself)."""
    told = False
    while (head := move_pending()):
        if not told:
            print(f"recording: a kit move to {head[:12]} is pending; this run starts after it", file=sys.stderr, flush=True)
            told = True
        time.sleep(MOVE_POLL)


@contextlib.contextmanager
def recording_lock():
    """athena on kit #247: every case run holds the room's recording lock shared (flock LOCK_SH), so the kit follower,
    which takes it exclusive for a whole kit move (its suites, the move and any rollback), never moves the room under a
    run and no run starts during a move. A run waits while a move holds it, and its first hold waits while a move is
    pending (above)."""
    path = recording_lock_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    depth = getattr(_holds, "depth", 0)
    if depth == 0:
        wait_for_move()
    with open(path, "a") as fh:
        fcntl.flock(fh, fcntl.LOCK_SH)
        _holds.depth = depth + 1
        try:
            yield
        finally:
            _holds.depth = depth
            fcntl.flock(fh, fcntl.LOCK_UN)


@contextlib.contextmanager
def case_runs():
    """All runs of one case under one hold of the recording lock (a confirm's two runs, each
    holding the lock alone, let a follower move land between them, leaving the pair on two kit commits). run_once inside
    takes its own shared hold too, which a shared hold of the same process never blocks."""
    with recording_lock():
        yield


def run_once(case, profile, slot, host, run_id, log=print, out_dir=None, counterparts=False):
    """One run of a case, under the room's recording lock (shared)."""
    with recording_lock():
        return _run_once(case, profile, slot, host, run_id, log=log, out_dir=out_dir, counterparts=counterparts)


def wait_step(sess, arg):
    """A `wait` step. A dialog the identity's global state keeps away (remote#3767) ends it at once, as a setup error
    of the slot: never the case's own failure."""
    res = sess.wait(arg["until"], arg["timeout"])
    if res.get("setup"):
        raise provision.ProvisionError(res["error"])
    return res


def _run_once(case, profile, slot, host, run_id, log=print, out_dir=None, counterparts=False):
    """One provisioned run of a case. Returns the transcript, also written to <recordings>/<case-id>/ (or out_dir)."""
    t0 = time.time()
    run = provision.Run(case, profile, slot, host, run_id, log=log, counterparts=counterparts)
    tr = {"case": case["id"], "run_id": run_id, "host": host, "slot": slot, "profile": case["profile"],
          "started": datetime.datetime.now().astimezone().isoformat(timespec="seconds"), "steps": [],
          "observations": {}, "normalized": {}, "binds": {}, "failure": None}
    sess = None
    try:
        run.provision()
        known = [c["name"] for c in (case.get("fixture") or {}).get("containers") or []] + run.known_names
        sess = driver.Session(slot, host, run.ph, docker=run.docker, known_names=known, log=log, run_target=run.run_target())
        sess.user_settings = lambda keys, scope="user": run.read_user_settings(keys, scope)
        sess.client_listeners = lambda holder=None, address=None: run.client_listeners(holder, address)
        sess.setup_dialog = (getattr(run, "global_state", None) or {}).get("dialog")
        # the package's answer to the editor's link prompt (caserules.py): English texts, so not in another language
        sess.link_prompt = caserules.link_prompt() if caserules.in_display_language(case) else None
        if sess.link_prompt:
            sess.url_handler_error = run.url_handler_error
        # the package's host-key pick for the reference's box (caserules.py): English texts, as the link prompt's
        sess.host_key_prompt = caserules.host_key_prompt() if caserules.in_display_language(case) else None
        sess.mark_urls()   # opened_urls counts from here: this case's URLs only
        # a per-case SSH target's files and accepted logins, read through the kit's own exec on the run's own target
        if run.ssh_run:
            sess.target_files = lambda path: run.target_files(path)
            # K3 (kit #289): a case that observes target_logins counts the target's accepted logins from here, before
            # the window connects; any other case reads nothing of the target's log
            if "target_logins" in json.dumps(case["steps"]):
                sess.target_logins = run.target_logins
                sess.logins_seen = run.target_logins()
        run.start_window()
        if getattr(run, "url_log_emptied", False):   # a Windows host's slot starts each run with no URL log
            sess.urls_start = 0
        run.ready(sess)
        uses_seen = "notification_seen" in json.dumps(case["steps"])
        after_button, yes_at = False, None
        for i, step in enumerate(case["steps"]):
            (verb, arg), = step.items()
            if uses_seen:
                sess.begin_step(i)
            s0 = time.time()
            rec = {"i": i, "step": step}
            missing = caselib.unbound(caselib.subst(arg, run.ph))
            if missing:
                res = {"ok": False, "error": f"unbound {missing}: no earlier observe bound them"}
            elif verb == "wait":
                # only the wait right after a button step may answer the editor's link prompt (driver.answer_link_prompt)
                armed = bool(sess.link_prompt) and after_button
                sess.link_armed, answered = armed, len(sess.link_answers) if armed else 0
                try:
                    res = wait_step(sess, arg)
                finally:
                    sess.link_armed = False
                    if armed and len(sess.link_answers) > answered:
                        rec["link_prompts"] = sess.link_answers[answered:]
                        tr.setdefault("link_prompts", []).extend(dict(a, step=i) for a in sess.link_answers[answered:])
            elif verb == "observe":
                obs = sess.observe(arg["what"])
                tr["observations"][arg["id"]] = obs
                res = {"ok": True, "observed": arg["id"]}
                bad = caselib.lab_error_in(obs)
                if bad:   # the driver failed to read the screen: a failed step, never an expectation
                    res = {"ok": False, "error": f"observation {arg['id']} holds a lab driver error: {bad}"}
                for name, spec in (arg.get("bind") or {}).items():
                    # a per-run value for later steps (${bind.<name>}); read from the RAW observation
                    path, rx = (spec, None) if isinstance(spec, str) else (spec["path"], spec.get("match"))
                    try:
                        val = caselib.resolve_path(obs, path)
                        if isinstance(val, (dict, list)) or val is None:
                            raise KeyError(f"{path}: not a single value")
                        val = str(val)
                        if rx:
                            m = re.search(rx, val)
                            if not m:
                                raise KeyError(f"{path}: {rx!r} does not match {val!r}")
                            val = m.group(1) if m.groups() else m.group(0)
                    except KeyError as e:
                        res = {"ok": False, "error": f"bind {name}: {e}"}
                        break
                    run.ph[f"bind.{name}"] = val
                    tr["binds"][name] = val
                    res.setdefault("bound", {})[name] = val
            elif verb == "engine":
                try:
                    res = run.engine_action(arg)
                except provision.ProvisionError as e:
                    res = {"ok": False, "error": str(e)}
            elif verb == "apple_container":   # kit #481: a run-owned Apple container on the macOS window host
                try:
                    res = run.apple_container_action(arg)
                except provision.ProvisionError as e:
                    res = {"ok": False, "error": str(e)}
            elif verb == "wsl_file":   # F-6002 AC-15: a file inside the run's own distro
                try:
                    res = run.wsl_file(arg)
                except provision.ProvisionError as e:
                    res = {"ok": False, "error": str(e)}
            elif verb == "askpass":   # F-2309: what the user askpass program answers from here on
                res = run.askpass_plan(arg)
            elif verb == "wsl":   # remote-wsl, 2026-12-03: the run's own distro stopped, started, deleted or made default
                try:
                    res = run.wsl_action(arg)
                except provision.ProvisionError as e:
                    res = {"ok": False, "error": str(e)}
            elif verb == "settings":
                res = run.merge_settings(arg)
            elif verb == "keybinding":   # a user keybinding added mid-case
                res = run.add_keybinding(arg)
            elif verb == "terminal":   # {kill: <name>}: one of the panel's terminals, by its tab name
                res = sess.act("terminal-kill", caselib.subst(str(arg["kill"]), run.ph))
            elif verb == "target":
                res = run.target_action(arg)
            elif verb == "target_file":
                res = run.target_file(arg)
            elif verb == "extension":   # F-2007, F-2004: a user's action on an extension in the window under test
                res = run.extension_action(sess, arg)
            elif verb == "client_ports":   # kit #289, F-2104 AC-16: `client_ports: free` ends the holder mid-case
                res = run.free_client_ports()
            elif verb == "file":
                res = run.edit_file(arg)
            elif verb == "cli":   # F-2504: the editor's own command line, to the run's running window
                res = run.code_cli(arg)
            elif verb == "uri":   # F-2504: a vscode:// link, as the desktop's link handler hands it to the editor
                res = run.code_cli(["--open-url", arg])
            elif verb == "gallery":
                res = run.gallery_action(arg)
            elif verb == "restart":
                try:
                    res = run.restart(sess, env=arg.get("env") if isinstance(arg, dict) else None,
                                      temp_root=arg.get("temp_root") if isinstance(arg, dict) else None)
                except provision.ProvisionError as e:
                    res = {"ok": False, "error": str(e)}
            elif verb == "window" and isinstance(arg, dict) and "close" in arg:
                res = close_window(sess, caselib.subst(str(arg["close"]), run.ph), float(arg["timeout"]))
            elif verb == "window":
                # `window: <title or #n>` (#n: the lab's window index, from 0) looks once; `window: {title, timeout, count?}` waits (bounded) until a window
                # matches and, with count, until that many (non-auxiliary) windows exist
                spec = arg if isinstance(arg, dict) else {"title": arg}
                want = caselib.subst(str(spec.get("title", "")), run.ph)
                nth = spec.get("nth")   # athena on #227 items 6 and 8: by the order windows opened (`opened`)
                deadline, polls = time.time() + float(spec.get("timeout") or 0), 0
                while True:
                    polls += 1
                    ws = sess.lab("windows", timeout=60)
                    hit = [w for w in ws.get("windows", []) if (want.startswith("#") and f"#{w['index']}" == want) or want in w["title"]]
                    if nth is not None:
                        hit = pick_by_open_order([w for w in hit if not w.get("auxiliary")], nth)
                    count_ok = spec.get("count") is None or \
                        len([w for w in ws.get("windows", []) if not w.get("auxiliary")]) == int(spec["count"])
                    if (hit and count_ok) or time.time() >= deadline:
                        break
                    time.sleep(1)
                res = {"ok": bool(hit) and count_ok, "windows": ws.get("windows")}
                if isinstance(arg, dict):
                    res["polls"] = polls
                if res["ok"]:
                    # nth pins the window by the editor's own id (@<opened>), which a window opening or closing later does
                    # not shift as it does a #<index> (F-2503: a second window took the case's page)
                    sess.window = f"@{hit[0]['opened']}" if nth is not None else want
                    if nth is not None:
                        res["picked"] = {"nth": nth, "opened_rank": hit[0]["opened_rank"]}
                else:
                    res["error"] = f"no window matches {want!r}" + (f" at nth {nth!r}" if nth is not None else "") + \
                        ("" if count_ok else f" with {spec['count']} window(s) open")
            elif verb == "cmd":
                # the palette lists a contributed command only once the window has registered its extensions, which
                # can lag the window showing its folder: wait (bounded) for the command to appear, never longer
                deadline, attempts = time.time() + CMD_WAIT, 0
                while True:
                    attempts += 1
                    res = sess.act("cmd", caselib.subst(str(arg), run.ph))
                    if res.get("ok") or not str(res.get("error", "")).startswith("COMMAND NOT FOUND") or time.time() > deadline:
                        break
                    time.sleep(2)
                res["attempts"] = attempts
            elif verb == "type" and isinstance(arg, str) and SECRET_PH.fullmatch(arg):
                res = type_secret(run, sess, SECRET_PH.fullmatch(arg).group(1))
            elif verb == "type" and isinstance(arg, dict) and SECRET_PH.fullmatch(str(arg.get("terminal"))):
                res = type_secret(run, sess, SECRET_PH.fullmatch(arg["terminal"]).group(1), terminal=True,
                                  enter=bool(arg.get("enter")))
            elif sess.host_key_prompt and step == {"type": "yes"} and case["steps"][i + 1:i + 2] == [{"key": "Enter"}] \
                    and sess.host_key_pick_shown():
                # HOST_KEY_PROMPT: the `yes` typed into the reference's box is our pick's yes, chosen at its Enter
                yes_at, res = i, {"ok": True, "host_key": f"answered at step {i + 1}"}
            elif sess.host_key_prompt and (yes_at == i - 1 and step == {"key": "Enter"} or
                                           step == {"key": "Escape"} and sess.host_key_pick_shown()):
                said, answer = ('type "yes", key Enter', sess.host_key_prompt["yes"]) if arg == "Enter" else \
                    ("key Escape", sess.host_key_prompt["escape"])
                res = sess.answer_host_key(i, said, answer)
                rec["host_key_prompts"] = sess.host_key_answers[-1:]
                tr.setdefault("host_key_prompts", []).append(sess.host_key_answers[-1])
            elif verb in ("row", "rowmenu", "rowaction"):   # kit #475: never a row naming what the run does not own
                res = row_step(sess, run, lab_args(verb, caselib.subst(arg, run.ph)))
            else:
                res = sess.act(*lab_args(verb, caselib.subst(arg, run.ph)))
            rec.update(seconds=round(time.time() - s0, 1), ok=bool(res.get("ok")), error=res.get("error"), output=res)
            tr["steps"].append(rec)
            after_button = verb == "button"
            log(f"  [{run_id}] step {i} {verb}: {'ok' if rec['ok'] else 'FAILED ' + str(rec['error'])[:160]}")
            if not rec["ok"]:
                raise StepFailure(i, step, rec["error"])
    except StepFailure as f:
        tr["failure"] = {"step": f.index, "verb": next(iter(f.step)), "error": str(f.error)[:600],
                         "observation": sess.full_observation() if sess else None}
    except Exception as e:  # provisioning or tool failure: also a failed run, with whatever can still be seen
        tr["failure"] = {"step": None, "error": f"{type(e).__name__}: {e}"[:800], "trace": traceback.format_exc()[-2000:],
                         "observation": sess.full_observation() if sess else None}
    finally:
        if sess and hasattr(sess, "stop_keeper"):   # athena on kit #241 (A): the keeper ends with the window
            sess.stop_keeper()
        try:
            meta = run.versions()
        except Exception:
            meta = {}
        tr["teardown"] = run.teardown()
    norm_ctx = dict(run.ph)
    tr["normalized"] = {k: normalize.normalize(v, norm_ctx) for k, v in tr["observations"].items()}
    tr["normalization"] = normalize.rules_used(norm_ctx)
    tr["normalization"]["dropped"] = normalize.dropped_noise(tr["observations"], case=norm_ctx.get("CASE"))   # R-106
    tr["provision"] = run.info
    tr["placeholders"] = run.ph
    tr.update(meta)
    tr["engine"] = run.info.get("engine")
    tr["finished"] = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    tr["seconds"] = round(time.time() - t0, 1)
    path = f"{out_dir or caselib.RECORDINGS + '/' + case['id']}/{run_id}.json"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:   # R-34 and #209's secrets, at the one sink; the caller gets the transcript as written (a replay's result, a
        tr = write_json(path, tr)   # confirm's observations are built from it after the secrets are forgotten)
    finally:
        SECRETS.clear()
    tr["_path"] = os.path.relpath(path, caselib.ROOT)
    return tr


def new_run_id(host, slot, k):
    return datetime.datetime.now().strftime("%Y%m%d-%H%M%S") + f"-{host}-s{slot}-r{k}"


def platform_refusal(case, profile, host, allow_platform_change=False, purpose="record"):
    """Why `case` may not be recorded (or confirmed) on `host`, or None. A case is recorded for one platform: the host's
    must be in the profile's `arch`; a case recorded (or flaky) on one platform is not re-recorded on another unless
    asked (allow_platform_change); on the recording side, an architecture-sensitive case only on its platforms
    (archlib, tests/arch.yaml) and only on a host that provides what it needs (hosts.yaml)."""
    plat = caselib.host_platform(host)
    if not caselib.host_remote(host) and not caselib.host_lab_host(host) and plat != caselib.local_platform():
        # 2026-10-14: the recording host became x86_64 while hosts.yaml still said linux/arm64 for this machine; every
        # check below and recorded.confirmed would name the wrong platform (an arm64-only case would pass on x86_64)
        return (f"hosts.yaml gives {host} the platform {plat}, but this machine is {caselib.local_platform()}: "
                f"correct the host's platform in hosts.yaml before recording or confirming here")
    lab = caselib.host_lab_host(host)
    lab_os = None
    if lab:
        try:
            lab_os = caselib.kitlib.lab_host(lab).get("os")
        except Exception:   # an unreadable hosts file is the provisioner's to report
            lab_os = None
    if not plat.startswith("linux/") or lab_os in ("windows", "mac"):   # kit #414
        why = caselib.installer_refusal(case, f"{host} ({lab_os or plat})")
        if why:
            return why
    if caselib.PROFILE_ARCH.get(plat) not in (profile.get("arch") or []):
        return f"profile {case['profile']} lists arch {profile.get('arch')}, not {caselib.PROFILE_ARCH.get(plat, plat)} ({host})"
    rec = case.get("recorded") or {}
    if purpose == "record" and case.get("status") in ("recorded", "flaky") and rec.get("platform") not in (None, plat) \
            and not allow_platform_change:
        return (f"recorded on {rec.get('platform')}; a recording on {host} ({plat}) would replace that expect "
                f"(record.py --allow-platform-change, or --confirm to add {plat})")
    return None


FIXED_GATE = "kit (fixed distro used): "
FIXED_WAIT = int(os.environ.get("ENCODE_FIXED_RESTORE_WAIT", "3600"))


def wait_fixed_restore(profile, host, log=print, poll=20):
    """kit #517: a profile with a fixed WSL distro gates its host after every run until the host's owner restores it
    (kit #507, wsl_fixed_restore: run); the next run of the same call waits for that gate to be cleared (up to
    ENCODE_FIXED_RESTORE_WAIT seconds, 3600), so a case still gets its runs in one call, each from the owner's state.
    Any other gate on the host is not waited for (the run is refused as before)."""
    if not any(e.get("fixed") for e in caselib.wsl_envs(profile) or caselib.wsl_ssh_envs(profile)):
        return
    h = caselib.host_wsl_host(host) or (caselib.host_info(host) or {}).get("lab_host")
    if not h:
        return
    deadline, said = time.time() + FIXED_WAIT, False
    while (why := caselib.kitlib.offline_reason(h)) and why.startswith(FIXED_GATE):
        if time.time() > deadline:
            raise provision.ProvisionError(f"{h} was not restored within {FIXED_WAIT} s (its fixed-distro gate stands)")
        if not said:
            log(f"waiting for the owner's restore of {h} before the next run (up to {FIXED_WAIT // 60} min)")
            said = True
        time.sleep(poll)
    if said:
        log(f"{h} restored; the next run goes on")


def record_case(path, runs, host, slot, log=print, allow_platform_change=False):
    case = caselib.load_yaml(path)
    errs = schema.validate_case(path, case, for_recording=True)
    if errs:
        log(f"{path}: not recorded, schema errors:\n  " + "\n  ".join(errs))
        return "invalid"
    profile = caselib.load_profile(case["profile"])
    if host not in (profile.get("hosts") or []):
        log(f"{case['id']}: profile {case['profile']} is not available on {host}")
        return "not-applicable"
    why = caselib.provisionable(profile, host)
    if why:
        log(f"{case['id']}: not-applicable: {why}")
        return "not-applicable"
    why = platform_refusal(case, profile, host, allow_platform_change)
    if why:
        log(f"{case['id']}: not-applicable on {host}: {why}")
        return "not-applicable"
    log(f"{case['id']}: recording {runs} run(s) on {host} slot {slot}")
    trs = []
    with case_runs():   # every run of the case on one kit commit
        for k in range(1, runs + 1):
            if k > 1:
                wait_fixed_restore(profile, host, log)
            tr = run_once(case, profile, slot, host, new_run_id(host, slot, k), log=log)
            trs.append(tr)
            if tr["failure"]:
                break
    recorded = {
        "reference_version": trs[0].get("reference_version"), "vscode_version": trs[0].get("vscode_version"),
        "platform": trs[0].get("platform"), "host": host, "engine": trs[0].get("engine"), "profile": case["profile"],
        "date": datetime.date.today().isoformat(),
        "fixtures": dict(case.get("fixtures") or {}),
        "case_sha256": caselib.writer_digest(case),
        "mirror": next((f"{e['name']}@{e['sha256'][:12]}" for e in [fixture.mirror_for(trs[0].get("platform"))] if e), None),
        "runs": [{"run_id": t["run_id"], "transcript": t["_path"], "seconds": t["seconds"],
                  "provision_seconds": t["provision"].get("provision_seconds"),
                  "result": "failed" if t["failure"] else "ok"} for t in trs],
        "normalization": {"version": normalize.NORM_VERSION, "rules": [r["rule"] for r in trs[0]["normalization"]["rules"]]},
    }
    failed = next((t for t in trs if t["failure"]), None)
    if failed:
        fobs = normalize.normalize(failed["failure"].get("observation"), failed["placeholders"])
        blocks = {"status": "failed", "recorded": recorded,
                  "failure": {"run_id": failed["run_id"], "step": failed["failure"].get("step"),
                              "verb": failed["failure"].get("verb"), "error": failed["failure"]["error"],
                              "observation": fobs}}
        status = "failed"
    else:
        first = trs[0]["normalized"]
        diffs = {t["run_id"]: [d for oid in set(first) | set(t["normalized"])
                               for d in normalize.diff(first.get(oid), t["normalized"].get(oid), "/" + oid)]
                 for t in trs[1:]}
        if len(trs) < 2:
            blocks = {"status": "unconfirmed", "recorded": recorded, "observations": {trs[0]["run_id"]: first}}
            status = "unconfirmed"
        elif any(diffs.values()):
            blocks = {"status": "flaky", "flaky": True, "recorded": recorded,
                      "observations": {t["run_id"]: t["normalized"] for t in trs}}
            status = "flaky"
            for rid, d in diffs.items():
                log(f"  {case['id']}: run {rid} differs:\n    " + "\n    ".join(d[:20]))
        else:
            blocks = {"status": "recorded", "recorded": recorded, "expect": first}
            status = "recorded"
    caselib.write_recorder_blocks(path, blocks)
    log(f"{case['id']}: {status}")
    return status


def close_window(sess, want, timeout):
    """`window: {close: <title or #n>, timeout}` (athena's ruling; #n is the `index` that `lab windows` reports, counted
    from 0, so the first window is #0; F-2502-AC22): closes one window of the run's own slot through the
    editor core's Close Window command run in that window (an exact palette title: an extension's command shows its
    category), waits (bounded) until it is gone, and fails otherwise. The last non-auxiliary window is never closed (it
    would end the editor). Afterwards no window is selected; R-63's after-verb check runs on every lab call as before."""
    def windows(aux=False):
        return [w for w in sess.lab("windows", timeout=60).get("windows", []) if bool(w.get("auxiliary")) == aux]
    def matches(w):
        return (want.startswith("#") and f"#{w['index']}" == want) or (not want.startswith("#") and want in w["title"])
    before = windows()
    hit = [w for w in before if matches(w)]
    if not hit:   # F-6003 AC-5/6: an auxiliary window (Issue Reporter, Process Explorer)
        aux = [w for w in windows(aux=True) if matches(w)]
        if len(aux) == 1:
            return close_aux_window(sess, aux[0], timeout)
    if len(hit) != 1:
        return {"ok": False, "error": f"window: close needs exactly one window matching {want!r}, found {len(hit)}",
                "windows": before}
    if len(before) < 2:
        return {"ok": False, "error": "window: close refuses the last window (it would end the editor)", "windows": before}
    title = hit[0]["title"]
    # a window pinned by its id (window: {nth}) stays selected when another one closes
    keep = sess.window if str(sess.window or "").startswith("@") and sess.window != f"@{hit[0].get('opened')}" else None
    sess.window, sess.exact = f"#{hit[0]['index']}", True
    try:
        ran = sess.lab("cmd", "Close Window", timeout=60)
    finally:
        sess.window, sess.exact = keep, False
    err = f"{ran.get('error') or ''} {ran.get('errorDetail') or ''}"
    # Close Window ends the page it ran in, so `lab` can lose that page before it answers ("Target page, context or
    # browser has been closed"): the command ran, and the wait below decides (F-2502-AC22-1/-2).
    # Any other failure fails at once, not after the bound (triton on #205).
    page_gone = not ran.get("ok") and any(n in err for n in driver.NAVIGATION_ERRORS)
    if not ran.get("ok") and not page_gone:
        return {"ok": False, "error": f"Close Window did not run in {title!r}: {ran.get('error')}", "windows": before}
    titles = lambda ws: [w["title"] for w in ws]
    deadline, polls = time.time() + timeout, 0
    while True:
        polls += 1
        now = windows()
        # by count, not presence: another window may carry the same title (triton on #205: close '#1' of two 'same')
        gone = len(now) == len(before) - 1 and titles(now).count(title) == titles(before).count(title) - 1
        if gone or time.time() >= deadline:
            break
        time.sleep(1)
    res = {"ok": gone, "closed": title, "polls": polls, "windows": now, "command": {k: ran.get(k) for k in ("ok", "error")}}
    if page_gone:
        res["lostPage"] = True
    if not gone:
        res["error"] = f"window {title!r} still open after {timeout:g}s"
    return res


def close_aux_window(sess, hit, timeout):
    """window: {close} on an auxiliary window, when no editor window matches (F-6003 AC-5,
    AC-6): it has no Command Palette, so `lab close-aux` closes it as its own close button does, and the wait (bounded)
    is until no auxiliary window has its title any more than before less one. An editor window always wins the match."""
    title = hit["title"]
    def aux_titles():
        return [w["title"] for w in sess.lab("windows", timeout=60).get("windows", []) if w.get("auxiliary")]
    before = aux_titles()
    keep = sess.window if str(sess.window or "").startswith("@") else None   # an editor window's pin stays
    sess.window, sess.exact = f"#{hit['index']}", True
    try:
        ran = sess.lab("close-aux", timeout=60)
    finally:
        sess.window, sess.exact = keep, False
    err = f"{ran.get('error') or ''} {ran.get('errorDetail') or ''}"
    if not ran.get("ok") and not any(n in err for n in driver.NAVIGATION_ERRORS):
        return {"ok": False, "error": f"the auxiliary window {title!r} did not close: {ran.get('error')}"}
    deadline, polls = time.time() + timeout, 0
    while True:
        polls += 1
        now = aux_titles()
        gone = now.count(title) == before.count(title) - 1
        if gone or time.time() >= deadline:
            break
        time.sleep(1)
    res = {"ok": gone, "closed": title, "auxiliary": True, "polls": polls}
    if not gone:
        res["error"] = f"the auxiliary window {title!r} still open after {timeout:g}s"
    return res


def norm_version_refusal(case):
    """Why a case cannot be compared by this normalizer, or None (athena, 2026-10-12: the monorepo runner at v8 compared
    cases recorded under v9-v12 and failed them silently on rule differences that look like the product's). A case
    recorded under a NEWER normalization version than this code's is not-comparable: named, counted, never a pass or a
    fail. An equal or older version (or none, before versions were recorded) compares as before, except an expect that
    holds a placeholder a later version renamed (normalize.RENAMING_VERSIONS, athena on kit #236): not-comparable,
    "re-record"."""
    rec = case.get("recorded") or {}
    norm = rec.get("normalization") if isinstance(rec, dict) else None
    if norm is None:   # recorded before versions were: older than any renaming version
        return _renamed(case, 0)
    if not isinstance(norm, dict):   # themis on #193: a non-mapping raised a TypeError; named instead
        return f"recorded normalization {type(norm).__name__} is not a mapping: not comparable"
    if "version" not in norm:
        return _renamed(case, 0)
    v = norm["version"]
    if not isinstance(v, int) or isinstance(v, bool) or v < 1:   # athena on #193: a hand-edited "9" fails closed
        return f"recorded normalization version {v!r} is not a whole number: not comparable"
    if v > normalize.NORM_VERSION:
        return (f"recorded under normalization v{v}, newer than this runner's v{normalize.NORM_VERSION}: sync the runner "
                "before comparing")
    return _renamed(case, v)


def _renamed(case, v):
    """athena on kit #236: an expect holding a placeholder a later version renamed is not-comparable ("re-record")."""
    for at, why in normalize.renamed_tokens(case, v):
        return (f"recorded under normalization {f'v{v}' if v else 'without a version'}, before v{at} renamed "
                f"{normalize.RENAMING_VERSIONS[at]}: {why}; re-record")
    return None


def identity_keys_read(observations, keys):
    """The keys of `keys` that a `user_settings` observation of `observations` (by observe id) reads, sorted."""
    read = set()
    for obs in observations.values():
        seen = obs.get("user_settings") if isinstance(obs, dict) else None
        if isinstance(seen, dict):
            read |= set(keys) & (set(seen.get("values") or {}) | set(seen.get("absent") or []))
    return sorted(read)


def without_identity_keys(observations, keys):
    """`observations` (by observe id) with `keys` taken out of every `user_settings` observation, in its values and its
    absent list, so a run's identity settings never count as a difference; a copy, with the rest unchanged."""
    if not keys:
        return observations
    out = {}
    for oid, obs in observations.items():
        seen = obs.get("user_settings") if isinstance(obs, dict) else None
        if isinstance(seen, dict):
            kept = {k: v for k, v in seen.items() if k not in ("values", "absent")}
            if isinstance(seen.get("values"), dict):
                kept["values"] = {k: v for k, v in seen["values"].items() if k not in keys}
            absent = [k for k in seen.get("absent") or [] if k not in keys]
            if absent:
                kept["absent"] = absent
            obs = dict(obs, user_settings=kept)
        out[oid] = obs
    return out


def case_rules_refusal():
    """Why the package's case rules or link prompt stop a replay (caserules.py), or None."""
    try:
        caserules.check()
    except ValueError as e:
        return f"no comparison: case rules: {e}"[:600]
    return None


def replay_case(path, host, slot, result_path, log=print):
    """One run compared to the recorded expectation (suite.py)."""
    case = caselib.load_yaml(path)
    res = {"case": case.get("id"), "file": os.path.relpath(path, caselib.ROOT), "profile": case.get("profile"), "host": host}
    t0 = time.time()
    profile = None
    try:
        profile = caselib.load_profile(case["profile"])
    except ValueError as e:
        res.update(result="not-applicable", reason=str(e))
    topo_error = caselib.provisionable(profile, host) if profile else None
    plat = caselib.host_platform(host)
    res["platform"] = plat
    if profile and host not in (profile.get("hosts") or []):
        res.update(result="not-applicable", reason=f"profile not available on {host}")
    elif topo_error:
        res.update(result="not-applicable", reason=topo_error)
    elif profile and case.get("status") != "recorded" and not case.get("flaky"):
        res.update(result="not-applicable", reason=f"case not recorded (status {case.get('status')})")
    elif norm_version_refusal(case):
        res.update(result="not-comparable", reason=norm_version_refusal(case))
    elif profile and plat not in caselib.case_platforms(case):
        # a case counts only where it was recorded or confirmed: never silently on another platform
        res.update(result="not-applicable", reason=f"recorded for {', '.join(caselib.case_platforms(case)) or 'no platform'}, "
                                                   f"not {plat}")
    elif profile and case_rules_refusal():
        res.update(result="fail", reason=case_rules_refusal())
    elif profile and caserules.reference_only(caserules.load(), case):
        only = caserules.reference_only(caserules.load(), case)   # the reference's only: not run, never a pass
        res.update(result="not-applicable", reason="reference-only: " + only["why"],
                   case_rules=[caserules.applied_record(only)])
    elif profile:
        rules = caserules.load()
        tr = run_once(case, profile, slot, host, new_run_id(host, slot, "p"), log=log,
                      out_dir=f"{os.path.dirname(os.path.abspath(result_path))}/transcripts",
                      counterparts=plat != (case.get("recorded") or {}).get("platform"))
        res["transcript"] = tr["_path"]
        res["observation"] = tr["normalized"]
        # the identity's settings this run's slot got (remote#3767): recorded, and never compared
        added = sorted((tr.get("provision") or {}).get("identity_settings") or {})
        if added:
            res["identity_settings"] = tr["provision"]["identity_settings"]
            read = identity_keys_read(case.get("expect") or {}, added)
            if read:
                res["reads_identity_settings"] = read
        if (tr.get("provision") or {}).get("global_state"):   # the identity's global state the slot got (remote#3767)
            res["global_state"] = tr["provision"]["global_state"]
        if (tr.get("provision") or {}).get("window_size"):   # the size the slot's windows opened at (remote#4630)
            res["window_size"] = tr["provision"]["window_size"]
        if tr.get("link_prompts"):   # each link prompt the run answered (caserules.py's LINK_PROMPT)
            res["link_prompts"] = tr["link_prompts"]
        if tr.get("host_key_prompts"):   # each host-key answer the run gave (caserules.py's HOST_KEY_PROMPT)
            res["host_key_prompts"] = tr["host_key_prompts"]
        alternative = caserules.alternative(rules, case, tr["failure"], tr.get("placeholders"))
        if alternative:   # the package's accepted alternative at the failing step: a pass, its later steps not compared
            res.update(result="pass", alternative=alternative["verdict"], reason="alternative: " + alternative["verdict"],
                       case_rules=[caserules.applied_record(alternative)],
                       failed_step={k: tr["failure"].get(k) for k in ("step", "verb", "error")})
        elif tr["failure"]:
            res.update(result="fail", reason="step failed: " + str(tr["failure"].get("error"))[:300])
        else:
            # through the case's narrowing, when it has a sound one (narrowing.py); the expect itself is never changed
            expect, observed = without_identity_keys(case.get("expect") or {}, added), \
                without_identity_keys(tr["normalized"], added)
            observed, boxes = caserules.host_key_boxes(   # our host-key pick where the reference asked in its box
                caserules.host_key_prompt() if caserules.in_display_language(case) else None, expect, observed)
            if boxes:
                res["host_key_boxes"] = boxes
            observed, applied = caserules.equivalences(rules, case, expect, observed)   # the package's, before comparing
            if applied:
                res["case_rules"] = applied
            mism = narrowing.mismatches(dict(case, expect=expect), observed, caselib.writer_digest(case), normalize.diff)
            if case.get("flaky"):
                res.update(result="flaky", mismatches=mism)
            else:
                res.update(result="pass" if not mism else "fail", mismatches=mism)
    res["seconds"] = round(time.time() - t0, 1)
    os.makedirs(os.path.dirname(result_path), exist_ok=True)
    write_json(result_path, res)
    log(f"{res['case']}: {res['result']}" + (f" ({res.get('reason')})" if res.get("reason") else ""))
    return res["result"]


def confirm_case(path, runs, host, slot, log=print):
    """Confirm a recorded case on another platform: `runs` runs on `host`, each compared to the recorded expect. When all
    match, recorded.confirmed gets {platform, host, date, fixtures, runs, normalization} and the case counts for that
    platform too; otherwise nothing changes. The expect itself is never touched, and an architecture-sensitive case is
    never confirmed. Returns confirmed | mismatch | failed | not-applicable | not-comparable."""
    case = caselib.load_yaml(path)
    profile = caselib.load_profile(case["profile"])
    plat = caselib.host_platform(host)
    if case.get("status") != "recorded" or not case.get("expect"):
        log(f"{case['id']}: only a recorded case can be confirmed (status {case.get('status')})")
        return "not-applicable"
    if plat in caselib.case_platforms(case):
        log(f"{case['id']}: already valid for {plat}")
        return "confirmed"
    if host not in (profile.get("hosts") or []):
        log(f"{case['id']}: profile {case['profile']} is not available on {host}")
        return "not-applicable"
    why = caselib.provisionable(profile, host) or platform_refusal(case, profile, host, purpose="confirm")
    if why:
        log(f"{case['id']}: not confirmed on {host}: {why}")
        return "not-applicable"
    if schema.validate_case(path, case):
        log(f"{case['id']}: not confirmed: the case does not validate (re-record it first)")
        return "not-applicable"
    if norm_version_refusal(case):
        log(f"{case['id']}: not confirmed: {norm_version_refusal(case)}")
        return "not-comparable"
    trs, mism = [], []
    with case_runs():   # the pair of a confirm on one kit commit
        for k in range(1, runs + 1):
            tr = run_once(case, profile, slot, host, new_run_id(host, slot, f"c{k}"), log=log, counterparts=True)
            trs.append(tr)
            if tr["failure"]:
                log(f"{case['id']}: confirmation run {tr['run_id']} failed: {str(tr['failure'].get('error'))[:300]}")
                return "failed"
            d = narrowing.mismatches(case, tr["normalized"], caselib.writer_digest(case), normalize.diff)
            if d:
                mism.append((tr["run_id"], d))
    if mism:
        for rid, d in mism:
            log(f"  {case['id']}: run {rid} differs from the expect recorded on {case['recorded'].get('platform')}:\n    "
                + "\n    ".join(d[:20]))
        return "mismatch"
    rec = dict(case["recorded"])
    rec["confirmed"] = list(rec.get("confirmed") or []) + [{
        "platform": plat, "host": host, "date": datetime.date.today().isoformat(),
        "fixtures": trs[0]["provision"].get("fixtures"), "vscode_version": trs[0].get("vscode_version"),
        "engine": trs[0].get("engine"),
        "runs": [{"run_id": t["run_id"], "transcript": t["_path"], "seconds": t["seconds"], "result": "ok"} for t in trs],
        "normalization": {"version": normalize.NORM_VERSION}}]
    caselib.write_recorder_blocks(path, {"status": case["status"], "recorded": rec, "expect": case["expect"]})
    log(f"{case['id']}: confirmed for {plat} ({len(trs)} runs on {host})")
    return "confirmed"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cases", nargs="+")
    ap.add_argument("--runs", type=int, default=2)
    ap.add_argument("--host", default="local", choices=sorted(caselib.SLOTS))
    ap.add_argument("--slot", type=int)
    ap.add_argument("--replay", action="store_true")
    ap.add_argument("--result")
    a = ap.parse_args()
    allowed = caselib.allowed_slots(a.host)   # the slots this process may use on that host
    slot = a.slot or allowed[0]
    if slot not in allowed:
        sys.exit(f"record.py: slot {slot} is not a recording slot of this process on {a.host} ({allowed})")
    if a.runs < 2 and not a.replay:
        print("record.py: note: fewer than two runs never produce `expect` (a case needs two agreeing runs)")
    log = lambda m: print(redact_secrets(redact.redact_captured(str(m))), flush=True)  # noqa: E731  (R-34, #209: logs too)
    if a.replay:
        if len(a.cases) != 1 or not a.result:
            sys.exit("record.py --replay takes one case and --result <file>")
        sys.exit(0 if replay_case(os.path.abspath(a.cases[0]), a.host, slot, a.result, log) == "pass" else 1)
    results = [record_case(os.path.abspath(c), a.runs, a.host, slot, log) for c in a.cases]
    sys.exit(0 if all(r == "recorded" for r in results) else 1)


if __name__ == "__main__":
    main()
