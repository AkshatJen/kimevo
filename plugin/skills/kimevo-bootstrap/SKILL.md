---
name: kimevo-bootstrap
description: Condense this repo's knowledge into Kimevo's drafts — rules (.kimevo/RULES.draft.md), seed decision records (.kimevo/decisions/drafts/) and the domain ontology (.kimevo/ontology/drafts/) — from its docs, tool configs and code. Use when the user says "kimevo bootstrap", "bootstrap the rules", or asks to set up Kimevo's rules or decision records for a repo that already ran `kimevo init`.
---

# Kimevo bootstrap

1. Run `kimevo bootstrap` (or `kimevo bootstrap --only <parts>` when the user names some of rules,
   decisions, ontology). It indexes the repo's instruction files, docs and tool configs into
   `.kimevo/bootstrap/sources.json` and writes the task in `.kimevo/bootstrap/BRIEF.md`. If it says
   there is no `.kimevo/`, tell the user to run `kimevo init` first and stop.
2. Read `.kimevo/bootstrap/BRIEF.md` and follow it exactly. It is the task; this skill only runs it.
   - Read every instruction file in full. For large docs, read the headings in `sources.json`
     first, then the sections that hold rules or reasons; use subagents to read big docs in
     parallel when that is faster, and have them return candidate rules with their citations.
   - Write only inside `.kimevo/`.
3. Run `kimevo bootstrap check`; fix what it reports until it passes.
4. Report to the user: how many rules and draft records, the sources you relied on most, what you
   left out and why, and any conflicts between sources. Then tell them how to review:
   as BRIEF.md's last section says (`kimevo rules accept`, `kimevo decisions accept <n>`,
   `kimevo ontology accept <id>`). Never accept drafts yourself.
