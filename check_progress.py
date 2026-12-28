#!/usr/bin/env python3
"""Checks that ticks in prd.md match evidence lines in sessionlog.md."""
import re, sys
from pathlib import Path

prd = Path("prd.md").read_text(encoding="utf-8")
log = Path("sessionlog.md").read_text(encoding="utf-8")

ID = r"(P\d+(?:\.\d+)+|T-\d+)"
boxes = {m[2]: (m[1] == "x", m[3]) for m in
         re.finditer(rf"^\s*- \[([ x])\] \*\*{ID}\*\*(.*)$", prd, re.M)}
# A real evidence line has: ID | date | non-empty result
done = set(re.findall(rf"^- DONE {ID} \| \d{{4}}-\d\d-\d\d \| \S.*$", log, re.M))

problems = []
for tid, (ticked, text) in boxes.items():
    if ticked and tid not in done:
        problems.append(f"{tid}: ticked but has no evidence line")
    if not ticked and tid in done:
        problems.append(f"{tid}: has evidence but is not ticked")
    if ticked:
        kids = [k for k in boxes if k.startswith(tid + ".")]
        listed = re.search(r"\(tests: ([^)]*)\)", text)
        needed = kids + (re.findall(r"T-\d+", listed[1]) if listed else [])
        for n in needed:
            if not boxes.get(n, (False, ""))[0]:
                problems.append(f"{tid}: ticked but {n} is not")

count = sum(t for t, _ in boxes.values())
print(f"Progress: {count}/{len(boxes)} ticked")
for p in problems:
    print("PROBLEM", p)
sys.exit(1 if problems else 0)
