#!/usr/bin/env python3
"""A slot's display language (kit #328, #426): a case's `locale` starts its window in that language, with the language's
pack installed in the slot; a case without one starts in English with no pack installed.

A case's `locale` (spec()): a language (`de`, `ja`, `pt-br`, `qps-ploc`), which installs its pinned pack; a regional
language with no pack of its own (`de-ch`), which installs its base language's pack, the editor's own fallback; or
{name, packs?, via?}: `packs: []` starts the window in that language with no pack installed (the error path), and two or
more packs are all installed and registered. `via`: `flag` (the window's --locale, which its own relaunches keep) or
`argv` (the slot's argv.json `locale`, as the editor's Configure Display Language writes it, so the case can switch the
language and restart); two or more packs default to argv.

usage: langpack.py <user-data folder> <extensions folder> [<locale>] [--packs a,b|none --via flag|argv] [--argv <argv.json>]
With a locale, the pinned pack goes into the extensions folder through the editor's own CLI (so its extensions.json lists
it) and is registered in <user-data>/languagepacks.json before the window starts: the editor registers an installed pack
only while it starts, so without the entry the first start is English and only the second is not (probe on #328,
2026-12-02). Without a locale, every pinned pack and its entry leave the slot. The window itself takes `--locale=<locale>`
from its launcher (LAB_LOCALE).
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.request
import zipfile

# The packs, from Open VSX, each pinned by version and sha256. Licence: MIT (the vscode-loc repository; the package
# carries no licence file). No German pack exists for 1.132 to 1.139, on Open VSX or elsewhere: the newest is a 1.131
# build, which loads in 1.139.1 (`engines.vscode ^1.131.0`), so core strings added after 1.131 stay English.
PACKS = {
    "de": {"id": "ms-ceintl.vscode-language-pack-de", "version": "1.131.0",
           "url": "https://open-vsx.org/api/MS-CEINTL/vscode-language-pack-de/1.131.0/file/"
                  "MS-CEINTL.vscode-language-pack-de-1.131.0.vsix",
           "sha256": "e064f1e24bc9a16844d6de5e409ae4e477d6a3c8f5603ff2689b69d8d535133b"},
    # kit #426 (F-2002): the same 1.131 builds (`engines.vscode ^1.131.0`). Not Dutch: Open VSX has none newer than
    # 1.48.3, whose core table is keyed by 2020's module paths, so a window "in Dutch" stays English (F-6005, 2026-12-04)
    "pt-br": {"id": "ms-ceintl.vscode-language-pack-pt-br", "version": "1.131.0",
              "url": "https://open-vsx.org/api/MS-CEINTL/vscode-language-pack-pt-br/1.131.0/file/"
                     "MS-CEINTL.vscode-language-pack-pt-br-1.131.0.vsix",
              "sha256": "31cd674f7ae6f10cfb05f882f7bc01fe4e4e3cf9049bcaea4617338a537256e7"},
    "ja": {"id": "ms-ceintl.vscode-language-pack-ja", "version": "1.131.0",
           "url": "https://open-vsx.org/api/MS-CEINTL/vscode-language-pack-ja/1.131.0/file/"
                  "MS-CEINTL.vscode-language-pack-ja-1.131.0.vsix",
           "sha256": "fae5a90170d48121bd8fe246d7d8ecbdab5bf88f21a0d58c94a3cc3af8c0f601"},
    "qps-ploc": {"id": "ms-ceintl.vscode-language-pack-qps-ploc", "version": "1.131.0",
                 "url": "https://open-vsx.org/api/MS-CEINTL/vscode-language-pack-qps-ploc/1.131.0/file/"
                        "MS-CEINTL.vscode-language-pack-qps-ploc-1.131.0.vsix",
                 "sha256": "5f5a60b9e0048f9d8cc46c9306748960a6c0d37c0528b3430c8c2fcd214d44eb"},
}
LOCALES = tuple(PACKS)
LOCALE_RE = re.compile(r"[a-z]{2,3}(?:-[a-z0-9]{2,8})*")   # the editor's own form: de, pt-br, de-ch, qps-ploc
VIA = ("flag", "argv")
ARGV_LOCALE = re.compile(r'(?m)^\s*"locale"\s*:\s*"[^"]*"\s*,?[ \t]*\n?')
CODE = os.environ.get("ENCODE_CODE_CLI") or "/usr/share/code/bin/code"
CACHE = os.environ.get("ENCODE_LANGPACK_DIR") or os.path.expanduser("~/.cache/encode-langpacks")
REGISTRY = "languagepacks.json"


class LangpackError(RuntimeError):
    """A pack that cannot be had at its pin, or a slot the editor's CLI would not change: the window is not started."""


