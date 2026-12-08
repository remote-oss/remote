"""Case rules: the package's own decisions on one case's difference from the reference's recording, kept in the
package's rules.json (CASE_RULES) beside the shared runner; a runner sync keeps them (sync_runner.py). Each entry names
its case and why, in one of three forms:

  equivalent   {"case", "rule": "equivalent", "path", "reference", "ours", "why"}
               Before the comparison: where the case's expect holds exactly `reference` at `path` and the run observed
               exactly `ours` there, the run's value reads as the reference's. `path` is written as a difference line
               writes it: /<observe id>/<key>..., with [n] for a list's item.
  alternative  {"case", "rule": "alternative", "step", "dialog", "verdict", "why"}
               A run that failed at step `step` (counted from 0, as the case lists its steps) and whose observation at
               the failure holds exactly one dialog, whose message or detail contains `dialog` with the run's ${NAME}
               values filled in, passes with `alternative: <verdict>`; its later steps are not compared. Any other
               failure, step or dialog is still a fail.
  reference-only {"case", "rule": "reference-only", "why"}
               The case is the reference's only: it does not run, and its result is not-applicable with the reason
               "reference-only: <why>", never a pass. It takes no other rule.

`why` must point to something a reader can open: an acceptance criterion (a feature id and its AC number), a ruling id,
a comment id or a decisions commit; a date alone names none. CASE_RULES with an entry without one, or of any other
shape, stops the run before any case runs. The values
are the English texts, so the rules apply only to a case run in the runner's own display language (en).

The same file's LINK_PROMPT, {"message", "answer", "urls", "why"}, is the package's answer to the editor's own prompt
before it opens a link off its trusted list, for the package's own links (`urls`, exact), each of which must be an
`ours` of identity.yaml's reimplementation.equivalents: a link of ours that stands for one of the reference's. Only in
the wait right after a `button` step, a state whose only dialog has exactly `message` and one of `urls` as its detail,
and a button `answer`, gets that button pressed (driver.py); the case's result records each answer. The window's URL
handler must be the runner's recording shim, or the case stops as a setup error. Malformed, or with a link the
identity does not list, it stops the run as CASE_RULES do.

HOST_KEY_PROMPT, {"box": {"placeholder", "message"}, "pick": {"title", "placeholder"}, "yes", "escape", "why"}, is the
package's answer where the reference asks its host-key question in an input box (`box`, as the expect holds it) and the
package asks it in a pick (`pick`, the run's ${SSH_HOST} and ${SSH_TARGET_FINGERPRINT} in its title) whose only items
are `yes` and `escape`. While that pick shows for the run's own host and fingerprint, a `type: "yes"` step followed by
`key: Enter` chooses `yes`, and a `key: Escape` step chooses `escape` (driver.py); the case's result records each
answer with its step. Where an observation's expect holds exactly that box and the run observed exactly that pick, with
nothing else different, the pick reads as the box; the result records each. Malformed, it stops the run as CASE_RULES
do.
"""
import copy
import json
import os
import re

import caselib

FORMS = {"equivalent": ("path", "reference", "ours"), "alternative": ("step", "dialog", "verdict"), "reference-only": ()}
COMMON = ("case", "rule", "why")
# an acceptance criterion ("F-nnnn AC-n", "F-nnnn.AC-n"), a ruling id ("R-n"), a comment id ("issuecomment-n", or
# "comment n" with six or more digits) or a decisions commit ("decisions <hex>", seven or more hex digits)
WHY = re.compile(r"\bF-\d{4}[ .]AC-\d+\b|\bR-\d+\b|\b(?:issuecomment-|comment )\d{6,}\b|\bdecisions [0-9a-f]{7,40}\b")
WHY_NAMES = ("why must name an acceptance criterion (F-nnnn AC-n), a ruling id (R-n), a comment id (issuecomment-n, "
             "or comment n) or a decisions commit (decisions <hex>); a date alone names none")
SEGMENT = re.compile(r"([^/\[\]]+)((?:\[\d+\])*)")
MISSING = object()


def rules_path():
    """The rules.json whose CASE_RULES this runner applies, or None."""
    return os.environ.get("ENCODE_RULES") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "rules.json")


