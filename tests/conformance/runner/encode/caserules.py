"""Case rules: the package's own decisions on one case's difference from the reference's recording, kept in the
package's rules.json (CASE_RULES) beside the shared runner; a runner sync keeps them (sync_runner.py). Each entry names
its case and why, in one of two forms:

  equivalent   {"case", "rule": "equivalent", "path", "reference", "ours", "why"}
               Before the comparison: where the case's expect holds exactly `reference` at `path` and the run observed
               exactly `ours` there, the run's value reads as the reference's. `path` is written as a difference line
               writes it: /<observe id>/<key>..., with [n] for a list's item.
  alternative  {"case", "rule": "alternative", "step", "dialog", "verdict", "why"}
               A run that failed at step `step` (counted from 0, as the case lists its steps) and whose observation at
               the failure holds exactly one dialog, whose message or detail contains `dialog` with the run's ${NAME}
               values filled in, passes with `alternative: <verdict>`; its later steps are not compared. Any other
               failure, step or dialog is still a fail.

`why` must point to something a reader can open: an acceptance criterion (a feature id and its AC number), a ruling id,
a comment id or a decisions commit; a date alone names none. CASE_RULES with an entry without one, or of any other
shape, stops the run before any case runs. The values
are the English texts, so the rules apply only to a case run in the runner's own display language (en).
"""
import copy
import json
import os
import re

import caselib

FORMS = {"equivalent": ("path", "reference", "ours"), "alternative": ("step", "dialog", "verdict")}
COMMON = ("case", "rule", "why")
# an acceptance criterion ("F-nnnn AC-n", "F-nnnn.AC-n"), a ruling id ("R-n"), a comment id ("issuecomment-n", or
# "comment n" with six or more digits) or a decisions commit ("decisions <hex>", seven or more hex digits)
WHY = re.compile(r"\bF-\d{4}[ .]AC-\d+\b|\bR-\d+\b|\b(?:issuecomment-|comment )\d{6,}\b|\bdecisions [0-9a-f]{7,40}\b")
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
    if errors:
        raise ValueError(f"{path}: " + "; ".join(errors))
    return entries


def entry_errors(entry):
    """Why one entry is malformed, as a list (empty when it is fine)."""
    if not isinstance(entry, dict):
        return ["a rule is a mapping"]
    form = entry.get("rule")
    if form not in FORMS:
        return [f"rule is {form!r}, not equivalent or alternative"]
    errs = [f"{k} is missing" for k in COMMON + FORMS[form] if k not in entry]
    errs += [f"{k} is not a field of an {form} rule" for k in entry if k not in COMMON + FORMS[form]]
    if not isinstance(entry.get("case"), str) or not entry.get("case"):
        errs.append("case must name the case's id")
    why = entry.get("why")
    if not isinstance(why, str) or not WHY.search(why):
        errs.append("why must name an acceptance criterion (F-nnnn AC-n), a ruling id (R-n), a comment id "
                    "(issuecomment-n, or comment n) or a decisions commit (decisions <hex>); a date alone names none")
    if form == "equivalent":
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
