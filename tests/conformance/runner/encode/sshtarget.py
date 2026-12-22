#!/usr/bin/env python3
"""Disposable SSH targets per lab run: the `sshtarget` fixture plugin (spec docs/sshtarget.md; contract docs/kit-plan.md
§3, "Fixture plugins").

A target is a container of the kit's own images (kit/fixtures/sshlab/<system>, built by `sshtarget build`) running only
sshd, with one login user `lab` whose home is a lab HOME (R-42). Every object is named sshlab-<run>-<name>[-...] and
labelled lab.project=<room>, lab.run=<run>, lab.plugin=sshtarget (lesson 10). The run's networks sshlab-<run> and
sshlab-<run>-inner (--internal) take the first two /24s of the slot's block of [lab] address_pools (R-39). The client
side is the run's LAB_HOME/.ssh (keys, config, known hosts) plus the slot's ssh configuration copy, because OpenSSH reads
~/.ssh from the passwd entry, not from HOME (lesson 31).

usage: sshtarget.py up <run> <slot> <variant>[+<variant>...] [<name>] ...   prints KEY=VALUE lines; idempotent for <run>
       sshtarget.py up <run> <slot> <variant> --workspace <case workspace>   the one bind mount (R-103): that folder, same path, read-write
       sshtarget.py up <run> <slot> <variant> --host-options <file>   the case's own SSH options (K4, kit #289) as extra lines of its alias
       sshtarget.py up <run> <slot> ...+challenges --challenges <file>   the case's [{text, echo}] (JSON), asked byte for byte
       sshtarget.py down <run>                     removes the run's containers, networks, volumes, client files; verifies
       sshtarget.py gc <active-run>...             removes every sshlab object of this room whose run is not active
       sshtarget.py status                         images, targets per run, address pools in use
       sshtarget.py exec <run> <name> '<command>'  a command on the target, as lab
       sshtarget.py put <run> <name> <path> [mode]  stdin into a file under the lab HOME or /tmp, as lab
       sshtarget.py mkdir <run> <name> <path> [mode]  a folder there; rm <run> <name> <path> removes one
       sshtarget.py put-root <run> <name> <path> [mode]  stdin into a file directly in /tmp owned by root (another user's
                                                    file, F-2408); rm-root <run> <name> <path> removes such a file
       sshtarget.py touch <run> <name> <path> <age>  a file's or folder's modification time set <age> seconds back
       sshtarget.py lock <run> <name> <path> hold|release   an exclusive flock on a file there, held by a process on
                                                   the target until released (or the target goes)
       sshtarget.py log <run> <name>               the target's sshd log (VERBOSE; never session data)
       sshtarget.py logins <run> <name>            the number of logins sshd accepted so far, and nothing else (K3)
       sshtarget.py files <run> <name> <path>      JSON: the names, types and sizes under <path> (depth 3, under the lab
                                                   HOME or /tmp) and the running executables' names; never contents,
                                                   argv or environment (athena on #218, item 3)
       sshtarget.py otp <run> <name>               the current time-based code of an otp target
       sshtarget.py agent <run>                    starts the run's throwaway ssh-agent; prints SSH_AUTH_SOCK=
       sshtarget.py rekey|cut|heal <run> <name>    new host keys; drop / restore the target's network
       sshtarget.py free <run> <name>              a `filled` target: remove the filler that keeps its HOME full
       sshtarget.py hostkeys <run> <name>          the target's host key fingerprints, one line per key:
                                                   <type> SHA256:<base64> MD5:<hex pairs> (read inside the target)
       sshtarget.py jump <run> <name> stop|start|cut|heal|rekey   the first bastion of the target's route: stopped,
                                                   started again (same addresses and host keys), its network dropped /
                                                   restored, new host keys
       sshtarget.py jump <run> <name> hostkeys|hostkeyart|otp   as for a target, of that bastion
       sshtarget.py commit <run> <name>            snapshots a target after a black-box connect as the `preinstalled`
                                                   image of its system (R-05: labelled, never inspected)
       sshtarget.py installer <id>@<version> [<editor cli>]
                                                   prints the SSHTARGET_INSTALLER of a hand-made `preinstalled` image:
                                                   the extension as installed, the editor's product@commit, the kit head
       sshtarget.py build [<system>...]            builds the images (never under a running pipeline)

Several targets per call: `up F-2001-r1 101 debian alpine+password bastion+jump` (a word that is not a variant spec names
the target before it; the default name is the spec's first variant).
"""
import base64, glob, hashlib, hmac, ipaddress, itertools, json, os, platform, re, secrets, shutil, signal, socket
import struct, subprocess, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import labiso   # the runner's private-daemon module: the host Docker environment, the route check, socket paths

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURES = os.path.join(os.path.dirname(HERE), "sshlab")   # the image definitions, staged beside encode/
ROOT = os.environ.get("ENCODE_ROOT") or os.environ.get("CONFORMANCE_WORK") or os.path.expanduser("~/conformance-work")
# The targets' address block, one for the machine whatever the slot: the first /24 is every run's targets' network,
# and its first address the runner's own there, where the editor's server host also listens for the targets (the
# package's settings name it). A second slot making targets at the same time is refused by the route check.
TARGETS_BLOCK = "10.64.0.0/22"


def lab_dir(*parts):
    """The runner's folders: the plugin's state (sshtarget), the slots' profiles (slots), the case workspaces."""
    if parts[:1] == ("slots",):
        return os.path.join(os.environ.get("ENCODE_SLOTS_DIR") or f"{ROOT}/slots", *parts[1:])
    return os.path.join(ROOT, *parts)


def default_lab_home(run):
    die("the runner passes each run's HOME in LAB_HOME")


def lab_homes():
    return os.path.join(ROOT, "homes")


class kitlib:
    """The kit library calls the plugin makes, for the runner: its own label on what Docker creates here."""
    LABEL = "lab.project=conformance"
    CREATING = {("run",), ("create",), ("container", "run"), ("container", "create"), ("network", "create"),
                ("volume", "create"), ("build",), ("image", "build"), ("commit",), ("container", "commit")}

    @staticmethod
    def project_label():
        return kitlib.LABEL

    @staticmethod
    def docker_args(args):
        a = list(args)
        for n in (2, 1):
            if tuple(a[:n]) in kitlib.CREATING:
                return a[:n] + (["--change", f"LABEL {kitlib.LABEL}"] if a[n - 1] == "commit" else
                                ["--label", kitlib.LABEL]) + a[n:]
        return a

    @staticmethod
    def docker(args, **kw):
        return subprocess.run(["docker", *kitlib.docker_args(args)], **kw)

    @staticmethod
    def kit_head():
        return ""   # no kit head here: a `preinstalled` target, which names one, is not made by this runner


