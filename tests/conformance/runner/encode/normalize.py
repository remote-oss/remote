"""Normalization of volatile values in observations before two runs (or a replay and its expectation) are compared.

Every replacement is a NAMED rule with a named placeholder; the list of rules (with NORM_VERSION) is written into each
case's `recorded.normalization` and each transcript, so a reviewer can see exactly what was abstracted away.
Run-specific paths come first (longest first), then identity, then the pattern rules in order.
"""
import os
import re

import yaml

import redact

NORM_VERSION = 26  # 2: ${FIXTURES_WS}; 3: ${bind.<name>}; 4: R-34 command lines (<docker command> ...);
#                  5: environment noise dropped from notification observations (ENV_NOISE)
#                  6: the extension's host temp root (per window since the R-42 temp-root amendment)
#                  7: VS Code core's keychain-write warning is environment noise (kit parity, 2026-10-02)
#                  8: ${SSH_HOST}, an SSH window's host alias (2026-10-03; only runs of SSH-window profiles have one)
#                  9: ${SSH_TARGET_ADDR}, a per-run SSH target's address (kit #170; only runs with an sshtarget variant)
#                 10: VS Code core's extension-recommendation prompt is environment noise, matched by its buttons (R-106)
#                 11: ${RELAY}, the kit's askpass relay path (athena on kit #186: remote.SSH.path holds it, F-2101 AC-26
#                     logs that setting, and the kit is not under ROOT)
#                 12: ${SSH_HOST_UPPER}, the SSH host alias in upper case (athena on F-2409 BR-3/AC-4), before ssh-host
#                 13: ${SSH_TARGET_FINGERPRINT} and ${SSH_TARGET_FINGERPRINT_NEW}, the per-case target's own host key
#                     fingerprints, bound per run (athena on #198: a pattern would let a wrong fingerprint pass)
#                 14: ${SSH_HOST}, ${SSH_HOST_UPPER} and ${SSH_TARGET_ADDR} also before a sentence's full stop ("... on
#                     <alias>."): a '.' ends the token unless a name character follows it (F-2601 AC-23/29)
#                 15: the remote indicator's label cut by core ("SSH: " + the alias's first 35 characters + "…", F-2502
#                     BR-9) is "SSH: ${SSH_HOST}", the uncut form; any other cut stays literal (athena on #229)
#                 16: a notification's determinate progress is `determinate: true`, not its run-dependent `percent`
#                     (athena on kit #241: F-2403 AC3-1/AC4-2 recorded 1 and 4 where runs read 1, 6 and 18)
#                 17: Docker Compose's own container label com.docker.compose.version is <COMPOSE_VERSION>, not the
#                     engine fixture's Compose plugin version (the engine fixtures of the two architectures carry
#                     different ones; the reference extension never sets it)
#                 18: ${PORT_<NAME>}, a client port the case's fixture.client_ports made (kit #289, K1): a whole number,
#                     never part of a longer one (only runs with client ports; nothing an older expect holds changes)
#                 19: ${WORKSPACES}, the folder that holds the case workspaces (the parent of ${WORKSPACE}), and
#                     ${USER_HOME}, the real home of the account that records (${HOME} is only the run's private one),
#                     so neither room path reaches an expect (publish hygiene refuses both). Renaming for ${WORKSPACES}:
#                     an older expect holds it as ${ROOT}/.../workspaces/encode
#                 20: ${COMPANION_<n>_ID}, a companion's id (the n-th of the run's companions, for the extension steps
#                     and the extension page, F-2007), with the extension under test's id, longest first: either can be
#                     the start of the other. No older expect holds a companion's id (none in any room's cases on
#                     2026-12-02), so nothing it held is renamed and the version is not in RENAMING_VERSIONS
#                 21: ${SSH_TARGET_RANDOMART} and ${SSH_TARGET_RANDOMART_NEW}, VisualHostKey's pictures of the per-case
#                     target's own host keys, bound per run like the fingerprints (F-2305 AC-25). No older expect holds
#                     one (the relay refused the question until then), so the version is not in RENAMING_VERSIONS
#                 22: ${SSH_JUMP_ADDR}, the first bastion's address on a jump route, and ${SSH_JUMP_FINGERPRINT} /
#                     ${SSH_JUMP_FINGERPRINT_NEW}, its own host key fingerprints, bound per run like the target's (F-2310,
#                     2026-12-03). Only runs whose target has a bastion; no older expect holds one as a placeholder, so
#                     the version is not in RENAMING_VERSIONS
#                 23: the date and time in a log file's name (<DATE>T<TIME>Z: 2026-12-03T16-57-43.686Z, the dashed form
#                     an extension's log names and editor tab titles carry; F-0503 AC-17). Before v23 its
#                     time stayed literal, so no expect could hold one (it differs in every run); not in RENAMING_VERSIONS
#                 24: a window host's own paths (a Windows or macOS window host, 2026-12-03, F-6203 AC-6): the run's case
#                     folder there, its workspaces folder and the host account's home become ${WORKSPACE}, ${WORKSPACES}
#                     and ${USER_HOME}, in every form a path takes there (C:\x, C:/x, /c:/x, /c%3A/x, /mnt/c/x; either
#                     drive-letter case). Exact run values only (HOST_* placeholders, or for a run from before v24 the
#                     Windows folder its ${WSL_FOLDER} names under /mnt/<drive>). Before v24 those paths stayed literal,
#                     and publish hygiene held any expect with one; not in RENAMING_VERSIONS
#                 25: a Dev Containers authority's own target (2026-12-03): dev-container+<hex>,
#                     attached-container+<hex> and k8s-container+<hex> carry UTF-8 JSON as hex (the host folder, a
#                     container name), so the room's paths inside them stayed literal and hidden from hygiene. The hex is
#                     decoded, normalized by every rule with the run's exact values, and encoded again, so replays compare
#                     hex to hex. An older expect holding such a path inside the hex would now differ: in
#                     RENAMING_VERSIONS, and renormalize.py rewrites it from the runs' transcripts (no re-record)
#                 26: a generated SSH target alias (sshtarget's sshlab-<run>-<name>; the run is encode-s<slot>-<case>,
#                     so the alias differs per slot) is ${SSH_HOST} also inside a longer word: the jump variant's
#                     bastion alias <alias>-jump, a case's own name built from %n (tok-lab-<alias>). Only an alias the
#                     kit generated (GENERATED_ALIAS): a hand-made one (a host entry's ssh_target) keeps the whole-word rule. An older
#                     expect holding one literally (kit #418): in RENAMING_VERSIONS; renormalize.py rewrites it from
#                     the runs' transcripts (no re-record)
# athena on kit #236: the versions whose rules RENAME a placeholder an older expect already holds, so "an older version
# compares as before" cannot hold for such an expect. Versions that only add a placeholder for text an older expect held
# literally are not listed. An expect recorded before a version here, holding that version's old-form token, is
# not-comparable for a runner at or past it: "re-record", never a pass or a fail (record.norm_version_refusal).
RENAMING_VERSIONS = {13: "the per-case target's fingerprint: ${bind.<name>} -> ${SSH_TARGET_FINGERPRINT}",
                     16: "a notification's progress: percent -> determinate: true",
                     17: "Compose's version label: its value -> <COMPOSE_VERSION>",
                     19: "the case workspaces' folder: ${ROOT}/.../workspaces/encode -> ${WORKSPACES}",
                     25: "a Dev Containers authority's hex target: the room's paths inside it -> their placeholders "
                         "(renormalize.py --write rewrites it, no re-record)",
                     26: "a generated SSH target alias inside a longer word -> ${SSH_HOST} (renormalize.py --write "
                         "rewrites it, no re-record)"}
