"""Provision and tear down one recording run from versioned fixtures (testing-kit.md 2a), then remove all of it again.

Order (the profile is a graph; provisionable today: editor -docker-socket-> engine, and an editor alone):
  engine   fixture workspaces at their fixed paths -> private daemon on a COPY of the engine fixture's data root
           (labiso.docker_up with data_root) -> running/paused containers restored (fixture.restore_states);
           an editor-only profile has no daemon: the window gets a dead Docker socket instead
  HOME     fresh (<homes>/encode-s<slot>)
  folder   the case workspace <workspaces>/<case-id>, fresh: the case's workspace fixture (fixture.workspace_fixture,
           selected by fixture.workspace_paths), its fixture.files over it, its fixture.links
  editor   slot profile replaced by the editor fixture snapshot -> settings merged (remote.SSH.configFile removed
           unless the profile or case sets it) -> extensions installed BY ID (the extension under test) -> nothing
           started yet (user-data exists before the extensions folder, so lab-code never copies its own extension set
           over it)
  case     declarative fixture containers and volumes -> the profile's state scripts, in order -> the case's
           fixture.modes (last, so the window sees them)
  window   lab-code start -> ready wait
Teardown: window, daemon (with everything in it), case workspace and HOME (write permission restored first). Fixture workspaces stay (shared, read-only by
convention; record_batch never runs two cases of the same engine fixture with workspaces at once).
"""
import base64
import json
import re
import os
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time

import caselib
import clientlisteners
import clientports
import driver
import fixture
import gitfixture
import normalize

LABISO_DIR = os.path.dirname(os.path.abspath(__file__))   # dind.py, through its labiso.py shim
import labiso  # noqa: E402

CODE = fixture.CODE
GITCONFIG = labiso.GITCONFIG
SHIMS_DIR = os.environ.get("ENCODE_SHIMS_DIR", "")   # optional; bin/lab-code puts it first on the window's PATH
def sshtarget_program():
    """The per-run SSH target plugin, staged beside this module."""
    return [sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "sshtarget.py")]
def replay_companions_wanted(exts, environ=None):
    """remote-oss/remote#4364 (H2): whether a replay installs its companions (ENCODE_COMPANIONS) beside the build under
    test: when the profile names the extension under test and nothing else, and the replay gives companions. Whatever
    the profile's target: a per-run target's host is known only once the extensions are in (provision_ssh_target), and a
    profile with none is still an SSH window's editor ("Remote - SSH and its companions installed by id"). A profile
    naming no extension (`[none]`, a bare baseline) or other ones gets none of them."""
    env = os.environ if environ is None else environ
    return set(exts) == {"under-test"} and bool(env.get("ENCODE_COMPANIONS", "").split())


DAEMON_ARGS = ["--tls=false"]   # dockerd waits 15 s before serving an unauthenticated TCP socket unless told explicitly
VERIFIED = f"{fixture.FIXTURES}/.verified.json"   # (size, mtime) -> sha256 of tarballs already hashed on this host


def names_in(name, texts):
    """kit #475: whether a name appears in any of the texts as a whole name (not as part of a longer one)."""
    pat = re.compile(r"(?<![A-Za-z0-9_.-])" + re.escape(name) + r"(?![A-Za-z0-9_.-])")
    return any(pat.search(t or "") for t in texts)


class ProvisionError(RuntimeError):
    pass


# ${DEAD_DISPLAY} (F-1008 AC-12, a host DISPLAY naming no X server): one display number the
# lab reserves and never serves, the same in every run and on every machine, below the per-slot displays (:1000+slot).
# A run whose case or state scripts name it first checks that nothing serves it here (dead_display_refusal).
DEAD_DISPLAY = ":950"


def dead_display_refusal(display=DEAD_DISPLAY, unix_dir="/tmp/.X11-unix", proc_unix="/proc/net/unix", host="127.0.0.1"):
    """None when nothing serves `display` on this machine, else what does: its socket file, its abstract socket (an X
    server on Linux listens on @/tmp/.X11-unix/X<n> too), its lock file, or its TCP port (6000 + n)."""
    import socket
    n = int(display.lstrip(":"))
    if os.path.lexists(f"{unix_dir}/X{n}"):
        return f"{unix_dir}/X{n} exists"
    try:
        with open(proc_unix) as f:
            if any(line.split()[-1] == f"@/tmp/.X11-unix/X{n}" for line in f.read().splitlines()[1:] if line.split()):
                return f"an abstract socket @/tmp/.X11-unix/X{n} is listening"
    except OSError:
        pass
    if os.path.lexists(f"/tmp/.X{n}-lock"):
        return f"/tmp/.X{n}-lock exists"
    s = socket.socket()
    s.settimeout(1)
    try:
        s.connect((host, 6000 + n))
        return f"something listens on {host}:{6000 + n}"
    except OSError:
        return None
    finally:
        s.close()


def make_writable(path):
    """u+rwX over a folder tree on this machine, so a case's read-only files and folders (fixture.modes, a state
    script's) can be removed: chmod -R changes each folder before it descends and never follows a symbolic link."""
    if os.path.isdir(path) and not os.path.islink(path):
        subprocess.run(["chmod", "-R", "u+rwX", path], capture_output=True, timeout=300)


def remove_tree(path):
    make_writable(path)
    shutil.rmtree(path, ignore_errors=True)


def verified_sha256(path):
    st = os.stat(path)
    key = f"{path}|{st.st_size}|{st.st_mtime_ns}"
    try:
        cache = json.load(open(VERIFIED))
    except (OSError, ValueError):
        cache = {}
    if key not in cache:
        cache = {k: v for k, v in cache.items() if not k.startswith(path + "|")}
        cache[key] = fixture.sha256_file(path)
        tmp = f"{VERIFIED}.{os.getpid()}"
        json.dump(cache, open(tmp, "w"))
        os.replace(tmp, VERIFIED)
    return cache[key]


def counterpart(e, platform, cat):
    """The build of the same fixture definition (kind, name, version, definition_sha256) for another platform."""
    hits = [x for x in cat["fixtures"] if x["kind"] == e["kind"] and x["name"] == e["name"] and x["version"] == e["version"]
            and x.get("definition_sha256") == e.get("definition_sha256") and fixture.serves(x, platform)]
    return hits[0] if len(hits) == 1 else None


def case_fixtures(case, profile, platform=None, counterparts=False):
    """{env id: catalogue entry} for the fixtures the case names; raises ProvisionError on any mismatch (also when an
    engine fixture is another platform's build than `platform`, the recording host's). counterparts: use the same
    definition's build for `platform` instead (a replay or confirmation of a case on a platform it was not recorded on;
    a recording never does this: a case is pinned for the platform it is recorded on)."""
    out, cat = {}, fixture.load_catalog()
    for env in profile.get("environments") or []:
        if not env.get("fixture"):
            continue
        name, sha12 = fixture.parse_ref((case.get("fixtures") or {}).get(env["id"]))
        if name != env["fixture"]:
            raise ProvisionError(f"the case must name fixtures.{env['id']}: {env['fixture']}@<sha12> (fixture.py pin)")
        e = fixture.resolve_pin(env["kind"], name, sha12, cat)
        if not e:
            raise ProvisionError(f"fixture {env['kind']}/{name}@{sha12} is not in the catalogue")
        if platform and not fixture.serves(e, platform) and counterparts:
            e = counterpart(e, platform, cat) or e
        if platform and not fixture.serves(e, platform):
            raise ProvisionError(f"fixtures.{env['id']}: {name}@{sha12} is the {fixture.entry_platform(e)} build; this host "
                                 f"records {platform}: pin the case for it (fixture.py pin --platform {platform})")
        out[env["id"]] = e
    return out


# the placeholders only a per-case SSH target defines (provision_ssh_target, step 8)
# the run's WSL distributions (provision_wsl): a case file naming one is written once they exist (F-6201: a
# .code-workspace whose folder is vscode-remote://wsl+${WSL_DISTRO}${WSL_FOLDER})
WSL_PH = re.compile(r"\$\{(?:WSL_DISTRO(?:_\d+)?|WSL_USER|WSL_FOLDER)\}")
TARGET_PH = re.compile(r"\$\{(?:SSH_HOST|SSH_HOST_UPPER|SSH_TARGET_ADDR|SSH_JUMP_ADDR|SSH_JUMP_PORT)\}")   # JUMP: F-2310


TARGET_ENV_RE = re.compile(r"\bENC_SSH_(?:HOST|TARGET_ADDR)\b"
                           r"|\$\{(?:SSH_HOST|SSH_HOST_UPPER|SSH_TARGET_ADDR|SSH_JUMP_ADDR|SSH_JUMP_PORT)\}")


def target_substituted(body, ph):
    """A late state script's text with ${SSH_HOST} and ${SSH_TARGET_ADDR} replaced by the run's values (themis on #188:
    the placeholder moved the script late but stayed literal). The values are an ssh alias and an IPv4 address, which
    need no quoting in either quote style; anything else is refused rather than written into a shell script."""
    def value(m):
        v = str(ph.get(m.group(0)[2:-1]) or "")
        if not re.fullmatch(r"[\w.-]+", v):
            raise ProvisionError(f"state script: {m.group(0)} has no plain value in this run ({v!r})")
        return v
    return TARGET_PH.sub(value, body)


SECRET_NAMES = ("SSH_PASSWORD", "SSH_PASSPHRASE", "SSH_OTP", "SSH_PASSWORD_NEW", "SSH_JUMP_PASSWORD", "SSH_JUMP_OTP") \
    + tuple(f"SSH_ANSWER_{n}" for n in range(1, 17))   # SSH_JUMP_*: a jumppw / jumpotp bastion's (2026-12-03, F-2310)
OTP = object()   # marks ${SSH_OTP}: its value is computed when the type step runs


def otp_now(run_id, target, clock=time.time, sleep=time.sleep, code_of=None, jump=False):
    """The target's current one-time code, with at least 5 s left in its 30 s window (athena on #209): closer to the
    edge, wait for the next window (at most 30 s) and give that one's code. jump: its jumpotp bastion's code."""
    left = 30 - clock() % 30
    if left < 5:
        sleep(left + 0.1)
    if code_of is None:
        verb = ["jump", run_id, target, "otp"] if jump else ["otp", run_id, target]
        code_of = lambda: subprocess.run([*sshtarget_program(), *verb], capture_output=True,
                                         text=True, timeout=30).stdout.strip()
    code = code_of()
    if not re.fullmatch(r"\d{6}", code or ""):
        raise ProvisionError("sshtarget otp gave no 6-digit code")
    return code


def uses_fingerprints(case):
    """Whether a case needs its target's fingerprints bound: it names ${SSH_TARGET_FINGERPRINT[_NEW]} or rekeys (cut and
    heal keep the keys)."""
    text = json.dumps(case)
    return "${SSH_TARGET_FINGERPRINT" in text or any(isinstance(s, dict) and s.get("target") == "rekey"
                                                       for s in case.get("steps") or [])


def names_target(body):
    """Whether a state script uses the SSH target: ENC_SSH_HOST or ENC_SSH_TARGET_ADDR, or a placeholder for them."""
    return bool(TARGET_ENV_RE.search(body))


def split_target_scripts(scripts, per_case_target):
    """([(name, body)] run at step 6, [(name, body)] run after the per-case target exists), in profile order each."""
    late = [x for x in scripts if per_case_target and names_target(x[1])]
    return [x for x in scripts if x not in late], late


def split_target_settings(settings, per_case_target):
    """(written at step 4, written after the per-case target exists): a top-level setting that names the target in its
    key or anywhere in its value goes second, whole; without a per-case target everything goes first."""
    late = {k: v for k, v in settings.items() if per_case_target and TARGET_PH.search(json.dumps({k: v}))}
    return {k: v for k, v in settings.items() if k not in late}, late

def reimplementation_settings():
    """identity.yaml's reimplementation.settings (remote#3767): user settings the build under test needs on this editor,
    such as where its server downloads from. Only a replaying runner's slots get them; a slot of the kit gets none."""
    settings = (fixture.normalize.identity_config().get("reimplementation") or {}).get("settings") or {}
    if not isinstance(settings, dict) or not all(isinstance(key, str) and key for key in settings):
        raise ProvisionError("identity.yaml: reimplementation.settings is not a mapping of setting keys to values")
    return dict(settings)


GLOBAL_STATE_FIELDS = {"entries", "dialog"}


def global_state_of(reimplementation, environ):
    """identity.yaml's reimplementation.global_state (remote#3767), the name of the environment variable whose file holds
    {entries, dialog}: entries the build under test needs in its own global state before the editor starts, and a text
    of the dialog it shows when they did not take. Returns None when the identity names none, else {extension, entries,
    dialog}. A file the identity names that is missing or malformed is a ProvisionError, never a default."""
    name = reimplementation.get("global_state")
    if name is None:
        return None
    if not isinstance(name, str) or not name:
        raise ProvisionError("identity.yaml: reimplementation.global_state is not the name of an environment variable")
    extension = reimplementation.get("extension_id")
    if not isinstance(extension, str) or not extension:
        raise ProvisionError("identity.yaml: reimplementation.global_state needs reimplementation.extension_id")
    path = environ.get(name)
    if not path:
        raise ProvisionError(f"identity.yaml: reimplementation.global_state: {name} names no file")
    try:
        with open(path, encoding="utf-8") as f:
            seed = json.load(f)
    except (OSError, ValueError) as e:
        raise ProvisionError(f"{name}: {e}")
    entries = seed.get("entries") if isinstance(seed, dict) else None
    if not (isinstance(seed, dict) and set(seed) == GLOBAL_STATE_FIELDS and isinstance(entries, dict) and entries
            and all(isinstance(key, str) and key for key in entries) and isinstance(seed["dialog"], str) and seed["dialog"]):
        raise ProvisionError(f"{name}: {path} is not {{entries: a mapping of state keys to values, dialog: a text}}")
    return {"extension": extension, "entries": entries, "dialog": seed["dialog"]}


def reimplementation_global_state():
    """The global state a replaying runner's slots get (global_state_of); a slot of the kit gets none."""
    return global_state_of(fixture.normalize.identity_config().get("reimplementation") or {}, os.environ)


WINDOW_NORMAL_MODE = 1   # the editor's stored window mode for a window that is neither maximized nor full screen


def window_size_of(value):
    """ENCODE_WINDOW_SIZE (remote#4630): <width>x<height> in pixels as (width, height), None when it is unset. Anything
    else is a ProvisionError, never a default."""
    if not value:
        return None
    match = re.fullmatch(r"([1-9][0-9]{2,4})x([1-9][0-9]{2,4})", value)
    if not match:
        raise ProvisionError(f"ENCODE_WINDOW_SIZE={value} is not <width>x<height> in pixels")
    return int(match.group(1)), int(match.group(2))


def with_window_size(stored, width, height):
    """The editor's stored state (globalStorage/storage.json) with every window its windowsState names at width x height,
    in the normal mode at the display's top left corner, and a last active window of that size when it names none. The
    editor opens its first window at the last active window's size, a window of a folder it names at that window's own
    ([oss] src/vs/platform/windows/electron-main/windowsStateHandler.ts, 1.139.1); its own default would be 1200x800 for a
    window with no folder. Every other key stays."""
    size = {"mode": WINDOW_NORMAL_MODE, "x": 0, "y": 0, "width": width, "height": height}
    windows = dict(stored.get("windowsState") or {})
    last = windows.get("lastActiveWindow") or {}
    windows["lastActiveWindow"] = {**last, "uiState": {**(last.get("uiState") or {}), **size}}
    windows["openedWindows"] = [{**opened, "uiState": {**(opened.get("uiState") or {}), **size}}
                                for opened in windows.get("openedWindows") or []]
    return {**stored, "windowsState": windows}


LAB_DEBUGGING_PORT = 9222   # lab-code starts each slot's editor with --remote-debugging-port=9222+slot


def host_extra_extensions(ids, base):
    """The case's extensions a window host's slot (Windows or macOS) installs beyond the room's base (`base`: id@version, lowercase):
    pinned ids not in it and .vsix fixtures, in the case's order. An id without a version, or a pinned one whose id the
    base has at another version, is refused: a window never gets a version the case did not pin."""
    base_ids = {b.split("@")[0] for b in base}
    extra = []
    for i in ids:
        if "/" in i:
            if not i.endswith(".vsix"):
                raise ProvisionError(f"a window host installs a .vsix fixture or an id@version, not {i!r}")
            if not os.path.isfile(i):   # 2026-12-04: a room without the lab's package read as a bad form
                raise ProvisionError(f"the room has no {os.path.basename(i)} ({i}): put the package there "
                                     f"(the lab's own packages: {', '.join(fixture.LAB_PACKAGES)})")
            extra.append(i)
        elif "@" not in i:
            raise ProvisionError(f"on a window host an extension needs a pinned version: {i!r}")
        elif i.lower() in base:
            continue
        elif i.lower().split("@")[0] in base_ids:
            raise ProvisionError(f"{i} is in the room's base on the window's host at another version")
        else:
            extra.append(i)
    return extra