def load(path=MISSING):
    """CASE_RULES of `path` (rules_path() by default), checked: a list of entries, [] when there is no file or no key.
    ValueError names every entry that is malformed or names no why."""
    path = rules_path() if path is MISSING else path
    if not path or not os.path.isfile(path):
        return []
    with open(path, encoding="utf-8") as f:
        entries = json.load(f).get("CASE_RULES")
    if entries is None:
        return []
    if not isinstance(entries, list):
        raise ValueError(f"{path}: CASE_RULES must be a list of rules")
    errors = [f"CASE_RULES[{i}]: {e}" for i, entry in enumerate(entries) for e in entry_errors(entry)]
    keys = [key(e) for e in entries if not entry_errors(e)]
    errors += [f"CASE_RULES: {k} is given twice" for k in sorted({k for k in keys if keys.count(k) > 1})]
    only = {e["case"] for e in entries if not entry_errors(e) and e["rule"] == "reference-only"}
    errors += [f"CASE_RULES: {c} is reference-only and takes no other rule" for c in sorted(only)
               if sum(1 for e in entries if not entry_errors(e) and e["case"] == c) > 1]
    if errors:
        raise ValueError(f"{path}: " + "; ".join(errors))
    return entries


def link_prompt(path=MISSING, identity=MISSING):
    """LINK_PROMPT of `path` (rules_path() by default), checked, or None when there is none. ValueError names what is
    malformed, or the links of `urls` that `identity` (the run's identity.yaml, normalize.identity_config(), by
    default) does not list among its equivalents."""
    path = rules_path() if path is MISSING else path
    if not path or not os.path.isfile(path):
        return None
    with open(path, encoding="utf-8") as f:
        prompt = json.load(f).get("LINK_PROMPT")
    if prompt is None:
        return None
    errs = link_prompt_errors(prompt)
    if not errs:
        listed = equivalent_links(run_identity() if identity is MISSING else identity)
        stray = [u for u in prompt["urls"] if u not in listed]
        if stray:
            errs.append("urls must each be an `ours` of identity.yaml's reimplementation.equivalents (a link of ours "
                        "that stands for one of the reference's); not listed there: " + ", ".join(stray))
    if errs:
        raise ValueError(f"{path}: LINK_PROMPT: " + "; ".join(errs))
    return prompt


def host_key_prompt(path=MISSING):
    """HOST_KEY_PROMPT of `path` (rules_path() by default), checked, or None when there is none. ValueError names what
    is malformed."""
    path = rules_path() if path is MISSING else path
    if not path or not os.path.isfile(path):
        return None
    with open(path, encoding="utf-8") as f:
        prompt = json.load(f).get("HOST_KEY_PROMPT")
    if prompt is None:
        return None
    errs = host_key_prompt_errors(prompt)
    if errs:
        raise ValueError(f"{path}: HOST_KEY_PROMPT: " + "; ".join(errs))
    return prompt


def host_key_prompt_errors(prompt):
    """Why HOST_KEY_PROMPT is malformed, as a list (empty when it is fine)."""
    if not isinstance(prompt, dict):
        return ["it is a mapping of box, pick, yes, escape and why"]
    keys, parts = ("box", "pick", "yes", "escape", "why"), {"box": ("placeholder", "message"), "pick": ("title", "placeholder")}
    errs = [f"{k} is missing" for k in keys if k not in prompt] + [f"{k} is not one of its fields" for k in prompt if k not in keys]
    for name, fields in parts.items():
        part = prompt.get(name)
        if name not in prompt:
            continue
        if not isinstance(part, dict):
            errs.append(f"{name} is a mapping of {' and '.join(fields)}")
            continue
        errs += [f"{name}.{k} is missing" for k in fields if k not in part]
        errs += [f"{name}.{k} is not one of its fields" for k in part if k not in fields]
        errs += [f"{name}.{k} must be a text" for k in fields if k in part and (not isinstance(part[k], str) or not part[k])]
    title = (prompt.get("pick") or {}).get("title") if isinstance(prompt.get("pick"), dict) else None
    if isinstance(title, str) and not all(n in title for n in ("${SSH_HOST}", "${SSH_TARGET_FINGERPRINT}")):
        errs.append("pick.title must name the run's own host and fingerprint (${SSH_HOST}, ${SSH_TARGET_FINGERPRINT})")
    box = (prompt.get("box") or {}).get("placeholder") if isinstance(prompt.get("box"), dict) else None
    if isinstance(box, str) and "${SSH_TARGET_FINGERPRINT}" not in box:
        errs.append("box.placeholder must name the run's own fingerprint (${SSH_TARGET_FINGERPRINT})")
    errs += [f"{k} must be a text" for k in ("yes", "escape") if k in prompt and (not isinstance(prompt[k], str) or not prompt[k])]
    if isinstance(prompt.get("yes"), str) and prompt.get("yes") == prompt.get("escape"):
        errs.append("yes and escape are the same item")
    if "why" in prompt and (not isinstance(prompt["why"], str) or not WHY.search(prompt["why"])):
        errs.append(WHY_NAMES)
    return errs