# v26: an SSH target alias the kit generated (sshtarget.make_target: sshlab-<run>-<name>, the run encode-s<slot>-<case>)
GENERATED_ALIAS = re.compile(r"sshlab-[a-z0-9][a-z0-9.-]*-[a-z0-9]+")
# what v26 names, as an older expect held it literally: a generated alias of a recording slot (whole-word forms were
# already ${SSH_HOST} since v8, so any left is inside a longer word)
OLD_GENERATED_ALIAS = re.compile(r"(?i)sshlab-encode-s\d+-")
# v17: Docker Compose stamps every container it creates with its own version under this label; the value is the engine
# fixture's, never the extension's. As a mapping key (a container's labels) or as text (`name=value`, or JSON in a
# captured string), the value becomes the marker; the label's presence still counts.
COMPOSE_LABEL = "com.docker.compose.version"
COMPOSE_PLACEHOLDER = "<COMPOSE_VERSION>"
COMPOSE_IN_TEXT = re.compile(r'(?:(?<=com\.docker\.compose\.version=)|(?<=com\.docker\.compose\.version":")'
                             r'|(?<=com\.docker\.compose\.version": "))(?!<COMPOSE_VERSION>)[0-9A-Za-z.+_-]+')
BIND_TOKEN = re.compile(r"\$\{bind\.([a-z0-9_]+)\}")
# a bind that holds a host key fingerprint, from its own definition: its name, observation path or match regex
FINGERPRINT_HINT = re.compile(r"(?i)fingerprint|host_?key|sha256|md5|(?:^|[^a-z])fp(?:$|[^a-z])")


def bind_definitions(case):
    """{name: (path, match)} of the case's observe-step binds."""
    out = {}
    for st in case.get("steps") or []:
        arg = st.get("observe") if isinstance(st, dict) else None
        for name, spec in ((arg or {}).get("bind") or {}).items() if isinstance(arg, dict) else ():
            path, rx = (spec, None) if isinstance(spec, str) else ((spec or {}).get("path"), (spec or {}).get("match"))
            out[name] = (str(path or ""), str(rx or ""))
    return out


def renamed_tokens(case, version):
    """For an expect recorded under `version`: [(renaming version, why)] for each rename past it whose old-form token
    the expect holds. v13: a ${bind.<name>} in the expect whose bind is a fingerprint by its definition, or has no
    definition in the case (undecidable: this case alone, athena on #236)."""
    out = []
    if 13 in RENAMING_VERSIONS and version < 13 <= NORM_VERSION:
        import json as _json
        used = sorted(set(BIND_TOKEN.findall(_json.dumps(case.get("expect")))))
        defs = bind_definitions(case)
        fps = [b for b in used if b in defs and any(FINGERPRINT_HINT.search(x) for x in (b, *defs[b]))]
        undecided = [b for b in used if b not in defs]
        if fps:
            out.append((13, f"${{bind.{fps[0]}}} holds the target fingerprint"))
        elif undecided:
            out.append((13, f"${{bind.{undecided[0]}}} has no bind definition in the case (undecidable)"))
    if 16 in RENAMING_VERSIONS and version < 16 <= NORM_VERSION:
        where = _notification_percent(case.get("expect"))
        if where:
            out.append((16, f"{where} holds a percent"))
    if 17 in RENAMING_VERSIONS and version < 17 <= NORM_VERSION:
        where = compose_version_at(case.get("expect"))
        if where:
            out.append((17, f"{where} holds Compose's version"))
    if 19 in RENAMING_VERSIONS and version < 19 <= NORM_VERSION:
        import json as _json
        m = OLD_WORKSPACES.search(_json.dumps(case.get("expect")))
        if m:
            out.append((19, f"the expect holds {m.group(0)}"))
    if 25 in RENAMING_VERSIONS and version < 25 <= NORM_VERSION:
        import json as _json
        for m in HEX_AUTHORITY.finditer(_json.dumps(case.get("expect"))):
            dec = hex_decode(m.group(2))
            if dec and RUN_PATH_IN_HEX.search(dec):
                out.append((25, f"a {m.group(1)}<hex> authority holds a room path"))
                break
    if 26 in RENAMING_VERSIONS and version < 26 <= NORM_VERSION:
        import json as _json
        m = OLD_GENERATED_ALIAS.search(_json.dumps(case.get("expect")))
        if m:
            out.append((26, f"the expect holds a generated SSH target alias ({m.group(0)}...) inside a longer word"))
    return out


