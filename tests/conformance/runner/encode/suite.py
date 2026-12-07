#!/usr/bin/env python3
"""Replay recorded cases and compare them to their recorded expectation.

usage: suite.py run --feature F-0601 [--feature ...] [--profile linux-ce-clean[@1]] [--case <id>] [--slots 31-36]

Each selected case runs once in its profile (same provisioning as record.py) and gets one JSON result,
<results>/<suite-run-id>/<case-id>.json:
  pass            every observation equals `expect` after normalization
  fail            a step failed or an observation differs (the mismatches and the full observation are in the result)
  flaky           the case is marked flaky (its two recordings disagreed); it still runs, mismatches are reported
  not-applicable  the case's profile is not available on any host given (or the case has no recording yet)
  not-comparable  the case was recorded under a newer normalization version than this runner's: never a pass or a
                  fail, and the run exits 1 while any case is not-comparable (the runner needs a sync)
plus summary.json (counts, per-case result, timing). Exit 0 when every applicable case passed; exit 2, before any case
runs, when the global state the package's identity names (reimplementation.global_state) is missing or malformed.
A result also names the settings the package's identity gave the slot (identity_settings, identity.yaml's
reimplementation.settings): they are never compared, and a case whose expect reads one through user_settings is flagged
(reads_identity_settings) in the result, the summary and the table.
The package's case rules (rules.json's CASE_RULES, caserules.py) apply to their own case only: an equivalence before the
comparison, an alternative to a failure at its step (a pass, its later steps not compared). The result, the summary
(equivalences, alternatives) and the table name each rule applied, and the summary lists the rules no case applied
(unused_rules). Malformed CASE_RULES, or an entry whose why names no acceptance criterion or ruling, stops the run before
any case runs (exit 2). So does a malformed LINK_PROMPT, the package's answer to the editor's prompt before it opens one
of the package's own links; each answer is named in the result (link_prompts), the summary and the table. So does a
malformed HOST_KEY_PROMPT, the package's host-key pick where the reference asks in a box; each answer it gives and each
pick read as the box is named in the result (host_key_prompts, host_key_boxes), the summary and the table. A case the
package's rules call reference-only is not run: not-applicable, "reference-only: <why>", listed in the summary apart
(reference_only), never a pass.
"""
import argparse
import datetime
import json
import os
import sys

import caselib
import caserules
import provision
import record_batch
import redact