def is_host_key_pick(prompt, quickpick, title):
    """Whether `quickpick` (an observation's or the screen's) is the package's host-key pick with `title`: exactly the
    title and placeholder, no message, and `yes` and `escape` as its only items, with nothing else on them."""
    items = quickpick.get("items")
    return quickpick.get("title") == title and quickpick.get("placeholder") == prompt["pick"]["placeholder"] and \
        not quickpick.get("message") and isinstance(items, list) and \
        [i.get("label") if isinstance(i, dict) else None for i in items] == [prompt["yes"], prompt["escape"]] and \
        all(not v for i in items for k, v in i.items() if k != "label")


def host_key_boxes(prompt, expect, observed):
    """`observed` with each host-key pick read as the reference's box (a copy when one is), and a record of each: an
    observation whose expect holds exactly HOST_KEY_PROMPT's box and whose run observed exactly its pick, with the
    pick's title as normalized (${SSH_HOST}, ${SSH_TARGET_FINGERPRINT}) and every other field the same."""
    done = []
    if not prompt or not isinstance(expect, dict) or not isinstance(observed, dict):
        return observed, done
    differ = ("title", "placeholder", "message", "items")
    for oid, exp in expect.items():
        box = exp.get("quickpick") if isinstance(exp, dict) else None
        ours = observed[oid].get("quickpick") if isinstance(observed.get(oid), dict) else None
        if not isinstance(box, dict) or not isinstance(ours, dict):
            continue
        if box.get("title") is not None or box.get("placeholder") != prompt["box"]["placeholder"] or \
                box.get("message") != prompt["box"]["message"] or box.get("items") != []:
            continue
        if not is_host_key_pick(prompt, ours, prompt["pick"]["title"]) or \
                {k: v for k, v in box.items() if k not in differ} != {k: v for k, v in ours.items() if k not in differ}:
            continue
        if not done:
            observed = copy.deepcopy(observed)
        observed[oid]["quickpick"] = copy.deepcopy(box)
        done.append({"observe": oid, "why": prompt["why"]})
    return observed, done


def run_identity():
    """The run's identity.yaml as normalize reads it, or {} when there is none (then no link is listed)."""
    import normalize
    try:
        return normalize.identity_config() or {}
    except OSError:
        return {}


def equivalent_links(identity):
    """The `ours` texts of an identity's reimplementation.equivalents: the links a link prompt may be answered for."""
    entries = ((identity or {}).get("reimplementation") or {}).get("equivalents") or []
    if not isinstance(entries, list):
        return set()
    return {e["ours"] for e in entries if isinstance(e, dict) and isinstance(e.get("ours"), str)}


def link_prompt_errors(prompt):
    """Why LINK_PROMPT is malformed, as a list (empty when it is fine)."""
    if not isinstance(prompt, dict):
        return ["it is a mapping of message, answer, urls and why"]
    keys = ("message", "answer", "urls", "why")
    errs = [f"{k} is missing" for k in keys if k not in prompt] + [f"{k} is not one of its fields" for k in prompt if k not in keys]
    errs += [f"{k} must be a text" for k in ("message", "answer") if k in prompt and (not isinstance(prompt[k], str) or not prompt[k])]
    urls = prompt.get("urls")
    if "urls" in prompt and (not isinstance(urls, list) or not urls or
                             not all(isinstance(u, str) and re.fullmatch(r"https?://\S+", u) for u in urls)):
        errs.append("urls must list the package's own links, each an http or https address")
    elif isinstance(urls, list) and len(set(urls)) != len(urls):
        errs.append("urls lists a link twice")
    if "why" in prompt and (not isinstance(prompt["why"], str) or not WHY.search(prompt["why"])):
        errs.append(WHY_NAMES)
    return errs


def check(path=MISSING, identity=MISSING):
    """CASE_RULES and LINK_PROMPT of `path`, both checked, (rules, prompt), once HOST_KEY_PROMPT is checked too.
    ValueError as load(), link_prompt() and host_key_prompt()."""
    host_key_prompt(path)
    return load(path), link_prompt(path, identity)