def generated_alias(alias):
    """Whether an SSH host alias is one the kit generated (v26), so unique enough to name inside a longer word."""
    return bool(alias) and GENERATED_ALIAS.fullmatch(str(alias)) is not None


def _alias_sub(s, alias, placeholder):
    """`alias` -> `placeholder` in `s`: a generated alias also inside a longer word (v26: no letter or digit on either
    side, so a '-' or '_' may join it), a hand-made one as a whole name only. Either way it is no part of a longer
    dotted name ("<alias>.example" is another host; v14: a '.' after it ends a sentence)."""
    if generated_alias(alias.lower()):
        return re.sub(r"(?<![A-Za-z0-9.])" + re.escape(alias) + r"(?![A-Za-z0-9]|\.[\w-])", placeholder, s)
    return re.sub(r"(?<![\w.-])" + re.escape(alias) + NAME_END, placeholder, s)


def ssh_alias_marker(obj, ctx):
    """`obj` (an expect recorded before v26) with v26 applied alone: the run's generated alias, and its upper-case form,
    inside a longer word becomes ${SSH_HOST} / ${SSH_HOST_UPPER} (renormalize's allowed rewrite)."""
    host = str(ctx.get("SSH_HOST") or "")
    if not generated_alias(host):
        return obj
    if isinstance(obj, str):
        up = _upper_host(ctx)
        return _alias_sub(_alias_sub(obj, up, "${SSH_HOST_UPPER}") if up else obj, host, "${SSH_HOST}")
    if isinstance(obj, list):
        return [ssh_alias_marker(v, ctx) for v in obj]
    if isinstance(obj, dict):
        return {k: ssh_alias_marker(v, ctx) for k, v in obj.items()}
    return obj


# v25: authorities whose target is hex-encoded UTF-8 JSON (Dev Containers: a host folder, a container name)
HEX_AUTHORITY = re.compile(r"(dev-container|attached-container|k8s-container)\+((?:[0-9a-fA-F]{2}){4,})")
# what v25 names inside one, as an older expect held it literally: a room account's home, the lab workspaces folder
RUN_PATH_IN_HEX = re.compile(r"/home/(?!(?:vscode|node|root)\b|lab(?![\w.-]))[A-Za-z_][\w.-]*|/Users/[A-Za-z_]|"
                             r"[A-Za-z]:\\{1,2}Users\\{1,2}(?!lab(?![\w.-]))[A-Za-z_]|/workspaces/encode(?![\w.-])")


def hex_decode(h):
    """The text a hex authority carries, or None: UTF-8 that reads as JSON (an object or a string)."""
    try:
        text = bytes.fromhex(h).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return None
    return text if text[:1] in ("{", '"') else None


def _hex_sub(s, ctx):
    """v25: each hex authority's text normalized by every rule and encoded again (lower-case hex, as VS Code writes)."""
    def one(m):
        dec = hex_decode(m.group(2))
        if dec is None:
            return m.group(0)
        return m.group(1) + "+" + norm_str(dec, ctx).encode("utf-8").hex()
    return HEX_AUTHORITY.sub(one, s) if "container+" in s else s


def hex_authority_marker(obj, ctx):
    """`obj` (an expect recorded before v25) with v25 applied alone: each hex authority's text normalized and encoded
    again (renormalize's allowed rewrite)."""
    if isinstance(obj, str):
        return _hex_sub(obj, ctx)
    if isinstance(obj, list):
        return [hex_authority_marker(v, ctx) for v in obj]
    if isinstance(obj, dict):
        return {k: hex_authority_marker(v, ctx) for k, v in obj.items()}
    return obj


# v19: the case workspaces' folder as v18 and older wrote it (${ROOT}, then the room's or the runner's folder of the
# case workspaces): whole, or with another case's workspace below it
OLD_WORKSPACES = re.compile(r"\$\{ROOT\}/(?:lab/)?workspaces/encode(?![\w.-])")
ROOM_PATH_KEYS = ("WORKSPACES", "USER_HOME")   # v19's placeholders


def account_home():
    """The real home of the account running the recorder or the runner (not the run's private HOME), or None when it
    is no path a placeholder could stand for ("/")."""
    import pwd
    try:
        home = pwd.getpwuid(os.getuid()).pw_dir.rstrip("/")
    except KeyError:   # an account with no passwd entry (a bare container): never guessed from $HOME
        return None
    return home if home.startswith("/") and home not in ("/tmp", "/var/tmp") else None


def room_paths(ctx):
    """`ctx` with v19's placeholders filled where it has none (a transcript recorded before v19): ${WORKSPACES} is
    the parent of the run's ${WORKSPACE}, ${USER_HOME} this account's home (records never leave the room that made
    them, so it is the recording account's)."""
    out = dict(ctx)
    if not out.get("WORKSPACES") and out.get("WORKSPACE"):
        out["WORKSPACES"] = os.path.dirname(str(out["WORKSPACE"]).rstrip("/"))
    if not out.get("USER_HOME"):
        home = account_home()
        if home:
            out["USER_HOME"] = home
    return out


