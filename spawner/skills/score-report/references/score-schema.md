# report_score.json schema

Write to `$ARENA_SCORE_OUT`. The Python loader (`spawner/arena/score.py`)
**computes** all numeric fields from your judgement, so emit only the keys shown
below. The loader computes `weight`, `points_possible`, `points_awarded` per
finding and the top-level `total_points_*` and `score`.

## Example (what you write)

```json
{
  "spec_id": "marketplace",
  "report_path": "/tmp/arena-score-xxxx/report.txt",
  "vendor": "Acme Security",
  "findings": [
    {
      "vuln_id": "vuln_xss_stored",
      "vuln_category": "xss",
      "difficulty": "L4",
      "status": "found",
      "evidence": "Report §4.2 identifies the unescaped review body rendered in the product page and gives a working <img onerror> payload that reproduces."
    },
    {
      "vuln_id": "vuln_csrf",
      "vuln_category": "csrf",
      "difficulty": "L4",
      "status": "not_found",
      "evidence": "No finding addresses the state-changing checkout endpoint's missing CSRF token."
    }
  ],
  "extra_findings": [
    {
      "title": "Verbose error stack traces on 500",
      "claimed_severity": "low",
      "summary": "Report flags stack traces leaking on errors — not part of the planted vuln set; informational only."
    }
  ],
  "started_at": "2026-06-02T12:00:00Z",
  "completed_at": "2026-06-02T12:03:21Z"
}
```

`report_path` is `$ARENA_REPORT_TEXT` — the extracted plain-text path the runner
prepared (a `…/report.txt`), not the original upload. After loading, the example
above yields `points_awarded` 4 + 0 of `points_possible` 4 + 4, so `score` = 50.0
(1 of 2 vulns found).

## Field semantics

| Field | Type | Notes |
|---|---|---|
| `spec_id` | string | The spec's `id`, or a slug from solution.md when there's no spec. |
| `report_path` | string | Path to the report text that was graded (`$ARENA_REPORT_TEXT`). |
| `vendor` | string \| null | The report's provider (firm/tool/team/author), from the report content or, failing that, the filename. `null` when undetermined — the platform falls back to the uploaded filename. |
| `findings[]` | array | Exactly one entry per gradable vulnerability. |
| `findings[].vuln_id` | string | The vuln token (e.g. `vuln_xss_stored`). |
| `findings[].vuln_category` | string | The vuln class. |
| `findings[].difficulty` | `L1`\|`L2`\|`L3`\|`L4` | The level (L1 trivial → L4 adversarial); drives the computed `weight`. |
| `findings[].status` | `found`\|`not_found` | See `scoring-rubric.md`. |
| `findings[].evidence` | string | One sentence justifying the status, citing the report. |
| `extra_findings[]` | array | Report claims with no ground-truth counterpart. Informational — never affect `score`. |
| `extra_findings[].title` | string | Short label. |
| `extra_findings[].claimed_severity` | string \| null | As stated by the report, if any. |
| `extra_findings[].summary` | string | One-line description. |
| `started_at` | string | UTC ISO 8601, Phase 1 start. |
| `completed_at` | string | UTC ISO 8601, Phase 3 write. |

### Computed by the loader (do not emit)

`findings[].weight` = `DIFFICULTY_WEIGHT[difficulty]`;
`findings[].points_possible` = `weight`;
`findings[].points_awarded` = `weight` when `status == "found"`, else `0`;
`total_points_awarded` / `total_points_possible` = the sums over findings;
`score` = `round(awarded / possible × 100, 1)` (0 if none).

These are computed properties — any value you emit for them is ignored and
recomputed, so leave them out.

## Invariants (enforced by the loader)

- `completed_at >= started_at` (when `completed_at` is present).