def spec(value):
    """A case's `locale` as (name, packs, via): (None, [], "flag") for none. A language names its pinned pack, or its base
    language's pack when it has none of its own (de-ch: de); {name, packs?, via?} names them itself. Raises LangpackError
    with why when the value is not one of these."""
    if value is None:
        return None, [], "flag"
    if isinstance(value, str):
        name, packs, via = value, None, None
    elif isinstance(value, dict) and value.keys() <= {"name", "packs", "via"} and isinstance(value.get("name"), str):
        name, packs, via = value["name"], value.get("packs"), value.get("via")
    else:
        raise LangpackError(f"locale wants a display language ({', '.join(LOCALES)}, or a regional form of one) or "
                            "{name, packs?, via?}")
    if not LOCALE_RE.fullmatch(name):
        raise LangpackError(f"locale {name!r} is not a display language in the editor's form (lower case: de, pt-br, "
                            f"de-ch; pinned packs: {', '.join(LOCALES)})")
    if packs is None:
        base = name if name in PACKS else name.split("-")[0] if name.split("-")[0] in PACKS else None
        if not base:
            raise LangpackError(f"locale {name!r} has no pinned pack, and its base language none either (pinned: "
                                f"{', '.join(LOCALES)}); {{name: {name}, packs: []}} starts it without one")
        packs = [base]
    if not isinstance(packs, list) or any(p not in PACKS for p in packs) or len(set(packs)) != len(packs):
        raise LangpackError(f"locale packs: a list of distinct pinned packs ({', '.join(LOCALES)})")
    via = via or ("argv" if len(packs) > 1 else "flag")
    if via not in VIA:
        raise LangpackError(f"locale via: one of {', '.join(VIA)}")
    return name, packs, via


def set_argv_locale(path, name):
    """The slot's argv.json with `locale` set to name, or removed (None); the file's other entries and comments stay."""
    s = open(path, encoding="utf-8").read() if os.path.exists(path) else ""
    s = ARGV_LOCALE.sub("", s)
    if name:
        if re.fullmatch(r"\s*(\{\s*\})?\s*", s):
            s = '{\n\t"locale": "%s"\n}\n' % name
        else:
            s = re.sub(r"(?m)^\s*\{", lambda m: m.group(0) + '\n\t"locale": "%s",' % name, s, count=1)
    if s or os.path.exists(path):
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(s)


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def pack_file(locale, cache=None, fetch=urllib.request.urlretrieve):
    """The pinned package of a locale's pack, downloaded once into the cache; a file whose sha256 is not the pin's is
    removed and refused, never installed."""
    pin = PACKS[locale]
    folder = cache or CACHE
    path = os.path.join(folder, f"{pin['id']}-{pin['version']}.vsix")
    if not os.path.exists(path):
        os.makedirs(folder, exist_ok=True)
        fetch(pin["url"], path + ".part")
        os.replace(path + ".part", path)
    got = _sha256(path)
    if got != pin["sha256"]:
        os.remove(path)
        raise LangpackError(f"{os.path.basename(path)}: sha256 {got}, not the pinned {pin['sha256']}")
    return path


def _installed(extensions):
    """{lower-case id: (version, folder)} of the extensions.json the editor keeps in an extensions folder."""
    try:
        with open(os.path.join(extensions, "extensions.json"), encoding="utf-8") as f:
            listed = json.load(f)
    except (OSError, ValueError):
        return {}
    out = {}
    for e in listed if isinstance(listed, list) else []:
        ident, loc = (e.get("identifier") or {}).get("id", ""), e.get("relativeLocation") or ""
        folder = os.path.join(extensions, loc) if loc else (e.get("location") or {}).get("path", "")
        out[ident.lower()] = (e.get("version"), folder)
    return out


def registry_entry(locale, folder, manifest):
    """The pack's languagepacks.json entry, as the editor writes it for a pack it has just found ([oss]
    src/vs/platform/languagePacks/node/languagePacks.ts): the hash is md5 of the id and version, the translations map each
    translated extension (and `vscode`, core) to its file in the installed pack."""
    pin = PACKS[locale]
    found = [x for x in (manifest.get("contributes") or {}).get("localizations") or [] if x.get("languageId") == locale]
    if not found:
        raise LangpackError(f"{pin['id']} {pin['version']} contributes no {locale} localization")
    return {"hash": hashlib.md5((pin["id"] + pin["version"]).encode()).hexdigest(),
            "extensions": [{"extensionIdentifier": {"id": pin["id"]}, "version": pin["version"]}],
            "translations": {t["id"]: os.path.normpath(os.path.join(folder, t["path"]))
                             for t in found[0].get("translations") or []},
            "label": found[0].get("localizedLanguageName") or found[0].get("languageName") or locale}