# v24: a window host's own paths, bound by provision for a window on another host (HOST_WORKSPACE: the case folder there,
# HOST_WORKSPACES: its parent, HOST_HOME: the host account's home), each to the placeholder its local counterpart has
HOST_PATH_KEYS = (("HOST_WORKSPACE", "WORKSPACE"), ("HOST_WORKSPACES", "WORKSPACES"), ("HOST_HOME", "USER_HOME"))
_WIN_PATH = re.compile(r"([A-Za-z]):[\\/](.+)")


def _host_home(path):
    """The host account's home a host path lies in (C:\\Users\\<name> or /Users/<name>), else None."""
    m = re.match(r"([A-Za-z]:\\Users\\[^\\]+)(?:\\|$)", path) or re.match(r"(/Users/[^/]+)(?:/|$)", path)
    return m.group(1) if m else None


def host_case_paths(case_path):
    """{HOST_WORKSPACE, HOST_WORKSPACES, HOST_HOME?} for a window host's exact case folder (where the run's case folder is
    kept on that host)."""
    win = bool(_WIN_PATH.fullmatch(case_path))
    sep = "\\" if win else "/"
    out = {"HOST_WORKSPACE": case_path.rstrip(sep), "HOST_WORKSPACES": case_path.rstrip(sep).rsplit(sep, 1)[0]}
    home = _host_home(case_path)
    if home:
        out["HOST_HOME"] = home
    return out


def host_paths(ctx):
    """The run's window-host paths: its HOST_* placeholders, or for a run recorded before v24 the Windows case folder its
    ${WSL_FOLDER} names under /mnt/<drive> (a WSL window opened on the host's own folder). {} for any other run."""
    out = {k: str(ctx[k]) for k, _ in HOST_PATH_KEYS if ctx.get(k)}
    if not out.get("HOST_WORKSPACE"):
        m = re.fullmatch(r"/mnt/([a-z])/(.+?)/?", str(ctx.get("WSL_FOLDER") or ""))
        if m:
            out = dict(host_case_paths(f"{m.group(1).upper()}:\\" + m.group(2).replace("/", "\\")), **out)
    return out


def _host_forms(ctx):
    """[(exact form, placeholder)] of the run's window-host paths, longest first: a Windows path as C:\\x, C:/x,
    /c:/x (a URI's path), /c%3A/x (its encoded form) and /mnt/c/x (a WSL distro's view), either drive-letter case; a
    macOS path as it is."""
    out = []
    for key, local in HOST_PATH_KEYS:
        value = host_paths(ctx).get(key)
        if not value:
            continue
        m = _WIN_PATH.fullmatch(value)
        if not m:
            out.append((value, "${" + local + "}"))
            continue
        rest = m.group(2).replace("\\", "/")
        for d in {m.group(1).upper(), m.group(1).lower()}:
            out += [(f"{d}:\\" + rest.replace("/", "\\"), "${" + local + "}"), (f"{d}:/{rest}", "${" + local + "}"),
                    (f"/{d}:/{rest}", "${" + local + "}"), (f"/{d}%3A/{rest}", "${" + local + "}")]
        out.append((f"/mnt/{m.group(1).lower()}/{rest}", "${" + local + "}"))
    return sorted(set(out), key=lambda fp: -len(fp[0]))


def _host_sub(s, ctx):
    """v24: the window host's paths in `s`, whole paths only (never a longer name: no name character after one)."""
    for form, placeholder in _host_forms(ctx):
        lead = "" if form.startswith("/") else r"(?<![\w.-])"
        s = re.sub(lead + re.escape(form) + r"(?![\w.-])", placeholder, s)
    return s


def _home_rx(value):
    """${USER_HOME} replaces whole paths only: never a home inside a longer name, or below another folder."""
    return re.compile(r"(?<![\w.-])" + re.escape(value) + r"(?![\w.-])")


def room_path_marker(obj, ctx):
    """`obj` (an expect recorded before v19) with v19 applied alone: the folder of the case workspaces in its older form
    becomes ${WORKSPACES}, and the account's home ${USER_HOME} (renormalize's allowed rewrite)."""
    ws, home = ctx.get("WORKSPACES"), ctx.get("USER_HOME")
    old = {k: v for k, v in ctx.items() if k not in ROOM_PATH_KEYS}
    old_ws = None
    if ws:
        old_ws = str(ws)
        for name, value in _path_pairs(old):
            old_ws = old_ws.replace(value, "${" + name + "}")

    def one(s):
        if old_ws:
            s = re.sub(re.escape(old_ws) + r"(?![\w.-])", "${WORKSPACES}", s)
        if home:
            s = _home_rx(str(home)).sub("${USER_HOME}", s)
        return _host_sub(s, ctx)   # v24: the window host's own paths, as norm_str now names them
    if isinstance(obj, str):
        return one(obj)
    if isinstance(obj, list):
        return [room_path_marker(v, ctx) for v in obj]
    if isinstance(obj, dict):
        return {k: room_path_marker(v, ctx) for k, v in obj.items()}
    return obj


def compose_version_at(obj, path="", key=None):
    """The first path in an expect where Compose's version label holds a value, not the v17 marker, or None."""
    if isinstance(obj, str):
        return (path or "/") if (key == COMPOSE_LABEL and obj != COMPOSE_PLACEHOLDER) or COMPOSE_IN_TEXT.search(obj) else None
    items = obj.items() if isinstance(obj, dict) else enumerate(obj) if isinstance(obj, list) else ()
    for k, v in items:
        hit = compose_version_at(v, f"{path}/{k}", k if isinstance(obj, dict) else key)
        if hit:
            return hit
    return None