class units:
    """The run's agents: each a process of its own session, its pid and start time in the plugin's state folder."""
    @staticmethod
    def pid_file(unit):
        return os.path.join(lab_dir("sshtarget"), "units", f"{unit}.pid")

    @staticmethod
    def started(pid):
        """When process `pid` started (the 22nd field of /proc/<pid>/stat, in clock ticks since boot), or None."""
        try:
            with open(f"/proc/{pid}/stat") as fh:
                return fh.read().rpartition(")")[2].split()[19]
        except (OSError, IndexError):
            return None

    @staticmethod
    def start(unit, argv, env, cwd):
        os.makedirs(os.path.dirname(units.pid_file(unit)), exist_ok=True)
        p = subprocess.Popen(argv, env=env, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
        with open(units.pid_file(unit), "w") as fh:
            fh.write(f"{p.pid} {units.started(p.pid)}")

    @staticmethod
    def stop(unit):
        """Ends the unit's session, only while its pid is still the process that was started: a pid the system gave
        to another process since, or a file that holds no pid and start time, kills nothing and is removed."""
        try:
            with open(units.pid_file(unit)) as fh:
                text = fh.read()
        except OSError:
            return
        try:
            pid, start = text.split()
            pid = int(pid)
            ours = start != "None" and units.started(pid) == start and os.getsid(pid) == pid
        except (ValueError, OSError):
            ours = False
        for sig, rounds in ((signal.SIGTERM, 50), (signal.SIGKILL, 25)) if ours else ():
            try:
                os.killpg(pid, sig)
            except OSError:
                break
            for _ in range(rounds):
                try:
                    os.killpg(pid, 0)
                except OSError:
                    break
                time.sleep(0.1)
            else:
                continue
            break
        os.remove(units.pid_file(unit))
SYSTEMS = ["debian", "ubuntu", "fedora", "alpine", "alpine-bare", "oldglibc", "busybox", "nodl", "notar", "debian-docker"]
# debian-docker (kit #447): the debian image plus Docker's CLI, Compose and buildx, for an SSH window whose target's
# Docker is the run's private engine (`up --docker-socket`); plain debian stays as the SSH cases recorded it
# nodl: the debian image with no downloader (no curl, no wget, no busybox wget applet), tar present; notar: the debian
# image with tar removed, curl present. Each lacks one thing a server install may need on the target.
AUTHS = ["key", "password", "passphrase", "agent", "otp", "cert", "pwchange", "challenges",
         "passphrase2", "passcert"]   # 2026-12-03 (F-2307 AC-27, AC-28): a passphrase key plus a second key; a passphrase key with a certificate
ROUTES = ["jump", "jump2", "proxycmd", "offline", "proxy", "unreachable", "refused", "nodns",
          "loopback"]   # loopback (2026-12-03, F-2305 AC-27, AC-40): published on this machine's 127.0.0.1, reached as localhost  # how the target is reached
SHELLS = ["zsh", "fish", "sh", "csh", "tcsh", "ksh"]   # csh: BSD csh on debian/ubuntu, tcsh on fedora
OTHER = ["amd64", "port", "slow", "noforward", "nopf", "nostreamlocal", "noexec-tmp", "smallhome", "filled", "noisy", "preinstalled",
         "shortgrace", "locale-de"]
# the first bastion of a jump, jump2 or proxycmd route (2026-12-03, F-2310): `jumppw` accepts the run's own bastion
# password only (no key), `jumpotp` keyboard-interactive with that password and then a time-based code, `jumpdrop` drops
# TCP to its sshd port (a jump host that never answers). The bastion's password is its own per-run lab value (R-26).
JUMP_MODS = ["jumppw", "jumpotp", "jumpdrop"]
JUMP_ROUTES = ("jump", "jump2", "proxycmd")
JUMP_ACTIONS = ("stop", "start", "cut", "heal", "rekey")   # `jump <run> <name> <action>`, on the first bastion
VARIANTS = set(SYSTEMS + AUTHS + ROUTES + SHELLS + OTHER + JUMP_MODS)
INNER = ("jump", "jump2", "proxycmd", "offline", "proxy")   # the target sits on the run's --internal network only
# What an image cannot do: no PAM TOTP module, no zsh, fish, csh, tcsh or ksh, no tc for netem; busybox runs dropbear, which has no user
# certificates and no forwarding switches in sshd_config form. `locale-de`: only the debian image generates de_DE.UTF-8.
NOT_ON = {
    "alpine": {"otp", "pwchange", "challenges", "zsh", "fish", "csh", "tcsh", "ksh", "locale-de"},
    "alpine-bare": {"otp", "pwchange", "challenges", "zsh", "fish", "csh", "tcsh", "ksh", "slow", "unreachable", "locale-de"},
    "oldglibc": {"otp", "pwchange", "challenges", "zsh", "fish", "csh", "tcsh", "ksh", "locale-de"},
    "busybox": {"otp", "pwchange", "challenges", "cert", "passcert", "zsh", "fish", "csh", "tcsh", "ksh", "slow", "unreachable",
                "noforward", "nopf", "nostreamlocal", "shortgrace", "locale-de"},
    "ubuntu": {"locale-de"},
    "fedora": {"locale-de"},
    "nodl": {"locale-de"},
    "notar": {"locale-de"},
}
# `locale-de` (kit #328, F-2002): a German login environment. sshd's SetEnv overrides what the client sends, and the
# session wrapper keeps both variables; the window under test stays English.
LOCALE_DE = "SetEnv LANG=de_DE.UTF-8 LANGUAGE=de"
# athena on kit #218 (item 4): `pwchange` = the lab password expired at login (chage -d 0), so PAM's change prompts reach
# the client as keyboard-interactive challenges; `shortgrace` = LoginGraceTime 10, so sshd drops a connection still
# unauthenticated after 10 s (the case sets remote.SSH.connectTimeout well above it); `challenges` = keyboard-interactive
# that asks the case's own texts, each {text, echo}, from a file (`up --challenges <file>`), byte for byte.
GRACE_SECONDS = 10
# The variables that hold a secret (athena on #222): they reach `docker run` in a mode-600 --env-file in the run's state
# folder, removed when docker run returns, never as `-e` in the docker CLI's argv (kit #210). docker inspect still shows
# them, as for any per-run fake (R-26).
SECRET_ENV_KEYS = ("LAB_PASSWORD", "LAB_OTP_SECRET", "LAB_CHALLENGES")
MAX_CHALLENGES = 16
# K4 (kit #289, 2026-10-20): the case's own SSH options, as extra lines of its target's alias block
# (no second Host stanza; `client_down` and so `gc` remove them with the block). Forwarding keywords only, and their
# values limited: a listen port only one of the case's client ports (K1), a bind address only loopback, a LocalForward
# destination only the target itself. Anything else is refused at `up` before anything starts or is written.
HOST_OPTIONS = ("ExitOnForwardFailure", "LocalForward", "DynamicForward", "ClearAllForwardings")
LOOPBACK = ("127.0.0.1", "::1", "localhost")
FORWARD_DESTINATIONS = ("localhost", "127.0.0.1", "::1", "${SSH_TARGET_ADDR}")
# Every variable the images' entrypoint reads. `up` always passes all of them (empty when unused), so values baked into a
# committed `preinstalled` image never carry over from the run that made it.
ENV_KEYS = ("LAB_INSTANCE", "LAB_ROLE", "LAB_SSH_PORT", "LAB_SSHD_OPTIONS", "LAB_AUTHORIZED_KEYS", "LAB_PASSWORD",
            "LAB_OTP_SECRET", "LAB_USER_CA", "LAB_SHELL", "LAB_NOISY", "LAB_NETEM", "LAB_PROXY_ALLOW", "LAB_PWCHANGE", "LAB_FILLER", "LAB_FILLER_FREE",
            "LAB_CHALLENGES", "LAB_KEY_OPTIONS")
# What installed a `preinstalled` image's server (athena on kit #216): the extension under test's id@version, the editor's
# product@commit (they decide the server's folder and commit) and the kit head, as the recorder passes it in
# SSHTARGET_INSTALLER ("ext=<id>@<version>,editor=<product>@<commit>,kit=<head>"). `commit` labels the image with the
# target's value and `image()` starts it only for a run with the same one: a server another extension, editor or head
# installed asks a different question (reuse across installers) and would be reused silently, never inspected (R-05).
INSTALLER_LABEL = "lab.preinstalled.by"
# What an image was built from, so a difference that traces to the target shows (athena on remote-oss/remote#3785): the
# digests of the registry images its Dockerfile starts from, and its SSH server's version line (`sshd -V`, or dropbear's).
BASE_LABEL, SSHD_LABEL = "lab.base", "lab.sshd"
# kit #421: an image whose entrypoint puts LAB_KEY_OPTIONS on each key line; `nopf` refuses an older one, which would
# ignore it silently and record a target that forwards
KEYOPTS_LABEL = "lab.keyopts"
COMMIT_ATTEMPTS, COMMIT_PAUSE = 3, 15
INSTALLER_RE = re.compile(r"ext=[\w.-]+@[\w.+-]+,editor=[\w.-]+@[0-9a-f]{7,40},kit=[0-9a-f]{7,40}")
NETEM = {"slow": "delay 400ms 100ms", "unreachable": "drop-ssh"}   # unreachable: the target drops TCP to its sshd port on
# ingress (a firewall DROP, ARP still answered), so a connect times out silently; 100 % netem loss also dropped ARP replies
# and gave an immediate "No route to host"
PUBLISH_BASE = 20000   # a platform slot n publishes its containers on PUBLISH_BASE + 10 * n + i, i < 10
RUN_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")
NAME_RE = re.compile(r"[a-z0-9][a-z0-9-]*")
KINDS = ("container", "network", "volume")
LIST = {"container": ("ps", "-a"), "network": ("network", "ls"), "volume": ("volume", "ls")}
RM = {"container": ("rm", "-f", "-v"), "network": ("network", "rm"), "volume": ("volume", "rm", "-f")}


def die(msg):
    raise SystemExit(f"sshtarget: {msg}")


def docker(*args, check=False):
    """The host's Docker (never a run's private daemon). Errors show docker's message, not the arguments (they hold the
    run's lab passwords). R-51: what it creates carries the room's label (kitlib.docker)."""
    r = kitlib.docker(list(args), capture_output=True, text=True, env=labiso.HOST_ENV)
    if check and r.returncode:
        die(f"docker {args[0]} failed: {r.stderr.strip()[-600:]}")
    return r


def project_label():
    """R-51: the room's label (lab.project=<room>); sshtarget finds its runs by it, so a room without one cannot use it."""
    return kitlib.project_label() or die("sshtarget needs the room's Docker label ([project] label, R-51)")


def label_args(run):
    """The run's labels; the room's own label comes with every creating docker call (kitlib.docker_args)."""
    project_label()
    return ["--label", f"lab.run={run}", "--label", "lab.plugin=sshtarget"]


# ---------------------------------------------------------------------------------------------------------- state

def state_dir(run):
    return lab_dir("sshtarget", run)


def load(run):
    try:
        with open(os.path.join(state_dir(run), "state.json")) as fh:
            return json.load(fh)
    except FileNotFoundError:
        return None


def save(st):
    d = state_dir(st["run"])
    os.makedirs(d, mode=0o700, exist_ok=True)
    tmp = os.path.join(d, "state.json.new")
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as fh:
        json.dump(st, fh, indent=1)
    os.replace(tmp, os.path.join(d, "state.json"))


def need(run, name):
    st = load(run)
    if not st:
        die(f"run {run} has no targets (sshtarget up first)")
    t = st["targets"].get(name)
    if not t:
        die(f"run {run} has no target {name} (it has: {', '.join(st['targets']) or 'none'})")
    return st, t


def container(st, t):
    if not t.get("container"):
        die(f"target {t['alias']} has no container (variant nodns)")
    return t["container"]


def own_container(run, st, t):
    """The target's container, once Docker lists it by the run's labels (the plugin's, the room's and the run's): what
    the window's run reads of a target (files, logins) comes from its own targets only."""
    c = container(st, t)
    if c not in {n for n, _ in objects("container", run)}:
        die(f"{t['alias']}: its container is not among run {run}'s labelled targets")
    return c


# ---------------------------------------------------------------------------------------------- addresses (R-39)

def is_platform_slot(slot):
    return False   # the window runs on this machine


def slot_block(slot):
    """The targets' address block, whatever the slot (TARGETS_BLOCK)."""
    return ipaddress.ip_network(TARGETS_BLOCK)


def check_routes(run, block):
    """Refuse a block that overlaps a route of this host (labiso's R-39 check); the run's own bridges (a resumed up)
    are not a conflict."""
    own = set()
    for name, _ in objects("network", run):
        nid = docker("network", "inspect", "--format", "{{.Id}}", name).stdout.strip()
        own.add("br-" + nid[:12])
    bad = labiso.route_conflicts(str(block), f"{next(block.hosts())}/{block.prefixlen}", own_devs=own)
    if bad:
        die(f"R-39: slot block {block} overlaps routes of this host: {', '.join(bad)} "
            "(an earlier run still up in this slot? sshtarget gc)")


def ensure_network(run, name, subnet, internal):
    if docker("network", "inspect", "--format", "{{.Name}}", name).returncode == 0:
        return
    docker("network", "create", "--driver", "bridge", "--subnet", str(subnet), *(["--internal"] if internal else []),
           *label_args(run), name, check=True)


# ---------------------------------------------------------------------------------------------- objects, removal

def objects(kind, run=None):
    """(name, run) of this room's sshtarget objects of one kind, all runs or one."""
    f = ["--filter", "label=lab.plugin=sshtarget", "--filter", f"label={project_label()}"]
    if run:
        f += ["--filter", f"label=lab.run={run}"]
    fmt = "{{.Names}}" if kind == "container" else "{{.Name}}"
    out = docker(*LIST[kind], *f, "--format", fmt + '\t{{.Label "lab.run"}}').stdout
    rows = [(line.split("\t") + [""])[:2] for line in out.splitlines() if line.strip()]
    return [(n, r) for n, r in rows if n.startswith("sshlab-")]


def sweep(keep):
    """Remove this room's sshtarget objects whose run is not kept; objects without a run label (images, committed
    snapshots) are never touched. Returns what is still there afterwards."""
    for kind in KINDS:
        for name, run in objects(kind):
            if run and not keep(run):
                docker(*RM[kind], name)
    return [(kind, name) for kind in KINDS for name, run in objects(kind) if run and not keep(run)]


# ---------------------------------------------------------------------------------------------- variants

def parse_specs(words):
    """[(name, [variant, ...])] from `debian alpine+password bastion+jump mine`."""
    specs = []
    for w in words:
        parts = w.split("+")
        if all(p in VARIANTS for p in parts):
            specs.append([parts[0], parts, False])
        elif specs and not specs[-1][2] and NAME_RE.fullmatch(w):
            specs[-1][0], specs[-1][2] = w, True
        else:
            die(f"{w!r} is neither a variant spec nor a target name (variants: {', '.join(sorted(VARIANTS))})")
    names = [s[0] for s in specs]
    dup = {n for n in names if names.count(n) > 1}
    if dup:
        die(f"two targets named {', '.join(sorted(dup))}: give them names (up <run> <slot> debian a debian+password b)")
    return [(n, v) for n, v, _ in specs]


TARGET_HOME = "/home/lab"   # the target's lab user's HOME (its ~/.vscode-server stays on the container's own filesystem)


def workspaces_root():
    """Where the provisioner keeps case workspaces (caselib.WS_BASE)."""
    return os.environ.get("ENCODE_WORKSPACES") or lab_dir("workspaces", "encode")


def workspace_refusal(path):
    """None when `path` may be bind-mounted into a run's target (R-103 follow-up on kit #170, athena): exactly one case
    workspace of this room, at the same absolute path, read-write. Else why not. Refused: a relative or missing path,
    `/`, anything that is not a case folder directly under the room's case workspaces, and anything inside or above the
    target's lab HOME."""
    if not path or not os.path.isabs(path):
        return f"{path!r} is not an absolute path"
    real = os.path.realpath(path)
    if any(c in real for c in ",:\n"):   # docker's --mount value is comma-separated (themis on #171)
        return f"{real!r} has a comma, colon or newline, which docker's --mount cannot carry"
    if real == "/":
        return "/ is never mounted"
    home = TARGET_HOME.rstrip("/")
    if real == home or real.startswith(home + "/") or home.startswith(real.rstrip("/") + "/"):
        return f"{real} is inside or above the target's lab HOME {home}"
    root = os.path.realpath(workspaces_root())
    if os.path.dirname(real) != root:
        return f"{real} is not a case workspace (a folder directly under {root})"
    if not os.path.isdir(real):
        return f"{real} does not exist"
    return None


def classify(variants):
    def one(group, default):
        got = [x for x in variants if x in group]
        if len(got) > 1:
            die(f"{'+'.join(variants)}: only one of {', '.join(got)}")
        return got[0] if got else default
    system, auth = one(SYSTEMS, "debian"), one(AUTHS, "key")
    shell, route = one(SHELLS, None), one(ROUTES, None)
    one(["slow", "unreachable"], None)
    one(["jumppw", "jumpotp"], None)
    mods = [x for x in variants if x in JUMP_MODS]
    if mods and route not in JUMP_ROUTES:
        die(f"{', '.join(mods)}: a bastion variant needs a route through one ({', '.join(JUMP_ROUTES)})")
    bad = set(variants) & NOT_ON.get(system, set())
    if bad:
        die(f"the {system} image cannot do {', '.join(sorted(bad))}")
    if "nopf" in variants and "noforward" in variants:   # kit #421: the per-key refusal, against sshd's own
        die("nopf (no-port-forwarding on the key line) means nothing with noforward (sshd refuses forwarding itself)")
    if "nopf" in variants and auth in ("cert", "passcert"):
        die(f"nopf: a {auth} target reads no authorized_keys (AuthorizedKeysFile none), so a key-line option never applies")
    return system, auth, shell, route


def installer():
    """This run's SSHTARGET_INSTALLER, checked; empty when the caller set none."""
    by = os.environ.get("SSHTARGET_INSTALLER", "")
    if by and not INSTALLER_RE.fullmatch(by):
        die(f"SSHTARGET_INSTALLER is not ext=<id>@<version>,editor=<product>@<commit>,kit=<head>: {by!r}")
    return by


def installer_of(ext, code_cli):
    """SSHTARGET_INSTALLER for an extension (<id>@<version>) installed in the editor whose CLI is code_cli (the recorder
    composes the same value in provision.Run.installer)."""
    try:
        with open(os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(code_cli))), "resources", "app",
                               "product.json")) as fh:
            product = json.load(fh)
    except (OSError, ValueError) as e:
        die(f"no product.json next to {code_cli}: {e}")
    head = kitlib.kit_head()
    by = f"ext={ext},editor={product.get('applicationName')}@{product.get('commit')},kit={head}"
    if not INSTALLER_RE.fullmatch(by):
        die(f"cannot make an installer value from {by!r}")
    return by