def _write_registry(user_data, locale, entry):
    """Sets (entry) or removes (None) one locale of the slot's languagepacks.json; an empty registry is removed."""
    path = os.path.join(user_data, REGISTRY)
    try:
        with open(path, encoding="utf-8") as f:
            packs = json.load(f)
    except (OSError, ValueError):
        packs = {}
    if entry is None:
        packs.pop(locale, None)
    else:
        packs[locale] = entry
    if packs:
        os.makedirs(user_data, exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(packs, f)
    elif os.path.exists(path):
        os.remove(path)


def _cli(run, user_data, extensions, *args):
    p = run([CODE, "--user-data-dir", user_data, "--extensions-dir", extensions, *args], capture_output=True, text=True,
            timeout=300)
    if p.returncode:
        raise LangpackError(f"{' '.join(args)}: {(p.stderr or p.stdout).strip()[-300:]}")


def apply(user_data, extensions, locale=None, cache=None, run=subprocess.run, fetch=urllib.request.urlretrieve,
          packs=None, via=None, argv=None):
    """Readies a slot for a window in `locale` (None or "": English, no pack): `packs` installed and registered (by
    default the locale's own, spec()), every other pinned pack and its entry removed; with `argv` (the slot's argv.json),
    its `locale` is the name when `via` is argv and is removed otherwise. Returns what it changed."""
    if packs is None:
        locale, packs, via = spec(locale or None)
    elif any(p not in PACKS for p in packs):
        raise LangpackError(f"locale packs: pinned ones only ({', '.join(LOCALES)})")
    have, done = _installed(extensions), []
    for each, pin in PACKS.items():
        if each in packs:
            continue
        if pin["id"] in have:
            _cli(run, user_data, extensions, "--uninstall-extension", pin["id"])
            done.append(f"removed {pin['id']}")
        _write_registry(user_data, each, None)
    for each in packs:
        pin = PACKS[each]
        vsix = pack_file(each, cache, fetch)
        if have.get(pin["id"], (None,))[0] != pin["version"]:
            _cli(run, user_data, extensions, "--install-extension", vsix, "--force")
            done.append(f"installed {pin['id']}@{pin['version']}")
            have = _installed(extensions)
        folder = have.get(pin["id"], (None, ""))[1]
        if not folder or not os.path.isdir(folder):
            raise LangpackError(f"{pin['id']} is not in {extensions} after its install")
        with zipfile.ZipFile(vsix) as z:
            manifest = json.loads(z.read("extension/package.json"))
        _write_registry(user_data, each, registry_entry(each, folder, manifest))
        done.append(f"registered {each}")
    if argv:
        set_argv_locale(argv, locale if locale and via == "argv" else None)
        if locale and via == "argv":
            done.append(f"argv.json locale {locale}")
    return done


def _cli_args(args):
    """(user data, extensions, locale, options) of the command line, or None when it is not the usage."""
    pos, opt = [], {}
    while args:
        if args[0] in ("--packs", "--via", "--argv") and len(args) >= 2 and args[1]:
            opt[args[0][2:]], args = args[1], args[2:]
        elif not args[0].startswith("--") and args[0]:
            pos, args = pos + [args[0]], args[1:]
        else:
            return None
    if len(pos) not in (2, 3) or ("via" in opt and "packs" not in opt):
        return None
    return pos[0], pos[1], pos[2] if len(pos) == 3 else None, opt


if __name__ == "__main__":
    parsed = _cli_args(sys.argv[1:])
    if not parsed:
        sys.exit(__doc__)
    ud, ext, loc, opt = parsed
    try:
        if "packs" in opt:   # given by the launcher: "none" for a window without a pack
            lines = apply(ud, ext, loc, packs=[] if opt["packs"] == "none" else opt["packs"].split(","),
                          via=opt.get("via", "flag"), argv=opt.get("argv"))
        else:
            lines = apply(ud, ext, loc, argv=opt.get("argv"))
        for line in lines:
            print(f"langpack: {line}")
    except (LangpackError, OSError) as e:
        sys.exit(f"langpack: {e}")