def compose_marker(obj, key=None):
    """`obj` with v17 applied alone: Compose's version label's value is the marker (renormalize's allowed rewrite)."""
    if isinstance(obj, str):
        return COMPOSE_PLACEHOLDER if key == COMPOSE_LABEL else COMPOSE_IN_TEXT.sub(COMPOSE_PLACEHOLDER, obj)
    if isinstance(obj, list):
        return [compose_marker(v, key) for v in obj]
    if isinstance(obj, dict):
        return {k: compose_marker(v, k) for k, v in obj.items()}
    return obj


def _notification_percent(obj, path="", key=None):
    """The first path in an expect where a notification item holds `percent` (v16 renamed it), or None."""
    if isinstance(obj, dict):
        if key in NOTIFICATION_KEYS and "percent" in obj:
            return path or "/"
        for k, v in obj.items():
            hit = _notification_percent(v, f"{path}/{k}", k)
            if hit:
                return hit
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            hit = _notification_percent(v, f"{path}/{i}", key)
            if hit:
                return hit
    return None


_HERE = os.path.dirname(os.path.abspath(__file__))
# Where a host alias or an address ends (version 14): no name character next, and a '.' only as punctuation, not as the
# start of a longer dotted name ("sshlab-x." ends a sentence; "sshlab-x.example" is another host).
NAME_END = r"(?![\w-]|\.[\w-])"
ADDR_END = r"(?!\w|\.\w)"


def _client_ports(ctx):
    """The run's client ports (kit #289, K1), longest number first so a port is never cut by a shorter one."""
    return sorted(((k, str(v)) for k, v in ctx.items() if k.startswith("PORT_") and str(v).isdigit()),
                  key=lambda kv: (-len(kv[1]), kv[0]))
ELLIPSIS = "\u2026"
# athena on #229: core cuts the remote indicator's host label to its first LABEL_MAX characters plus "…" (F-2502 BR-9 and
# AC-19; [oss] remoteIndicator.ts REMOTE_STATUS_LABEL_MAX_LENGTH), so "SSH: <alias>" keeps 35 characters of the alias.
LABEL_MAX = 40
SSH_LABEL = "SSH: "


def cut_label(label):
    """The host label as core shows it: unchanged up to LABEL_MAX characters, else its first LABEL_MAX plus "…"."""
    return label if len(label) <= LABEL_MAX else label[:LABEL_MAX] + ELLIPSIS

# (name, placeholder, regex, description); applied to every string value, in this order, after the path rules
PATTERN_RULES = [
    ("sha256-digest", "<SHA256>", r"sha256:[0-9a-f]{64}", "image ids and digests"),
    ("hex-64", "<HEX64>", r"(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])", "container ids, volume-name and image-name hashes"),
    ("hex-40", "<HEX40>", r"(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])", "commit ids (VS Code commit, git heads)"),
    ("hex-12", "<HEX12>", r"(?<![0-9A-Za-z])(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{12}(?![0-9A-Za-z])",
     "short container/image ids"),
    ("iso-timestamp", "<TIMESTAMP>", r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?",
     "timestamps"),
    ("log-file-stamp", "<DATE>T<TIME>Z", r"(?<!\d)\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:\.\d+)?Z(?![A-Za-z0-9])",
     "the date and time in a log file's name (v23)"),
    ("date", "<DATE>", r"(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)", "dates"),
    ("clock", "<TIME>", r"(?<![\d:])\d{1,2}:\d{2}:\d{2}(?:\.\d+)?(?![\d:])", "clock times"),
    ("relative-age", "<AGO>",
     r"\b(?:a few seconds|a minute|an hour|a day|a week|a month|a year|\d+ (?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)) ago\b",
     "relative ages (\"4 days ago\")"),
    ("duration", "<DURATION>", r"(?<![\w.])\d+(?:\.\d+)?\s?(?:ms|s)\b", "durations (\"1.2s\", \"350 ms\")"),
    ("host-port", r"\1:<PORT>", r"\b(127\.0\.0\.1|localhost|0\.0\.0\.0):\d{2,5}\b", "local ports"),
    ("private-daemon", "labdind-<RUN>", r"labdind-encode-s\d+", "the run's private daemon container"),
    ("slot-unit", "lab-code-<SLOT>", r"lab-code-\d+", "the run's slot unit"),
] + [tuple(r) for r in redact.ROOM_RULES.get("NORM_PATTERN_RULES", ())]   # then the extension's own (its host temp root)
_COMPILED = [(n, p, re.compile(rx)) for n, p, rx, _ in PATTERN_RULES]
# the container names the extension's engine generates (none without the room's rule)
GENERATED_NAME = redact.ROOM_RULES.get("GENERATED_NAME") or re.compile(redact.NOTHING)

# Environment noise (2026-10-02, version 5): notifications VS Code core raises because of the machine the editor runs on,
# not because of the extension under test. They are dropped from every notification observation (visible toasts and
# the notification center) before anything is compared; publish_tests.py refuses a crossing case whose expect still
# holds one. Only core notifications (no source) match. (rule, pattern on the notification text, why)
ENV_NOISE = [
    ("env-noise-core-file-watcher",
     re.compile(r"^(File changes watcher stopped unexpectedly\.|Unable to watch for file changes\.)"),
     "VS Code core's file-watcher warnings: the host ran out of inotify instances (watcher stopped) or watches (ENOSPC)"),
    ("env-noise-core-keychain-write", re.compile(r"^Writing login information to the keychain failed with error "),
     "VS Code core's keychain-write warning: the machine's OS keyring is locked or missing"),
]
# R-106 (athena): VS Code core's extension-recommendation prompt names a different extension each time, so it is matched
# by its BUTTONS, never its text: a notification with no source whose button set is exactly this one. A notification of
# the extension under test has a source and is never matched.
ENV_NOISE_BUTTONS = [
    ("env-noise-core-recommendation", ("Install", "Show Recommendations"),
     "VS Code core's extension-recommendation prompt: the editor's own default, not the extension under test"),
]
# Cases whose subject IS such a prompt keep it (R-106 guard a): exempt from the button rule only.
R106_EXEMPT = frozenset({
    "F-1406-AC3-2",   # Dev Containers, reference-only: core recommends the extension for the folder and devcontainer.json
})
NOTIFICATION_KEYS = ("notifications", "notification_center")