def _split_port(text):
    """(host, port) of `port`, `host:port` or `[v6]:port`; host None when the text names only a port."""
    m = re.fullmatch(r"\[([^\]]+)\]:(\d+)|([^:\s]+):(\d+)|(\d+)", text or "")
    if not m:
        return None, None
    if m.group(5):
        return None, int(m.group(5))
    return (m.group(1) or m.group(3)), int(m.group(2) or m.group(4))


def _listen_problem(text, ports):
    host, port = _split_port(text)
    if port is None:
        return f"{text!r} is not [bind_address:]port"
    if host is not None and host not in LOOPBACK:
        return f"bind address {host} is not loopback ({', '.join(LOOPBACK)})"
    if port not in ports:
        return f"port {port} is not one of the case's client ports (fixture.client_ports)"
    return None


def host_option_errors(options, ports):
    """What `--host-options` would refuse (the schema's check too): forwarding keywords only, and their values limited."""
    if not isinstance(options, dict) or not options:
        return ["ssh_options must be a non-empty mapping of " + ", ".join(HOST_OPTIONS)]
    errs = [f"ssh_options: {k} is not one of {', '.join(HOST_OPTIONS)}" for k in options if k not in HOST_OPTIONS]
    for k in ("ExitOnForwardFailure", "ClearAllForwardings"):
        if k in options and options[k] not in ("yes", "no"):
            errs.append(f"ssh_options: {k} is yes or no")
    for k in ("LocalForward", "DynamicForward"):
        if k not in options:
            continue
        values = options[k] if isinstance(options[k], list) else [options[k]]
        for v in values:
            # tokens joined by single spaces only: a newline or a tab would write a line of its own into the Host block
            single = isinstance(v, str) and not any(c.isspace() and c != " " for c in v) and "  " not in v \
                and v == v.strip(" ")
            parts = v.split(" ") if single else []
            if len(parts) != (2 if k == "LocalForward" else 1):
                errs.append(f"ssh_options: {k} {v!r} is " + ("'[bind:]port host:hostport'" if k == "LocalForward"
                                                              else "'[bind:]port'"))
                continue
            p = _listen_problem(parts[0], ports)
            if p:
                errs.append(f"ssh_options: {k} {v!r}: {p}")
            if k == "LocalForward":
                host, port = _split_port(parts[1])
                if host not in FORWARD_DESTINATIONS or not port or not 1 <= port <= 65535:
                    errs.append(f"ssh_options: LocalForward {v!r}: the destination is only the target itself "
                                f"({', '.join(FORWARD_DESTINATIONS)}) and a port")
    return errs


def host_option_lines(options, address):
    """The alias block's extra lines, with ${SSH_TARGET_ADDR} as the target's own address."""
    out = []
    for k in HOST_OPTIONS:
        for v in (options[k] if isinstance(options.get(k), list) else [options[k]]) if k in options else []:
            out.append(f"{k} {str(v).replace('${SSH_TARGET_ADDR}', address)}")
    return out


def with_host_options(alias_block, options, address):
    """The alias block with the case's options as its last lines, before the blank line that ends it."""
    extra = "".join(f"  {line}\n" for line in host_option_lines(options, address))
    return alias_block.rstrip("\n") + "\n" + extra + "\n"


def read_host_options(path):
    """`up --host-options <file>`: JSON {options, ports}, the case's ssh_options with its client ports substituted, and
    those ports. Checked before anything starts."""
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError) as e:
        die(f"--host-options {path}: {e}")
    if not (isinstance(data, dict) and set(data) == {"options", "ports"} and isinstance(data["ports"], list)):
        die("--host-options: {options, ports}")
    errs = host_option_errors(data["options"], [p for p in data["ports"] if isinstance(p, int)])
    if errs:
        die("--host-options refused, nothing written: " + "; ".join(errs))
    return data["options"]


def read_challenges(path):
    """`up --challenges <file>`: a JSON list of {text, echo} (1 to MAX_CHALLENGES), as the case names them. The texts are
    data, kept byte for byte (trailing spaces included); no NUL (a PAM prompt is a C string)."""
    try:
        with open(path, encoding="utf-8") as fh:
            items = json.load(fh)
    except (OSError, ValueError) as e:
        die(f"--challenges {path}: {e}")
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_CHALLENGES:
        die(f"--challenges: a list of 1 to {MAX_CHALLENGES} {{text, echo}}")
    for i, c in enumerate(items):
        if not (isinstance(c, dict) and set(c) == {"text", "echo"} and isinstance(c["text"], str) and c["text"]
                and "\0" not in c["text"] and len(c["text"].encode()) <= 512 and isinstance(c["echo"], bool)):
            die(f"--challenges[{i}]: {{text: <1-512 bytes, no NUL>, echo: true|false}}")
    return items


def challenges_env(items):
    """LAB_CHALLENGES: one record per challenge, <echo 0|1>:<text hex>:<answer hex>, comma-separated; hex keeps every byte
    of the text (and the answer) exact on the way to the PAM module's file."""
    return ",".join(f"{int(c['echo'])}:{c['text'].encode().hex()}:{c['answer'].encode().hex()}" for c in items)


def image(system, variants):
    if "amd64" in variants and platform.machine() not in ("x86_64", "AMD64"):
        die("amd64 targets run on an x86_64 host (D-05)")
    name = f"sshlab-preinstalled-{system}" if "preinstalled" in variants else f"sshlab-{system}"
    p = docker("image", "inspect", "--format", f'{{{{index .Config.Labels "{INSTALLER_LABEL}"}}}}', name)
    if p.returncode:
        die(f"no image {name} here: " + ("make it with `sshtarget commit <run> <name>` after a black-box connect to a "
                                         f"{system} target" if "preinstalled" in variants else f"sshtarget build {system}"))
    if "nopf" in variants:
        keyopts = docker("image", "inspect", "--format", f'{{{{index .Config.Labels "{KEYOPTS_LABEL}"}}}}', name).stdout.strip()
        if keyopts != "1":
            die(f"{name} was built before key-line options (kit #421): its target would ignore nopf; rebuild it with "
                f"`sshtarget build {system}`")
    if "preinstalled" in variants:
        want, got = installer(), p.stdout.strip()
        if not want:
            die(f"{name}: a preinstalled target needs the run's SSHTARGET_INSTALLER (the recorder sets it)")
        if got != want:
            die(f"{name} holds a server installed by {got or 'an unlabelled setup'}, not by this run's {want}: make it "
                f"again with `sshtarget commit` after a black-box connect from this setup (docs/sshtarget.md)")
    return name


def image_record(name):
    """IMAGE, IMAGE_BASE, SSHD of `up`'s output: the image a target runs and what `build` recorded on it (empty for an
    image built before it did)."""
    fmt = f'{{{{index .Config.Labels "{BASE_LABEL}"}}}}\t{{{{index .Config.Labels "{SSHD_LABEL}"}}}}'
    base, _, sshd = docker("image", "inspect", "--format", fmt, name).stdout.strip().partition("\t")
    return {"IMAGE": name, "IMAGE_BASE": base, "SSHD": sshd}


# ---------------------------------------------------------------------------------------------- client keys

def keygen(path, comment, passphrase=""):
    if not os.path.exists(path):
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", passphrase, "-C", comment, "-f", path],
                       check=True, stdin=subprocess.DEVNULL)
    with open(path + ".pub") as fh:
        return fh.read().strip()


def run_keys(st, auth):
    """The run's keys (ssh-keygen, ed25519, comment lab-<run>@example.invalid), made once per run. Client keys live in
    LAB_HOME/.ssh; the agent-only key and the user CA stay in the run's state directory."""
    run, ssh, priv = st["run"], os.path.join(st["lab_home"], ".ssh"), state_dir(st["run"])
    os.makedirs(priv, mode=0o700, exist_ok=True)
    comment = f"lab-{run}@example.invalid"
    k = {"key": f"{ssh}/sshtarget-{run}"}
    k["key_pub"] = keygen(k["key"], comment)
    if auth in ("passphrase", "passphrase2"):   # passphrase2: the run's plain key is offered and accepted too
        st.setdefault("passphrase", secrets.token_urlsafe(12))
        k["identity"] = f"{ssh}/sshtarget-{run}-passphrase"
        k["pub"] = keygen(k["identity"], comment, st["passphrase"])
    elif auth == "passcert":   # a passphrase-protected key with a user certificate; the host trusts only the CA
        st.setdefault("passphrase", secrets.token_urlsafe(12))
        k["ca_pub"] = keygen(f"{priv}/user-ca", f"lab-ca-{run}@example.invalid")
        k["identity"] = f"{ssh}/sshtarget-{run}-passcert"
        keygen(k["identity"], comment, st["passphrase"])
        if not os.path.exists(k["identity"] + "-cert.pub"):
            subprocess.run(["ssh-keygen", "-q", "-s", f"{priv}/user-ca", "-I", f"sshtarget-{run}", "-n", "lab",
                            "-V", "-5m:+30d", k["identity"] + ".pub"], check=True, stdin=subprocess.DEVNULL)
    elif auth == "agent":
        # only the agent holds the private key; IdentityFile names the public half, so ssh uses the agent's copy
        k["pub"] = keygen(f"{priv}/agent-key", comment)
        k["identity"] = f"{ssh}/sshtarget-{run}-agent.pub"
        with open(k["identity"], "w") as fh:
            fh.write(k["pub"] + "\n")
    elif auth == "cert":
        k["ca_pub"] = keygen(f"{priv}/user-ca", f"lab-ca-{run}@example.invalid")
        k["identity"] = f"{ssh}/sshtarget-{run}-certkey"
        keygen(k["identity"], comment)
        if not os.path.exists(k["identity"] + "-cert.pub"):
            subprocess.run(["ssh-keygen", "-q", "-s", f"{priv}/user-ca", "-I", f"sshtarget-{run}", "-n", "lab",
                            "-V", "-5m:+30d", k["identity"] + ".pub"], check=True, stdin=subprocess.DEVNULL)
    else:
        k["identity"], k["pub"] = k["key"], k["key_pub"]
    return k


