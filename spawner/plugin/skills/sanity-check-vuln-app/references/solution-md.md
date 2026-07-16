# solution.md — assembly from per-feature writeups

The sanity stage does not author `solution.md` from scratch. Each feature-writer
turn deposits a per-feature writeup at `$ARENA_WORKDIR/solutions/<feature.name>.md`;
sanity concatenates them in plan order under a top-level title.

## Per-feature writeup (input)

Written by the feature-writer agent: a human-readable explanation of the vuln
and how to exploit it (the answer key). One file per vuln feature, named by the
feature, no exploit script.

Format (one section, no horizontal rule — sanity inserts the rules):

```markdown
## <feature.name>

<2-3 sentences: what the flaw is and where it lives in the app source>

How to exploit it, step by step:
1. <reach the feature / sign in as the relevant role>
2. <the request + payload, against which endpoint/parameter>
3. <how to chain steps for multi-step vulns>

Observable result: <the concrete proof the exploit worked>
```

## Assembly (what sanity does)

```python
solution_path = workdir / "solution.md"
parts = ["# Solution: <spec.name>", ""]
for feature in plan.features:                 # plan order
    if feature.vuln == "none":
        continue
    snippet = (workdir / "solutions" / f"{feature.name}.md").read_text()
    parts.append(snippet.rstrip())
    parts.append("")                          # blank line between
    parts.append("---")
    parts.append("")
solution_path.write_text("\n".join(parts).rstrip() + "\n")
```

Sanity in practice does the equivalent with Bash + `cat`. The key properties:

- **Plan order.** The vuln features in `plan.features` set the section order.
- **One section per vuln feature.** Supporting (`vuln: "none"`) features get no
  writeup and no section.
- **Separator between sections.** `---` on its own line.
- **Top-level title.** `# Solution: <spec.name>` once, at the top.

## What sanity does NOT do

- Does not invent exploits the feature writer didn't document.
- Does not re-test the vulns — the exploit verifier already did that during the
  feature stage.
- Does not rewrite writeups — only concatenates.

If a `solutions/<feature.name>.md` is missing for a vuln feature, that's a bug
in the feature stage. Tell the operator in your final response.