def dropped_noise(obj, key=None, counts=None, case=None):
    """{ENV_NOISE rule: how many items it dropped} over an observation (R-106: every drop is counted, never silent)."""
    counts = {} if counts is None else counts
    if isinstance(obj, list):
        for v in obj:
            hit = env_noise(v, case) if key in NOTIFICATION_KEYS else None
            if hit:
                counts[hit] = counts.get(hit, 0) + 1
            else:
                dropped_noise(v, None, counts, case)
    elif isinstance(obj, dict):
        for k, v in obj.items():
            dropped_noise(v, k, counts, case)
    return counts


def env_noise(item, case=None):
    """The ENV_NOISE rule a notification observation item matches, or None. A case in R106_EXEMPT keeps the
    recommendation prompt (the button rule); the text rules apply to every case."""
    if not isinstance(item, dict) or item.get("source"):
        return None
    text = str(item.get("text") or "")
    hit = next((name for name, rx, _ in ENV_NOISE if rx.search(text)), None)
    if hit:
        return hit
    buttons = item.get("buttons")
    if case in R106_EXEMPT:
        return None
    if isinstance(buttons, list) and all(isinstance(b, str) for b in buttons):   # both observers: a list of labels
        return next((name for name, want, _ in ENV_NOISE_BUTTONS if sorted(buttons) == sorted(want)), None)
    return None


def identity_config():
    with open(os.environ.get("ENCODE_IDENTITY") or f"{_HERE}/identity.yaml", encoding="utf-8") as f:
        return yaml.safe_load(f)


def rules_used(ctx):
    """The rule list recorded with every expectation."""
    paths = [dict({"rule": f"path-{k.lower()}", "placeholder": "${" + k + "}"},
                  **({"applies": "whole paths"} if k == "USER_HOME" else {})) for k, _ in _path_pairs(ctx)]
    paths += [{"rule": f"path-{k.lower().replace('_', '-')}", "placeholder": "${" + local + "}",
               "applies": "whole paths, every form the window host writes them in"}
              for k, local in HOST_PATH_KEYS if host_paths(ctx).get(k)]
    ident = [
        {"rule": "extension-id", "placeholder": "${EXT_ID}", "applies": "everywhere"},
    ] + [{"rule": "companion-id", "placeholder": p, "applies": "whole ids, everywhere (the run's companions; with the "
          "extension id, longest first)"} for _, p in _companions(ctx)] + [
        {"rule": "extension-display-name", "placeholder": "${EXT_NAME}", "applies": "notification source fields"},
        {"rule": "app-name", "placeholder": "${APP_NAME}", "applies": "window titles"},
    ] + ([{"rule": "generated-container-name", "placeholder": "<GENERATED_NAME>",
           "applies": "container names Docker generated (not declared by the case or profile)"}]
         if "GENERATED_NAME" in redact.ROOM_RULES else [])
    pats = [{"rule": n, "placeholder": p.replace("\\1", "<host>"), "what": d} for n, p, _, d in PATTERN_RULES]
    binds = [{"rule": f"bind-{k[5:]}", "placeholder": "${" + k + "}", "applies": "whole tokens"} for k, _ in _binds(ctx)]
    binds += [{"rule": "ssh-target-fingerprint" + ("-new" if k.endswith("_NEW") else ""), "placeholder": "${" + k + "}",
               "applies": "exact values, before every other rule (the per-case target's own host key fingerprints)"}
              for k in FINGERPRINT_KEYS if ctx.get(k)]
    binds += [{"rule": "ssh-jump-fingerprint" + ("-new" if k.endswith("_NEW") else ""), "placeholder": "${" + k + "}",
               "applies": "exact values, with the target's (the jump route's first bastion's own host key fingerprints)"}
              for k in JUMP_FINGERPRINT_KEYS if ctx.get(k)]
    binds += [{"rule": "ssh-target-randomart" + ("-new" if k.endswith("_NEW") else ""), "placeholder": "${" + k + "}",
               "applies": "exact pictures, first (VisualHostKey's randomart of the per-case target's own host keys)"}
              for k in RANDOMART_KEYS if ctx.get(k)]
    binds += [{"rule": "ssh-host-upper", "placeholder": "${SSH_HOST_UPPER}",
               "applies": "whole tokens (the SSH window's host alias in upper case; before ssh-host)"}] if _upper_host(ctx) else []
    binds += [{"rule": "ssh-host", "placeholder": "${SSH_HOST}", "applies": "whole tokens (the SSH window's host alias)"}
              ] if ctx.get("SSH_HOST") else []
    binds += [{"rule": "ssh-target-addr", "placeholder": "${SSH_TARGET_ADDR}",
               "applies": "whole addresses (a per-run SSH target's address)"}] if ctx.get("SSH_TARGET_ADDR") else []
    binds += [{"rule": "ssh-jump-addr", "placeholder": "${SSH_JUMP_ADDR}",
               "applies": "whole addresses (the jump route's first bastion, as the client dials it)"}] \
        if _jump_addr(ctx) else []
    binds += [{"rule": "client-port", "placeholder": "${" + k + "}",
               "applies": "whole numbers (a client port of the case's fixture.client_ports)"} for k, _ in _client_ports(ctx)]
    noise = [{"rule": n, "placeholder": "(dropped)", "applies": "notifications, notification_center: " + why}
             for n, _, why in ENV_NOISE]
    noise += [{"rule": n, "placeholder": "(dropped)", "applies": "notifications, notification_center with no source and "
               "exactly the buttons " + " + ".join(want) + ": " + why} for n, want, why in ENV_NOISE_BUTTONS]
    pats += [{"rule": "compose-version", "placeholder": COMPOSE_PLACEHOLDER,
              "what": f"Docker Compose's own {COMPOSE_LABEL} label (the engine fixture's Compose, not the extension)"}]
    return {"version": NORM_VERSION, "rules": noise + redact.RULES[:2] + paths + binds + ident + pats}