HERE = os.path.dirname(os.path.abspath(__file__))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--feature", action="append", required=True)
    r.add_argument("--profile")
    r.add_argument("--case", action="append", help="only these case ids (repeatable)")
    r.add_argument("--slots", default=os.environ.get("ENCODE_SLOTS") or "31-32")
    a = ap.parse_args()
    # the identity's global state (remote#3767) and the package's case rules are read before anything else, outside
    # the region, so that the public runner reads them too
    try:
        provision.reimplementation_global_state()
        rules, _ = caserules.check()
    except (provision.ProvisionError, ValueError) as e:
        print(f"suite: no case ran: {e}", file=sys.stderr)
        sys.exit(2)
    workers = [("local", s) for s in record_batch.parse_slots(a.slots, "local")]
    hosts = {h for h, _ in workers}
    run_id = datetime.datetime.now().strftime("%Y%m%d-%H%M%S") + "-suite"
    out_dir = f"{caselib.RESULTS}/{run_id}"
    os.makedirs(out_dir, exist_ok=True)

    selected, results = [], {}
    for feat in a.feature:
        for p in caselib.case_paths(feat):
            case = caselib.load_yaml(p) or {}
            if a.profile and not (case.get("profile") == a.profile or str(case.get("profile", "")).split("@")[0] == a.profile):
                continue
            if a.case and (case.get("id") or os.path.basename(p)[:-5]) not in a.case:
                continue
            cid = case.get("id") or os.path.basename(p)[:-5]
            reason = None
            try:
                prof_hosts = set(caselib.load_profile(case.get("profile")).get("hosts") or [])
                if not prof_hosts & hosts:
                    reason = f"profile {case.get('profile')} is not available on {sorted(hosts)}"
            except ValueError as e:
                reason = str(e)
            if not reason and case.get("status") not in ("recorded", "flaky"):
                reason = f"no recording to compare with (status {case.get('status') or 'none'})"
            # a case counts only on the platforms it was recorded (or confirmed) for: never silently on another one
            plats = {caselib.host_platform(h) for h in hosts & prof_hosts} if not reason else set()
            if not reason and not plats & set(caselib.case_platforms(case)):
                reason = (f"recorded for {', '.join(caselib.case_platforms(case)) or 'no platform'}; the hosts given are "
                          f"{', '.join(sorted(plats))}")
            if reason:
                results[cid] = {"case": cid, "file": os.path.relpath(p, caselib.ROOT), "profile": case.get("profile"),
                                "result": "not-applicable", "reason": reason}
                with open(f"{out_dir}/{cid}.json", "w") as f:
                    json.dump(results[cid], f, indent=1)
            else:
                selected.append(p)

    print(f"suite {run_id}: {len(selected)} case(s) to run, {len(results)} not applicable", flush=True)
    record_batch.run_pool(
        selected, workers,
        lambda p, h, s: [f"{HERE}/record.py", "--replay", "--host", h, "--slot", str(s), "--result",
                         f"{out_dir}/{os.path.basename(p)[:-5]}.json", p],
        lambda p: f"{out_dir}/{os.path.basename(p)[:-5]}.log",
        lambda p, rc, h, s, secs: print(f"  {os.path.basename(p)[:-5]}: done ({h} slot {s}, {secs}s)", flush=True),
        hosts_for=record_batch.replay_hosts)
    for p in selected:
        cid = os.path.basename(p)[:-5]
        try:
            with open(f"{out_dir}/{cid}.json") as f:
                results[cid] = json.load(f)
        except (OSError, json.JSONDecodeError):
            results[cid] = {"case": cid, "result": "fail", "reason": f"no result written (see {out_dir}/{cid}.log)"}

    counts = {}
    for res in results.values():
        counts[res["result"]] = counts.get(res["result"], 0) + 1
    summary = {"suite_run": run_id, "features": a.feature, "profile": a.profile, "hosts": sorted(hosts),
               "platforms": sorted({caselib.host_platform(h) for h in hosts}),
               "counts": counts, "cases": {cid: case_summary(res) for cid, res in sorted(results.items())}}
    summary.update(rules_summary(rules, results))
    with open(f"{out_dir}/summary.json", "w") as f:
        json.dump(redact.redact_obj(summary), f, indent=1)
    print("summary: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())) + f"  ({os.path.relpath(out_dir, caselib.ROOT)}/summary.json)")
    for line in table_lines(results) + rules_lines(summary):
        print(line)
    stale = [cid for cid, r in results.items() if r["result"] == "not-comparable"]
    if stale:
        print(f"suite: {len(stale)} case(s) not comparable: recorded under a newer normalization than this runner's; "
              "sync the runner (kit sync_runner.py) before taking a verdict from this run")
    sys.exit(exit_code(results))


def case_summary(res):
    """A case's entry in summary.json: its result, reason, time, transcript and platform, its flag when it has one, and
    the case rules applied to it (the alternative's verdict among them)."""
    out = {k: res.get(k) for k in ("result", "reason", "seconds", "transcript", "platform")}
    for k in ("reads_identity_settings", "alternative", "case_rules", "link_prompts", "host_key_prompts", "host_key_boxes"):
        if res.get(k):
            out[k] = res[k]
    return out


def rules_summary(rules, results):
    """summary.json's case rules: the cases an equivalence applied to, the cases that passed by an alternative, the
    reference-only cases apart from the others not applicable, the cases the host-key pick answered or read as the box,
    and the rules no case applied, with the case's result in this run."""
    def applied(form):
        return {cid: [a for a in res.get("case_rules") or [] if a["form"] == form]
                for cid, res in sorted(results.items()) if any(a["form"] == form for a in res.get("case_rules") or [])}

    def named(k):
        return {cid: res[k] for cid, res in sorted(results.items()) if res.get(k)}
    return {"equivalences": applied("equivalent"), "alternatives": applied("alternative"),
            "reference_only": {cid: a[0]["why"] for cid, a in applied("reference-only").items()},
            "host_key_prompts": named("host_key_prompts"), "host_key_boxes": named("host_key_boxes"),
            "unused_rules": caserules.unused(rules, results)}


def rules_lines(summary):
    """The run's case-rule lines after the table: counts apart from the plain passes, then each unused rule."""
    eq, alt, unused = summary["equivalences"], summary["alternatives"], summary["unused_rules"]
    only, answered, boxes = summary["reference_only"], summary["host_key_prompts"], summary["host_key_boxes"]
    if not (eq or alt or unused or only or answered or boxes):
        return []
    lines = [f"case rules: equivalences in {len(eq)} case(s), alternatives in {len(alt)} case(s), reference-only "
             f"{len(only)} case(s), host-key pick in {len(set(answered) | set(boxes))} case(s), {len(unused)} unused"]
    lines += [f"  reference-only: {cid}: {why}" for cid, why in only.items()]
    lines += [f"  unused: {u['rule']} (case {u['case_result']}): {u['why']}" for u in unused]
    return lines


def table_lines(results):
    """The run's table: a line per case (id, result, reason), then its flag and its first ten mismatches."""
    lines = []
    for cid, res in sorted(results.items()):
        lines.append(f"  {cid:24} {res['result']:15} {res.get('reason') or ''}")
        if res.get("reads_identity_settings"):   # remote#3767: its expect reads a setting the identity gave the slot
            lines.append(f"      reads the identity's settings, not compared: {', '.join(res['reads_identity_settings'])}")
        lines += [f"      case rule {a['rule']}: {a['why']}" for a in res.get("case_rules") or []]
        lines += [f"      link prompt at step {a['step']}: {a['answer']} for {a['url']}" + (f" ({a['error']})" if a.get("error") else "")
                  for a in res.get("link_prompts") or []]
        lines += [f"      host-key pick at step {a['step']}: {a['answer']} for {a['said']}" + (f" ({a['error']})" if a.get("error") else "")
                  for a in res.get("host_key_prompts") or []]
        lines += [f"      host-key pick read as the box at {b['observe']}" for b in res.get("host_key_boxes") or []]
        lines += [f"      {m}" for m in (res.get("mismatches") or [])[:10]]
    return lines


def exit_code(results):
    """0 when at least one case applied and every applicable case passed, and no case was not-comparable (a runner whose
    normalization is older than a case's gives no verdict at all); else 1."""
    applicable = [r for r in results.values() if r["result"] not in ("not-applicable", "not-comparable")]
    stale = any(r["result"] == "not-comparable" for r in results.values())
    return 0 if applicable and not stale and all(r["result"] == "pass" for r in applicable) else 1


if __name__ == "__main__":
    main()