class Run:
    def __init__(self, case, profile, slot, host, run_id, log=print, counterparts=False):
        self.case, self.profile, self.slot, self.host, self.run_id = case, profile, int(slot), host, run_id
        self.counterparts = counterparts   # replay/confirm on another platform: the same fixture definitions' builds for it
        self.log = log
        self.fid = f"encode-s{self.slot}"
        self.ws = caselib.workspace_of(case["id"])
        self.home = f"{caselib.HOMES}/{self.fid}"
        self.slot_dir = f"{caselib.SLOTS_DIR}/{self.slot}"
        self.state_dir = f"{caselib.ISO}/{self.fid}/state"
        self.env = {}          # LAB_DOCKER_SOCK, DOCKER_HOST (of the private daemon), LAB_HOME
        self.docker = None
        self.t0 = time.time()
        self.info = {"fid": self.fid, "steps": []}
        self.editor_env, self.engine_env = caselib.topology(profile)   # NotProvisionable -> not-applicable
        if any(isinstance(st, dict) and isinstance(st.get("gallery"), dict) for st in case.get("steps") or []):
            raise caselib.NotProvisionable("gallery: {fail: <extension>} (a filtered gallery) is not provisionable by this runner")
        if (case.get("fixture") or {}).get("oci_registry") is not None:
            raise caselib.NotProvisionable("fixture.oci_registry (the kit's lab registry) is not provisionable by this runner")
        if (case.get("fixture") or {}).get("http_stub") is not None:
            raise caselib.NotProvisionable("fixture.http_stub (the kit's download-failure stub) is not provisionable by this runner")
        if (case.get("fixture") or {}).get("wayland") is not None:
            raise caselib.NotProvisionable("fixture.wayland (the kit's Wayland socket stub) is not provisionable by this runner")
        # an SSH window: on the recording host's own SSH host (the case folder has the same path there), or on a target
        # made for this run (an sshtarget `variant`, kit #170: set by provision_ssh_target once the HOME exists)
        self.ssh_variant = caselib.ssh_variant(profile)
        self.late_settings = {}   # settings naming the per-case target, written once it exists (step 8)
        self.late_scripts = []    # state scripts naming it, run once it exists (step 8)
        # the per-case target's secrets (athena on #209): never in run.ph (which the transcript stores), an environment, a
        # child process or a log; typed only by a `type` step, and redacted at the one place the run writes text
        self.secrets = {}
        self.late_files = {}      # fixture.files whose content names it, written once it exists (step 8)
        self.wsl_files = {}       # fixture.files naming the run's WSL distributions, written once they exist
        self.case_modes = {}      # fixture.modes, applied again after files written late
        # fixture.window_start (athena on F-2409): local = the window starts on the case folder here, and the case's steps
        # open the SSH window; the run's R-63 rule is then its own target on its case folder only (LAB_RUN_TARGET)
        self.local_start = (case.get("fixture") or {}).get("window_start", "remote") == "local"
        # fixture.window_start: {host: ...} (F-2503): the window starts on an SSH host the case
        # names from its own target (an alias of the case's own SSH config, the address, user@address), not the run's alias;
        # R-63 judges it like any other authority (lab-code refuses one outside the room's remote workspaces)
        ws_start = (case.get("fixture") or {}).get("window_start")
        self.window_host_spec = ws_start.get("host") if isinstance(ws_start, dict) else None
        self.window_host = None   # its value, once the run's target exists (window_host_value)
        self.window_env = None    # the local window's start environment (start_window), for `cli` and `uri` steps
        self.ssh_run = f"{self.fid}-{case['id']}".lower() if self.ssh_variant else None
        self.ssh_agent = None
        self.ssh_host = (caselib.ssh_host(host) if caselib.ssh_target(profile) is not None and not self.ssh_variant
                         else None)
        if caselib.ssh_target(profile) is not None and not self.ssh_variant and not self.ssh_host:
            raise caselib.NotProvisionable(caselib.provisionable(profile, host))
        # a window on a room-local Windows host (hosts.yaml `lab_host`): prepared here
        # as on this machine, then handed to lab-host (push-profile); a WSL profile's distros are made per run there
        self.lab_host = None
        # kit #499, WSL over SSH: the distros are made for the SSH target's Windows account (the lane's wsl_host); the
        # window is this machine's SSH window, never one on the Windows host
        self.wsl_over_ssh = bool(caselib.wsl_ssh_envs(profile))
        self.wsl_envs = caselib.wsl_envs(profile) or caselib.wsl_ssh_envs(profile)
        self.wsl_host = caselib.host_wsl_host(host) if self.wsl_over_ssh else self.lab_host
        self.wsl_run = f"{self.fid}-{case['id']}".lower() if self.wsl_envs else None
        self.wsl_locked = False   # the WSL host lock, held for a case with a `wsl: {default}` or `{online}` step
        # the run id the lock is taken under: the distros' run, or (a profile without distros, `wsl: {online}`) the same
        # name the run's distros would have had
        self.wsl_lock_run = self.wsl_run or f"{self.fid}-{case['id']}".lower()
        self.wsl_distros, self.wsl_folder, self.host_ws = {}, None, None
        if self.wsl_envs and not self.wsl_host:
            raise caselib.NotProvisionable(f"a WSL-over-SSH profile needs the lane's wsl_host; {host} names none"
                                           if self.wsl_over_ssh else
                                           f"a WSL profile opens its window on a Windows host; {host} is not one")
        self.fixtures = {}
        self.known_names = list((self.engine_env or {}).get("known_names") or [])
        self.ph = {
            "WORKSPACE": self.ws, "WORKSPACE_NAME": os.path.basename(self.ws), "CASE": case["id"],
            "HOME": self.home, "SLOT_DIR": self.slot_dir, "STATE_DIR": self.state_dir,
            "ISO": f"{caselib.ISO}/{self.fid}", "FIXTURES_WS": fixture.FX_WS, "ROOT": caselib.ROOT,
            "WORKSPACES": caselib.WS_BASE,   # v19: the case workspaces' folder, and the recording account's real home
        }
        home = normalize.account_home()
        if home:
            self.ph["USER_HOME"] = home
        if (case.get("fixture") or {}).get("oci_registry") is not None:   # the run's own registry: localhost:${PORT_REGISTRY}
            self.ph["PORT_REGISTRY"] = str(self.oci_registry_port())
        if (case.get("fixture") or {}).get("http_stub") is not None:   # the run's download-failure stub (F-0503)
            self.ph["PORT_HTTP_STUB"] = str(self.http_stub_port())
            self.ph["HTTP_STUB_URL"] = f"http://{self.http_stub_address()}:{self.http_stub_port()}"
        self.ph["DEAD_DISPLAY"] = DEAD_DISPLAY   # an X display nothing serves (F-1008 AC-12), checked before it is used
        if self.ssh_host:
            self.set_ssh_host(self.ssh_host)   # normalized to ${SSH_HOST}; cases may name it so in waits and settings
        # ${EXT_ID}: the id of the extension under test, for settings keyed by it (remote.extensionKind ...); a case never
        # names an identity itself, and observations already show it as ${EXT_ID} (normalize)
        self.ph["EXT_ID"] = (fixture.normalize.identity_config().get("reimplementation") or {}).get("extension_id") or ""
        # ${COMPANION_<n>_ID} (F-2007): the n-th companion's id, for the extension steps; the version an `extension:
        # {install: ...}` step installs where one is pinned (ext_pins, never in run.ph: no case names a version)
        companions = [c.partition("@")[0] for c in os.environ.get("ENCODE_COMPANION_IDS", "").split()]
        self.ext_pins = {}   # the editor's gallery serves what it has: an install takes its current release
        for n, cid in enumerate(companions, 1):
            self.ph[f"COMPANION_{n}_ID"] = cid

    # ---- host plumbing
    @property
    def remote(self):
        return None   # every run is on this machine

    @property
    def synced(self):
        """The host keeps its own copy of the workspaces (no shared folder): folders are copied there for each run."""
        return False

    def sh(self, cmd, env=None, input=None, timeout=600, check=False):
        """Run a command list on the run's host (env: extra variables)."""
        env = env or {}
        p = subprocess.run([str(c) for c in cmd], capture_output=True, text=True, input=input, timeout=timeout,
                           env=dict(driver.BASE_ENV, **{k: str(v) for k, v in env.items()}))
        if check and p.returncode != 0:
            raise ProvisionError(f"{' '.join(map(str, cmd[:3]))}: exit {p.returncode}: {(p.stderr or p.stdout).strip()[:400]}")
        return p

    def step(self, name, **kw):
        self.info["steps"].append(dict(name=name, t=round(time.time(), 1), since_start=round(time.time() - self.t0, 1), **kw))
        self.log(f"  [{self.run_id}] {name}")


    # ---- provisioning
    def provision(self):
        self.fixtures = case_fixtures(self.case, self.profile, caselib.host_platform(self.host), self.counterparts)
        eng = self.fixtures[self.engine_env["id"]] if self.engine_env else None   # None: an editor-only profile
        edi = self.fixtures[self.editor_env["id"]]
        for e in (x for x in (eng, edi) if x):
            if verified_sha256(fixture.fixture_file(e)) != e["sha256"]:
                raise ProvisionError(f"{e['file']}: hash differs from the catalogue (fixture.py verify)")
        self.info["fixtures"] = {k: f"{e['name']}@{e['sha256'][:12]}" for k, e in self.fixtures.items()}
        if eng:
            self.provision_engine(eng)
            if self.ssh_variant:   # kit #447: the engine is the SSH target's Docker; the local window gets none
                self.target_docker_sock = self.env["LAB_DOCKER_SOCK"]
                self.no_engine(keep_engine=True)
        else:
            self.no_engine()
        self.provision_rest(eng)

    def no_engine(self, keep_engine=False):
        """An editor-only profile: no daemon. The window gets a dead Docker socket (as an editor fixture build does),
        so nothing about any engine, the machine's shared one included, is reachable from it. keep_engine (kit #447): the
        run's engine stays up for the SSH target, which mounts its socket; only the local window gets the dead one."""
        # keep_engine: the engine's relay already serves {ISO}/docker.sock (labiso), so the window's dead one is apart
        dead = f"{self.ph['ISO']}/{'window-' if keep_engine else ''}docker.sock"
        code = ("import os,socket,sys; d=sys.argv[1]; os.makedirs(os.path.dirname(d), exist_ok=True)\n"
                "if os.path.lexists(d): os.remove(d)\n"
                "s=socket.socket(socket.AF_UNIX); s.bind(d); s.close()")
        self.sh(["python3", "-c", code, dead], check=True)   # on the run's host, where the window starts
        self.env["LAB_DOCKER_SOCK"] = dead
        if keep_engine:
            self.step("window-docker", note="the engine is the SSH target's (kit #447); the local window gets a dead socket")
            return
        self.info["engine"] = None
        self.step("engine", fixture=None, note="editor-only profile: no Docker engine, a dead socket for the window")

    def provision_engine(self, eng):
        self.known_names += [c["name"] for c in eng["contents"]["containers"]]
        # 1. engine: fixture workspaces at their fixed paths, then a private daemon on a copy of the data root
        fixture.materialize_workspaces(eng)
        tar = fixture.fixture_file(eng)
        code = ("import json,sys; sys.path.insert(0, %r); import labiso; labiso.LABEL = labiso.LABEL or %r; "
                "print(json.dumps(labiso.docker_up(%r, %r, data_root=%r, daemon_args=%r)))") % (
            LABISO_DIR, labiso.LABEL, self.fid, str(self.slot), tar, DAEMON_ARGS)
        p = self.sh(["python3", "-c", code], timeout=900)
        if p.returncode != 0:
            raise ProvisionError("private daemon: " + p.stderr.strip()[-600:])
        self.env.update(json.loads(p.stdout.strip().splitlines()[-1]))
        self.docker = driver.Docker(self.env["DOCKER_HOST"], self.remote)
        restored = fixture.restore_states(eng, self.docker)
        ver = self.docker.run(["version", "--format", "{{.Server.Version}}"]).stdout.strip()
        self.info["engine"] = f"docker-ce {ver} (private dind on {eng['name']}@{eng['sha256'][:12]})"
        self.step("engine", fixture=self.info["fixtures"][self.engine_env["id"]], restored=restored)

    def provision_rest(self, eng):
        fx = self.case.get("fixture") or {}
        edi = self.fixtures[self.editor_env["id"]]
        # 1b. Git fixtures: the repositories the case clones (git://<address>/<repo>), served at that address
        gits, missing = gitfixture.for_case(self.case, self.profile)
        runner = None
        if missing:
            raise ProvisionError("no Git fixture provides " + ", ".join(f"git://{a}/{r}" for a, r in missing))
        if gits:
            try:
                self.info["git"] = gitfixture.ensure_served(gits, runner)
            except (RuntimeError, subprocess.SubprocessError) as e:
                raise ProvisionError(f"Git fixture: {e}")
            self.step("git", fixtures=self.info["git"])
        # 2. fresh HOME
        if self.editor_env.get("home", "private") == "private":
            self.sh(["sh", "-c", 'test -d "$1" && chmod -R u+rwX "$1"; rm -rf "$1"', "sh", self.home])
            self.sh(["mkdir", "-p", f"{self.home}/.ssh"], check=True)
            self.sh(["chmod", "700", f"{self.home}/.ssh"])
            self.sh(["sh", "-c", f"cat > {shlex.quote(self.home)}/.gitconfig"], input=GITCONFIG, check=True)
            self.env["LAB_HOME"] = self.home
            self.step("home", path=self.home)
        # 3. case workspace (always written on this machine; another host shares the folder): the workspace fixture's
        # files, then the case's own files over them, then its symbolic links (its modes come last, see 7)
        remove_tree(self.ws)
        os.makedirs(self.ws)
        wsfx = self.workspace_fixture(fx)
        # a file whose content names the per-case target waits for it, step 8 (F-2502: an alias written into
        # an ssh configuration file; the same rule as the settings and state scripts). The target mounts the folder live.
        texts = {rel: c if isinstance(c, str) else json.dumps(c, indent=2) for rel, c in (fx.get("files") or {}).items()}
        self.late_files = {rel: t for rel, t in texts.items() if self.ssh_variant and TARGET_PH.search(t)}
        self.wsl_files = {rel: t for rel, t in texts.items() if self.wsl_envs and rel not in self.late_files and WSL_PH.search(t)}
        self.case_modes = fx.get("modes") or {}
        for rel, text in texts.items():
            if rel not in self.late_files and rel not in self.wsl_files:
                self.write_case_file(rel, text)
        for rel, target in (fx.get("links") or {}).items():
            path = os.path.join(self.ws, rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            if os.path.lexists(path) and not os.path.isdir(path):
                os.remove(path)
            os.symlink(target, path)
        self.step("workspace", files=sorted((fx.get("files") or {}).keys()), links=sorted((fx.get("links") or {}).keys()),
                  **({"workspace_fixture": wsfx} if wsfx else {}))
        # 4. editor: the profile snapshot, then the extensions BY ID; VS Code is not started yet
        self.sh([caselib.LAB_CODE, "stop"], env={"LAB_SLOT": self.slot})
        etar = fixture.fixture_file(edi)
        self.sh(["rm", "-rf", self.slot_dir], check=True)
        os.makedirs(self.slot_dir)
        with tarfile.open(etar) as tf:
            tf.extractall(self.slot_dir, filter="data")
        # state.vscdb.backup is the editor's copy of a state database, written when the database closes; a snapshot
        # may carry one, and folder pickers over the profile then list it (remote-oss/remote#72 triage). Never provision it.
        self.sh(["find", f"{self.slot_dir}/user-data", "-name", "state.vscdb.backup", "-delete"], check=True)
        settings_path = f"{self.slot_dir}/user-data/User/settings.json"
        # the case's client ports (kit #289, K1), before the settings, files and state scripts that name ${PORT_<NAME>}
        if fx.get("client_ports"):
            self.provision_client_ports(fx["client_ports"])
        if fx.get("oci_registry") is not None:   # the run's own OCI registry (F-0805, F-0810 AC-38)
            self.provision_oci_registry(fx["oci_registry"])
        if fx.get("http_stub") is not None:   # the run's own download-failure stub (F-0503)
            self.provision_http_stub()
        if fx.get("wayland") is not None:   # the run's own Wayland socket (F-1008)
            self.provision_wayland()
        extra = self.provision_settings(settings_path, fx)
        self.provision_global_state()
        self.provision_window_size()
        ids = []
        # An SSH window needs the Remote - SSH extensions: a profile that names nothing besides the extension under test
        # gets the companions too
        exts = caselib.profile_extensions(self.editor_env, "under-test")   # [] or [none]: nothing
        # under-test-alone: your build by itself; whatever its install brings along (a pack's members) is uninstalled
        alone = fixture.under_test_ids() if exts == ["under-test-alone"] else []
        if not alone and replay_companions_wanted(exts):
            exts.append("companions")
        for x in ([] if alone else exts):
            # "companions": the extensions an SSH window needs besides the one under test (ENCODE_COMPANIONS, ids or packages)
            ids += (fixture.under_test_ids() if x == "under-test" else os.environ.get("ENCODE_COMPANIONS", "").split()
                    if x == "companions" else [x])
        ids = alone + ids
        for ext in fx.get("extensions") or []:
            how, _ = caselib.FIXTURE_EXTENSIONS[ext]
            ids.append(os.path.join(os.environ.get("ENCODE_VSIX_DIR", f"{caselib.ROOT}/vsix"), ext) if how == "vsix" else ext)
        if self.lab_host:   # the host slot gets the room's base extensions (lab-host setup), never a Linux install
            self.info["extensions"] = self.lab_host_extensions(ids, alone)
        else:
            try:
                self.info["extensions"] = fixture.install_extensions(self.slot_dir, ids, self.remote, alone=alone,
                                                                     keep=[self.ph["EXT_ID"]] if alone else [])
            except RuntimeError as e:
                raise ProvisionError(f"extension install: {e}")
        self.step("editor", fixture=self.info["fixtures"][self.editor_env["id"]], settings=extra, extensions=self.info["extensions"])
        # 5. the case's own containers and volumes, labelled with the case id
        if (fx.get("volumes") or fx.get("containers")) and not self.docker:
            raise ProvisionError("the case declares containers or volumes, but its profile has no engine")
        for v in fx.get("volumes") or []:
            if v.get("state", "present") == "absent":
                self.docker.run(["volume", "rm", "-f", v["name"]])
                continue
            args = ["volume", "create", "--label", f"encode.case={self.case['id']}"]
            for k, val in caselib.subst(v.get("labels") or {}, self.ph).items():
                args += ["--label", f"{k}={val}"]
            self.docker.run(args + [v["name"]], check=True)
        for c in fx.get("containers") or []:
            self.make_container(c)
        if fx.get("volumes") or fx.get("containers"):
            self.step("case-docker", containers=[c["name"] for c in fx.get("containers") or []],
                      volumes=[v["name"] for v in fx.get("volumes") or []])
        # 6. the profile's state scripts, on top of the golden fixtures
        senv = {"ENC_CASE": self.case["id"], "ENC_SLOT": self.slot, "ENC_WORKSPACE": self.ws,
                "ENC_STATE_DIR": self.state_dir, "ENC_SETTINGS": settings_path,
                "ENC_HOME": self.env.get("LAB_HOME", ""), "ENC_DOCKER_SOCK": self.env.get("LAB_DOCKER_SOCK", ""),
                "ENC_RELAY_UNIT": f"labdind-relay-{self.fid}", "ENC_LABEL": f"encode.case={self.case['id']}",
                "ENC_FIXTURES_WS": fixture.FX_WS, "ENC_ISO_ROOT": caselib.ISO, "ENC_WS_ROOT": caselib.WS_BASE,
                "ENC_HOMES_ROOT": caselib.HOMES, "ENC_SLOTS_ROOT": caselib.SLOTS_DIR, "ENC_SHIMS_DIR": SHIMS_DIR,
                "ENC_FIXTURE_NAMES": " ".join([c["name"] for c in eng["contents"]["containers"]]
                                              + [v["name"] for v in eng["contents"]["volumes"]]) if eng else "",
                "DOCKER_HOST": self.env.get("DOCKER_HOST", "")}
        if self.ssh_host:   # an SSH window: the host it reaches and the folder it opens there
            senv.update(ENC_SSH_HOST=self.ssh_host, ENC_REMOTE_FOLDER=self.ws)
        senv["ENC_DEAD_DISPLAY"] = DEAD_DISPLAY   # F-1008 AC-12: a display nothing serves (checked below when named)
        if getattr(self, "wayland_proc", None):   # fixture.wayland: the window's Wayland socket, for the scripts to check
            senv.update(ENC_XDG_RUNTIME_DIR=self.wayland_dir(), ENC_WAYLAND_DISPLAY="wayland-0")
        # the shared guards (state/lib/guard.sh) go ahead of every script: the scripts check paths only against the roots
        # above, through them, wherever the script runs (another host has no copy of the lib folder)
        lib = f"{caselib.PROFILES}/state/lib"
        guard = open(f"{lib}/guard.sh", encoding="utf-8").read() if os.path.exists(f"{lib}/guard.sh") else ""
        senv["ENC_STATE_LIB"] = lib
        # a script that names the per-case target runs after it exists, step 8 (athena on F-2409: the same rule as the
        # case's settings); one that names a target this run has none of is refused, never run with an empty value
        scripts = [(s, open(f"{caselib.PROFILES}/{s}", encoding="utf-8").read()) for s in self.profile.get("state_scripts") or []]
        if "DEAD_DISPLAY" in json.dumps(self.case) or any("DEAD_DISPLAY" in body for _, body in scripts):
            why = dead_display_refusal()
            if why:
                raise ProvisionError(f"${{DEAD_DISPLAY}} ({DEAD_DISPLAY}) must name a display nothing serves, but {why}")
            self.step("dead-display", display=DEAD_DISPLAY)
        now, self.late_scripts = split_target_scripts(scripts, bool(self.ssh_variant))
        for script, body in now:
            if names_target(body) and not self.ssh_host:
                raise ProvisionError(f"state script {script} names the SSH target, and this run has none")
        self.state_env, self.state_guard = senv, guard
        for script, body in now:
            self.run_state_script(script, body)
        # 7. the case's file modes, last, so the window sees them whatever a state script did (the teardown gives the
        # owner write permission back before it removes the folder). With a file written after the target they wait for
        # it (triton on #197: a mode for a file not yet written was refused, and a folder's mode could block writing it)
        if not self.late_files and not self.wsl_files:
            self.apply_modes(fx.get("modes") or {})
        # 8. a per-run SSH target (R-103), once the workspace it mounts is complete: a folder removed and written again
        # after the mount would leave the target holding the deleted one
        if self.ssh_variant:
            self.provision_ssh_target()
            if getattr(self, "late_keybindings", None):   # the bindings that name it, now that it has an alias
                self.write_keybindings(f"{self.slot_dir}/user-data/User/keybindings.json",
                                       caselib.subst(self.late_keybindings, self.ph))
                self.step("keybindings-after-target", count=len(self.late_keybindings))
            if self.late_settings:   # the settings that name the target, now that it has an alias and an address
                late = caselib.subst(self.late_settings, self.ph)
                self.write_settings(settings_path, late)
                self.step("settings-after-target", settings=late)
            if self.late_files:   # the case's files that name it, now that it has an alias and an address
                for rel, text in self.late_files.items():
                    self.write_case_file(rel, text)
                self.step("files-after-target", files=sorted(self.late_files))
                if not self.late_scripts:
                    self.apply_modes(fx.get("modes") or {})   # step 7, held for these files
            if self.late_scripts:   # the state scripts that name it, then the case's file modes again (7 comes last)
                self.state_env.update(ENC_SSH_HOST=self.ssh_host, ENC_SSH_TARGET_ADDR=self.ph.get("SSH_TARGET_ADDR", ""),
                                      ENC_REMOTE_FOLDER=self.ws)
                for script, body in self.late_scripts:   # ${SSH_HOST}/${SSH_TARGET_ADDR} in the text get the run's values
                    self.run_state_script(script, target_substituted(body, self.ph))
                self.apply_modes(fx.get("modes") or {})
        # what the case owns from here on: everything its private daemon holds now (engine fixture, case fixture,
        # state scripts); engine steps add what they create (see owns_container / owns_volume)
        self.owned = {"containers": {c["name"] for c in self.docker.containers()},
                      "volumes": {v["name"] for v in self.docker.volumes([])}} if self.docker else \
            {"containers": set(), "volumes": set()}

    def edit_file(self, arg):
        """A `file` step: one file of the case folder replaced, appended to or deleted mid-case, as an edit outside the
        editor (the window's watchers see it; an SSH target that mounts the folder sees it too). In place, placeholders
        substituted; never outside the case folder, a link included."""
        arg = dict(arg)
        rel = caselib.subst(arg.pop("path"), self.ph)   # ${SSH_IDENTITY}: the run's client key, under its lab HOME
        mode = arg.pop("mode", None)
        # `~/<path>`: the run's own lab HOME (F-2307: client-side SSH files), never the recorder's
        base, what = (self.home, "the run's lab HOME") if rel.startswith("~/") else (self.ws, "the case folder")
        root = os.path.realpath(base)
        path = os.path.join(base, rel[2:] if rel.startswith("~/") else rel)
        real = os.path.realpath(path)
        if not real.startswith(root + os.sep):
            return {"ok": False, "path": rel, "error": f"refusing: {rel} resolves outside {what}"}
        if arg.get("dir") is True:   # a folder (F-0503: a download folder the editor cannot
            # write, `mode: "0555"`), with its missing parents; an existing one keeps its content and only takes the mode.
            # The run's lab HOME and the case folder are made writable again before they are removed (teardown)
            try:
                if os.path.islink(path):
                    return {"ok": False, "path": rel, "error": f"refusing: {rel} is a link"}
                os.makedirs(real, exist_ok=True)
                if mode:
                    os.chmod(real, int(mode, 8))
                return {"ok": True, "path": rel, "action": "dir", **({"mode": mode} if mode else {})}
            except OSError as e:
                return {"ok": False, "path": rel, "error": f"{type(e).__name__}: {e.strerror}"}
        if not arg:   # mode only (F-2307): an existing file's or folder's mode, nothing else
            try:
                if os.path.islink(path):
                    return {"ok": False, "path": rel, "error": f"refusing: {rel} is a link"}
                os.chmod(real, int(mode, 8))
                return {"ok": True, "path": rel, "action": "chmod", "mode": mode}
            except OSError as e:
                return {"ok": False, "path": rel, "error": f"{type(e).__name__}: {e.strerror}"}
        (action, value), = arg.items()
        try:
            if action == "delete":
                os.remove(real)
                return {"ok": True, "path": rel, "action": "delete"}
            text = caselib.subst(value, self.ph)
            os.makedirs(os.path.dirname(real), exist_ok=True)
            with open(real, "a" if action == "append" else "w", encoding="utf-8") as f:
                f.write(text)
            if mode:
                os.chmod(real, int(mode, 8))
            return {"ok": True, "path": rel, "action": "append" if action == "append" else "write",
                    "bytes": len(text.encode("utf-8")), **({"mode": mode} if mode else {})}
        except OSError as e:
            return {"ok": False, "path": rel, "error": f"{type(e).__name__}: {e.strerror}"}

    def lab_host_paths(self):
        """HOST_WORKSPACE, HOST_WORKSPACES and HOST_HOME: where lab-host pushes this case's folder on the window's host
        (<the host entry's lab>-<room>/workspaces/<the folder's path under the room's lab workspaces>), for the
        normalizer (v24). {} when the host entry is unreadable: the paths then stay literal, as before."""
        try:
            e = caselib.kitlib.lab_hosts().get(self.lab_host) or {}
            lab, room = str(e.get("lab") or "").rstrip("/"), caselib.kitlib.host_room()   # kit #489
            rel = os.path.relpath(self.ws, os.path.join(caselib.ROOT, "lab", "workspaces"))
            if not lab or not room or rel.startswith(".."):
                return {}
            path = f"{lab}-{room}/workspaces/{rel}"
            return normalize.host_case_paths(path.replace("/", "\\") if e.get("os") == "windows" else path)
        except Exception:   # the normalizer's extra names, never a reason to refuse a run
            return {}

    def write_wsl_files(self):
        """The case's files that name the run's distributions (${WSL_DISTRO}, ${WSL_DISTRO_<n>}, ${WSL_USER},
        ${WSL_FOLDER}), now that they exist and before the case folder goes to the distro or the Windows host; then the
        case's file modes, which waited for them (step 7)."""
        if not self.wsl_files:
            return
        for rel, text in self.wsl_files.items():
            self.write_case_file(rel, text)
        self.step("files-after-wsl", files=sorted(self.wsl_files))
        if not self.late_files:
            self.apply_modes(self.case_modes)

    def write_case_file(self, rel, text):
        """One of the case's own files, over a workspace fixture's file or link of the same name, placeholders substituted."""
        path = os.path.join(self.ws, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if os.path.lexists(path) and not os.path.isdir(path):
            os.remove(path)   # a workspace fixture's file or link of the same name (it may be read-only)
        with open(path, "w", encoding="utf-8") as f:
            f.write(caselib.subst(text, self.ph))

    # ---- a window on a Windows host
    def lab_host_cmd(self, *args, timeout=600, input=None, env=None):
        e = dict(driver.BASE_ENV, LAB_HOST=self.lab_host, LAB_SLOT=str(self.slot), DR_ROOT=caselib.ROOT,
                 DR_PROJECT=os.environ.get("DR_PROJECT", ""), **(env or {}))
        return subprocess.run([caselib.LAB_HOST, *args], capture_output=True, text=True, timeout=timeout, input=input, env=e)

    def host_langpack_registry(self, locale):
        """The pack's languagepacks.json entry in the host slot's user data, with the pack's folder as the Windows host has
        it (the editor registers an installed pack only while it starts, kit #328): written after the pack's install."""
        import ntpath
        import zipfile
        import langpack
        pin = langpack.PACKS[locale]
        folder = ntpath.normpath(f"{self.host_lab_dir()}/slots/{self.slot}/extensions/{pin['id'].lower()}-{pin['version']}")
        with zipfile.ZipFile(langpack.pack_file(locale)) as z:
            manifest = json.loads(z.read("extension/package.json"))
        entry = langpack.registry_entry(locale, folder, manifest)
        found = next(x for x in manifest["contributes"]["localizations"] if x.get("languageId") == locale)
        entry["translations"] = {t["id"]: ntpath.normpath(ntpath.join(folder, t["path"]))   # Windows paths on the host
                                 for t in found.get("translations") or []}
        ud = f"{self.host_lab_dir()}/slots/{self.slot}/user-data"   # C:/... (scp takes forward slashes)
        p = self.lab_host_cmd("sh", f"if (-not (Test-Path -LiteralPath '{folder}')) {{ Write-Error 'the pack is not in the slot'; exit 1 }}",
                              timeout=120)
        if p.returncode != 0:
            raise ProvisionError(f"locale {locale}: the pack is not in the window host's slot: " + (p.stderr or p.stdout).strip()[-300:])
        # the registry maps every translated extension to its file (some 60 KB): a file over scp, not a command line
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as f:
            json.dump({locale: entry}, f)
        try:
            p = subprocess.run(["scp", "-q", "-o", "BatchMode=yes", "-o", "IdentityAgent=none", "-o", "ForwardAgent=no",
                                f.name, f"{self.lab_host}:{ud}/languagepacks.json"], capture_output=True, text=True,
                               timeout=120, env=driver.BASE_ENV)
        finally:
            os.remove(f.name)
        if p.returncode != 0:
            raise ProvisionError(f"locale {locale}: the pack's registry onto the window's host: " + (p.stderr or p.stdout).strip()[-300:])
        self.step("host-locale", locale=locale, pack=f"{pin['id']}@{pin['version']}")

    def lab_host_extensions(self, ids, alone):
        """The extensions the host slot gets: the room's base there (lab-host setup: the extension under test and its
        companions, by id at their pins), plus the case's others, installed into the run's slot only after its profile
        is pushed (lab-host install-extensions): each by id at a pinned version, or a .vsix fixture of the room. An
        unpinned id is refused, never installed at whatever the gallery has."""
        if alone:
            raise ProvisionError("reference-alone is not provided on a window host yet")
        lab = subprocess.run(["python3", os.path.join(caselib.kitlib.KIT, "kit", "tools", "kitlib.py"), "lab-host",
                              self.lab_host, "vscode"], capture_output=True, text=True, env=dict(os.environ)).stdout.strip()
        base = self.host_lab_dir() + "/base/extensions"
        if self.host_os() == "mac":   # kit #461: zsh on the host, the CLI inside the app bundle
            sq = lambda v: "'" + v.replace("'", "'\\''") + "'"
            line = f"{sq(lab + '/Contents/Resources/app/bin/code')} --extensions-dir {sq(base)} --list-extensions --show-versions"
        else:
            q = lambda v: "'" + v.replace("'", "''") + "'"
            line = f"& {q(lab + '/bin/code.cmd')} --extensions-dir {q(base)} --list-extensions --show-versions"
        listed = self.lab_host_cmd("sh", line, timeout=180)
        if listed.returncode != 0:
            raise ProvisionError("extensions on the window's host: " + (listed.stderr or listed.stdout).strip()[-300:])
        have = {x.strip().lower() for x in listed.stdout.split() if "@" in x}
        self.host_ext_install = host_extra_extensions(ids, have)
        return sorted(have) + [os.path.basename(x) if "/" in x else x for x in self.host_ext_install]

    def host_os(self):
        """The window host's os in the room's hosts file: windows or mac (kit #461)."""
        try:
            return (caselib.kitlib.lab_hosts().get(self.lab_host) or {}).get("os")
        except Exception:
            return None

    def host_path_line(self):
        """kit #485: the shell line's PATH on the macOS window host for its services' programs: the profile's `path:`
        folders, then the system folders, as the window gets them (#477)."""
        folders = list(self.editor_env.get("path") or []) + ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        return "export PATH=" + shlex.quote(":".join(folders)) + "; "

    def host_services_set(self, refuse):
        """kit #479, #481: the profile's host_services on the macOS window host, each brought to its state (stopped: its
        stop, then the status must say it is not running; running: its start, then the status must say running). refuse:
        a service in another state (or no program) stops the run; at teardown it is recorded."""
        got = {}
        for svc, want in sorted((self.editor_env.get("host_services") or {}).items()):
            spec = caselib.HOST_SERVICES[svc]
            p = self.lab_host_cmd("sh", self.host_path_line() +
                                  f"{spec['stop' if want == 'stopped' else 'start']} >/dev/null 2>&1; {spec['status']} 2>&1",
                                  timeout=180)
            out = (p.stdout + p.stderr).strip()
            ok = (spec["stopped"] in out) if want == "stopped" else bool(re.search(spec["running"], out))
            got[svc] = want if ok else f"not {want}: " + out[-200:]
            if refuse and not ok:
                raise ProvisionError(f"host service {svc} on {self.lab_host}: {got[svc]}")
        return got

    # ---- kit #481: Apple containers of the run, on the macOS window host (the service is per user there; Mac runs
    # are serial). Every one carries encode.case=<case> and encode.run=<run>; only those are the run's.
    def apple_sh(self, line, timeout=180):
        p = self.lab_host_cmd("sh", self.host_path_line() + line, timeout=timeout)
        return p.returncode, (p.stdout or "") + (p.stderr or "")

    def apple_list(self):
        """Every Apple container of the host user ([] when there are none); None when the service does not answer."""
        rc, out = self.apple_sh(f"{caselib.APPLE_CONTAINER} list --all --format json 2>/dev/null")
        try:
            got = json.loads(out.strip() or "null")
        except ValueError:
            return None
        return got if rc == 0 and isinstance(got, list) else None

    def apple_owned(self, c):
        lab = ((c.get("configuration") or {}).get("labels") or {})
        return lab.get("encode.run") == self.fid and lab.get("encode.case") == self.case["id"]

    def apple_container_action(self, arg):
        """An `apple_container` step: {create: {name, image, state?}} from an image already on the host (by digest; a
        run never pulls), or {remove: <name>} of one of the run's own. Returns a transcript record."""
        if not (getattr(self, "lab_host", None) and "apple-container" in (self.editor_env.get("host_services") or {})):
            return {"ok": False, "error": "apple_container needs a macOS window host profile with host_services apple-container"}
        (kind, v), = arg.items()
        v = caselib.subst(v, self.ph)
        have = self.apple_list()
        if have is None:
            return {"ok": False, "error": f"apple_container {kind}: the container service does not answer"}
        names = {c.get("id") for c in have}
        C = caselib.APPLE_CONTAINER
        if kind == "remove":
            hit = next((c for c in have if c.get("id") == v), None)
            if hit is None:
                return {"ok": False, "error": f"apple_container remove: no container {v!r}"}
            if not self.apple_owned(hit):
                return {"ok": False, "error": f"refusing: {v!r} is not the run's"}
            rc, out = self.apple_sh(f"{C} delete --force {shlex.quote(v)} 2>&1")
            return {"ok": rc == 0, "action": "remove", "name": v, "error": None if rc == 0 else out.strip()[-300:]}
        name, image, state = v["name"], v["image"], v.get("state", "running")
        if name in names:
            return {"ok": False, "error": f"apple_container create: a container {name!r} exists already"}
        digest = image.rsplit("@", 1)[1]
        rc, imgs = self.apple_sh(f"{C} image list --format json 2>/dev/null")
        if rc != 0 or digest not in imgs or image.rsplit("@", 1)[0] not in imgs:
            return {"ok": False, "error": f"apple_container create: {image} is not on the host (the host's set-up pulls "
                                          f"images; a run never does)"}
        line = (f"{C} {'run -d' if state == 'running' else 'create'} --name {shlex.quote(name)} "
                f"--label {shlex.quote('encode.case=' + self.case['id'])} --label {shlex.quote('encode.run=' + self.fid)} "
                f"--platform linux/arm64 {shlex.quote(image)} sleep infinity 2>&1")
        rc, out = self.apple_sh(line, timeout=300)
        return {"ok": rc == 0, "action": "create", "name": name, "state": state,
                "error": None if rc == 0 else out.strip()[-300:]}

    def apple_leftovers_make(self):
        """kit #487: a dirty profile's leftover Apple containers, made as `apple_container` create steps make them (the
        run's labels, so teardown removes them); one that cannot be made stops the run."""
        made = []
        for x in self.editor_env["apple_leftovers"]:
            r = self.apple_container_action({"create": dict(x)})
            if not r.get("ok"):
                raise ProvisionError(f"apple_leftovers {x.get('name')!r}: {r.get('error')}")
            made.append(f"{x['name']} ({x.get('state', 'running')})")
        return made

    def apple_containers(self):
        """The apple_containers observation: the run's containers (name, state, image as <name>@<digest's first 12>),
        by name, and how many others the host user has (never their names); {service: not running} when it is not."""
        have = self.apple_list()
        if have is None:
            return {"service": "not running"}
        mine = []
        for c in have:
            if self.apple_owned(c):
                ref = (((c.get("configuration") or {}).get("image") or {}).get("reference") or "")
                short = ref.split("@sha256:")[0] + "@" + ref.split("@sha256:")[1][:12] if "@sha256:" in ref else ref
                mine.append({"name": c.get("id"), "state": (c.get("status") or {}).get("state"), "image": short})
        return {"containers": sorted(mine, key=lambda x: x["name"] or ""), "others": len(have) - len(mine)}

    def apple_teardown(self):
        """The run's Apple containers removed (the service started for it if need be), then the service stopped."""
        C, out = caselib.APPLE_CONTAINER, {}
        self.apple_sh(f"{caselib.HOST_SERVICES['apple-container']['start']} >/dev/null 2>&1")
        have = self.apple_list() or []
        mine = [c.get("id") for c in have if self.apple_owned(c)]
        if mine:
            rc, o = self.apple_sh(f"{C} delete --force {' '.join(shlex.quote(x) for x in mine)} 2>&1")
            out["apple_containers_removed"] = mine if rc == 0 else f"failed: {o.strip()[-200:]}"
        return out

    def host_lab_dir(self):
        """The room's lab folder on its Windows host (<lab>-<room>, C:/... with forward slashes)."""
        lab = subprocess.run(["python3", os.path.join(caselib.kitlib.KIT, "kit", "tools", "kitlib.py"), "lab-host",
                              self.lab_host, "lab"], capture_output=True, text=True, env=dict(os.environ)).stdout.strip()
        return f"{lab}-{caselib.kitlib.host_room()}"   # kit #489

    def wsldistro(self, *args, timeout=900, scheduler=False):
        """wsldistro on the run's Windows host. scheduler: its lock verbs, which only the recorder (the run's scheduler)
        calls, for a case that changes WSL's default distro; never an agent's command (the guard)."""
        env = dict(driver.BASE_ENV, DR_ROOT=caselib.ROOT, DR_PROJECT=os.environ.get("DR_PROJECT", ""),
                   LAB_HOST=self.wsl_lab(), WSLDISTRO_HOST=self.wsl_lab(), **({"WSLDISTRO_ROLE": "scheduler"} if scheduler else {}))
        fixed = [e["fixed"] for e in getattr(self, "wsl_envs", None) or [] if e.get("fixed")]
        if fixed:   # kit #507: lock-exit never shuts WSL down under a fixed distro; check-fixed's ready command
            info = caselib.host_info(getattr(self, "host", None)) or {}
            env.update(WSLDISTRO_FIXED=" ".join(fixed), WSLDISTRO_READY=str(info.get("wsl_fixed_ready") or ""))
        return subprocess.run(["python3", os.path.join(caselib.kitlib.KIT, "kit", "tools", "wsldistro.py"), *args],
                              capture_output=True, text=True, timeout=timeout, env=env, stdin=subprocess.DEVNULL)

    def provision_wsl(self):
        """The run's distros on the Windows host (wsldistro up), bound to ${WSL_DISTRO} and ${WSL_USER} (the first, the
        window's) and ${WSL_DISTRO_<n>} (each, from 1); then the case folder where the window opens it. A fixed distro
        (kit #501: a host distro the lane lists in wsl_fixed, e.g. one a host setting names) is not made per run: under
        the host lock it is checked (wsldistro check-fixed: registered, running, the lane's wsl_fixed_ready answering), never
        reset or stopped (kit #507: any stop breaks Docker Desktop's integration); the host's owner restores it after the run."""
        fixed = {e["variant"]: e["fixed"] for e in self.wsl_envs if e.get("fixed")}
        if fixed and not self.wsl_locked:
            self.wsl_lock_enter()
        fixed_kv = {}
        for v, name in fixed.items():
            p = self.wsldistro("check-fixed", self.lock_run(), name, v, scheduler=True, timeout=900)
            if p.returncode != 0:
                raise ProvisionError(f"wsldistro check-fixed {name}: " + (p.stderr or p.stdout).strip()[-400:])
            fixed_kv.update(l.split("=", 1) for l in p.stdout.splitlines() if "=" in l)
            self.step("wsl-fixed-ready", variant=v, distro=name)
        variants = [e["variant"] for e in self.wsl_envs]
        per_run = [v for v in variants if v not in fixed]
        self.wsl_users = {}
        # this slot's earlier runs (one case at a time per slot) that were killed before their teardown left their
        # distros on the host: removed first, as their teardown would have (wsldistro down; only this room's names)
        r = self.wsldistro("runs", timeout=120)
        stale = [x for x in (json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 and r.stdout.strip() else [])
                 if x.startswith(f"{self.fid}-") and x != self.wsl_run]
        for x in stale:
            d = self.wsldistro("down", x)
            self.step("wsl-stale", run=x, removed=d.returncode == 0)
        kv = dict(fixed_kv)
        if per_run:
            p = self.wsldistro("up", self.wsl_run, str(self.slot), *per_run)
            if p.returncode != 0:
                raise ProvisionError("wsldistro up: " + (p.stderr or p.stdout).strip()[-400:])
            kv.update(l.split("=", 1) for l in p.stdout.splitlines() if "=" in l)
        key = lambda v: v.upper().replace("-", "_")
        for n, v in enumerate(variants, 1):
            name = kv.get(f"LAB_WSL_{key(v)}")
            if not name:
                raise ProvisionError(f"wsldistro up named no distro for {v}")
            self.wsl_distros[v] = name
            self.wsl_users[v] = kv.get(f"LAB_WSL_USER_{key(v)}", "lab")
            self.ph[f"WSL_DISTRO_{n}"] = name
        first = variants[0]
        self.ph["WSL_DISTRO"], self.ph["WSL_USER"] = self.wsl_distros[first], kv.get(f"LAB_WSL_USER_{key(first)}", "lab")
        self.step("wsl", distros=dict(self.wsl_distros), user=self.ph["WSL_USER"])
        window = "none" if getattr(self, "wsl_over_ssh", False) else self.wsl_envs[0].get("window", "folder")   # kit #499: distros only
        if window in ("folder", "unc", "unc-dollar"):   # the case folder inside the distro, in its user's home
            self.wsl_folder = f"/home/{self.ph['WSL_USER']}/{os.path.basename(self.ws)}"
            if not re.fullmatch(r"/home/[a-z_][a-z0-9_-]*/[A-Za-z0-9._-]+", self.wsl_folder):
                raise ProvisionError(f"refusing a WSL folder {self.wsl_folder!r}")
            self.ph["WSL_FOLDER"] = self.wsl_folder
        self.write_wsl_files()
        if window in ("folder", "unc", "unc-dollar"):
            tar = subprocess.run(["tar", "-C", self.ws, "-cf", "-", "."], capture_output=True, timeout=300)
            cmd = (f'wsl.exe -d {self.ph["WSL_DISTRO"]} -u {self.ph["WSL_USER"]} -- sh -c '
                   f'"rm -rf {self.wsl_folder} && mkdir -p {self.wsl_folder} && tar -xf - -C {self.wsl_folder}"')
            p = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "IdentityAgent=none", "-o", "ForwardAgent=no",
                                "-o", "ConnectTimeout=15", self.lab_host, cmd], input=tar.stdout, capture_output=True,
                               timeout=300, env=driver.BASE_ENV)
            if tar.returncode != 0 or p.returncode != 0:
                raise ProvisionError("the case folder into the distro: " + (p.stderr or p.stdout).decode(errors="replace").strip()[-300:])
            self.ph["WSL_FOLDER"] = self.wsl_folder
            self.step("wsl-folder", path=self.wsl_folder)
        elif window != "none":   # mnt, local: the case folder on the host's lab workspaces (and under /mnt/<drive> in the distro)
            p = self.lab_host_cmd("push", self.ws, timeout=600)
            if p.returncode != 0:
                raise ProvisionError("the case folder onto the window's host: " + (p.stderr or p.stdout).strip()[-300:])
            self.host_ws = p.stdout.strip().splitlines()[-1]
            m = re.fullmatch(r"([A-Za-z]):[\\/](.*)", self.host_ws)
            if not m:
                raise ProvisionError(f"the window host's case folder {self.host_ws!r} is not a drive path")
            self.wsl_folder = f"/mnt/{m.group(1).lower()}/" + m.group(2).replace("\\", "/")
            self.ph["WSL_FOLDER"] = self.wsl_folder
            self.step("host-folder", path=self.host_ws, wsl=self.wsl_folder)

    def wsl_lab(self):
        """The lab-hosts entry wsldistro works on: the lane's wsl_host for WSL over SSH (kit #499), else the window's host."""
        return getattr(self, "wsl_host", None) or getattr(self, "lab_host", None)

    def wsl_over_ssh_prepare(self):
        """kit #499, WSL over SSH, before the window: the slot's settings name the room's SSH config for the lane's alias
        (hosts.yaml ssh_config) and its platform (windows, so Remote-SSH does not ask), each only where the profile and
        the case set none; then the run's distros on the target's account and the host lock as for a WSL window."""
        path = f"{self.slot_dir}/user-data/User/settings.json"
        want = {"remote.SSH.remotePlatform": {self.ssh_host: "windows"}}
        cfg = caselib.host_ssh_config(self.host)
        if cfg:
            want["remote.SSH.configFile"] = cfg
        self.step("wsl-over-ssh-settings", written=sorted(self.write_identity_settings(path, want)))
        if not self.wsl_distros:
            self.provision_wsl()
            self.wsl_before_window()

    def wsl_variant_of(self, env_id):
        e = next((e for e in self.wsl_envs if e.get("id") == env_id), None)
        if not e:
            raise ProvisionError(f"{env_id!r} is not a wsl environment of the profile")
        return e["variant"]

    def wsl_needs_lock(self):
        """A case that makes one of its distros WSL's default, or cuts WSL's online list (the Windows user's proxy),
        holds the WSL host lock for the whole run; so does a profile with a fixed distro (kit #501: one run at a time
        uses it, and its reset needs the lock)."""
        if any(e.get("fixed") for e in getattr(self, "wsl_envs", None) or []):
            return True
        return any(isinstance(st, dict) and isinstance(st.get("wsl"), dict) and {"default", "online"} & set(st["wsl"])
                   for st in self.case.get("steps") or [])

    def lock_run(self):
        return getattr(self, "wsl_lock_run", None) or self.wsl_run

    WSL_LOCK_WAIT = 300   # seconds a run waits for the WSL host lock, or a locked run for the host's other windows

    def wsl_release_stale(self, holder):
        """A lock held by this slot's own earlier run (one case at a time per slot) is stale: that run was killed before
        its teardown. lock-exit restores what it changed. True when released."""
        room, _, run = (holder or "").partition("/")
        if room != caselib.kitlib.host_room() or not run.startswith(f"{self.fid}-"):   # kit #489
            return False
        x = self.wsldistro("lock-exit", run, scheduler=True, timeout=300)
        self.step("wsl-lock-stale", run=run, released=x.returncode == 0)
        return x.returncode == 0

    def wsl_lock_enter(self):
        """The host lock and the drain for a case that needs it (wsl_needs_lock); otherwise wait while another run holds
        it. Before the window, and before a fixed distro's reset (kit #501), which needs the lock."""
        deadline = time.time() + self.WSL_LOCK_WAIT
        if self.wsl_needs_lock() and not self.wsl_locked:
            while True:
                p = self.wsldistro("lock-enter", self.lock_run(), scheduler=True, timeout=300)
                if p.returncode == 0:
                    break
                held = re.search(r"held by \('([^']+)', '([^']+)'\)", p.stderr or "")
                if held and self.wsl_release_stale(f"{held.group(1)}/{held.group(2)}"):
                    continue
                if not held or time.time() > deadline:
                    raise ProvisionError("the WSL host lock: " + (p.stderr or p.stdout).strip()[-300:])
                time.sleep(10)
            self.wsl_locked = True
            while True:   # drain: no other lab window on the host (WSL over SSH: no other run's distro on the account)
                b = (self.wsldistro("busy", self.wsl_run, timeout=120) if getattr(self, "wsl_over_ssh", False)   # kit #499
                     else self.lab_host_cmd("busy", timeout=120))
                if b.returncode == 0:
                    break
                if b.returncode != 1 or time.time() > deadline:
                    raise ProvisionError("the WSL host lock: the host's other lab windows did not finish: "
                                         + (b.stdout or b.stderr).strip()[-300:])
                time.sleep(10)
            self.step("wsl-lock", run=self.lock_run())
        elif not self.wsl_locked:
            while True:   # another run's locked stage changes the host's default distro: wait until it ends
                p = self.wsldistro("states", self.wsl_run, timeout=120)
                holder = json.loads(p.stdout.strip().splitlines()[-1]).get("lock") if p.returncode == 0 else None
                if not holder or self.wsl_release_stale(holder):
                    break
                if time.time() > deadline:
                    raise ProvisionError(f"the WSL host lock is held by {holder}")
                time.sleep(10)

    def wsl_before_window(self):
        """After the distros exist and before the window starts. A case that changes WSL's default holds the host lock
        (lock-enter records the default, .wslconfig and WSL version; teardown's lock-exit restores them) and first lets
        the host's other lab windows of this room finish (drain-then-run, docs/kit-plan.md); any other run waits while
        another run holds the lock. Then the distros the case wants stopped (fixture.wsl_stopped; copying the case folder
        in had started them)."""
        self.wsl_lock_enter()
        stopped = (self.case.get("fixture") or {}).get("wsl_stopped") or []
        for env_id in stopped:
            p = self.wsldistro("state", self.wsl_run, self.wsl_variant_of(env_id), "stopped", timeout=300)
            if p.returncode != 0:
                raise ProvisionError(f"stopping {env_id}: " + (p.stderr or p.stdout).strip()[-300:])
        if stopped:
            self.step("wsl-stopped", envs=list(stopped))

    def wsl_action(self, action):
        """One `wsl` step: {stop|start|delete|default: <wsl env id>} on the run's own distro. Returns a transcript record."""
        (kind, env_id), = action.items()
        if kind == "online":   # {online: cut|heal}: WSL's online list unreachable, or back
            if not self.wsl_locked:
                return {"action": kind, "how": env_id, "ok": False, "error": "wsl online without the WSL host lock"}
            p = self.wsldistro("online", self.lock_run(), env_id, scheduler=True, timeout=300)
            return {"action": kind, "how": env_id, "ok": p.returncode == 0,
                    "error": None if p.returncode == 0 else (p.stderr or p.stdout).strip()[-300:]}
        variant = self.wsl_variant_of(env_id)
        verb = {"stop": ["state", self.wsl_run, variant, "stopped"], "start": ["state", self.wsl_run, variant, "running"],
                "delete": ["drop", self.wsl_run, variant], "default": ["set-default", self.wsl_run, variant]}[kind]
        if kind == "default" and not self.wsl_locked:
            return {"action": kind, "env": env_id, "ok": False, "error": "wsl default without the WSL host lock"}
        p = self.wsldistro(*verb, timeout=300)
        return {"action": kind, "env": env_id, "ok": p.returncode == 0,
                "error": None if p.returncode == 0 else (p.stderr or p.stdout).strip()[-300:]}

    def wsl_file(self, arg):
        """A `wsl_file` step (F-6002 AC-15: Remote-scope settings): one file written
        (`text`, `mode`?), a folder made (`dir: true`, `mode`?) or a path removed (`delete: true`) in the run's own
        distro of the wsl environment `env`, as its user, under its home or /tmp only (wsldistro file)."""
        arg = caselib.subst(arg, self.ph)
        variant = self.wsl_variant_of(arg["env"])
        user = (getattr(self, "wsl_users", None) or {}).get(variant, "lab")
        mode = [arg["mode"]] if arg.get("mode") else []
        if "text" in arg:
            env = dict(driver.BASE_ENV, DR_ROOT=caselib.ROOT, DR_PROJECT=os.environ.get("DR_PROJECT", ""),
                       LAB_HOST=self.wsl_lab(), WSLDISTRO_HOST=self.wsl_lab())
            p = subprocess.run(["python3", os.path.join(caselib.kitlib.KIT, "kit", "tools", "wsldistro.py"), "file",
                                self.wsl_run, variant, user, arg["path"], "put", *mode], input=arg["text"].encode(),
                               capture_output=True, timeout=300, env=env)
            p.stdout, p.stderr = p.stdout.decode(errors="replace"), p.stderr.decode(errors="replace")
            action = "write"
        elif arg.get("dir"):
            p, action = self.wsldistro("file", self.wsl_run, variant, user, arg["path"], "mkdir", *mode, timeout=300), "mkdir"
        else:
            p, action = self.wsldistro("file", self.wsl_run, variant, user, arg["path"], "rm", timeout=300), "delete"
        if p.returncode != 0:
            return {"ok": False, "error": f"wsl_file {action}: " + (p.stderr or p.stdout).strip()[-300:]}
        return {"ok": True, "action": action, "env": arg["env"], "path": arg["path"]}

    def wsl_states(self):
        """The wsl_distros observation: the run's distros by environment id ({"distros": {id: state}, "default": id,
        "other" or null}); a deleted distro is absent. Never a distro's per-run name."""
        p = self.wsldistro("states", self.wsl_run, timeout=120)
        if p.returncode != 0:
            return {"error": (p.stderr or p.stdout).strip()[-300:]}
        raw = json.loads(p.stdout.strip().splitlines()[-1])
        ids = {e["variant"]: e["id"] for e in self.wsl_envs}
        d = raw.get("default")
        return {"distros": {ids.get(v, v): st for v, st in sorted(raw.get("distros", {}).items())},
                "default": ids.get(d, d) if d not in (None, "other") else d}

    def lab_host_folder_args(self):
        """lab-host's start arguments for the case's window."""
        if (self.case.get("fixture") or {}).get("workspace", "folder") == "empty-window":
            return []
        if not self.wsl_envs:
            return [self.ws]   # a Windows window on the case folder (lab-host copies it over)
        window, d = self.wsl_envs[0].get("window", "folder"), self.ph["WSL_DISTRO"]
        if window in ("folder", "mnt"):
            return [f"--remote=wsl+{d}", self.wsl_folder]
        if window == "unc":
            return ["--host-folder=\\\\wsl.localhost\\" + d + self.wsl_folder.replace("/", "\\")]
        if window == "unc-dollar":
            return ["--host-folder=\\\\wsl$\\" + d + self.wsl_folder.replace("/", "\\")]
        return ["--host-folder=" + self.host_ws]   # local

    def window_host_value(self):
        """The SSH host the window starts on: fixture.window_start's {host} with the run's values, else the run's alias."""
        if not getattr(self, "window_host_spec", None):
            return self.ssh_host
        if getattr(self, "window_host", None) is None:
            v = caselib.subst(self.window_host_spec, self.ph)
            if caselib.unbound(v) or not re.fullmatch(r"[\w.@-]+", v):
                raise ProvisionError(f"fixture.window_start host {self.window_host_spec!r} is not a host name with this "
                                     f"run's values ({v!r})")
            self.window_host = v
        return self.window_host

    def code_cli(self, args):
        """A `cli` or `uri` step (F-2504): the editor's own command line (`code <args>`; a
        vscode:// link goes as `--open-url <link>`, as the desktop's link handler hands it over), given to the run's
        RUNNING window through lab-code cli with the window's own environment, from the case folder. Never a shell, never
        a new editor: lab-code refuses without a running window and judges every remote folder by R-63. {ok, exit}: the
        editor's exit code (what it then shows is the case's waits and observations)."""
        if self.window_env is None:
            return {"ok": False, "error": "cli: the run's window has not started"}
        args = [str(a) for a in caselib.subst(list(args), self.ph)]
        missing = caselib.unbound(args)
        if missing:
            return {"ok": False, "error": f"cli: unbound {missing}"}
        try:
            p = subprocess.run([caselib.LAB_CODE, "cli", *args], capture_output=True, text=True, timeout=120,
                               cwd=self.ws, env=dict(driver.BASE_ENV, **self.window_env))
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": "cli: lab-code cli did not return within 120 s"}
        m = re.search(r"^exit=(\d+)$", p.stdout, re.M)
        if not m:
            return {"ok": False, "error": "cli refused: " + (p.stderr or p.stdout).strip()[-300:]}
        code = int(m.group(1))
        if code in (124, 137):
            return {"ok": False, "exit": code, "error": "cli: the editor did not hand the command line to the running window"}
        return {"ok": True, "exit": code}

    def run_target(self):
        """The run's R-63 rule for the driver under fixture.window_start: local: its own per-case target on its case
        folder (LAB_RUN_TARGET, which kitlib.remote_policy accepts only inside the room's own rule); None otherwise."""
        return f"{self.ssh_host}:{self.ws}" if self.local_start and self.ssh_variant and self.ssh_host else None

    def run_state_script(self, script, body):
        p = self.sh(["bash", "-s"], env=self.state_env, input=self.state_guard + "\n" + body, timeout=600)
        self.step("state-script", script=script, exit=p.returncode, output=(p.stdout + p.stderr).strip()[-1500:])
        if p.returncode != 0:
            raise ProvisionError(f"state script {script} failed: {(p.stderr or p.stdout).strip()[-400:]}")

    def set_ssh_host(self, alias):
        """${SSH_HOST} and its upper-case form ${SSH_HOST_UPPER} (athena on F-2409 BR-3/AC-4: a host key in another letter
        case must not match, so a case types the run's alias in upper case without naming it). A case that names the
        upper form on an alias with no letters would pass vacuously: refused."""
        self.ph["SSH_HOST"], self.ph["SSH_HOST_UPPER"] = alias, alias.upper()
        if alias.upper() == alias and "${SSH_HOST_UPPER}" in json.dumps(self.case):
            raise ProvisionError(f"the case names ${{SSH_HOST_UPPER}}, but the alias {alias!r} has no letters: its upper-case "
                                 "form is the alias itself, so the case would test nothing")

    def target_verb(self, verb, jump=False):
        """sshtarget's arguments for one read or action on the per-case target, or on its route's first bastion."""
        name = self.ssh_variant.split("+")[0]
        return ("jump", self.ssh_run, name, verb) if jump else (verb, self.ssh_run, name)

    def host_fingerprints(self, jump=False):
        """Every host key the per-case target serves: [(key type, SHA256:<base64>, MD5:<hex pairs>)], read inside the
        target (sshtarget hostkeys), so every route works: a port, a jump host, a proxy, an inner network. jump: its
        route's first bastion's (2026-12-03, F-2310)."""
        p = self.sshtarget(*self.target_verb("hostkeys", jump), timeout=60)
        if p.returncode != 0:
            raise ProvisionError("the per-case target's host keys: " + (p.stderr or p.stdout).strip()[-300:])
        out = [tuple(l.split()[:3]) for l in p.stdout.splitlines() if len(l.split()) >= 3]
        if not out:
            raise ProvisionError("the per-case target reported no host key")
        return sorted(out)

    def bind_fingerprints(self, name):
        """${<name>}: the target's own fingerprints, every key type in both forms (athena on #198: bound values, so a
        wrong fingerprint stays literal and fails). normalize maps every bound value back; a case that names the
        placeholder in a wait or check gets the ssh-ed25519 SHA256 form, ssh's default (fingerprint_for_case)."""
        jump = name.startswith("SSH_JUMP_")
        keys = self.host_fingerprints(jump)
        keys.sort(key=lambda k: k[0] != "ssh-ed25519")   # ssh's default key first: the value a case gets (caselib._one)
        self.ph[name] = " ".join(v for _, sha, md5 in keys for v in (sha, md5))
        # VisualHostKey's pictures of the same keys (F-2305 AC-25), bound the same way: exact values only
        p = self.sshtarget(*self.target_verb("hostkeyart", jump), timeout=60)
        if p.returncode == 0 and p.stdout.strip() and not jump:
            try:
                self.ph[name.replace("FINGERPRINT", "RANDOMART")] = "\x1e".join(json.loads(p.stdout))
            except ValueError:
                pass
        return keys

    def target_action(self, action):
        """One declarative step on the per-case target. `target: rekey`: new host keys, ${SSH_TARGET_FINGERPRINT_NEW}
        bound to them; the old ones keep ${SSH_TARGET_FINGERPRINT}. `target: cut` / `target: heal` (athena on #218): drop
        / restore its network, back on the same addresses; two steps, with the case's own wait between them (a cut
        shorter than the client's dead-connection detection may leave the old connection alive). Returns a transcript
        record."""
        # `target: free` (athena on #227 item 14): removes a `filled` target's filler, the cause of a full HOME
        if isinstance(action, dict) and "jump" in action:   # {jump: stop|start|cut|heal|rekey} (2026-12-03, F-2310)
            return self.jump_action(action["jump"])
        if isinstance(action, dict):   # {agent: {socket?, confirm?}} (2026-12-03, F-2307 AC-29, AC-31)
            if not self.ssh_run:
                return {"ok": False, "error": "target: agent needs a per-case SSH target"}
            spec = action.get("agent") or {}
            p = self.sshtarget("agent", self.ssh_run, *(["--socket", spec["socket"]] if spec.get("socket") else []),
                               *(["--confirm"] if spec.get("confirm") else []), timeout=60)
            if p.returncode != 0:
                return {"ok": False, "error": "sshtarget agent: " + (p.stderr or p.stdout).strip()[-300:]}
            return {"ok": True, "action": "agent", **{k: spec[k] for k in ("socket", "confirm") if k in spec}}
        if action not in ("cut", "heal", "rekey", "free"):
            return {"ok": False, "error": f"unknown target action {action!r}"}
        if not self.ssh_run:
            return {"ok": False, "error": f"target: {action} needs a per-case SSH target"}
        p = self.sshtarget(action, self.ssh_run, self.ssh_variant.split("+")[0], timeout=120)
        if p.returncode != 0:
            return {"ok": False, "error": f"sshtarget {action}: " + (p.stderr or p.stdout).strip()[-300:]}
        if action != "rekey":
            return {"ok": True, "action": action}
        try:
            keys = self.bind_fingerprints("SSH_TARGET_FINGERPRINT_NEW")
        except ProvisionError as e:
            return {"ok": False, "error": str(e)}
        return {"ok": True, "action": "rekey", "key_types": [k for k, _, _ in keys]}

    def jump_action(self, action):
        """`target: {jump: <action>}`: the first bastion of the case's jump route stopped, started again (same addresses
        and host keys), its network dropped / restored, or new host keys (${SSH_JUMP_FINGERPRINT_NEW} bound to them)."""
        if action not in ("stop", "start", "cut", "heal", "rekey"):
            return {"ok": False, "error": f"unknown jump action {action!r}"}
        if not self.ssh_run or not self.ph.get("SSH_JUMP_ADDR"):
            return {"ok": False, "error": f"target: {{jump: {action}}} needs a per-case target behind a bastion"}
        p = self.sshtarget(*self.target_verb(action, jump=True), timeout=120)
        if p.returncode != 0:
            return {"ok": False, "error": f"sshtarget jump {action}: " + (p.stderr or p.stdout).strip()[-300:]}
        if action != "rekey":
            return {"ok": True, "action": f"jump {action}"}
        try:
            keys = self.bind_fingerprints("SSH_JUMP_FINGERPRINT_NEW")
        except ProvisionError as e:
            return {"ok": False, "error": str(e)}
        return {"ok": True, "action": "jump rekey", "key_types": [k for k, _, _ in keys]}

    def editor_commit(self):
        """The window's VS Code commit (its product.json), which names a server install's folder; "" when unknown."""
        try:
            with open(os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(CODE))), "resources", "app",
                                   "product.json")) as fh:
                return str(json.load(fh).get("commit") or "")
        except (OSError, ValueError):
            return ""

    def target_file(self, arg):
        """A `target_file` step (F-2413: a server install or a lock file seeded on the case's
        own SSH target): one file written (`text`, `mode`?), a folder made (`dir: true`, `mode`?) or a file or folder
        removed (`delete: true`), as the target's user, under its lab HOME or /tmp only; with `owner: root` (kit #495) a
        file directly in /tmp written or removed as root. ${EDITOR_COMMIT} is the window's VS Code commit."""
        if not self.ssh_run:
            return {"ok": False, "error": "target_file needs a per-case SSH target"}
        ph = dict(self.ph)
        if "${EDITOR_COMMIT}" in json.dumps(arg):
            ph["EDITOR_COMMIT"] = self.editor_commit()
            if not ph["EDITOR_COMMIT"]:
                return {"ok": False, "error": "target_file: ${EDITOR_COMMIT} unknown (no product.json)"}
        arg = caselib.subst(arg, ph)
        name, path, mode = self.ssh_variant.split("+")[0], arg["path"], arg.get("mode")
        root = arg.get("owner") == "root"   # kit #495 (F-2408): another user's file directly in /tmp
        if root and "text" in arg:
            p = self.sshtarget_input(arg["text"], "put-root", self.ssh_run, name, path, *([mode] if mode else []))
            action = "write as root"
        elif root:
            p, action = self.sshtarget("rm-root", self.ssh_run, name, path, timeout=60), "delete as root"
        elif "text" in arg:
            p = self.sshtarget_input(arg["text"], "put", self.ssh_run, name, path, *([mode] if mode else []))
            action = "write"
        elif arg.get("dir"):
            p, action = self.sshtarget("mkdir", self.ssh_run, name, path, *([mode] if mode else []), timeout=60), "mkdir"
        elif "lock" in arg:   # F-2413 AC-29: the file's flock held by another process on the target, or released
            p, action = self.sshtarget("lock", self.ssh_run, name, path, arg["lock"], timeout=90), "lock " + arg["lock"]
        elif "mtime" in arg:
            p, action = None, "mtime"
        else:
            p, action = self.sshtarget("rm", self.ssh_run, name, path, timeout=60), "delete"
        if p is not None and p.returncode != 0:
            return {"ok": False, "error": f"sshtarget {action}: " + (p.stderr or p.stdout).strip()[-300:]}
        out = {"ok": True, "action": action, "path": path}
        if "mtime" in arg:   # F-2413 AC-29/AC-30: modification times, so installs rank as the case says
            n, unit = re.fullmatch(r"-(\d+)([smhd])", arg["mtime"]).groups()   # schema.TARGET_MTIME checked it
            age = int(n) * {"s": 1, "m": 60, "h": 3600, "d": 86400}[unit]
            q = self.sshtarget("touch", self.ssh_run, name, path, str(age), timeout=60)
            if q.returncode != 0:
                return {"ok": False, "error": "sshtarget touch: " + (q.stderr or q.stdout).strip()[-300:]}
            out["mtime"] = arg["mtime"]
        return out

    def write_keybindings(self, path, bindings):
        """Append the case's {key, command, when?} entries to the slot's keybindings.json (a snapshot's own list stays
        first). A file that is not a plain JSON list (comments, say) is refused rather than rewritten."""
        merge = ("import json,os,sys; p=sys.argv[1]; d=json.load(open(p)) if os.path.exists(p) else []; "
                 "assert isinstance(d, list), 'not a list'; d += json.loads(sys.stdin.read()); "
                 "json.dump(d, open(p,'w'), indent=2)")
        p = self.sh(["python3", "-c", merge, path], input=json.dumps(bindings))
        if p.returncode != 0:
            raise ProvisionError("keybindings.json: the profile's file is not a plain JSON list: "
                                 + (p.stderr or p.stdout).strip()[-200:])

    def add_keybinding(self, binding):
        """A `keybinding` step: one user binding appended to the running window's
        keybindings.json, as a user's edit; VS Code reloads the file. A Windows host's slot gets the edited file."""
        b = caselib.subst(binding, self.ph)
        try:
            self.write_keybindings(f"{self.slot_dir}/user-data/User/keybindings.json", [b])
        except ProvisionError as e:
            return {"ok": False, "error": str(e)}
        if getattr(self, "lab_host", None):
            q = self.lab_host_cmd("put-keybindings", timeout=120)
            if q.returncode != 0:
                return {"ok": False, "error": "put-keybindings: " + (q.stderr or q.stdout).strip()[-300:]}
        return {"ok": True, "added": b}

    def url_handler_error(self):
        """Why the slot's window does not have the runner's recording shim as its URL handler (bin/lab-code's
        url_handler: xdg-open on its PATH, its BROWSER and its default handler), else None."""
        shim = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "shims", "xdg-open")
        try:
            with open(f"{self.slot_dir}/url-handler.json", encoding="utf-8") as f:
                got = json.load(f)
        except (OSError, ValueError):
            return "the window's launcher recorded no URL handler (url-handler.json)"
        wrong = [k for k in ("xdg-open", "BROWSER", "default") if (got or {}).get(k) != shim]
        if wrong or not os.access(shim, os.X_OK):
            return f"the window's URL handler is not the recording shim {shim} ({', '.join(wrong) or 'not executable'})"
        return None

    def client_listeners(self, holder=None, address=None):
        """The listening addresses and ports of this window's editor and every process below it, and of the ssh
        processes connected to the case's own SSH target wherever they run, with each holder's name (kit #289, K2),
        read from this machine's process and socket tables; with `holder`, that holder's only, and with `address`, those
        on that address only."""
        if self.remote:
            return {"error": "client_listeners: the window runs on another host, and its sockets are read on this one"}
        target = self.ph.get("SSH_TARGET_ADDR") if self.ssh_run else None
        return clientlisteners.window_listeners(f"{self.slot_dir}/user-data", target_address=target, holder=holder,
                                                lab_ports={LAB_DEBUGGING_PORT + int(self.slot)}, address=address)

    def read_user_settings(self, keys, scope="user"):
        """athena on kit #227 (item 3): the named keys of the slot profile's settings.json, as {key: value}, with a key
        the file lacks as absent ({"absent": [...]}); never the rest of the file; a file with comments is an error, as
        before (athena on #227). scope "machine" (F-2506): the same keys of the remote's
        Machine settings on the case's own SSH target (data/Machine/settings.json of its server data folder); a target
        with that file under more than one server folder is refused, never guessed."""
        if scope == "machine":
            if not self.ssh_variant or not getattr(self, "ssh_run", None):
                return {"error": "user_settings: scope machine needs the case's own SSH target"}
            p = self.sshtarget("machine-settings", self.ssh_run, self.ssh_variant.split("+")[0], timeout=120)
            if p.returncode != 0:
                return {"error": "machine settings: " + (p.stderr or p.stdout).strip()[-200:]}
            files = json.loads(p.stdout.strip().splitlines()[-1]).get("files") or []
            if not files:
                return {"exists": False}
            if len(files) > 1:
                return {"error": "machine settings: under " + ", ".join(sorted(f["server"] for f in files))
                                 + " on the target; the case can't say which"}
            text = files[0]["text"]
        else:
            p = self.sh(["cat", f"{self.slot_dir}/user-data/User/settings.json"])
            if p.returncode != 0:
                return {"error": "settings.json: " + (p.stderr or "missing").strip()[-200:]}
            text = p.stdout
        try:
            data = json.loads(text or "{}")
        except ValueError:
            return {"error": "settings.json is not plain JSON"}
        if not isinstance(data, dict):
            return {"error": "settings.json is not an object"}
        out = {"values": {k: data[k] for k in keys if k in data}}
        if any(k not in data for k in keys):
            out["absent"] = [k for k in keys if k not in data]
        return out

    def free_client_ports(self):
        """`client_ports: free` (kit #289, F-2104 AC-16): ends the case's client port holder, so every port it held is
        unbound from here to the case's end; each keeps its ${PORT_<NAME>}. Fails when a port is still bound after it."""
        planned = getattr(self, "client_ports", None)
        if not planned:
            return {"ok": False, "error": "client_ports: free needs the case's own fixture.client_ports"}
        clientports.stop(caselib.SLOTS_DIR, self.slot)
        left = clientports.still_held(planned)
        if left:
            return {"ok": False, "error": "client_ports: free: still bound after the holder ended: " + ", ".join(left)}
        return {"ok": True, "freed": [clientports.placeholder(p["name"]) for p in planned if p["kind"] in clientports.PLACES]}

    def provision_client_ports(self, ports):
        """fixture.client_ports (kit #289, K1): the ports on this machine, each bound as ${PORT_<NAME>}, held by a
        detached holder until teardown. Checked first (the slot's range, the ephemeral range, ::1, a privileged port that
        refuses): a port that can't be made here ends the provisioning, with the reason, before anything listens."""
        if self.remote:
            raise ProvisionError("fixture.client_ports: the ports are made on this machine, and this run's window is not")
        try:
            planned = clientports.plan(ports, self.slot)
            clientports.start(planned, caselib.SLOTS_DIR, self.slot, self.run_id)
        except clientports.PortError as e:
            raise ProvisionError(f"fixture.client_ports: {e}")
        self.client_ports = planned
        self.ph.update(clientports.placeholders(planned))
        self.step("client-ports", ports={p["name"]: p["kind"] for p in planned})

    # fixture.oci_registry (F-0805 AC-2/3/17, a template with several optionalPaths entries;
    # F-0810 AC-38, a Feature in a registry that requires a login): the kit's read-only registry of lab templates and
    # Features (kit/fixtures/oci-registry), for this run's window only, at localhost:${PORT_REGISTRY} (a `localhost`
    # registry is reached over plain HTTP). `login: true` makes every request need the run's own throwaway login;
    # `credentials` says what the window's Docker configuration (the run's private HOME, ~/.docker/config.json) holds for
    # it: `config` (the default with a login) the right login, `wrong` a wrong password, `none` nothing.
    OCI_CREDENTIALS = ("config", "wrong", "none")

    def oci_registry_port(self):
        return 18200 + self.slot

    def oci_registry_dir(self):
        return f"{caselib.ISO}/{self.fid}/oci-registry"   # the run's own folder; no case placeholder names it

    def oci_registry_pidfile(self):
        return f"{caselib.SLOTS_DIR}/oci-registry-{self.slot}.pid"   # beside the slot (the slot's folder is made per case)

    def stop_oci_registry(self, pid=None):
        """End the slot's registry process (this run's, or one an earlier run of the slot left behind)."""
        import signal
        pf = self.oci_registry_pidfile()
        try:
            pid = pid or int(open(pf).read().strip())
            if "oci-registry" in open(f"/proc/{pid}/cmdline", "rb").read().decode(errors="replace"):
                os.kill(pid, signal.SIGTERM)
                for _ in range(50):
                    if not os.path.exists(f"/proc/{pid}"):
                        break
                    time.sleep(0.1)
        except (OSError, ValueError):
            pass
        try:
            os.remove(pf)
        except OSError:
            pass

    def provision_oci_registry(self, spec):
        if getattr(self, "lab_host", None) or self.remote:
            raise ProvisionError("fixture.oci_registry: only for a window on the recording machine")
        spec = spec or {}
        cred = spec.get("credentials", "config" if spec.get("login") else "none")
        self.stop_oci_registry()
        d = self.oci_registry_dir()
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d, mode=0o700)
        login = None
        if spec.get("login"):
            import secrets
            login = {"user": "lab", "password": secrets.token_urlsafe(24)}   # the run's own; never in a log or transcript
            fd = os.open(f"{d}/auth.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as f:
                json.dump(login, f)
        if cred != "none":
            home = self.env.get("LAB_HOME")
            if not home:
                raise ProvisionError("fixture.oci_registry: credentials need the run's private HOME (home: private)")
            path = f"{home}/.docker/config.json"
            try:
                conf = json.load(open(path))
            except (OSError, ValueError):
                conf = {}
            pw = login["password"] if cred == "config" else "wrong-" + login["password"][:6]
            conf.setdefault("auths", {})[f"localhost:{self.oci_registry_port()}"] = {
                "auth": base64.b64encode(f"{login['user']}:{pw}".encode()).decode()}
            os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
            fd = os.open(path + ".encode-tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w") as f:
                json.dump(conf, f, indent=2)
            os.replace(path + ".encode-tmp", path)
        prog = os.path.join(caselib.kitlib.KIT, "kit", "fixtures", "oci-registry", "oci-registry")
        self.oci_proc = subprocess.Popen(["python3", prog, d, str(self.oci_registry_port())], stdin=subprocess.DEVNULL,
                                         stdout=subprocess.DEVNULL, stderr=open(f"{d}/registry.log", "w"),
                                         start_new_session=True)
        with open(self.oci_registry_pidfile(), "w") as f:
            f.write(str(self.oci_proc.pid))
        for _ in range(50):
            if os.path.exists(f"{d}/ready") or self.oci_proc.poll() is not None:
                break
            time.sleep(0.2)
        if not os.path.exists(f"{d}/ready"):
            err = open(f"{d}/registry.log").read().strip()[-300:]
            raise ProvisionError(f"fixture.oci_registry: the registry did not start on port {self.oci_registry_port()}: {err}")
        self.step("oci-registry", port=self.oci_registry_port(), login=bool(login), credentials=cred)

    # fixture.http_stub (F-0503, a server download that fails with 404, a truncated or a
    # stalled body, ...): the kit's HTTP stub (kit/fixtures/http-stub) for this run's window only, at ${HTTP_STUB_URL}.
    # It serves no real file; the first path segment picks the failure. On a machine with the lab's Docker bridge it
    # listens on the bridge's address too (STUB_BRIDGE: the address the Git fixtures use), which the window and the case's
    # containers (through the private daemon) both reach; ${HTTP_STUB_URL} names that address there, 127.0.0.1 elsewhere.
    STUB_BRIDGE = "172.17.0.1"

    def http_stub_port(self):
        return 18400 + self.slot

    def http_stub_address(self):
        if getattr(self, "_stub_addr", None) is None:
            p = subprocess.run(["ip", "-4", "-o", "addr", "show"], capture_output=True, text=True)
            self._stub_addr = self.STUB_BRIDGE if re.search(r"\binet " + re.escape(self.STUB_BRIDGE) + r"/", p.stdout) \
                else "127.0.0.1"
        return self._stub_addr

    def http_stub_dir(self):
        return f"{caselib.ISO}/{self.fid}/http-stub"   # the run's own folder; no case placeholder names it

    def http_stub_pidfile(self):
        return f"{caselib.SLOTS_DIR}/http-stub-{self.slot}.pid"

    def stop_http_stub(self, pid=None):
        """End the slot's stub process (this run's, or one an earlier run of the slot left behind)."""
        import signal
        pf = self.http_stub_pidfile()
        try:
            pid = pid or int(open(pf).read().strip())
            if "http-stub" in open(f"/proc/{pid}/cmdline", "rb").read().decode(errors="replace"):
                os.kill(pid, signal.SIGTERM)
                for _ in range(50):
                    if not os.path.exists(f"/proc/{pid}"):
                        break
                    time.sleep(0.1)
        except (OSError, ValueError):
            pass
        try:
            os.remove(pf)
        except OSError:
            pass

    def provision_http_stub(self):
        if getattr(self, "lab_host", None) or self.remote:
            raise ProvisionError("fixture.http_stub: only for a window on the recording machine")
        self.stop_http_stub()
        d = self.http_stub_dir()
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d, mode=0o700)
        addrs = ["127.0.0.1"] + ([self.STUB_BRIDGE] if self.http_stub_address() == self.STUB_BRIDGE else [])
        prog = os.path.join(caselib.kitlib.KIT, "kit", "fixtures", "http-stub", "http-stub")
        self.stub_proc = subprocess.Popen(["python3", prog, d, str(self.http_stub_port()), *addrs], stdin=subprocess.DEVNULL,
                                          stdout=subprocess.DEVNULL, stderr=open(f"{d}/stub.log", "w"),
                                          start_new_session=True)
        with open(self.http_stub_pidfile(), "w") as f:
            f.write(str(self.stub_proc.pid))
        for _ in range(50):
            if os.path.exists(f"{d}/ready") or self.stub_proc.poll() is not None:
                break
            time.sleep(0.2)
        if not os.path.exists(f"{d}/ready"):
            err = open(f"{d}/stub.log").read().strip()[-300:]
            raise ProvisionError(f"fixture.http_stub: the stub did not start on port {self.http_stub_port()}: {err}")
        self.step("http-stub", port=self.http_stub_port(), addresses=addrs)

    # fixture.wayland (F-1008, Dev Containers' Wayland forwarding): the run's own Wayland
    # socket (kit/fixtures/wayland-stub), wayland-0 in the run's own 0700 folder, which the window gets as
    # XDG_RUNTIME_DIR with WAYLAND_DISPLAY=wayland-0 (lab-code's LAB_WAYLAND_DIR); the window draws on its X display.
    # The folder is short and outside the lab workspaces, like a desktop's /run/user/<uid>: the extension makes its own
    # sockets in XDG_RUNTIME_DIR (a folder under the workspaces made them longer than a socket path may be: listen
    # EINVAL), and the run's private daemon sees it no more than it sees a desktop's runtime folder.
    def wayland_dir(self):
        return f"/tmp/labxdg-{os.getuid()}-{self.fid}"

    def wayland_pidfile(self):
        return f"{caselib.SLOTS_DIR}/wayland-stub-{self.slot}.pid"

    def stop_wayland(self, pid=None):
        """End the slot's stub process (this run's, or one an earlier run of the slot left behind)."""
        import signal
        pf = self.wayland_pidfile()
        try:
            pid = pid or int(open(pf).read().strip())
            if "wayland-stub" in open(f"/proc/{pid}/cmdline", "rb").read().decode(errors="replace"):
                os.kill(pid, signal.SIGTERM)
                for _ in range(50):
                    if not os.path.exists(f"/proc/{pid}"):
                        break
                    time.sleep(0.1)
        except (OSError, ValueError):
            pass
        try:
            os.remove(pf)
        except OSError:
            pass

    def provision_wayland(self):
        if getattr(self, "lab_host", None) or self.remote:
            raise ProvisionError("fixture.wayland: only for a window on the recording machine")
        d = self.wayland_dir()
        bad = labiso.socket_path_refusal(f"{d}/vscode-remote-containers-00000000-0000-0000-0000-000000000000.sock")
        if bad:
            raise ProvisionError(f"fixture.wayland: {bad}")
        self.stop_wayland()
        if os.path.lexists(d) and (os.path.islink(d) or os.lstat(d).st_uid != os.getuid()):
            raise ProvisionError(f"fixture.wayland: {d} exists and is not this account's own folder")
        shutil.rmtree(d, ignore_errors=True)
        os.mkdir(d, 0o700)   # /tmp is shared: made here, by this account, 0700, never one found there
        os.chmod(d, 0o700)
        prog = os.path.join(caselib.kitlib.KIT, "kit", "fixtures", "wayland-stub", "wayland-stub")
        self.wayland_proc = subprocess.Popen(["python3", prog, d], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                             stderr=subprocess.DEVNULL, start_new_session=True)
        with open(self.wayland_pidfile(), "w") as f:
            f.write(str(self.wayland_proc.pid))
        for _ in range(50):
            if os.path.exists(f"{d}/ready") or self.wayland_proc.poll() is not None:
                break
            time.sleep(0.1)
        if not os.path.exists(f"{d}/ready"):
            raise ProvisionError("fixture.wayland: the Wayland stub did not start")
        os.remove(f"{d}/ready")   # the folder holds the socket only (and VS Code's own sockets once the window starts)
        self.step("wayland", display="wayland-0")

    def provision_settings(self, settings_path, fx):
        """Step 4's user settings and keybindings, over the profile snapshot just unpacked into the slot; returns the
        settings written now (the target-keyed rest waits in self.late_settings)."""
        # a setting that names the per-case target (${SSH_HOST}, ${SSH_TARGET_ADDR}, in its key or value) waits for the
        # target, step 8 (F-2409: written here it kept the literal placeholder and matched no host)
        now, self.late_settings = split_target_settings(
            dict(self.editor_env.get("settings") or {}, **(fx.get("settings") or {})), bool(self.ssh_variant))
        extra = caselib.subst(now, self.ph)
        self.write_settings(settings_path, extra, snapshot=True)
        # the identity's settings (remote#3767) go in first in rank: each only where the snapshot, the profile and the
        # case (now or after the target) set no value, and recorded with the run, since a replay never compares them
        identity = {k: v for k, v in reimplementation_settings().items() if k not in self.late_settings}
        if identity:
            self.info["identity_settings"] = self.write_identity_settings(settings_path, identity)
        if fx.get("default_title"):   # athena on #227 item 6: the editor's default title, whatever the snapshot set
            res = self.merge_settings({"window.title": None})
            if not res["ok"]:
                raise ProvisionError(f"fixture.default_title: removing window.title failed: {res['error']}")
        # athena on kit #218: the case's bindings, after the snapshot's own; one whose args name the per-case target
        # (`{host: ${SSH_HOST}}`, F-2302 AC-27) waits for it, step 8, as a setting would
        kbs = fx.get("keybindings") or []
        late = [kb for kb in kbs if self.ssh_variant and names_target(json.dumps(kb))]
        self.late_keybindings = late
        if [kb for kb in kbs if kb not in late]:
            self.write_keybindings(f"{self.slot_dir}/user-data/User/keybindings.json",
                                   caselib.subst([kb for kb in kbs if kb not in late], self.ph))
        return extra

    def write_settings(self, path, values, snapshot=False):
        """Merge values into the slot's settings.json. With snapshot=True (step 4, over the editor fixture's snapshot) a
        snapshot's remote.SSH.configFile (a path on the machine that captured it) is dropped first: the window uses the
        SSH config of its own HOME unless the profile or the case sets the key (to a ${HOME} path). A later write keeps
        it (F-2409: the step-8 write of target-keyed settings dropped the case's own configFile)."""
        drop = "d.pop('remote.SSH.configFile', None); " if snapshot else ""
        merge = ("import json,sys; p=sys.argv[1]; d=json.load(open(p)); " + drop +
                 "d.update(json.loads(sys.stdin.read())); json.dump(d, open(p,'w'), indent=2)")
        self.sh(["python3", "-c", merge, path], input=json.dumps(values), check=True)

    def write_identity_settings(self, path, values):
        """The identity's settings into the slot's settings.json, each only where the file holds no value for its key;
        returns the ones written, {key: value}."""
        merge = ("import json,sys; p=sys.argv[1]; d=json.load(open(p)); v=json.loads(sys.stdin.read()); "
                 "a={k: x for k, x in v.items() if k not in d}; d.update(a); json.dump(d, open(p,'w'), indent=2); "
                 "print(json.dumps(a))")
        return json.loads(self.sh(["python3", "-c", merge, path], input=json.dumps(values), check=True).stdout)

    def provision_global_state(self):
        """The identity's global state (remote#3767), over the profile snapshot and before the editor starts: its entries
        go into the record the editor keeps for the extension under test, and their keys are recorded with the run. A
        wait fails at once on its dialog (record.py)."""
        self.global_state = reimplementation_global_state()
        if self.global_state:
            self.write_global_state(f"{self.slot_dir}/user-data/User/globalStorage/state.vscdb",
                                    self.global_state["extension"], self.global_state["entries"])
            self.info["global_state"] = sorted(self.global_state["entries"])

    def write_global_state(self, path, extension, entries):
        """Merge `entries` into the record the editor keeps for `extension` in the state database at `path`, which is
        made when the snapshot has none; an entry replaces the record's own of the same key."""
        merge = ("import json,os,sqlite3,sys; p,x=sys.argv[1:3]; v=json.loads(sys.stdin.read()); "
                 "os.makedirs(os.path.dirname(p),exist_ok=True); db=sqlite3.connect(p); "
                 "db.execute('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)'); "
                 "r=db.execute('SELECT value FROM ItemTable WHERE key = ?',(x,)).fetchone(); d=json.loads(r[0]) if r else {}; "
                 "d.update(v); db.execute('INSERT INTO ItemTable (key, value) VALUES (?, ?)',(x,json.dumps(d))); "
                 "db.commit(); db.close()")
        self.sh(["python3", "-c", merge, path, extension], input=json.dumps(entries), check=True)

    def provision_window_size(self):
        """ENCODE_WINDOW_SIZE (remote#4630), over the profile snapshot and before the editor starts: its windows open at
        the size the recordings' windows had (with_window_size), which is recorded with the run. Unset, the snapshot's
        own window state stays."""
        size = window_size_of(os.environ.get("ENCODE_WINDOW_SIZE"))
        if not size:
            return
        path = f"{self.slot_dir}/user-data/User/globalStorage/storage.json"
        stored = {}
        if os.path.exists(path):
            with open(path, encoding="utf-8") as fh:
                stored = json.load(fh)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(with_window_size(stored, *size), indent=1))
        self.info["window_size"] = "x".join(str(side) for side in size)

    def workspace_fixture(self, fx):
        """Extract the case's workspace fixture (fixture.workspace_fixture, pinned <name>@<sha12>) into the case folder:
        every member, or the ones fixture.workspace_paths selects. Returns <name>@<sha12> of the build used."""
        name, sha12 = fixture.parse_ref(fx.get("workspace_fixture"))
        if not name:
            return None
        e = fixture.resolve_pin("workspace", name, sha12)
        if not e:
            raise ProvisionError(f"workspace fixture {name}@{sha12} is not in the catalogue")
        if verified_sha256(fixture.fixture_file(e)) != e["sha256"]:
            raise ProvisionError(f"{e['file']}: hash differs from the catalogue (fixture.py verify)")
        try:
            fixture.extract_workspace(e, self.ws, fx.get("workspace_paths"))
        except (RuntimeError, OSError, tarfile.TarError) as err:
            raise ProvisionError(f"workspace fixture: {err}")
        return f"{e['name']}@{e['sha256'][:12]}"

    def apply_modes(self, modes):
        """chmod the case's files and folders (fixture.modes: path -> octal string), never through a link."""
        if not modes:
            return
        done = {}
        for rel, mode in sorted(modes.items(), key=lambda kv: -len(kv[0])):   # deepest first: a folder may lose x
            path = os.path.normpath(os.path.join(self.ws, rel))
            if os.path.islink(path) or not os.path.lexists(path):
                raise ProvisionError(f"fixture.modes: {rel} is {'a link' if os.path.islink(path) else 'not in the case folder'}")
            os.chmod(path, int(mode, 8))
            done[rel] = mode
        self.step("modes", modes=done)

    def make_container(self, c):
        name, state = c["name"], c.get("state", "running")
        self.docker.run(["rm", "-f", name])
        if state == "absent":
            return
        args = ["run", "-d", "--name", name, "--label", f"encode.case={self.case['id']}"]
        for k, val in caselib.subst(c.get("labels") or {}, self.ph).items():
            args += ["--label", f"{k}={val}"]
        cmd = c.get("command") or (["true"] if state == "exited" else ["sleep", "infinity"])
        self.docker.run(args + [c["image"]] + [str(x) for x in cmd], check=True)
        if state == "exited":
            self.docker.run(["wait", name], timeout=120)
        elif state == "paused":
            self.docker.run(["pause", name], check=True)

    def extension_action(self, sess, arg):
        """`extension: {<action>: <placeholder>}` (F-2007, F-2004): the lab's `extension` verb on that extension in the
        window under test, which keeps running. install takes the pinned version where the room pins one (Install
        Specific Version...), else the gallery's current release. The page's id is kept for the extension_page
        observation (an extension that is not installed may show none)."""
        action, ref = next(iter(arg.items()))
        ext_id = caselib.subst(ref, self.ph)
        if caselib.PLACEHOLDER.search(ext_id) or not ext_id:
            return {"ok": False, "error": f"{ref}: this run has no such extension"}
        o = {"action": action, "id": ext_id}
        if action == "install" and self.ext_pins.get(ext_id.lower()):
            o["version"] = self.ext_pins[ext_id.lower()]
        sess.extension_page_id = ext_id
        return sess.act("extension", json.dumps(o), timeout=300)

    # a per-run SSH target (kit #170)
    def sshtarget_env(self):
        """The plugin's environment: the run's private HOME, and where the plugin keeps its state."""
        return dict(driver.BASE_ENV, LAB_HOME=self.home, ENCODE_ROOT=caselib.ROOT, ENCODE_SLOTS_DIR=caselib.SLOTS_DIR,
                    ENCODE_WORKSPACES=caselib.WS_BASE)

    def sshtarget(self, *args, timeout=300):
        env = dict(self.sshtarget_env(), SSHTARGET_INSTALLER=self.installer())
        return subprocess.run([*sshtarget_program(), *args], capture_output=True, text=True, timeout=timeout, env=env)

    def sshtarget_input(self, text, *args, timeout=120):
        """sshtarget with `text` on its stdin (`put`)."""
        return subprocess.run([*sshtarget_program(), *args], input=text, capture_output=True, text=True,
                              timeout=timeout, env=self.sshtarget_env())

    def installer(self):
        """What would install a server from this run (athena on kit #216), for the `preinstalled` image's label:
        ext=<id>@<version>,editor=<product>@<commit>,kit=<head>; empty when a part is unknown (sshtarget then refuses a
        preinstalled target and a commit rather than guess)."""
        ext_id, ext_ver = self.under_test()
        try:
            with open(os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(CODE))), "resources", "app",
                                   "product.json")) as fh:
                product = json.load(fh)
        except (OSError, ValueError):
            product = {}
        head = ""   # the runner names no kit head: it makes no `preinstalled` target (remote-oss/remote#3792)
        parts = (ext_id, ext_ver, product.get("applicationName"), product.get("commit"), head)
        return "ext={}@{},editor={}@{},kit={}".format(*parts) if all(parts) else ""

    def under_test(self):
        """The extension under test: its id and installed version in this run (version None before the install)."""
        ref = fixture.normalize.identity_config()["reimplementation"]["extension_id"].lower()
        hit = next((e.split("@", 1) for e in self.info.get("extensions", []) if e.split("@", 1)[0].lower() == ref), None)
        return (hit[0], hit[1]) if hit else (ref, None)

    def target_files(self, path):
        """`sshtarget files` on the case's own target (athena on #218, item 3): names, types, sizes, executable names."""
        p = self.sshtarget("files", self.ssh_run, self.ssh_variant.split("+")[0], path, timeout=120)
        if p.returncode != 0:
            return {"error": "sshtarget files: " + (p.stderr or p.stdout).strip()[-300:]}
        try:
            return json.loads(p.stdout)
        except ValueError:
            return {"error": "sshtarget files: unreadable output"}

    def target_logins(self):
        """`sshtarget logins` on the case's own target (kit #289, K3): the number of logins its sshd accepted so far."""
        p = self.sshtarget("logins", self.ssh_run, self.ssh_variant.split("+")[0], timeout=60)
        if p.returncode != 0 or not p.stdout.strip().isdigit():
            return {"error": "sshtarget logins: " + (p.stderr or p.stdout).strip()[-300:]}
        return int(p.stdout.strip())

    def provision_ssh_target(self):
        """The case's own SSH target (sshtarget up <run> <slot> <variant>) and its throwaway agent (R-26: the window gets
        only the run's key). The alias becomes the window's SSH host (${SSH_HOST}); its address ${SSH_TARGET_ADDR}."""
        if self.remote:
            raise ProvisionError("a per-run SSH target runs on this machine's lab only")
        if not self.env.get("LAB_HOME"):
            raise ProvisionError("a per-run SSH target needs the run's private HOME (its keys and config live there)")
        # the case workspace, mounted at the same path (R-103 follow-up): the window opens it there as on the shared host
        args = ["up", self.ssh_run, str(self.slot), self.ssh_variant, "--workspace", self.ws]
        if getattr(self, "target_docker_sock", None):   # kit #447: the run's engine as the target's Docker
            args += ["--docker-socket", self.target_docker_sock]
        fx = self.case.get("fixture") or {}
        chal = fx.get("challenges")
        with tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8") as fh, \
                tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8") as oh:
            if chal:   # athena on #218: the case's challenge texts reach sshtarget as data in a file
                json.dump(chal, fh, ensure_ascii=False)
                fh.flush()
                args += ["--challenges", fh.name]
            if fx.get("ssh_options"):   # K4 (kit #289): the case's options with its client ports; sshtarget checks them
                json.dump({"options": caselib.subst(fx["ssh_options"], self.ph),
                           "ports": [p["port"] for p in getattr(self, "client_ports", None) or []]}, oh)
                oh.flush()
                args += ["--host-options", oh.name]
            p = self.sshtarget(*args)
        if p.returncode != 0:
            raise ProvisionError(f"sshtarget up {self.ssh_variant}: " + (p.stderr or p.stdout).strip()[-400:])
        out = dict(l.split("=", 1) for l in p.stdout.splitlines() if "=" in l)
        # the target's lab password and key passphrase (athena on #209): into the run's private map, never into run.ph,
        # the environment or a log; the up output is not repeated anywhere
        for key, name in (("_PASSWORD", "SSH_PASSWORD"), ("_PASSPHRASE", "SSH_PASSPHRASE"),
                          ("_PASSWORD_NEW", "SSH_PASSWORD_NEW")):
            value = next((v for k, v in out.items() if k.endswith(key)), None)
            if value:
                self.secrets[name] = value
        for k, v in out.items():   # `challenges`: one answer per challenge, ${SSH_ANSWER_<n>}
            m = re.search(r"_ANSWER_(\d+)$", k)
            if m and v:
                self.secrets[f"SSH_ANSWER_{m.group(1)}"] = v
        if "otp" in self.ssh_variant.split("+"):
            self.secrets["SSH_OTP"] = OTP   # computed at the type step, with time to spare (otp_now)
        # a jumppw / jumpotp bastion's own password and code (2026-12-03, F-2310), kept like the target's
        jpw = next((v for k, v in out.items() if k.endswith("_JUMPPASSWORD")), None)
        if jpw:
            self.secrets["SSH_JUMP_PASSWORD"] = jpw
        if "jumpotp" in self.ssh_variant.split("+"):
            self.secrets["SSH_JUMP_OTP"] = OTP
        jaddr = next((v for k, v in out.items() if k.endswith("_JUMPADDR")), None)
        jport = next((v for k, v in out.items() if k.endswith("_JUMPPORT")), None)
        ident = next((v for k, v in out.items() if k.endswith("_IDENTITY")), None)
        if ident and re.fullmatch(r"~/\.ssh/[A-Za-z0-9._+-]+", ident):   # ${SSH_IDENTITY}: the run's client key file
            self.ph["SSH_IDENTITY"] = ident
        kh = next((v for k, v in out.items() if k.endswith("_KNOWN_HOSTS")), None)
        if kh and re.fullmatch(r"~/\.ssh/[A-Za-z0-9._+-]+", kh):   # ${SSH_KNOWN_HOSTS}: the run's own known hosts file
            self.ph["SSH_KNOWN_HOSTS"] = kh
        alias = next((v for k, v in out.items() if k.endswith("_ALIAS")), None)
        addr = next((v for k, v in out.items() if k.endswith("_HOST")), None)
        if not alias:
            raise ProvisionError("sshtarget up printed no alias (its output is not repeated: it may hold the lab password)")
        a = self.sshtarget("agent", self.ssh_run, timeout=60)
        sock = a.stdout.strip().rpartition("SSH_AUTH_SOCK=")[2]
        if a.returncode != 0 or not sock:
            raise ProvisionError("sshtarget agent: " + (a.stderr or a.stdout).strip()[-300:])
        self.ssh_host, self.ssh_agent = alias, sock
        self.set_ssh_host(alias)
        if addr:
            self.ph["SSH_TARGET_ADDR"] = addr
        if jaddr:   # ${SSH_JUMP_ADDR} / ${SSH_JUMP_PORT}: the first bastion, where the client dials it
            self.ph["SSH_JUMP_ADDR"], self.ph["SSH_JUMP_PORT"] = jaddr, jport or "22"
            self.bind_fingerprints("SSH_JUMP_FINGERPRINT")
        # every OpenSSH per-case target binds its fingerprints, so a host-key case's first recording (no placeholder in it
        # yet) records the placeholder, not a key new every run (athena on #198). hostkeys reads them on every route; a
        # dropbear target has none before a connection: unbound, unless the case names a fingerprint or rekeys
        try:
            self.bind_fingerprints("SSH_TARGET_FINGERPRINT")
        except ProvisionError as e:
            if uses_fingerprints(self.case):
                raise
            self.step("fingerprints-unbound", reason=str(e)[-200:])
        record = {k.lower(): next((v for key, v in out.items() if key.endswith(f"_{k}")), None)
                  for k in ("IMAGE", "IMAGE_BASE", "SSHD", "NETWORK")}
        self.step("ssh-target", run=self.ssh_run, variant=self.ssh_variant, alias=alias,
                  **{k: v for k, v in record.items() if v})

    def case_window_env(self):
        """The case's own window variables: fixture.env, then each `restart: {env: ...}` so far (a later value wins, null
        unsets). Names the room allows ([lab] window_env); a path only inside the case workspace or the run's lab HOME,
        refused before the window starts. Handed to the window through lab-code's LAB_PASSENV."""
        env = dict((self.case.get("fixture") or {}).get("env") or {})
        for k, v in (getattr(self, "env_overlay", None) or {}).items():
            env.pop(k, None) if v is None else env.__setitem__(k, v)
        try:
            case_env = caselib.window_env_values(env, self.ws, self.env.get("LAB_HOME"))
        except ValueError as e:
            raise ProvisionError(str(e))
        bad = caselib.window_env_errors(case_env)
        if bad:
            raise ProvisionError("; ".join(bad))
        return case_env

    # a user's own SSH_ASKPASS program (F-2309, remote.SSH.externalSSH_ASKPASS; operator, 2026-12-03)
    ASKPASS_VALUES = ("program", "missing", "empty", "space")

    def user_askpass_dir(self):
        return f"{caselib.ISO}/{self.fid}/user-askpass"   # the run's own folder; no case placeholder names it

    def user_askpass_env(self):
        """fixture.user_askpass: the kit's askpass program (kit/fixtures/user-askpass) in the run's private folder with
        the case's plan and the run's target secrets (0600), and SSH_ASKPASS / SSH_ASKPASS_REQUIRE for the window. The
        kit sets these two names itself: a case never names a program, a path or a credential."""
        ua = (self.case.get("fixture") or {}).get("user_askpass")
        if ua is None:   # `user_askpass: {}` is the defaults: the program, answering right
            return {}
        if getattr(self, "lab_host", None) or self.remote:
            raise ProvisionError("fixture.user_askpass: only for a window on the recording machine")
        d = self.user_askpass_dir()
        if not getattr(self, "askpass_ready", False):   # this run's first window: never a killed run's folder
            shutil.rmtree(d, ignore_errors=True)
            os.makedirs(d, mode=0o700)
            self.askpass_ready = True
            shutil.copy(os.path.join(caselib.kitlib.KIT, "kit", "fixtures", "user-askpass", "askpass"), f"{d}/askpass")
            os.chmod(f"{d}/askpass", 0o700)
            fd = os.open(f"{d}/answers.json", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w") as f:
                json.dump({k: v for k, v in self.secrets.items() if k in ("SSH_PASSWORD", "SSH_PASSPHRASE")
                           and isinstance(v, str)}, f)
            open(f"{d}/calls.jsonl", "w").close()
            self.askpass_plan({k: v for k, v in ua.items() if k in ("password", "passphrase", "hostkey", "delay")},
                              replace=True)
        value = {"program": f"{d}/askpass", "missing": f"{d}/no-such-askpass", "empty": "", "space": " "}[
            ua.get("value", "program")]
        env = {"SSH_ASKPASS": value}
        if ua.get("require"):
            env["SSH_ASKPASS_REQUIRE"] = ua["require"]
        return env

    def askpass_plan(self, changes, replace=False):
        """The program's plan.json: what it answers per question kind (the case's `askpass` step changes it mid-case)."""
        path = f"{self.user_askpass_dir()}/plan.json"
        if not os.path.exists(os.path.dirname(path)):
            return {"ok": False, "error": "askpass: the case has no fixture.user_askpass"}
        plan = {} if replace else json.load(open(path))
        plan.update(changes)
        tmp = path + ".tmp"
        with open(tmp, "w") as f:
            json.dump(plan, f)
        os.replace(tmp, path)
        return {"ok": True, "plan": plan}

    def askpass_calls(self):
        """The askpass_calls observation: each call of the user's program so far, in order: the question's kind and
        whether DISPLAY, WAYLAND_DISPLAY and SSH_ASKPASS_REQUIRE were set. Never a question's text or an answer."""
        try:
            lines = open(f"{self.user_askpass_dir()}/calls.jsonl").read().splitlines()
        except OSError as e:
            return {"error": f"askpass_calls: {e.strerror}"}
        return {"calls": [json.loads(x) for x in lines if x.strip()]}

    def start_window(self, mode="start"):
        folder = [] if (self.case.get("fixture") or {}).get("workspace", "folder") == "empty-window" else [self.ws]
        env = {"LAB_SLOT": str(self.slot)}
        for k in ("LAB_DOCKER_SOCK", "LAB_HOME"):
            if self.env.get(k):
                env[k] = self.env[k]
        if getattr(self, "temp_root", "first") != "first":   # `restart: {temp_root: second}` (F-0410 AC-28)
            env["LAB_TMP_ROOT"] = self.temp_root
        if getattr(self, "wayland_proc", None):   # fixture.wayland: the run's own Wayland socket (lab-code's LAB_WAYLAND_DIR)
            env["LAB_WAYLAND_DIR"] = self.wayland_dir()
        case_env = self.case_window_env()
        case_env.update(self.user_askpass_env())   # F-2309: the kit's own SSH_ASKPASS names, never a case's
        gallery_args = []
        if self.gallery_filter_needed():   # F-2007 7.E3: the window accepts the run's gallery filter
            gallery_args, gallery_env = self.gallery_filter_start()
            case_env.update(gallery_env)
        env.update(case_env)
        if case_env:
            env["LAB_PASSENV"] = " ".join(sorted(case_env))
        if case_env:
            self.step("window-env", names=sorted(case_env))
        locale, packs, via = None, [], "flag"
        if self.case.get("locale"):   # kit #328: lab-code readies the slot's packs and starts the window in the language
            import langpack
            try:
                locale, packs, via = langpack.spec(self.case["locale"])
            except langpack.LangpackError as e:
                raise ProvisionError(str(e))
            env["LAB_LOCALE"] = locale
            if packs != [locale] or via != "flag":   # kit #426: a regional form, no pack, or two packs through argv.json
                env.update(LAB_LOCALE_PACKS=",".join(packs) or "none", LAB_LOCALE_VIA=via)
                self.step("window-locale", locale=locale, packs=packs, via=via)
            else:
                self.step("window-locale", locale=locale)
        if self.ssh_host:
            # an SSH window on the case folder (an empty SSH window without one); its ssh authenticates with the
            # slot's lab agent (the throwaway lab key), never the recorder's own agent. With window_start: local the
            # window opens the folder here and the case's steps connect; the agent is the same either way
            if getattr(self, "wsl_over_ssh", False):   # kit #499: a Windows account over SSH
                if mode == "start":
                    self.wsl_over_ssh_prepare()
                if not self.local_start:   # the case folder is a path on this machine, not on the target: an empty window
                    folder = []
            if not self.local_start:
                folder = [f"--remote=ssh-remote+{self.window_host_value()}"] + folder
            if self.ssh_agent:   # a per-run target: the run's own agent (a socket under LAB_HOME, which lab-code keeps)
                env["SSH_AUTH_SOCK"] = self.ssh_agent
            else:
                env["LAB_AGENT"] = "lab"
        self.window_env = dict(env)
        p = subprocess.run([caselib.LAB_CODE, mode, *folder], capture_output=True, text=True, timeout=300,
                           env=dict(driver.BASE_ENV, **env))
        self.step("window" if mode == "start" else "window-restart", exit=p.returncode, output=(p.stdout + p.stderr).strip()[-400:])
        if p.returncode != 0:
            raise ProvisionError("window did not start: " + (p.stderr or p.stdout).strip()[-400:])

    def ready(self, session, timeout=120, label="ready"):
        """The window answers and shows its folder (or any title for an empty window), then the screen is quiet. An
        SSH window first connects: its title names the host ([SSH: <host>]), with a longer bound."""
        fx = self.case.get("fixture") or {}
        if hasattr(session, "start_keeper"):   # athena on kit #241 (A): the notification log from the window's start
            session.start_keeper()
        nested = getattr(self, "wsl_over_ssh", False)   # kit #519: WSL over SSH opens an empty SSH window (kit #499);
        # the case's own steps reach the distros, so only the SSH title below is waited for
        cond = [{"title": os.path.basename(self.ws)}] if fx.get("workspace", "folder") != "empty-window" and not nested else []
        wsl = getattr(self, "wsl_envs", None)
        if wsl and not nested and wsl[0].get("window", "folder") in ("folder", "mnt") and cond:
            cond.append({"title": f"[WSL: {self.ph.get('WSL_DISTRO')}]"})   # connected, not just started
            timeout = max(timeout, 300)
        if self.ssh_host and not self.local_start:
            # athena on kit #232 (B): under the editor's default title a window that fails to connect never shows
            # [SSH: <alias>], so only that condition goes; the case's first step waits for its end state (schema)
            host = self.window_host_value().rpartition('@')[2]
            if nested:
                # kit #525: WSL over SSH opens an EMPTY SSH window, and an empty window's title has no folder, so never
                # [SSH: <host>] (argus 2026-12-05: connected in 1 s, title wait timed out at 300 s); the remote
                # indicator in the status bar names the host once connected
                cond.append({"statusbar": f"SSH: {host}"})
            elif not fx.get("default_title"):
                cond.append({"title": f"[SSH: {host}]"})
            timeout = max(timeout, 300)
        r = session.wait(cond + [{"quiet": 3}], timeout)
        self.step(label, ok=r["ok"], polls=r.get("polls"))
        if label == "ready":
            self.info["provision_seconds"] = round(time.time() - self.t0, 1)
        if not r["ok"]:
            raise ProvisionError("window not ready: " + r.get("error", ""))
        return r

    # ---- mid-case steps (record.py): engine actions, settings, restart. Declarative only; never a shell line.
    def verify_daemon(self):
        """Refuse any daemon but the run's own: the client must point at the run's relay port, and the daemon behind
        it must be the dind container labdind-<fid> of this run (its hostname is that container's)."""
        if getattr(self, "_daemon_ok", False):
            return
        dh = self.env.get("DOCKER_HOST", "")
        # the relay port labiso.docker_up gives this slot (23750 + slot; slots 51-54 on the x86_64 recording host are 238xx)
        if not self.docker or self.docker.docker_host != dh or dh != f"tcp://127.0.0.1:{23750 + self.slot}":
            raise ProvisionError(f"refusing: {getattr(self.docker, 'docker_host', None)!r} is not this run's private daemon")
        inner = self.docker.run(["info", "--format", "{{.Name}}"]).stdout.strip()
        outer = self.sh(["docker", "inspect", "-f", "{{.Config.Hostname}}", f"labdind-{self.fid}"]).stdout.strip()
        if not inner or inner != outer:
            raise ProvisionError(f"refusing: the daemon at {dh} is not labdind-{self.fid} ({inner!r} != {outer!r})")
        self._daemon_ok = True

    def owns_container(self, c):
        """A container is the case's when its daemon held it at the end of provisioning, an engine step made it, or the
        window under test made it for this case: labelled for the case folder, a fixture folder or the case, or made by
        the extension itself (one of its own devcontainer.* or vsch.* labels; on the case's private daemon only the
        window under test runs it. A container cloned into a volume carries only
        vsch.local.repository, and F-0901 AC34-1 was refused acting on it)."""
        lab = c.get("labels") or {}
        folder = lab.get("devcontainer.local_folder", "")
        return (c["name"] in self.owned["containers"] or lab.get("encode.case") == self.case["id"]
                or folder == self.ws or folder.startswith(self.ws + "/") or folder.startswith(fixture.FX_WS + "/")
                or any(k.startswith(("devcontainer.", "vsch.")) for k in lab))

    def row_refusal(self, row):
        """kit #475: why a tree row may not be acted on, or None. row: {aria, label, text} as `lab rowinfo` resolves it.
        Refused when it names a WSL distro on the run's host that is not the run's own (base-default, another room's or
        run's, the user's: wsldistro foreign answers yes or no, never which) or a container on the case's engine that is
        not the case's. A check that cannot run refuses too."""
        texts = [str(row.get(k) or "") for k in ("aria", "label", "text")]
        if self.wsl_envs and (getattr(self, "wsl_host", None) or getattr(self, "lab_host", None)):   # kit #499
            p = self.wsldistro("foreign", self.wsl_run, json.dumps(texts), timeout=120)
            if p.returncode == 3:
                return "refusing: the row names a WSL distro this run does not own"
            if p.returncode != 0:
                return "refusing: could not check the row against the host's distros: " + (p.stderr or p.stdout).strip()[-200:]
        if "apple-container" in ((getattr(self, "editor_env", None) or {}).get("host_services") or {}):   # kit #481: Apple containers too
            for c in self.apple_list() or []:   # a service that does not answer shows the window no container rows
                if not self.apple_owned(c) and names_in(str(c.get("id")), texts):
                    return "refusing: the row names an Apple container that is not the run's"
        if self.docker is not None:
            try:
                cons = self.docker.containers()
            except Exception as e:   # the engine is gone: nothing can be checked, so nothing is done
                return f"refusing: could not list the case's containers: {e}"
            for c in cons:
                if not self.owns_container(c) and names_in(c["name"], texts):
                    return "refusing: the row names a container that is not the case's"
        return None

    def owns_volume(self, v, containers):
        lab = v.get("labels") or {}
        return (v["name"] in self.owned["volumes"] or lab.get("encode.case") == self.case["id"]
                or "vsch.local.repository" in lab
                or any(c["name"] in v.get("used_by", []) for c in containers if self.owns_container(c)))

    def engine_action(self, action):
        """One declarative engine step on the case's own private daemon. Returns a transcript record."""
        self.verify_daemon()
        (kind, arg), = caselib.subst(action, self.ph).items()
        rec = {"action": kind, "arg": arg, "results": []}
        if kind in ("pause", "unpause", "stop", "start", "kill", "remove"):
            flt = {"name": arg} if isinstance(arg, str) else arg
            cons = self.docker.containers()
            hits = [c for c in cons if driver.match_filter(c, flt, "containers")]
            if not hits:
                return dict(rec, ok=False, error=f"no container in the case's daemon matches {flt}")
            foreign = [c["name"] for c in hits if not self.owns_container(c)]
            if foreign:
                return dict(rec, ok=False, error=f"refusing: {foreign} do not belong to the case")
            verb = ["rm", "-f"] if kind == "remove" else [kind]
            for c in sorted(hits, key=lambda c: c["name"]):
                p = self.docker.run(verb + [c["name"]], timeout=120)
                rec["results"].append({"name": c["name"], "exit": p.returncode, "stderr": p.stderr.strip()[-300:]})
        elif kind == "rename":   # exactly one of the case's containers, to a name no container has
            flt = {k: v for k, v in arg.items() if k != "to"}
            cons = self.docker.containers()
            hits = [c for c in cons if driver.match_filter(c, flt, "containers")]
            if len(hits) != 1:
                return dict(rec, ok=False, error=f"rename wants exactly one container matching {flt}, found {len(hits)}")
            if not self.owns_container(hits[0]):
                return dict(rec, ok=False, error=f"refusing: {hits[0]['name']!r} does not belong to the case")
            if any(c["name"] == arg["to"] for c in cons):
                return dict(rec, ok=False, error=f"rename: a container {arg['to']!r} exists already")
            p = self.docker.run(["rename", hits[0]["name"], arg["to"]])
            if p.returncode == 0:
                self.owned["containers"].add(arg["to"])
            rec["results"].append({"name": hits[0]["name"], "to": arg["to"], "exit": p.returncode,
                                   "stderr": p.stderr.strip()[-300:]})
        elif kind == "create_volume":
            args = ["volume", "create", "--label", f"encode.case={self.case['id']}"]
            for k, val in (arg.get("labels") or {}).items():
                args += ["--label", f"{k}={val}"]
            p = self.docker.run(args + [arg["name"]])
            self.owned["volumes"].add(arg["name"])
            rec["results"].append({"name": arg["name"], "exit": p.returncode, "stderr": p.stderr.strip()[-300:]})
        elif kind == "remove_volume":
            cons = self.docker.containers()
            vols = [v for v in self.docker.volumes(cons) if v["name"] == arg]
            if not vols:
                return dict(rec, ok=False, error=f"no volume {arg!r} in the case's daemon")
            if not self.owns_volume(vols[0], cons):
                return dict(rec, ok=False, error=f"refusing: volume {arg!r} does not belong to the case")
            p = self.docker.run(["volume", "rm", arg])
            rec["results"].append({"name": arg, "exit": p.returncode, "stderr": p.stderr.strip()[-300:]})
        elif kind == "run":
            same = [c for c in self.docker.containers() if c["name"] == arg["name"]]
            if same and not self.owns_container(same[0]):
                return dict(rec, ok=False, error=f"refusing: a container {arg['name']!r} exists and does not belong to the case")
            try:
                self.make_container(arg)
                self.owned["containers"].add(arg["name"])
                st = next((c["state"] for c in self.docker.containers() if c["name"] == arg["name"]), "absent")
                rec["results"].append({"name": arg["name"], "exit": 0, "state": st})
            except RuntimeError as e:
                rec["results"].append({"name": arg["name"], "exit": 1, "stderr": str(e)[-300:]})
        elif kind == "file":   # F-0410 AC-30: a user's save inside one of the case's containers
            ref = arg["container"]
            flt = {"name": ref} if isinstance(ref, str) else ref
            hits = [c for c in self.docker.containers() if driver.match_filter(c, flt, "containers")]
            if len(hits) != 1:
                return dict(rec, ok=False, error=f"file wants exactly one container matching {flt}, found {len(hits)}")
            if not self.owns_container(hits[0]):
                return dict(rec, ok=False, error=f"refusing: {hits[0]['name']!r} does not belong to the case")
            rec["arg"] = {k: v for k, v in arg.items() if k != "text"}   # the transcript keeps the size, not the text
            if "text" in arg:
                rec["arg"]["bytes"] = len(arg["text"].encode())
                # an existing file is written in place (its owner and mode kept, as an editor's save); a new one gets
                # its folder's owner; the folder must exist and stay under /workspaces
                script = ('d=$(readlink -f "${1%/*}") && [ -d "$d" ] || { echo "no such folder" >&2; exit 3; }; '
                          'case "$d" in /workspaces|/workspaces/*) ;; *) echo "outside /workspaces" >&2; exit 3;; esac; '
                          'p="$d/${1##*/}"; [ -L "$p" ] && { echo "a link" >&2; exit 3; }; new=1; [ -e "$p" ] && new=0; '
                          'printf %s "$2" | base64 -d > "$p" || exit 4; '
                          '[ $new = 1 ] && chown "$(stat -c %u:%g "$d")" "$p"; '
                          '[ -z "$3" ] || chmod "$3" "$p"')
                b64 = base64.b64encode(arg["text"].encode()).decode()
                p = self.docker.run(["exec", "-u", "0", hits[0]["name"], "sh", "-c", script, "file", arg["path"], b64,
                                     arg.get("mode") or ""], timeout=60)
            else:
                script = ('d=$(readlink -f "${1%/*}") || exit 3; case "$d" in /workspaces|/workspaces/*) ;; *) exit 3;; esac; '
                          'p="$d/${1##*/}"; [ -d "$p" ] && [ ! -L "$p" ] && { echo "a folder" >&2; exit 3; }; rm -f "$p"')
                p = self.docker.run(["exec", "-u", "0", hits[0]["name"], "sh", "-c", script, "file", arg["path"]], timeout=60)
            rec["results"].append({"name": hits[0]["name"], "exit": p.returncode, "stderr": p.stderr.strip()[-300:]})
        else:
            return dict(rec, ok=False, error=f"unknown engine action {kind}")
        bad = [r for r in rec["results"] if r["exit"] != 0]
        return dict(rec, ok=not bad, error=(f"docker failed for {[r['name'] for r in bad]}: {bad[0].get('stderr')}" if bad else None))

    def merge_settings(self, values):
        """Merge a user edit into the slot's settings.json (null removes a key), as one atomic replace of the file:
        VS Code watches the file and reloads it, as after an edit in its own settings editor."""
        values = caselib.subst(values, self.ph)
        path = f"{self.slot_dir}/user-data/User/settings.json"
        code = ("import json,os,sys; p=sys.argv[1]; d=json.load(open(p)); v=json.loads(sys.stdin.read())\n"
                "for k,x in v.items():\n    d.pop(k,None) if x is None else d.__setitem__(k,x)\n"
                "t=p+'.encode-tmp'; f=open(t,'w'); json.dump(d,f,indent=2); f.flush(); os.fsync(f.fileno()); f.close()\n"
                "os.replace(t,p)")
        p = self.sh(["python3", "-c", code, path], input=json.dumps(values))
        if p.returncode == 0 and getattr(self, "lab_host", None):   # a window on another host: its slot gets the edit
            q = self.lab_host_cmd("put-settings", timeout=120)
            if q.returncode != 0:
                return {"ok": False, "error": "put-settings: " + (q.stderr or q.stdout).strip()[-300:], "merged": values}
        return {"ok": p.returncode == 0, "error": p.stderr.strip()[-300:] or None, "merged": values}

    # `gallery: fail` (F-2007 7.E3): the window's requests go through a proxy at a port nothing
    # listens on, so the extension gallery is unreachable, as offline; `gallery: restore` puts back the proxy settings the
    # window had before. Measured on VS Code 1.139.1: a search by id finds nothing while failed, and the gallery answers
    # again after the restore, without a restart. Every HTTP request of the window goes nowhere while failed.
    GALLERY_FAIL = {"http.proxy": "http://127.0.0.1:9", "http.proxySupport": "override"}

    # `gallery: {fail: <extension placeholder or list>}` (F-2007 7.E3: a pack member unknown to the
    # gallery): the window's requests go through the run's gallery filter (kit/fixtures/gallery-filter), which answers
    # the gallery's queries without those extensions; every other request and host passes unchanged. The window accepts
    # the filter's certificate for the gallery host only by its key (Chromium's --ignore-certificate-errors-spki-list,
    # set at the window's start when the case has such a step); no trust store is changed.
    def gallery_filter_dir(self):
        return f"{caselib.ISO}/{self.fid}/gallery-filter"   # the run's own folder; no case placeholder names it

    def gallery_filter_port(self):
        return 18000 + self.slot

    def gallery_filter_needed(self):
        return any(isinstance(st, dict) and isinstance(st.get("gallery"), dict) for st in self.case.get("steps") or [])

    def gallery_filter_start(self):
        """Before the window: the run's key and certificate for the gallery host and the filter process. Returns the
        window's switch (the certificate's key) and its Node trust (NODE_EXTRA_CA_CERTS, the same certificate)."""
        if getattr(self, "gallery_switch", None):
            return self.gallery_switch
        if getattr(self, "lab_host", None) or self.remote:
            raise ProvisionError("gallery: {fail: ...}: only for a window on the recording machine")
        d = self.gallery_filter_dir()
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d, mode=0o700)
        shutil.copy(os.path.join(caselib.kitlib.KIT, "kit", "fixtures", "gallery-filter", "gallery-filter"), f"{d}/gallery-filter")
        p = subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
                            "-days", "2", "-subj", "/CN=marketplace.visualstudio.com",
                            "-addext", "subjectAltName=DNS:marketplace.visualstudio.com",
                            "-keyout", f"{d}/key.pem", "-out", f"{d}/cert.pem"], capture_output=True, text=True, timeout=60)
        pub = subprocess.run(["openssl", "x509", "-in", f"{d}/cert.pem", "-pubkey", "-noout"], capture_output=True, timeout=30)
        der = subprocess.run(["openssl", "pkey", "-pubin", "-outform", "der"], input=pub.stdout, capture_output=True, timeout=30)
        if p.returncode != 0 or pub.returncode != 0 or der.returncode != 0 or not der.stdout:
            raise ProvisionError("gallery filter: no certificate: " + (p.stderr or "").strip()[-200:])
        import base64
        import hashlib
        spki = base64.b64encode(hashlib.sha256(der.stdout).digest()).decode()
        with open(f"{d}/hide.json", "w") as f:
            json.dump([], f)
        self.gallery_proc = subprocess.Popen(["python3", f"{d}/gallery-filter", d, str(self.gallery_filter_port())],
                                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                             stderr=open(f"{d}/filter.log", "w"), start_new_session=True)
        for _ in range(50):
            if os.path.exists(f"{d}/ready"):
                break
            time.sleep(0.2)
        else:
            raise ProvisionError("gallery filter: did not start")
        self.gallery_switch = ([f"--ignore-certificate-errors-spki-list={spki}"], {"NODE_EXTRA_CA_CERTS": f"{d}/cert.pem"})
        self.step("gallery-filter", port=self.gallery_filter_port())
        return self.gallery_switch

    def gallery_action(self, action):
        path = f"{self.slot_dir}/user-data/User/settings.json"
        if isinstance(action, dict):   # {fail: <id or [ids]>}: those extensions unknown to the gallery from here on
            ids = action["fail"] if isinstance(action["fail"], list) else [action["fail"]]
            ids = [caselib.subst(x, self.ph) for x in ids]
            if not getattr(self, "gallery_switch", None):
                return {"ok": False, "error": "gallery: the run's filter is not running"}
            with open(f"{self.gallery_filter_dir()}/hide.json", "w") as f:
                json.dump(ids, f)
            try:
                with open(path) as f:
                    current = json.load(f)
            except (OSError, ValueError):
                current = {}
            proxy = {"http.proxy": f"http://127.0.0.1:{self.gallery_filter_port()}", "http.proxySupport": "override"}
            if not getattr(self, "gallery_saved", None):
                self.gallery_saved = {k: current.get(k) for k in proxy}
            res = self.merge_settings(proxy)
            return {"ok": res["ok"], "error": res.get("error"), "gallery": "without", "count": len(ids)}
        if action == "fail":
            try:
                with open(path) as f:
                    current = json.load(f)
            except (OSError, ValueError):
                current = {}
            if not getattr(self, "gallery_saved", None):   # a second fail keeps the first one's saved values
                self.gallery_saved = {k: current.get(k) for k in self.GALLERY_FAIL}
            res = self.merge_settings(dict(self.GALLERY_FAIL))
        elif action == "restore":
            saved = getattr(self, "gallery_saved", None)
            if saved is None:
                return {"ok": False, "error": "gallery: restore without an earlier gallery: fail"}
            res = self.merge_settings(saved)   # None removes a key the window did not have
            self.gallery_saved = None
            if getattr(self, "gallery_switch", None):   # the filter keeps running, hiding nothing
                with open(f"{self.gallery_filter_dir()}/hide.json", "w") as f:
                    json.dump([], f)
        else:
            return {"ok": False, "error": f"unknown gallery action {action!r}"}
        return {"ok": res["ok"], "error": res.get("error"), "gallery": "unreachable" if action == "fail" else "restored"}

    def restart(self, session, env=None, temp_root=None):
        """lab-code restart semantics: the same slot profile, case folder, HOME and private daemon; then the ready wait.
        `env` (restart: {env: ...}): window variables changed for this restart and every later one (null unsets one;
        F-0416 AC-17 changes a variable between window restarts). `temp_root` (F-0410 AC-28): `second` gives the
        window a second private TMPDIR, so the extension's host temp root differs from the first start's (a new, empty
        one beside the first, in the slot); `first` goes back."""
        t = time.time()
        if env:
            self.env_overlay = dict(getattr(self, "env_overlay", None) or {}, **env)
        if temp_root:
            if getattr(self, "lab_host", None) or self.remote:
                raise ProvisionError("restart: temp_root: only for a window on the recording machine")
            self.temp_root = temp_root
        self.start_window(mode="restart")
        session.window = None
        r = self.ready(session, label="restart-ready")
        out = {"ok": True, "seconds": round(time.time() - t, 1), "polls": r.get("polls")}
        if env:
            out["env_changed"] = sorted(env)   # names only: a value can be a path of the run
        if temp_root:
            out["temp_root"] = temp_root
        return out

    # ---- teardown
    def teardown(self):
        out = {}
        env = {"LAB_SLOT": str(self.slot)}
        p = subprocess.run([caselib.LAB_CODE, "stop"], capture_output=True, text=True, timeout=120,
                           env=dict(driver.BASE_ENV, **env))
        out["window_stopped"] = p.returncode == 0
        if getattr(self, "wsl_over_ssh", False):   # kit #499: the run's distros on the SSH target's account
            if getattr(self, "wsl_locked", False):
                x = self.wsldistro("lock-exit", self.lock_run(), scheduler=True, timeout=300)
                out["wsl_lock_released"] = x.returncode == 0
                if x.returncode != 0:
                    out["wsl_lock_exit"] = (x.stderr or x.stdout).strip()[-300:]
                self.wsl_locked = False
            if self.wsl_run:
                d = self.wsldistro("down", self.wsl_run)
                out["wsl_distros_removed"] = d.returncode == 0
                if d.returncode != 0:
                    out["wsl_distros_left"] = (d.stderr or d.stdout).strip()[-300:]
        if getattr(self, "client_ports", None):   # K1: after its window, so nothing it held is cut while it ran
            out["client_ports_removed"] = clientports.stop(caselib.SLOTS_DIR, self.slot)
        if self.ssh_run:   # the case's own SSH target, after its window (kit #170)
            d = self.sshtarget("down", self.ssh_run, timeout=300)
            out["ssh_target_removed"] = d.returncode == 0
            if d.returncode != 0:
                out["ssh_target_left"] = (d.stderr or d.stdout).strip()[-300:]
        code = "import sys; sys.path.insert(0, %r); import labiso; labiso.docker_down(%r)" % (LABISO_DIR, self.fid)
        p = self.sh(["python3", "-c", code], timeout=300)
        left = self.sh(["docker", "ps", "-aq", "--filter", f"name=labdind-{self.fid}"]).stdout.strip()
        vol = self.sh(["docker", "volume", "ls", "-q", "--filter", f"name=labdind-{self.fid}"]).stdout.strip()
        out["daemon_removed"] = p.returncode == 0 and not left and not vol
        remove_tree(self.ws)   # read-only files and folders of the case first get their owner's write permission back
        if getattr(self, "gallery_proc", None):   # F-2007 7.E3: the run's gallery filter, its key and certificate
            self.gallery_proc.terminate()
            try:
                self.gallery_proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.gallery_proc.kill()
            shutil.rmtree(self.gallery_filter_dir(), ignore_errors=True)
            out["gallery_filter_removed"] = not os.path.exists(self.gallery_filter_dir())
        if getattr(self, "oci_proc", None):   # the run's own OCI registry and its login
            self.stop_oci_registry(self.oci_proc.pid)
            try:
                self.oci_proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.oci_proc.kill()
            shutil.rmtree(self.oci_registry_dir(), ignore_errors=True)
            out["oci_registry_removed"] = not os.path.exists(self.oci_registry_dir())
        if getattr(self, "stub_proc", None):   # the run's own download-failure stub
            self.stop_http_stub(self.stub_proc.pid)
            try:
                self.stub_proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.stub_proc.kill()
            shutil.rmtree(self.http_stub_dir(), ignore_errors=True)
            out["http_stub_removed"] = not os.path.exists(self.http_stub_dir())
        if getattr(self, "wayland_proc", None):   # the run's own Wayland socket and its folder (VS Code's sockets too)
            self.stop_wayland(self.wayland_proc.pid)
            try:
                self.wayland_proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.wayland_proc.kill()
            shutil.rmtree(self.wayland_dir(), ignore_errors=True)
            out["wayland_removed"] = not os.path.exists(self.wayland_dir())
        if (self.case.get("fixture") or {}).get("user_askpass") is not None:   # the program, its plan, the answers
            shutil.rmtree(self.user_askpass_dir(), ignore_errors=True)
            out["user_askpass_removed"] = not os.path.exists(self.user_askpass_dir())
        out["workspace_removed"] = not os.path.exists(self.ws)
        if self.env.get("LAB_HOME"):
            self.sh(["sh", "-c", 'test -d "$1" && chmod -R u+rwX "$1"; rm -rf "$1"', "sh", self.home])
            out["home_removed"] = self.sh(["test", "-e", self.home]).returncode != 0
        unit = self.sh(["systemctl", "--user", "is-active", f"lab-code-{self.slot}"]).stdout.strip()
        out["window_unit"] = unit or "inactive"
        return out

    # ---- recorded metadata
    def versions(self):
        ids = {str((fixture.normalize.identity_config().get("reimplementation") or {}).get("extension_id") or "").lower()}
        refver = next((e.split("@", 1)[1] for e in self.info.get("extensions", []) if e.split("@", 1)[0].lower() in ids), None)
        key = "extension_version"
        code = self.sh([CODE, "--version"]).stdout.split()
        # the recording platform: linux/arm64 or linux/x86_64 (caselib.platform_of); a case counts for it only
        plat = caselib.host_platform(self.host) if getattr(self, "lab_host", None) else caselib.platform_of(self.sh(["uname", "-m"]).stdout.strip())
        return {key: refver, "vscode_version": code[0] if code else None, "platform": plat}