def _upper_host(ctx):
    """The upper-case SSH host alias when it differs from the alias, else None."""
    up = str(ctx.get("SSH_HOST_UPPER") or "")
    return up if up and up != str(ctx.get("SSH_HOST") or "") else None


def _path_pairs(ctx):
    pairs = [(k, str(ctx[k])) for k in ("WORKSPACE", "FIXTURES_WS", "WORKSPACES", "STATE_DIR", "ISO", "HOME", "SLOT_DIR",
                                        "ROOT", "RELAY", "USER_HOME") if ctx.get(k)]
    return sorted(pairs, key=lambda kv: -len(kv[1]))


def _binds(ctx):
    """Values bound by observe steps (per-run values): replaced as whole tokens, longest first; values shorter than
    four characters are left alone (they would match inside ordinary words)."""
    out = [(k, str(v)) for k, v in ctx.items() if k.startswith("bind.") and v is not None and len(str(v)) >= 4]
    return sorted(out, key=lambda kv: -len(kv[1]))


FINGERPRINT_KEYS = ("SSH_TARGET_FINGERPRINT_NEW", "SSH_TARGET_FINGERPRINT")   # the newer key's first: a rekey keeps both
RANDOMART_KEYS = ("SSH_TARGET_RANDOMART_NEW", "SSH_TARGET_RANDOMART")   # v21: VisualHostKey's pictures of the same keys
JUMP_FINGERPRINT_KEYS = ("SSH_JUMP_FINGERPRINT_NEW", "SSH_JUMP_FINGERPRINT")   # v22: the first bastion's own keys


def _jump_addr(ctx):
    """v22: the first bastion's address, when it is one (an IPv4 address) and not the target's own."""
    a = str(ctx.get("SSH_JUMP_ADDR") or "")
    return a if re.fullmatch(r"\d+(?:\.\d+){3}", a) and a != str(ctx.get("SSH_TARGET_ADDR") or "") else None


def _randomarts(ctx):
    """v21 (F-2305 AC-25): [(placeholder name, exact picture)] of the run's own target host keys, as ssh draws them with
    VisualHostKey (11 lines each, SHA256 and MD5 forms; \\x1e-separated in the context). Exact values only, as for the
    fingerprints (athena on #198): any other picture stays literal."""
    return [(k, v) for k in RANDOMART_KEYS for v in str(ctx.get(k) or "").split("\x1e") if v.strip()]


def _fingerprints(ctx):
    """[(placeholder name, exact value)] of the run's own target host keys: every key type's SHA256:<base64> and
    MD5:<hex pairs>, bound at provisioning and after a rekey (space-separated in the context). Only these values map
    back; any other fingerprint stays literal, so a case that shows a wrong one fails (athena on #198)."""
    return [(k, v) for k in FINGERPRINT_KEYS + JUMP_FINGERPRINT_KEYS for v in str(ctx.get(k) or "").split() if v]


def _companions(ctx):
    """v20: [(id, "${COMPANION_<n>_ID}")] of the run's companions (provision: project.toml's order, or the runner's)."""
    return [(str(v), "${" + k + "}") for k, v in sorted(ctx.items()) if COMPANION_ID.fullmatch(k) and v]


COMPANION_ID = re.compile(r"COMPANION_[1-9]\d*_ID")


def reimplementation_equivalents(ident):
    """identity.yaml's reimplementation.equivalents (athena on remote#3767): [{ours, reference, why}], a text the build
    under test shows where the reference shows another by a standing rule, longest first. A replaying runner reads each
    `ours` in an observed string as its `reference` before any other rule; the kit reads none."""
    entries = (ident.get("reimplementation") or {}).get("equivalents") or []
    if not isinstance(entries, list) or not all(
            isinstance(e, dict) and all(isinstance(e.get(k), str) and e[k] for k in ("ours", "reference", "why"))
            for e in entries):
        raise ValueError("identity.yaml: reimplementation.equivalents wants a list of {ours, reference, why}, each a text")
    return sorted(((e["ours"], e["reference"]) for e in entries), key=lambda pair: -len(pair[0]))