def entry_errors(entry):
    """Why one entry is malformed, as a list (empty when it is fine)."""
    if not isinstance(entry, dict):
        return ["a rule is a mapping"]
    form = entry.get("rule")
    if form not in FORMS:
        return [f"rule is {form!r}, not equivalent, alternative or reference-only"]
    errs = [f"{k} is missing" for k in COMMON + FORMS[form] if k not in entry]
    errs += [f"{k} is not a field of {'an' if form[0] in 'ae' else 'a'} {form} rule" for k in entry if k not in COMMON + FORMS[form]]
    if not isinstance(entry.get("case"), str) or not entry.get("case"):
        errs.append("case must name the case's id")
    why = entry.get("why")
    if not isinstance(why, str) or not WHY.search(why):
        errs.append(WHY_NAMES)
    if form == "reference-only":
        pass
    elif form == "equivalent":
        if not isinstance(entry.get("path"), str) or path_keys(entry["path"]) is None:
            errs.append("path must be a difference line's path, /<observe id>/<key>... ([n] for a list's item)")
        elif "reference" in entry and "ours" in entry and entry["reference"] == entry["ours"]:
            errs.append("reference and ours are the same value")
    else:
        if not isinstance(entry.get("step"), int) or isinstance(entry.get("step"), bool) or entry["step"] < 0:
            errs.append("step must be the failing step's number, from 0")
        errs += [f"{k} must be a text" for k in ("dialog", "verdict") if not isinstance(entry.get(k), str) or not entry.get(k)]
    return errs


def key(entry):
    """An entry's name in a result and in the summary: its case, its form and where it applies."""
    if entry["rule"] == "reference-only":
        return f"{entry['case']} reference-only"
    where = entry["path"] if entry["rule"] == "equivalent" else f"step {entry['step']}"
    return f"{entry['case']} {entry['rule']} {where}"


def path_keys(path):
    """A difference line's path as the keys and list indexes it walks, or None when it is not one."""
    if not path.startswith("/") or path == "/":
        return None
    out = []
    for part in path[1:].split("/"):
        m = SEGMENT.fullmatch(part)
        if not m:
            return None
        out.append(m.group(1))
        out += [int(n) for n in re.findall(r"\[(\d+)\]", m.group(2))]
    return out


def at(value, keys):
    """The value at `keys` in `value`, or MISSING."""
    for k in keys:
        if isinstance(k, int) and isinstance(value, list) and k < len(value):
            value = value[k]
        elif isinstance(k, str) and isinstance(value, dict) and k in value:
            value = value[k]
        else:
            return MISSING
    return value


def in_display_language(case):
    """Whether the case runs in the runner's own display language, where the rules' texts are the ones shown."""
    return (case.get("locale") or "en") == "en"


def for_case(rules, case):
    """The rules that name this case, in their file's order; none for a case run in another display language."""
    return [r for r in rules if r["case"] == case.get("id")] if in_display_language(case) else []


def reference_only(rules, case):
    """The reference-only rule that names this case, or None; in any display language, as it is about the case."""
    return next((r for r in rules if r["rule"] == "reference-only" and r["case"] == case.get("id")), None)


def applied_record(entry):
    """What a result records of a rule it applied."""
    out = {"rule": key(entry), "form": entry["rule"], "why": entry["why"]}
    if entry["rule"] == "alternative":
        out["verdict"] = entry["verdict"]
    return out


def equivalences(rules, case, expect, observed):
    """`observed` with each equivalent rule of the case applied (a copy when one applies), and the rules applied."""
    applied = []
    for r in for_case(rules, case):
        if r["rule"] != "equivalent":
            continue
        keys = path_keys(r["path"])
        if at(expect, keys) != r["reference"] or at(observed, keys) != r["ours"]:
            continue
        if not applied:
            observed = copy.deepcopy(observed)
        parent = at(observed, keys[:-1])
        parent[keys[-1]] = copy.deepcopy(r["reference"])
        applied.append(applied_record(r))
    return observed, applied


def alternative(rules, case, failure, placeholders):
    """The alternative rule a failed run meets, or None: a failure at the rule's step whose observation holds exactly
    one dialog, and its message or detail contains the rule's text with the run's values filled in."""
    if not failure or failure.get("step") is None:
        return None
    dialogs = ((failure.get("observation") or {}).get("state") or {}).get("dialogs")
    if not isinstance(dialogs, list) or len(dialogs) != 1 or not isinstance(dialogs[0], dict):
        return None
    shown = "\n".join(str(dialogs[0].get(k) or "") for k in ("message", "detail"))
    for r in for_case(rules, case):
        if r["rule"] == "alternative" and r["step"] == failure["step"] and \
                caselib.subst(r["dialog"], placeholders or {}) in shown:
            return r
    return None


def unused(rules, results):
    """The rules no case of the run applied: [{rule, why, case_result}], the case's result in this run or `not run`."""
    used = {a["rule"] for res in results.values() for a in res.get("case_rules") or []}
    return [{"rule": key(r), "why": r["why"], "case_result": (results.get(r["case"]) or {}).get("result") or "not run"}
            for r in rules if key(r) not in used]