# key files `down` removes from LAB_HOME/.ssh (exact names: a run F-1 must not take F-10's files)
CLIENT_FILES = ["", ".pub", "-passphrase", "-passphrase.pub", "-agent.pub", "-certkey", "-certkey.pub",
                "-certkey-cert.pub", "-passcert", "-passcert.pub", "-passcert-cert.pub", ".agent", ".known_hosts"]


def known_hosts(home, run):
    """The run's own known hosts (F-2301: per-case targets reuse a slot's addresses with new host
    keys, and one known_hosts shared across cases raised "REMOTE HOST IDENTIFICATION HAS CHANGED"). Empty at the first
    `up`, removed by `down`."""
    return os.path.join(home, ".ssh", f"sshtarget-{run}.known_hosts")


# ---------------------------------------------------------------------------------------------- containers

def addresses(cname):
    r = docker("inspect", "--format", "{{json .NetworkSettings.Networks}}", cname)
    nets = json.loads(r.stdout or "null") if r.returncode == 0 else None
    return {n: v.get("IPAddress", "") for n, v in (nets or {}).items()}


def wait(cname, role):
    """Until sshd has written its pid file (it does so once it listens), or the container is running for other roles."""
    for _ in range(60):
        if docker("inspect", "--format", "{{.State.Running}}", cname).stdout.strip() != "true":
            break
        if role != "sshd" or docker("exec", cname, "test", "-s", "/run/lab-sshd.pid").returncode == 0:
            return
        time.sleep(0.5)
    logs = docker("logs", "--tail", "20", cname)   # the entrypoint's own messages; sshd logs to its file
    die(f"{cname} did not start:\n{(logs.stdout + logs.stderr).strip()}")