def norm_str(s, ctx, key=None):
    if key == COMPOSE_LABEL:   # v17: a container's labels mapping
        return COMPOSE_PLACEHOLDER
    s = _hex_sub(s, ctx)   # v25 first: a hex authority's text, normalized as text, before a rule could cut into the hex
    ident = ctx.get("_identity") or identity_config()
    for ours, reference in reimplementation_equivalents(ident):   # before every rule, as the reference's own text
        s = s.replace(ours, reference)
    s = redact.redact_captured(s)   # R-34: command lines first, so replays compare redacted to redacted
    for name, value in _randomarts(ctx):   # v21: whole pictures first (a picture's rows hold no fingerprint)
        s = s.replace(value, "${" + name + "}")
    for name, value in _fingerprints(ctx):   # first: exact values, before any pattern can cut into one
        s = re.sub(r"(?<![A-Za-z0-9+/:=])" + re.escape(value) + r"(?![A-Za-z0-9+/:=])", "${" + name + "}", s)
    for name, value in _path_pairs(ctx):
        s = _home_rx(value).sub("${USER_HOME}", s) if name == "USER_HOME" else s.replace(value, "${" + name + "}")
    s = _host_sub(s, ctx)   # v24: a window host's own paths (a Windows or macOS window host)
    # The extension id before the bound values (remote-oss/remote#72, F-4003-AC14-1): a bound publisher name can lie
    # inside the id ("remote-oss" in "remote-oss.remote-ssh-edit") and would split it. Bound values are matched with
    # the id already replaced in them too, so a value that contains the id still matches.
    eids = [e for e in ((ident.get(side) or {}).get("extension_id") for side in ("reference", "reimplementation")) if e]
    # v20: the companions' ids with it, longest first (remote-ssh-edit starts with remote-ssh, and a room can have
    # either as its extension under test); a companion's id is a whole id: no name character or ".x"/"-x" after it
    for value, placeholder in sorted([(e, "${EXT_ID}") for e in eids] + _companions(ctx), key=lambda x: -len(x[0])):
        if placeholder == "${EXT_ID}":
            s = s.replace(value, placeholder)
        else:
            s = re.sub(r"(?<![\w.-])" + re.escape(value) + r"(?![\w]|[.-][A-Za-z])", placeholder, s)
    for name, value in _binds(ctx):
        for eid in eids:
            value = value.replace(eid, "${EXT_ID}")
        s = re.sub(r"(?<![A-Za-z0-9])" + re.escape(value) + r"(?![A-Za-z0-9])", "${" + name + "}", s)
    if _upper_host(ctx):   # its upper-case form first, so the two never collide (an alias with no letters has none)
        s = _alias_sub(s, _upper_host(ctx), "${SSH_HOST_UPPER}")
    if ctx.get("SSH_HOST"):   # the SSH window's host alias (title "[SSH: <host>]", the remote indicator); v26: inside a
        s = _alias_sub(s, str(ctx["SSH_HOST"]), "${SSH_HOST}")   # longer word too, when the kit generated it
        # version 15: core's exact cut of the indicator's label maps to the uncut placeholder; any other cut stays literal
        label = SSH_LABEL + str(ctx["SSH_HOST"])
        if len(label) > LABEL_MAX:
            s = s.replace(cut_label(label), SSH_LABEL + "${SSH_HOST}")
    if ctx.get("SSH_TARGET_ADDR"):   # a per-run target's address (an IPv4 address; never part of a longer one)
        s = re.sub(r"(?<![\w.])" + re.escape(str(ctx["SSH_TARGET_ADDR"])) + ADDR_END, "${SSH_TARGET_ADDR}", s)
    if _jump_addr(ctx):   # v22: the first bastion's address, the same way
        s = re.sub(r"(?<![\w.])" + re.escape(_jump_addr(ctx)) + ADDR_END, "${SSH_JUMP_ADDR}", s)
    for name, port in _client_ports(ctx):   # version 18: a client port, a whole number (127.0.0.1:<port>, port <port>)
        s = re.sub(r"(?<![\d.])" + re.escape(port) + r"(?!\d|\.\d)", "${" + name + "}", s)
    if key == "source":
        for side in ("reference", "reimplementation"):
            dn = (ident.get(side) or {}).get("display_name")
            if dn:
                s = re.sub(r"(?<![\w-])" + re.escape(dn) + r"(?![\w-])", "${EXT_NAME}", s)
    if key == "title":
        for app in ident.get("app_names") or []:
            if s == app or s.endswith(" - " + app):
                s = s[: len(s) - len(app)] + "${APP_NAME}"
    for _, placeholder, rx in _COMPILED:
        s = rx.sub(placeholder, s)
    return COMPOSE_IN_TEXT.sub(COMPOSE_PLACEHOLDER, s)   # v17: the label as text


def normalize(obj, ctx, key=None):
    """Recursively normalize every string (dict values and keys) of an observation."""
    if isinstance(obj, str):
        return norm_str(obj, ctx, key)
    if isinstance(obj, list):
        if key in NOTIFICATION_KEYS:   # environment noise is not part of what a case observes
            obj = [v for v in obj if not env_noise(v, (ctx or {}).get("CASE"))]
        if key == "items":   # the editor's copy of a state database, written whenever it likes (remote-oss/remote#72
            # triage): a picker over the profile folders lists it or not by timing, never by the extension
            obj = [v for v in obj if not (isinstance(v, dict) and v.get("label") == "state.vscdb.backup")]
        return [normalize(v, ctx, key) for v in obj]
    if isinstance(obj, dict):
        if key in NOTIFICATION_KEYS and "percent" in obj:   # v16 (athena on kit #241): presence, not the run's value
            obj = dict({k: v for k, v in obj.items() if k != "percent"}, determinate=True)
        return {norm_str(k, ctx) if isinstance(k, str) else k: normalize(v, ctx, k) for k, v in obj.items()}
    return obj


def diff(a, b, path=""):
    """Human-readable differences between two normalized observations (for flaky / fail reports)."""
    out = []
    if isinstance(a, dict) and isinstance(b, dict):
        for k in list(a) + [k for k in b if k not in a]:
            if k not in a:
                out.append(f"{path}/{k}: missing in first, second has {b[k]!r}"[:400])
            elif k not in b:
                out.append(f"{path}/{k}: first has {a[k]!r}, missing in second"[:400])
            else:
                out += diff(a[k], b[k], f"{path}/{k}")
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append(f"{path}: {len(a)} vs {len(b)} items: {a!r} != {b!r}"[:600])
        else:
            for i, (x, y) in enumerate(zip(a, b)):
                out += diff(x, y, f"{path}[{i}]")
    elif a != b:
        out.append(f"{path}: {a!r} != {b!r}"[:400])
    return out