def start(st, cname, hostname, img, nets, env, extra=(), publish=None, role="sshd"):
    """Run one container of the run unless it is already up (resume). Returns {network: address}."""
    known = st["containers"].get(cname)
    r = docker("inspect", "--format", "{{.State.Running}}", cname)
    if r.returncode == 0 and known:
        if r.stdout.strip() != "true":
            docker("start", cname, check=True)
        wait(cname, role)
        return known["ips"]
    if r.returncode == 0:   # left by an up whose state is gone: its secrets are unknown, so start it afresh
        docker("rm", "-f", "-v", cname)
    full = dict.fromkeys(ENV_KEYS, "")
    full.update(env, LAB_ROLE=role, LAB_INSTANCE=f"{cname}-{secrets.token_hex(4)}")   # new instance -> new host keys
    args = ["run", "-d", "--name", cname, "--hostname", hostname, *label_args(st["run"]), "--network", nets[0], *extra]
    for k, v in full.items():
        if k not in SECRET_ENV_KEYS:
            args += ["-e", f"{k}={v}"]
    if publish:
        args += ["-p", publish]
    envfile = os.path.join(state_dir(st["run"]), f"{cname}.env")
    secret = [f"{k}={full[k]}" for k in SECRET_ENV_KEYS]
    if any("\n" in line or "\r" in line for line in secret):
        die(f"{cname}: a secret variable holds a line break")
    os.makedirs(os.path.dirname(envfile), mode=0o700, exist_ok=True)
    with open(os.open(envfile, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as fh:
        fh.write("".join(line + "\n" for line in secret))
    try:
        docker(*args, "--env-file", envfile, img, check=True)
    finally:
        os.remove(envfile)
    for n in nets[1:]:
        docker("network", "connect", n, cname, check=True)
    st["containers"][cname] = {"ips": addresses(cname)}
    save(st)
    wait(cname, role)
    return st["containers"][cname]["ips"]


def publish_port(st, cname):
    ports = st.setdefault("ports", {})
    if cname not in ports:
        if len(ports) >= 10:
            die("a platform slot publishes at most 10 containers")
        ports[cname] = PUBLISH_BASE + 10 * st["slot"] + len(ports)
    return ports[cname]


def block(alias, host, port, kh, *extra):
    lines = [f"Host {alias}", f"  HostName {host}", f"  Port {port}", "  User lab", "  IdentitiesOnly yes",
             f"  UserKnownHostsFile {kh}", *(f"  {x}" for x in extra)]
    return "\n".join(lines) + "\n\n"


def make_target(st, name, variants):
    run, home, slot = st["run"], st["lab_home"], st["slot"]
    system, auth, shell, route = classify(variants)
    v = set(variants)
    old = st["targets"].get(name)
    if old and old["variants"] != variants:
        die(f"target {name} of run {run} is already up as {'+'.join(old['variants'])}")
    t = old or {"variants": variants, "system": system, "route": route, "installer": installer()}
    st["targets"][name] = t
    prefix = f"sshlab-{run}-{name}"
    outer, inner = f"sshlab-{run}", f"sshlab-{run}-inner"
    plat = is_platform_slot(slot)
    k = run_keys(st, auth)
    port = 2222 if "port" in v else 22

    if route == "loopback" and plat:
        die("loopback: a target on this machine's own loopback, for a client on this machine; not for a platform slot")

    def entry(cname, ips, p):
        """Where the client dials a container on the outer network: its address, or the published port on this host's
        LAN name for a platform client (a macOS or Windows client host), or on this machine's loopback as `localhost`
        (loopback)."""
        if route == "loopback":
            return ("localhost", st["ports"][cname])
        return (socket.gethostname(), st["ports"][cname]) if plat else (ips[outer], p)

    def pub(cname, nets, p):
        if route == "loopback" and nets[0] == outer:   # only on 127.0.0.1: nothing else on the network reaches it
            return f"127.0.0.1:{publish_port(st, cname)}:{p}"
        if plat and nets[0] == outer:
            hp = publish_port(st, cname)
            print(f"sshtarget: {cname} published on {socket.gethostname()}:{hp} for a platform client", file=sys.stderr)
            return f"{hp}:{p}"
        return None

    def bastion(suffix, nets, first=False):
        cname = f"{prefix}-{suffix}"
        benv, bopts, bextra = {"LAB_AUTHORIZED_KEYS": k["key_pub"], "LAB_SSH_PORT": "22"}, [], []
        if first and v & {"jumppw", "jumpotp"}:   # no authorized key: only the bastion's own password (and code)
            t.setdefault("jump_password", secrets.token_urlsafe(12))
            benv.update(LAB_AUTHORIZED_KEYS="", LAB_PASSWORD=t["jump_password"])
            out["JUMPPASSWORD"] = t["jump_password"]
            if "jumpotp" in v:
                t.setdefault("jump_otp_secret", base64.b32encode(secrets.token_bytes(20)).decode())
                benv["LAB_OTP_SECRET"] = t["jump_otp_secret"]
                bopts += ["AuthenticationMethods keyboard-interactive", "KbdInteractiveAuthentication yes",
                          "PasswordAuthentication no", "PubkeyAuthentication no"]
            else:
                bopts += ["PasswordAuthentication yes", "PubkeyAuthentication no"]
        if first and "jumpdrop" in v:
            benv["LAB_NETEM"] = NETEM["unreachable"]
            bextra += ["--cap-add", "NET_ADMIN"]
        benv["LAB_SSHD_OPTIONS"] = "\n".join(bopts)
        ips = start(st, cname, f"{name}-{suffix}", image("debian", v & {"amd64"}), nets, benv, bextra,
                    publish=pub(cname, nets, 22))
        host, p = entry(cname, ips, 22) if nets[0] == outer else (ips[inner], 22)
        blocks.append(block(cname, host, p, known_hosts(home, run), f"IdentityFile {k['key']}"))
        if first:   # ${SSH_JUMP_ADDR} / ${SSH_JUMP_PORT}: where the client dials it (a case writes literal ProxyJump forms)
            t["jump"] = cname
            out["JUMPADDR"], out["JUMPPORT"] = host, str(p)
        return cname

    # the target's sshd configuration, from its variants; the entrypoint puts these lines before its own defaults
    opts, env, extra, out, blocks = [], {"LAB_SSH_PORT": str(port)}, [], {}, []
    ident = [f"IdentityFile {k['identity']}"]
    if auth in ("key", "passphrase", "agent"):
        env["LAB_AUTHORIZED_KEYS"] = k["pub"]
    if auth == "passphrase2":   # both keys accepted; the alias offers the passphrase key first, then the plain one
        env["LAB_AUTHORIZED_KEYS"] = k["pub"] + "\n" + k["key_pub"]
        ident.append(f"IdentityFile {k['key']}")
    if auth in ("password", "otp", "pwchange"):   # no authorized key at all, so only the password (and code) can log in
        t.setdefault("password", secrets.token_urlsafe(12))
        env["LAB_PASSWORD"] = out["PASSWORD"] = t["password"]
    if auth in ("pwchange", "challenges"):   # PAM keyboard-interactive only
        opts += ["AuthenticationMethods keyboard-interactive", "KbdInteractiveAuthentication yes",
                 "PasswordAuthentication no", "PubkeyAuthentication no"]
    if auth == "pwchange":   # the password the case types at the change prompts: another per-run lab value (R-26)
        t.setdefault("password_new", secrets.token_urlsafe(12))
        env["LAB_PWCHANGE"] = "1"
        out["PASSWORD_NEW"] = t["password_new"]
    if auth == "challenges":
        if not st.get("challenges") and not t.get("challenges"):
            die("a challenges target needs the case's texts: up --challenges <file>")
        t.setdefault("challenges", [dict(c, answer=secrets.token_urlsafe(9)) for c in st.get("challenges") or []])
        env["LAB_CHALLENGES"] = challenges_env(t["challenges"])
        for i, c in enumerate(t["challenges"], 1):
            out[f"ANSWER_{i}"] = c["answer"]
    if auth == "password":
        opts += ["PasswordAuthentication yes", "PubkeyAuthentication no"]
    if auth == "otp":   # PAM keyboard-interactive: the lab password, then the TOTP code (`sshtarget otp`)
        t.setdefault("otp_secret", base64.b32encode(secrets.token_bytes(20)).decode())
        env["LAB_OTP_SECRET"] = t["otp_secret"]
        opts += ["AuthenticationMethods keyboard-interactive", "KbdInteractiveAuthentication yes",
                 "PasswordAuthentication no", "PubkeyAuthentication no"]
    if auth in ("passphrase", "passphrase2", "passcert"):
        out["PASSPHRASE"] = st["passphrase"]
    # the client key's path, under the run's lab HOME (not secret): a case sets its mode (F-2307 AC-22);
    # and the run's own known hosts file, which a case may seed (F-2305 AC-40: a key for the address, another for the name)
    out["IDENTITY"] = "~/.ssh/" + os.path.basename(k["identity"])
    out["KNOWN_HOSTS"] = "~/.ssh/" + os.path.basename(known_hosts(home, run))
    if auth in ("cert", "passcert"):
        env["LAB_USER_CA"] = k["ca_pub"]
        opts += ["TrustedUserCAKeys /etc/lab/user_ca.pub", "AuthorizedKeysFile none"]
        ident.append(f"CertificateFile {k['identity']}-cert.pub")
    if "shortgrace" in v:
        opts.append(f"LoginGraceTime {GRACE_SECONDS}")
    if "noforward" in v:
        opts.append("AllowTcpForwarding no")
    if "nopf" in v:   # kit #421: forwarding refused for the run's key alone; sshd still allows it
        env["LAB_KEY_OPTIONS"] = "no-port-forwarding"
    if "nostreamlocal" in v:
        opts.append("AllowStreamLocalForwarding no")
    if "locale-de" in v:
        opts.append(LOCALE_DE)
    env["LAB_SSHD_OPTIONS"] = "\n".join(opts)
    if shell:
        env["LAB_SHELL"] = shell
    if "noisy" in v:
        env["LAB_NOISY"] = "1"
    for x in ("slow", "unreachable"):
        if x in v:
            env["LAB_NETEM"] = NETEM[x]
            extra += ["--cap-add", "NET_ADMIN"]
    if "noexec-tmp" in v:
        extra += ["--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=512m"]
    if "smallhome" in v and "filled" in v:
        die("filled has its own HOME, which holds a server once freed: drop smallhome")
    # Docker mounts a --tmpfs noexec, nosuid, nodev unless told `exec`: a HOME that runs nothing failed every server
    # start for a reason no real host has (F-2403 AC22-1). These HOMEs differ from a plain
    # target in size only, so they say `exec`.
    if "smallhome" in v:   # 16 MB: too small for a VS Code Server
        extra += ["--tmpfs", "/home/lab:rw,exec,size=16m,uid=1000,gid=1000,mode=0755"]
    if "filled" in v:   # athena on #227 item 14 and kit #232 (A): the HOME starts full; `target: free` removes the cause
        extra += ["--tmpfs", f"/home/lab:rw,exec,size={FILLED_HOME},uid=1000,gid=1000,mode=0755"]
        env["LAB_FILLER"] = "1"
        env["LAB_FILLER_FREE"] = str(FILLER_FREE_KIB)

    jump = []
    if route in ("jump", "proxycmd"):
        jump = [bastion("jump", [outer, inner], first=True)]
    elif route == "jump2":
        jump = [bastion("jump1", [outer, inner], first=True), bastion("jump2", [inner])]
    if route == "proxy":   # an HTTP proxy on both networks, the target's only way out
        pname = f"{prefix}-proxy"
        ips = start(st, pname, f"{name}-proxy", image("debian", v & {"amd64"}), [outer, inner],
                    {"LAB_PROXY_ALLOW": str(st["inner"])}, role="proxy")
        out["HTTP_PROXY"] = f"http://{ips[inner]}:8888"

    if route == "nodns":   # nothing to run: a name that never resolves
        t["container"], host, hport = None, f"{name}.sshlab-{run}.invalid", port
    else:
        nets = [inner] if route in INNER else [outer]
        if st.get("workspace"):   # the one mount (R-103): the case workspace, same path, on the target itself only
            extra = [*extra, "--mount", f"type=bind,source={st['workspace']},target={st['workspace']}"]
        if st.get("docker_socket"):   # kit #447: the run's private engine, as the target's own Docker socket
            extra = [*extra, "--mount", f"type=bind,source={st['docker_socket']},target=/var/run/docker.sock"]
        img = image(system, v)
        out.update(image_record(img), NETWORK=st.get("inner" if route in INNER else "outer") or "")
        ips = start(st, prefix, name, img, nets, env, extra, publish=pub(prefix, nets, port),
                    role="idle" if route == "refused" else "sshd")
        t["container"] = prefix
        host, hport = (ips[inner], port) if route in INNER else entry(prefix, ips, port)
    if route == "proxycmd":
        ident.append(f"ProxyCommand ssh -F {home}/.ssh/config -W %h:%p {jump[0]}")
    elif jump:
        ident.append("ProxyJump " + ",".join(jump))
    blocks.append(block(prefix, host, hport, known_hosts(home, run), *ident))
    t.update(alias=prefix, blocks=blocks, env=dict(ALIAS=prefix, USER="lab", HOST=host, PORT=str(hport), **out))
    return t


# ---------------------------------------------------------------------------------------------- client side (§4)

def user_config(home):
    return os.path.join(home, ".ssh", "config")


def slot_conf(slot, run):
    return lab_dir("slots", str(slot), "etc-ssh", "ssh_config.d", f"50-sshtarget-{run}.conf")


def strip_block(text, run):
    r = re.escape(run)
    return re.sub(rf"(?ms)^# >>> sshtarget {r} .*?^# <<< sshtarget {r}$\n?", "", text)


def forget_stale_keys(st):
    """At `up`, the run's target addresses ([addr]:port too) leave the known_hosts files the window's ssh reads for a
    host typed by address: the lab HOME's and the user's own, which lab-code's Match all names (athena on kit #203,
    option b: no Host line changes, so no case shows anything new). An earlier run's target at the same address had
    other keys ("Host key for <addr> has changed", F-2409); `down` clears the HOME's again at the end."""
    names = set()
    for t in st["targets"].values():
        env = t.get("env") or {}
        host, port = env.get("HOST"), str(env.get("PORT") or "22")
        if host and re.fullmatch(r"[\d.]+", host):
            names.add(host if port == "22" else f"[{host}]:{port}")
    # through a symlink to the file it names, so the link stays a link; only the .old backup that ssh-keygen makes here
    # is removed, never one that was there before (themis on #203: the user's own file)
    files = {os.path.realpath(f) for f in (os.path.join(st["lab_home"], ".ssh", "known_hosts"),
                                           os.path.expanduser("~/.ssh/known_hosts")) if os.path.exists(f)}
    for kh in sorted(files):
        hits = [n for n in sorted(names) if subprocess.run(["ssh-keygen", "-F", n, "-f", kh], capture_output=True).returncode == 0]
        if not hits:
            continue   # nothing of this run's in it: not rewritten at all
        # ssh-keygen -R overwrites <file>.old with its own backup: a backup that was there before is set aside and put back
        kept = kh + ".old.sshtarget-kept" if os.path.lexists(kh + ".old") else None
        if kept:
            os.replace(kh + ".old", kept)
        try:
            for n in hits:
                subprocess.run(["ssh-keygen", "-R", n, "-f", kh], capture_output=True)
        finally:
            if os.path.lexists(kh + ".old"):
                os.remove(kh + ".old")
            if kept:
                os.replace(kept, kh + ".old")


def write_client(st):
    """The run's aliases twice (lesson 31): in LAB_HOME/.ssh/config, which Remote-SSH lists and opens, and in the slot's
    /etc/ssh copy, which `ssh` started by the window reads whatever its passwd home."""
    run = st["run"]
    body = "".join(b for t in st["targets"].values() for b in t["blocks"])
    text = f"# >>> sshtarget {run} (written by sshtarget up, removed by sshtarget down)\n{body}# <<< sshtarget {run}\n"
    cfg = user_config(st["lab_home"])
    old = open(cfg).read() if os.path.exists(cfg) else ""
    old = strip_block(old, run)
    with open(os.open(cfg + ".new", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as fh:
        fh.write(old + ("\n" if old and not old.endswith("\n") else "") + text)
    os.replace(cfg + ".new", cfg)
    conf = slot_conf(st["slot"], run)
    os.makedirs(os.path.dirname(conf), exist_ok=True)
    with open(conf, "w") as fh:
        fh.write(text)
    os.chmod(conf, 0o644)
    return cfg


def client_down(run, st, homes=()):
    """Remove the run's client files; returns those still there."""
    homes = set(homes) | {os.path.join(lab_homes(), run)} | ({st["lab_home"]} if st else set())
    left = []
    for h in homes:
        cfg = user_config(h)
        if os.path.exists(cfg):
            text = open(cfg).read()
            if f"# >>> sshtarget {run} " in text:
                with open(cfg, "w") as fh:
                    fh.write(strip_block(text, run))
                if f"# >>> sshtarget {run} " in open(cfg).read():
                    left.append(cfg)
        for suffix in CLIENT_FILES:
            p = os.path.join(h, ".ssh", f"sshtarget-{run}{suffix}")
            if os.path.lexists(p):
                os.remove(p)
    # the run's targets leave known_hosts too: a lab HOME is kept across a feature's stages (R-42), and the next stage's
    # targets reuse the slot's addresses with new host keys ("REMOTE HOST IDENTIFICATION HAS CHANGED")
    names = set()
    for t in ((st or {}).get("targets") or {}).values():
        env = t.get("env") or {}
        host, port = env.get("HOST"), str(env.get("PORT") or "22")
        if host:
            names.add(host if port == "22" else f"[{host}]:{port}")
        if env.get("ALIAS"):
            names.add(env["ALIAS"])
    for h in homes:
        kh = os.path.join(h, ".ssh", "known_hosts")
        for n in sorted(names) if os.path.exists(kh) else ():
            subprocess.run(["ssh-keygen", "-R", n, "-f", kh], capture_output=True)
        if os.path.exists(kh + ".old"):
            os.remove(kh + ".old")
    pattern = slot_conf("*", run)
    for p in glob.glob(pattern):
        os.remove(p)
    shutil.rmtree(state_dir(run), ignore_errors=True)
    return left + glob.glob(pattern) + ([state_dir(run)] if os.path.exists(state_dir(run)) else [])


AGENT_NAME = re.compile(r"^[a-z][a-z0-9-]{0,20}$")   # an extra agent's name (F-2307 AC-29): ~/.ssh/agent-<name>.sock


def stop_agent(run):
    units.stop(f"sshlab-agent-{run}")
    st = load(run) or {}
    for name in st.get("agents") or []:   # the case's extra agents (`agent --socket`), their sockets with them
        units.stop(f"sshlab-agent-{run}-{name}")
        sock = os.path.join(st.get("lab_home", ""), ".ssh", f"agent-{name}.sock")
        if st.get("lab_home") and os.path.lexists(sock):
            os.remove(sock)


# ---------------------------------------------------------------------------------------------- verbs

def docker_socket_ok(specs):
    """kit #447: only a debian-docker target has a Docker client to use a mounted engine socket with."""
    if not all(classify(v)[0] == "debian-docker" for _, v in specs):
        die("--docker-socket: the target needs a Docker client, which only the debian-docker system has")


def up(run, slot, words, workspace=None, challenges=None, host_options=None, docker_socket=None):
    if workspace is not None:
        bad = workspace_refusal(workspace)
        if bad:
            die(f"--workspace: {bad}")
        workspace = os.path.realpath(workspace)
    specs = parse_specs(words)
    if not specs:
        die("up needs at least one variant spec")
    st = load(run)
    if st and st["slot"] != slot:
        die(f"run {run} is already up in slot {st['slot']}")
    fresh = not st
    if fresh:
        home = os.environ.get("LAB_HOME") or default_lab_home(run)
        st = {"run": run, "slot": slot, "lab_home": os.path.abspath(home), "targets": {}, "containers": {},
              "owner": owner_of(os.getppid())}   # the recorder that started the run: gc spares it while it lives
    if workspace and st.get("workspace") not in (None, workspace):
        die(f"run {run} is up with another workspace ({st['workspace']})")
    if workspace:
        st["workspace"] = workspace
    if docker_socket:
        docker_socket_ok(specs)
        st["docker_socket"] = docker_socket
    st.pop("challenges", None)
    if challenges is not None:   # for a `challenges` target of this call; kept on the target, not the run
        st["challenges"] = read_challenges(challenges)
    options = read_host_options(host_options) if host_options is not None else None   # K4: refused before anything
    try:
        _up(run, slot, specs, st, options)
    except BaseException:
        if fresh:   # a failed first `up` leaves nothing behind (its networks would block the slot's address block)
            try:
                down(run)
            except BaseException:
                pass
        raise


def _up(run, slot, specs, st, options=None):
    os.makedirs(os.path.join(st["lab_home"], ".ssh"), mode=0o700, exist_ok=True)
    if not st["targets"]:   # a run's first `up`: no host key from an earlier run at the same addresses
        os.close(os.open(known_hosts(st["lab_home"], run), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600))
    blk = slot_block(slot)
    if blk.prefixlen > 23:
        die(f"slot block {blk} is too small for two /24 networks")
    sub = itertools.islice(blk.subnets(new_prefix=24), 2)
    st["outer"], st["inner"] = (str(x) for x in sub)
    check_routes(run, blk)
    for name, variants in specs:
        classify(variants)   # every spec checked before anything starts
    ensure_network(run, f"sshlab-{run}", st["outer"], internal=False)
    if any(set(v) & set(INNER) for _, v in specs) or st.get("has_inner"):
        ensure_network(run, f"sshlab-{run}-inner", st["inner"], internal=True)
        st["has_inner"] = True
    save(st)
    lines = []
    for i, (name, variants) in enumerate(specs):
        t = make_target(st, name, variants)
        if i == 0 and options:   # K4: the case's own target (the first spec), as extra lines of its alias block
            t["blocks"][-1] = with_host_options(t["blocks"][-1], options, t["env"]["HOST"])
        save(st)
        tag = re.sub(r"[-+]", "_", name).upper()
        lines += [f"SSHTARGET_{tag}_{k}={val}" for k, val in t["env"].items()]
    cfg = write_client(st)
    save(st)
    forget_stale_keys(st)
    print("\n".join(lines + [f"SSHTARGET_CONFIG={cfg}"]))


def down(run):
    st = load(run)
    stop_agent(run)
    left = [f"{kind} {name}" for kind, name in sweep(lambda r: r != run)]
    left += client_down(run, st, [os.environ["LAB_HOME"]] if os.environ.get("LAB_HOME") else [])
    if left:
        print(f"sshtarget: still present for run {run}:\n  " + "\n  ".join(left), file=sys.stderr)
        sys.exit(1)


def proc_start(pid):
    """When process `pid` started (field 22 of /proc/<pid>/stat, clock ticks since boot), or None when it is gone."""
    try:
        with open(f"/proc/{pid}/stat") as fh:
            return int(fh.read().rsplit(")", 1)[1].split()[19])
    except (OSError, ValueError, IndexError):
        return None


def owner_of(pid):
    """{pid, start} of the process that owns a run (the recorder that ran its first `up`)."""
    return {"pid": pid, "start": proc_start(pid)}


def owner_alive(st):
    """Whether the process that started a run still runs (the same pid AND start time: a reused pid is not it)."""
    o = (st or {}).get("owner") or {}
    return bool(o.get("pid")) and o.get("start") is not None and proc_start(o["pid"]) == o["start"]


def gc(active):
    """Remove every run but `active` and the runs whose owner still runs (2026-12-04: a second queue's gc
    removed the first queue's live target)."""
    keep = set(active)
    d = lab_dir("sshtarget")
    for run in sorted(os.listdir(d)) if os.path.isdir(d) else []:
        if run not in keep and RUN_RE.fullmatch(run) and owner_alive(load(run)):
            keep.add(run)
            print(f"sshtarget: gc keeps run {run}: its owner (pid {load(run)['owner']['pid']}) still runs", file=sys.stderr)
    left = [f"{kind} {name}" for kind, name in sweep(lambda r: r in keep)]
    for run in sorted(os.listdir(d)) if os.path.isdir(d) else []:
        if run not in keep:
            stop_agent(run)
            left += client_down(run, load(run))
    if left:
        print("sshtarget: still present for inactive runs:\n  " + "\n  ".join(left), file=sys.stderr)
        sys.exit(1)


def status():
    print("images:")
    imgs = docker("images", "--filter", "label=lab.plugin=sshtarget", "--format",
                  "{{.Repository}}:{{.Tag}}\t{{.Size}}\t{{.CreatedSince}}").stdout.split("\n")
    print("".join(f"  {x}\n" for x in imgs if x.strip()) or "  none (sshtarget build)\n", end="")
    runs = {}
    out = docker("ps", "-a", "--filter", "label=lab.plugin=sshtarget", "--filter", f"label={project_label()}",
                 "--format", '{{.Label "lab.run"}}\t{{.Names}}\t{{.Status}}').stdout
    for line in out.splitlines():
        run, name, state = (line.split("\t") + ["", ""])[:3]
        runs.setdefault(run, []).append(f"{name} ({state})")
    print("targets:")
    for run, names in sorted(runs.items()):
        print(f"  {run}: " + ", ".join(names))
    if not runs:
        print("  none")
    print("address pools in use:")
    nets = objects("network")
    for name, run in nets:
        subnet = docker("network", "inspect", "--format", "{{range .IPAM.Config}}{{.Subnet}} {{end}}", name).stdout
        print(f"  {name}\t{subnet.strip()}")
    if not nets:
        print("  none")


def agent(run, name=None, confirm=False):
    """The run's throwaway agent (R-42), with its socket under LAB_HOME so lab-code hands it to the window; it holds only
    the run's keys. A user unit, as lab-code's slot agent, so it outlives this command; `down` stops it.
    `name` (2026-12-03, F-2307 AC-29): another agent of the run, on ~/.ssh/agent-<name>.sock in its lab HOME, started
    whenever the case asks (also after the window started). `confirm` (AC-31): the keys go in with ssh-add's confirm
    constraint, so the agent asks before each use (through its own SSH_ASKPASS, which it does not have: it refuses)."""
    st = load(run) or die(f"run {run} has no targets (sshtarget up first)")
    if name is not None and not AGENT_NAME.match(name):
        die(f"agent --socket: a name of lowercase letters, digits and '-', not {name!r}")
    sock = os.path.join(st["lab_home"], ".ssh", f"agent-{name}.sock" if name else f"sshtarget-{run}.agent")
    unit = f"sshlab-agent-{run}-{name}" if name else f"sshlab-agent-{run}"
    bad = labiso.socket_path_refusal(sock)
    if bad:
        die(bad)
    if name and name not in (st.setdefault("agents", [])):
        st["agents"].append(name)
        save(st)
    env = dict(os.environ, SSH_AUTH_SOCK=sock)
    if subprocess.run(["ssh-add", "-l"], env=env, capture_output=True).returncode == 2:   # 2: no agent behind it
        units.stop(unit)
        if os.path.lexists(sock):
            os.remove(sock)
        units.start(unit, [shutil.which("ssh-agent") or "/usr/bin/ssh-agent", "-D", "-a", sock],
                    {"PATH": "/usr/bin:/bin"}, "/")
        for _ in range(50):
            if os.path.exists(sock):
                break
            time.sleep(0.1)
    ssh = os.path.join(st["lab_home"], ".ssh")
    for key in (f"{ssh}/sshtarget-{run}", f"{state_dir(run)}/agent-key", f"{ssh}/sshtarget-{run}-certkey"):
        if os.path.exists(key):   # the passphrase key stays out: typing its passphrase is that variant's point
            subprocess.run(["ssh-add", "-q", *(["-c"] if confirm else []), key], env=env, stdin=subprocess.DEVNULL,
                           capture_output=True)
    print(f"SSH_AUTH_SOCK={sock}")


def exec_(run, name, command):
    st, t = need(run, name)
    r = subprocess.run(["docker", "exec", "-u", "lab", "-w", "/home/lab", container(st, t), "sh", "-c", command],
                       env=labiso.HOST_ENV)
    sys.exit(r.returncode)


# `files` (athena on kit #218, item 3): what a case may learn about its target after the connection closed. Names, types
# and sizes under one path, and the running processes' executable names (comm); never a file's contents (*.log
# included: the server folder is the reference's install, R-05), never a process's argv or environment (the reference's
# install script can travel in argv). docker exec runs plain argument lists, never a shell line.
FILES_ROOTS = ("/home/lab", "/tmp")
FILES_PATH_RE = re.compile(r"/(?:home/lab|tmp)(?:/[A-Za-z0-9._+@-]+)*")
FILES_MAX = 500


def files_path(path):
    """The absolute path a case's `~`, `~/x` or absolute path names, or None when it is outside the lab HOME and /tmp."""
    if path == "~" or path.startswith("~/"):
        path = "/home/lab" + path[1:]
    path = path.rstrip("/") or "/"
    if not FILES_PATH_RE.fullmatch(path) or any(p in (".", "..") for p in path.split("/")):
        return None
    return path


def parse_stat(text, root):
    """`stat -c %s:%f:%n` lines to [{name (relative to root), type, size}], sorted by name."""
    kinds = {0o040000: "dir", 0o100000: "file", 0o120000: "link"}
    out = []
    for line in text.splitlines():
        parts = line.split(":", 2)
        if len(parts) != 3 or not parts[0].isdigit():
            continue
        size, mode, name = int(parts[0]), int(parts[1], 16), parts[2]
        rel = os.path.relpath(name, root) if name != root else "."
        out.append({"name": rel, "type": kinds.get(mode & 0o170000, "other"), "size": size})
    return sorted(out, key=lambda e: e["name"])[:FILES_MAX]


def files(run, name, path):
    root = files_path(path)
    if not root:
        die(f"files: {path!r} is not under the lab HOME or /tmp (no '.' or '..')")
    st, t = need(run, name)
    c = own_container(run, st, t)
    ex = lambda *argv: subprocess.run(["docker", "exec", "-u", "lab", c, *argv], capture_output=True, text=True,
                                      env=labiso.HOST_ENV, timeout=60)
    found = ex("find", root, "-maxdepth", "3", "-exec", "stat", "-c", "%s:%f:%n", "{}", "+")
    entries = parse_stat(found.stdout, root)
    ps = ex("ps", "-eo", "comm=")
    if ps.returncode != 0:   # busybox: no -e, a header line
        ps = ex("ps", "-o", "comm")
        names = ps.stdout.splitlines()[1:]
    else:
        names = ps.stdout.splitlines()
    print(json.dumps({"path": path, "exists": any(e["name"] == "." for e in entries),
                      "entries": [e for e in entries if e["name"] != "."],
                      "processes": sorted({n.strip() for n in names if n.strip()} - {"ps"})}))   # not our own ps


def machine_settings(run, name):
    """The remote's Machine settings on the target (F-2506): each server data folder's
    data/Machine/settings.json under the lab HOME, as {"files": [{"server": <folder>, "text": <its text>}]}. The caller
    keeps only the keys a case names; nothing else of the file is recorded."""
    st, t = need(run, name)
    c = own_container(run, st, t)
    found = subprocess.run(["docker", "exec", "-u", "lab", c, "sh", "-c",
                            'for f in /home/lab/.*/data/Machine/settings.json; do [ -f "$f" ] && echo "$f"; done; true'],
                           capture_output=True, text=True, env=labiso.HOST_ENV, timeout=60)
    out = []
    for f in found.stdout.splitlines():
        m = re.fullmatch(r"/home/lab/(\.[A-Za-z0-9._-]+)/data/Machine/settings\.json", f.strip())
        if not m:
            continue
        r = subprocess.run(["docker", "exec", "-u", "lab", c, "cat", "--", f.strip()], capture_output=True, text=True,
                           env=labiso.HOST_ENV, timeout=60)
        if r.returncode == 0:
            out.append({"server": m.group(1), "text": r.stdout})
    print(json.dumps({"files": out}))


def log(run, name):
    st, t = need(run, name)
    r = subprocess.run(["docker", "exec", container(st, t), "cat", "/var/log/lab/sshd.log"], env=labiso.HOST_ENV)
    sys.exit(r.returncode)


# One line per accepted login (kit #289, K3): OpenSSH at VERBOSE logs "Accepted <method> for <user> ..." once a login is
# complete (a second factor's "Partial ..." line is not one), dropbear logs "<method> auth succeeded for '<user>' ...".
ACCEPTED_LOGIN = re.compile(r"\bAccepted \S+ for \S|\bauth succeeded for '")


def accepted_logins(text):
    """The number of logins an sshd log accepted."""
    return sum(1 for line in text.splitlines() if ACCEPTED_LOGIN.search(line))


def logins(run, name):
    """The target's accepted logins so far, as a number: never a line of the log, a user name or an address."""
    st, t = need(run, name)
    r = subprocess.run(["docker", "exec", own_container(run, st, t), "cat", "/var/log/lab/sshd.log"],
                       env=labiso.HOST_ENV, capture_output=True, text=True)
    if r.returncode != 0:
        die(f"{t['alias']}: its sshd log can't be read")
    print(accepted_logins(r.stdout))


def totp(secret, now=None, step=30, digits=6):
    """RFC 6238 (HMAC-SHA1, 30 s, 6 digits), the defaults of the PAM module the images use."""
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    mac = hmac.new(key, struct.pack(">Q", int((time.time() if now is None else now) // step)), hashlib.sha1).digest()
    o = mac[-1] & 0x0F
    return f"{(struct.unpack('>I', mac[o:o + 4])[0] & 0x7FFFFFFF) % 10 ** digits:0{digits}d}"


def otp(run, name, jump=False):
    st, t = need(run, name)
    secret = t.get("jump_otp_secret" if jump else "otp_secret")
    if not secret:
        die(f"{t['alias']} is not an otp target" if not jump else f"{t['alias']}'s bastion is not a jumpotp one")
    print(totp(secret))


def jump_container(st, t):
    if not t.get("jump"):
        die(f"target {t['alias']} has no bastion (routes {', '.join(JUMP_ROUTES)})")
    return t["jump"]


def hostkeys(run, name, jump=False):
    """The target's own host key fingerprints, read inside it (any route: port, jump, proxy, inner network), for a case
    that names them (athena and triton on kit #198). One line per key: <type> SHA256:<base64> MD5:<hex pairs>. A dropbear
    target (busybox) makes its keys at the first connection and has none to read: refused."""
    st, t = need(run, name)
    c = jump_container(st, t) if jump else container(st, t)
    script = ('set -e; ls /etc/ssh/ssh_host_*_key.pub >/dev/null 2>&1 || { echo "no OpenSSH host keys" >&2; exit 3; }; '
              'for k in /etc/ssh/ssh_host_*_key.pub; do t=$(cut -d" " -f1 "$k"); '
              'echo "$t $(ssh-keygen -lf "$k" | cut -d" " -f2) $(ssh-keygen -l -E md5 -f "$k" | cut -d" " -f2)"; done')
    r = subprocess.run(["docker", "exec", c, "sh", "-c", script], capture_output=True, text=True, env=labiso.HOST_ENV)
    if r.returncode != 0:
        die(f"hostkeys {name}: {(r.stderr or r.stdout).strip()[-200:]} (a dropbear target has none before a connection)")
    print(r.stdout, end="")


def hostkeyart(run, name, jump=False):
    """The target's own host keys as VisualHostKey draws them (2026-12-03, F-2305 AC-25): every key's randomart, with the
    SHA256 and the MD5 hash, as ssh-keygen -lv prints it, read inside the target. JSON: a list of the pictures (each the
    11 lines from the top border to the bottom one), so normalize can bind exactly these, as it binds the fingerprints."""
    st, t = need(run, name)
    script = ('set -e; for k in /etc/ssh/ssh_host_*_key.pub; do for e in sha256 md5; do '
              'ssh-keygen -lv -E $e -f "$k" | tail -n 11; echo "--"; done; done')
    r = subprocess.run(["docker", "exec", jump_container(st, t) if jump else container(st, t), "sh", "-c", script],
                       capture_output=True, text=True, env=labiso.HOST_ENV)
    if r.returncode != 0:
        die(f"hostkeyart {name}: {(r.stderr or r.stdout).strip()[-200:]}")
    arts = [b.strip("\n") for b in r.stdout.split("--\n") if b.strip()]
    if not arts or any(len(a.split("\n")) != 11 for a in arts):
        die(f"hostkeyart {name}: not ssh-keygen's pictures")
    print(json.dumps(arts))


def rekey(run, name, jump=False):
    st, t = need(run, name)
    docker("exec", jump_container(st, t) if jump else container(st, t), "/usr/local/sbin/lab-entrypoint", "rekey",
           check=True)


def cut(run, name, jump=False):
    st, t = need(run, name)
    c = jump_container(st, t) if jump else container(st, t)
    for net in addresses(c):
        docker("network", "disconnect", net, c, check=True)


def heal(run, name, jump=False):
    st, t = need(run, name)
    reattach(st, jump_container(st, t) if jump else container(st, t))


def reattach(st, c):
    """Every network the container had at `up`, on the same address, so the aliases and known hosts still fit."""
    now = addresses(c)
    for net, ip in st["containers"][c]["ips"].items():
        if now.get(net) == ip:
            continue
        if net in now:   # back on another address (a restart): off again, then on at its own
            docker("network", "disconnect", net, c, check=True)
        docker("network", "connect", "--ip", ip, net, c, check=True)


def jump_action(run, name, action):
    """The first bastion of the target's route (2026-12-03, F-2310 AC-25, AC-30, AC-31, 7.E8, AC-19): `stop` ends it
    (its sshd and every connection through it), `start` runs it again with the same host keys on the same addresses;
    `cut` / `heal` / `rekey` as for a target; `hostkeys`, `hostkeyart`, `otp` read it."""
    if action in ("hostkeys", "hostkeyart", "otp", "rekey", "cut", "heal"):
        return {"hostkeys": hostkeys, "hostkeyart": hostkeyart, "otp": otp, "rekey": rekey, "cut": cut,
                "heal": heal}[action](run, name, jump=True)
    st, t = need(run, name)
    c = jump_container(st, t)
    if action == "stop":
        docker("stop", "-t", "1", c, check=True)
    elif action == "start":
        if docker("inspect", "--format", "{{.State.Running}}", c).stdout.strip() != "true":
            docker("start", c, check=True)
        reattach(st, c)
        wait(c, "sshd")
    else:
        die(f"jump: one of {', '.join(JUMP_ACTIONS + ('hostkeys', 'hostkeyart', 'otp'))}")


# athena on kit #232 (A): a `filled` HOME holds a fresh server install once freed: 1.5 x the install's peak
# (INSTALL_PEAK_KIB: the archive and the extracted folder at the recorded version, on a plain debian target), rounded
# up to 128 MB.
FILLED_HOME = "2048m"
# athena on kit #232 (7.E2): the filler leaves ceil(1.1 x A) KiB free, A the server archive at the recorded version
# (SERVER_ARCHIVE_KIB). That archive is written under the target's temporary folder, not the HOME; in the HOME a fresh
# install first writes the CLI step, which fits, then the extracted server, which does not: the unpack runs out of
# space, the 7.E2 shape. The whole install folder once connected is INSTALL_PEAK_KIB.
INSTALL_PEAK_KIB = 1356960
SERVER_ARCHIVE_KIB = 227173
FILLER_FREE_KIB = -(-SERVER_ARCHIVE_KIB * 11 // 10) if SERVER_ARCHIVE_KIB else 0
FILLER = "/home/lab/.lab-filler"   # the kit's own planted file (entrypoint): root's, mode 600, so the lab user cannot
# write it; it sits in the lab HOME, so that user could unlink it, which nothing in a run does


def free(run, name):
    """athena on #227 item 14: removes the failure's cause mid-case: the filler that keeps a `filled` target's HOME
    full. Only that one kit-made path; it is an error when the target was not started `filled`."""
    st, t = need(run, name)
    if "filled" not in t["variants"]:
        die(f"target {name} of run {run} was not started filled (nothing to free)")
    r = docker("exec", "-u", "root", container(st, t), "rm", "-f", "--", FILLER)
    if r.returncode:
        die(f"free: {r.stderr.strip()[-300:]}")


def commit(run, name):
    """Snapshot a target (after a black-box connect installed the server) as sshlab-preinstalled-<system>, labelled with
    what installed it (the target's SSHTARGET_INSTALLER, recorded at `up`). The empty lab.run label keeps it out of down
    and gc; the entrypoint makes new host keys and rewrites every per-run file at the next start (new LAB_INSTANCE)."""
    st, t = need(run, name)
    by = t.get("installer") or ""
    if not by:
        die(f"target {name} of run {run} was started without SSHTARGET_INSTALLER, so nothing says what installed its "
            "server: start it again from the recorder, or with the variable set (docs/sshtarget.md)")
    img = f"sshlab-preinstalled-{t['system']}"
    # The daemon can fail a commit while another run's containers start ("failed to apply diff ... UtimesNanoAt ...: no
    # such file or directory", F-2304-AC10-1); the same commit a little later works, so it is tried
    # COMMIT_ATTEMPTS times, COMMIT_PAUSE s apart, and the last error is shown.
    for attempt in range(1, COMMIT_ATTEMPTS + 1):
        r = docker("commit", "--change", "LABEL lab.run=", "--change", f"LABEL {INSTALLER_LABEL}={by}", container(st, t),
                   img)
        if r.returncode == 0:
            break
        if attempt == COMMIT_ATTEMPTS:
            die(f"docker commit failed {COMMIT_ATTEMPTS} times: {r.stderr.strip()[-600:]}")
        print(f"sshtarget: docker commit failed (attempt {attempt} of {COMMIT_ATTEMPTS}), again in {COMMIT_PAUSE} s: "
              f"{r.stderr.strip()[-200:]}", file=sys.stderr)
        time.sleep(COMMIT_PAUSE)
    print(f"{img} {by}")


def base_images(dockerfile):
    """The registry images a Dockerfile starts from: its FROM lines that name no earlier stage, in order."""
    stages, out = set(), []
    for line in open(dockerfile, encoding="utf-8"):
        m = re.match(r"\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?\s*$", line, re.I)
        if m:
            if m.group(1).lower() not in stages and m.group(1) not in out:
                out.append(m.group(1))
            if m.group(2):
                stages.add(m.group(2).lower())
    return out


def sshd_version(name):
    """The SSH server's version line in image `name` (`sshd -V`; dropbear's `-V` on busybox), else ""."""
    out = docker("run", "--rm", "--entrypoint", "sh", name, "-c", "sshd -V 2>&1; dropbear -V 2>&1").stdout
    return next((l.strip() for l in out.splitlines() if re.match(r"\s*(OpenSSH_|Dropbear )", l)), "")


def build(systems):
    for s in systems or SYSTEMS:
        if s not in SYSTEMS:
            die(f"no image {s} (images: {', '.join(SYSTEMS)})")
        # SSHTARGET_BUILD_ARGS: extra `docker build` arguments, for example "--cpu-shares 128 --cpuset-cpus 6,7" with
        # DOCKER_BUILDKIT=0 to keep a build from crowding recordings on a shared host (the daemon runs the build, so
        # nice on this process does not reach it)
        extra = os.environ.get("SSHTARGET_BUILD_ARGS", "").split()
        project_label()
        dockerfile = os.path.join(FIXTURES, s, "Dockerfile")
        # the base images pulled first, so the build starts from the very images whose digests the label records
        bases = []
        for b in base_images(dockerfile):
            if docker("pull", "-q", b).returncode:
                die(f"pulling {b} for sshlab-{s} failed")
            bases.append(docker("image", "inspect", "--format", "{{index .RepoDigests 0}}", b).stdout.strip() or b)

        def docker_build(*labels):
            return subprocess.run(["docker", *kitlib.docker_args(["build", "--label", "lab.plugin=sshtarget",
                                   "--label", f"{BASE_LABEL}={' '.join(bases)}", *labels, *extra, "-t", f"sshlab-{s}",
                                   "-f", dockerfile, FIXTURES])],
                                  env=dict(labiso.HOST_ENV, **{k: os.environ[k] for k in ("DOCKER_BUILDKIT",) if k in os.environ}))
        if docker_build("--label", f"{KEYOPTS_LABEL}=1").returncode:
            die(f"building sshlab-{s} failed")
        sshd = sshd_version(f"sshlab-{s}")   # then the same layers again from the cache, labelled with it
        if docker_build("--label", f"{KEYOPTS_LABEL}=1", "--label", f"{SSHD_LABEL}={sshd}").returncode:
            die(f"labelling sshlab-{s} with its SSH server's version failed")


# `put`, `mkdir`, `rm` (F-2413: a server install or a lock file seeded on the case's target):
# as `lab`, only under the lab HOME or /tmp (files_path), the path an argument and never shell text, content on stdin
MODE_RE = re.compile(r"0?[0-7]{3}")


def put(run, name, path, mode=None):
    p = files_path(path)
    if not p or p in FILES_ROOTS:
        die(f"put: {path!r} is not a file under the lab HOME or /tmp (no '.' or '..')")
    if mode is not None and not MODE_RE.fullmatch(mode):
        die(f"put: mode {mode!r} is not an octal mode such as 0644")
    st, t = need(run, name)
    c = container(st, t)
    r = subprocess.run(["docker", "exec", "-i", "-u", "lab", c, "sh", "-c", 'mkdir -p -- "${1%/*}" && cat > "$1"', "put", p],
                       input=sys.stdin.buffer.read(), capture_output=True, env=labiso.HOST_ENV, timeout=60)
    if r.returncode == 0 and mode:
        r = subprocess.run(["docker", "exec", "-u", "lab", c, "chmod", mode, "--", p], capture_output=True,
                           env=labiso.HOST_ENV, timeout=60)
    if r.returncode != 0:
        die(f"put {p}: {r.stderr.decode(errors='replace').strip()[-300:]}")


def mkdir(run, name, path, mode=None):
    p = files_path(path)
    if not p or p in FILES_ROOTS:
        die(f"mkdir: {path!r} is not a folder under the lab HOME or /tmp (no '.' or '..')")
    if mode is not None and not MODE_RE.fullmatch(mode):
        die(f"mkdir: mode {mode!r} is not an octal mode such as 0755")
    st, t = need(run, name)
    c = container(st, t)
    r = subprocess.run(["docker", "exec", "-u", "lab", c, "mkdir", "-p", "--", p], capture_output=True, env=labiso.HOST_ENV, timeout=60)
    if r.returncode == 0 and mode:
        r = subprocess.run(["docker", "exec", "-u", "lab", c, "chmod", mode, "--", p], capture_output=True,
                           env=labiso.HOST_ENV, timeout=60)
    if r.returncode != 0:
        die(f"mkdir {p}: {r.stderr.decode(errors='replace').strip()[-300:]}")


def rm(run, name, path):
    p = files_path(path)
    if not p or p in FILES_ROOTS:
        die(f"rm: {path!r} is not under the lab HOME or /tmp, or is one of them")
    st, t = need(run, name)
    r = subprocess.run(["docker", "exec", "-u", "lab", container(st, t), "rm", "-rf", "--", p], capture_output=True,
                       env=labiso.HOST_ENV, timeout=60)
    if r.returncode != 0:
        die(f"rm {p}: {r.stderr.decode(errors='replace').strip()[-300:]}")


def root_tmp_path(path, verb):
    """A file directly in /tmp, for a root-owned file the lab user cannot change (kit #495): never under the lab HOME."""
    p = files_path(path)
    if not p or not re.fullmatch(r"/tmp/[^/]+", p):
        die(f"{verb}: {path!r} is not a file directly in /tmp")
    return p


def put_root(run, name, path, mode=None):
    """stdin into a file directly in /tmp, owned by root (mode, default 0644): a file of another user the lab user can
    read but not change or remove (/tmp is sticky), such as a lock file left by someone else (F-2408)."""
    p = root_tmp_path(path, "put-root")
    if mode is not None and not MODE_RE.fullmatch(mode):
        die(f"put-root: mode {mode!r} is not an octal mode such as 0644")
    st, t = need(run, name)
    r = subprocess.run(["docker", "exec", "-i", "-u", "root", container(st, t), "sh", "-c",
                        'rm -rf -- "$1" && cat > "$1" && chown 0:0 -- "$1" && chmod "$2" -- "$1"', "put-root", p,
                        mode or "0644"], input=sys.stdin.buffer.read(), capture_output=True, env=labiso.HOST_ENV, timeout=60)
    if r.returncode != 0:
        die(f"put-root {p}: {r.stderr.decode(errors='replace').strip()[-300:]}")


def rm_root(run, name, path):
    p = root_tmp_path(path, "rm-root")
    st, t = need(run, name)
    r = subprocess.run(["docker", "exec", "-u", "root", container(st, t), "rm", "-f", "--", p], capture_output=True,
                       env=labiso.HOST_ENV, timeout=60)
    if r.returncode != 0:
        die(f"rm-root {p}: {r.stderr.decode(errors='replace').strip()[-300:]}")


def touch(run, name, path, age):
    """The modification time of a file or folder under the lab HOME or /tmp set `age` seconds before now (the dirty
    side, 2026-12-03, F-2413 AC-29/AC-30: server installs ranked by modification time). Not following a link."""
    p = files_path(path)
    if not p or p in FILES_ROOTS:
        die(f"touch: {path!r} is not under the lab HOME or /tmp, or is one of them")
    if not re.fullmatch(r"\d{1,9}", str(age)):
        die(f"touch: age {age!r} is not a whole number of seconds")
    st, t = need(run, name)
    when = int(time.time()) - int(age)   # the target shares the recording machine's clock (a container)
    r = subprocess.run(["docker", "exec", "-u", "lab", container(st, t), "sh", "-c",
                        'test -e "$2" || { echo "no such file or folder" >&2; exit 1; }; touch -h -c -d "@$1" "$2"',
                        "touch", str(when), p], capture_output=True, env=labiso.HOST_ENV, timeout=60)
    if r.returncode != 0:
        die(f"touch {p}: {r.stderr.decode(errors='replace').strip()[-300:]}")


def lock_pidfile(p):
    """Where the holder of a lock on `p` keeps its pid: /dev/shm, outside the lab HOME and /tmp a case can list."""
    return "/dev/shm/lab-lock-" + hashlib.sha256(p.encode()).hexdigest()[:16] + ".pid"


def lock(run, name, path, how):
    """An exclusive flock(2) on a file under the lab HOME or /tmp (made empty when missing), held by a process on the
    target as another program's would be (F-2413 AC-29: a server install's lock held by another process), until
    `release` or the target goes. Each is checked: held means a second taker is refused."""
    p = files_path(path)
    if not p or p in FILES_ROOTS:
        die(f"lock: {path!r} is not a file under the lab HOME or /tmp")
    if how not in ("hold", "release"):
        die("lock: hold or release")
    st, t = need(run, name)
    c, pf = container(st, t), lock_pidfile(p)

    def ex(*cmd, timeout=60):
        return subprocess.run(["docker", "exec", "-u", "lab", c, *cmd], capture_output=True, env=labiso.HOST_ENV,
                              timeout=timeout)

    def held():   # a second, non-blocking taker is refused while the lock is held
        return ex("sh", "-c", 'exec 9>>"$1" && flock -n -x 9', "probe", p).returncode != 0
    if how == "hold":
        if ex("sh", "-c", 'test -s "$1" && kill -0 "$(cat "$1")" 2>/dev/null', "pid", pf).returncode == 0:
            die(f"lock {p}: already held")
        if ex("sh", "-c", 'command -v flock >/dev/null').returncode != 0:
            die(f"lock {p}: the target has no flock")
        r = subprocess.run(["docker", "exec", "-d", "-u", "lab", c, "sh", "-c",
                            'mkdir -p "${1%/*}" && exec 9>>"$1" && flock -x 9 && echo $$ > "$2" && exec sleep 2147483647',
                            "holder", p, pf], capture_output=True, env=labiso.HOST_ENV, timeout=60)
        for _ in range(50):
            if r.returncode == 0 and held():
                return
            time.sleep(0.2)
        die(f"lock {p}: not held: {r.stderr.decode(errors='replace').strip()[-300:]}")
    r = ex("sh", "-c", 'test -s "$1" && kill "$(cat "$1")" && rm -f "$1"', "release", pf)
    if r.returncode != 0:
        die(f"lock {p}: not held by sshtarget")
    for _ in range(50):
        if not held():
            return
        time.sleep(0.2)
    die(f"lock {p}: still held after the release")


def main(a):
    verb = a[0] if a else ""
    if verb == "files" and len(a) == 4:
        if not RUN_RE.fullmatch(a[1]):
            die(f"bad run id {a[1]!r}")
        return files(a[1], a[2], a[3])
    one = {"exec": None, "log": log, "logins": logins, "machine-settings": machine_settings, "otp": otp, "rekey": rekey, "cut": cut, "heal": heal, "free": free,
           "commit": commit, "hostkeys": hostkeys, "hostkeyart": hostkeyart}
    if verb == "build":
        return build(a[1:])
    for run in a[1:2] if verb in ("up", "down", "agent", *one) else a[1:] if verb == "gc" else []:
        if not RUN_RE.fullmatch(run):
            die(f"bad run id {run!r}")
    challenges = host_options = None
    if verb == "up" and "--host-options" in a:
        i = a.index("--host-options")
        if i + 1 >= len(a):
            die("--host-options needs a file")
        host_options, a = a[i + 1], a[:i] + a[i + 2:]
    if verb == "up" and "--challenges" in a:
        i = a.index("--challenges")
        if i + 1 >= len(a):
            die("--challenges needs a file")
        challenges, a = a[i + 1], a[:i] + a[i + 2:]
    docker_socket = None
    if verb == "up" and "--docker-socket" in a:   # kit #447: the run's engine socket, mounted as the target's Docker
        i = a.index("--docker-socket")
        if i + 1 >= len(a):
            die("--docker-socket needs the engine's socket path")
        docker_socket, a = a[i + 1], a[:i] + a[i + 2:]
        import stat as _stat
        if not os.path.isabs(docker_socket) or not os.path.exists(docker_socket) \
                or not _stat.S_ISSOCK(os.stat(docker_socket).st_mode):
            die(f"--docker-socket {docker_socket!r} is not a socket")
    if verb == "up" and "--workspace" in a:
        i = a.index("--workspace")
        if i + 1 >= len(a):
            die("--workspace needs a path")
        ws, a = a[i + 1], a[:i] + a[i + 2:]
        if len(a) >= 4 and a[2].isdigit():
            return up(a[1], int(a[2]), a[3:], workspace=ws, challenges=challenges, host_options=host_options,
                      docker_socket=docker_socket)
    if verb == "up" and len(a) >= 4 and a[2].isdigit():
        return up(a[1], int(a[2]), a[3:], challenges=challenges, host_options=host_options, docker_socket=docker_socket)
    if verb == "agent" and len(a) >= 2:   # agent <run> [--socket <name>] [--confirm]
        rest, name, confirm = a[2:], None, False
        while rest:
            if rest[0] == "--confirm":
                confirm, rest = True, rest[1:]
            elif rest[0] == "--socket" and len(rest) >= 2:
                name, rest = rest[1], rest[2:]
            else:
                die("usage: sshtarget agent <run> [--socket <name>] [--confirm]")
        return agent(a[1], name, confirm)
    if verb == "down" and len(a) == 2:
        return down(a[1])
    if verb == "gc":
        return gc(a[1:])
    if verb == "installer" and len(a) in (2, 3):
        return print(installer_of(a[1], a[2] if len(a) == 3 else
                                  os.environ.get("ENCODE_CODE_CLI") or "/usr/share/code/bin/code"))
    if verb == "status" and len(a) == 1:
        return status()
    if verb == "exec" and len(a) == 4:
        return exec_(a[1], a[2], a[3])
    if verb in ("put", "mkdir") and len(a) in (4, 5) and RUN_RE.fullmatch(a[1]):
        return (put if verb == "put" else mkdir)(a[1], a[2], a[3], a[4] if len(a) == 5 else None)
    if verb == "rm" and len(a) == 4 and RUN_RE.fullmatch(a[1]):
        return rm(a[1], a[2], a[3])
    if verb == "put-root" and len(a) in (4, 5) and RUN_RE.fullmatch(a[1]):
        return put_root(a[1], a[2], a[3], a[4] if len(a) == 5 else None)
    if verb == "rm-root" and len(a) == 4 and RUN_RE.fullmatch(a[1]):
        return rm_root(a[1], a[2], a[3])
    if verb in ("touch", "lock") and len(a) == 5 and RUN_RE.fullmatch(a[1]):
        return (touch if verb == "touch" else lock)(a[1], a[2], a[3], a[4])
    if verb == "jump" and len(a) == 4 and RUN_RE.fullmatch(a[1]):
        return jump_action(a[1], a[2], a[3])
    if verb in one and verb != "exec" and len(a) == 3:
        return one[verb](a[1], a[2])
    sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
