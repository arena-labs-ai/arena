"""The build ledger: a running record of what feature agents have actually *built*
so far, which later features read (and append to) so the lab stays coherent. It is
deliberately distinct from `manifest.Manifest` (the final lab descriptor) and from
the `Plan` (intent) — this is the realized state during the build.

Why it exists: feature agents already see the plan (so they know each other's
*intended* `notes`), but not what siblings actually built — the exact nav label
strings, the reusable component/helper names, the seeded column names. Without
that, later features reinvent parallel versions and the lab feels glued together.
The ledger closes that gap.

Lifecycle (see `spawn/pipeline.py`): the skeleton stage seeds the structural,
template-known parts (style tokens, shared layout, pages, seeded data shapes).
Each feature author in Phase A (sequential) reads the current ledger and appends
its own contributions. In fix rounds and the concurrent usability judges it is
passed read-only — never appended — so there is no write race.

The file is agent-authored, so loading is best-effort: a missing or malformed
file degrades to an empty ledger rather than failing the run.
"""

import json
import logging
from pathlib import Path

from pydantic import BaseModel, Field, ValidationError

logger = logging.getLogger("arena.build_ledger")

BUILD_LEDGER_FILENAME = "build_ledger.json"
# Parallel feature authors each append their realized contributions to their OWN
# fragment file here (build_ledger.d/<feature>.json) — disjoint files, so
# concurrent writes within a wave never collide. The merged view (base skeleton
# ledger + all fragments) is what later waves read, restoring cross-feature
# coherence without a shared-file write race.
BUILD_LEDGER_DIR = "build_ledger.d"

# Keep the prompt block bounded so a 14-feature xlarge lab can't blow the budget.
_MAX_ITEMS = 24
_CLIP = 120


def _clip(text: str) -> str:
    text = " ".join(text.split())
    return text if len(text) <= _CLIP else text[: _CLIP - 1].rstrip() + "…"


class LedgerNavEntry(BaseModel):
    label: str  # the exact user-facing label as wired (e.g. "My Orders")
    href: str   # the route/view it points at
    feature: str = ""  # which feature owns it


class LedgerComponent(BaseModel):
    name: str          # e.g. "render_card", "data_table"
    kind: str = ""     # "helper" | "partial" | "macro" | "css_class" | ...
    summary: str = ""  # one line: what it does / when to reuse


class LedgerDataShape(BaseModel):
    table: str
    columns: list[str] = Field(default_factory=list)  # realized column names
    owner: str = ""    # which feature seeds/owns it
    notes: str = ""    # shape hints ("role in {admin,user}")


class BuildLedger(BaseModel):
    style_tokens: dict[str, str] = Field(default_factory=dict)
    shared_layout: str = ""
    pages: list[str] = Field(default_factory=list)
    nav: list[LedgerNavEntry] = Field(default_factory=list)
    components: list[LedgerComponent] = Field(default_factory=list)
    data_shapes: list[LedgerDataShape] = Field(default_factory=list)
    features_done: list[str] = Field(default_factory=list)

    @classmethod
    def load_or_empty(cls, path: Path) -> "BuildLedger":
        """Read the ledger if present and valid, else return an empty one. The
        file is agent-authored, so never let a missing/malformed file fail the run."""
        if not path.exists():
            return cls()
        try:
            return cls.model_validate_json(path.read_text(encoding="utf-8"))
        except (ValidationError, json.JSONDecodeError, OSError) as exc:
            logger.warning("build_ledger at %s unreadable (%s); using empty", path, exc)
            return cls()

    @classmethod
    def load_merged(cls, workdir: Path) -> "BuildLedger":
        """The base skeleton ledger merged with every per-feature fragment under
        build_ledger.d/. Fragments are authored by parallel feature agents (one
        file each), so reading the merge lets a later wave see what earlier waves
        actually built. The skeleton-owned fields (style_tokens, shared_layout)
        stay authoritative from the base; the per-feature lists are concatenated
        (deduped). Best-effort, like load_or_empty."""
        base = cls.load_or_empty(workdir / BUILD_LEDGER_FILENAME)
        frag_dir = workdir / BUILD_LEDGER_DIR
        if not frag_dir.is_dir():
            return base
        fragments = [cls.load_or_empty(f) for f in sorted(frag_dir.glob("*.json"))]
        if not fragments:
            return base
        sources = [base, *fragments]

        style_tokens = dict(base.style_tokens)
        for frag in fragments:  # base wins on key conflict (skeleton owns tokens)
            for key, value in frag.style_tokens.items():
                style_tokens.setdefault(key, value)

        def _dedup(items, key):
            seen, out = set(), []
            for item in items:
                k = key(item)
                if k not in seen:
                    seen.add(k)
                    out.append(item)
            return out

        return cls(
            style_tokens=style_tokens,
            shared_layout=base.shared_layout,
            pages=_dedup((p for s in sources for p in s.pages), lambda p: p),
            nav=_dedup((n for s in sources for n in s.nav), lambda n: (n.label, n.href)),
            components=_dedup(
                (c for s in sources for c in s.components), lambda c: c.name
            ),
            data_shapes=_dedup(
                (d for s in sources for d in s.data_shapes), lambda d: d.table
            ),
            features_done=_dedup(
                (f for s in sources for f in s.features_done), lambda f: f
            ),
        )

    def is_empty(self) -> bool:
        return not any(
            (
                self.style_tokens,
                self.shared_layout,
                self.pages,
                self.nav,
                self.components,
                self.data_shapes,
                self.features_done,
            )
        )

    def render_prompt_block(self) -> str:
        """A compact "what already exists — reuse it" block for the feature prompt.
        Empty ledger → empty string (the prompt omits the section)."""
        if self.is_empty():
            return ""
        lines: list[str] = []
        if self.shared_layout:
            lines.append(f"Shared layout helper: {self.shared_layout} (render every page through it)")
        if self.style_tokens:
            toks = ", ".join(f"{k}={v}" for k, v in list(self.style_tokens.items())[:_MAX_ITEMS])
            lines.append(f"Style tokens (do not hand-roll new ones): {toks}")
        if self.nav:
            lines.append("Nav entries already wired (match this style, don't duplicate):")
            for n in self.nav[:_MAX_ITEMS]:
                lines.append(f"  - {n.label!r} -> {n.href}" + (f" ({n.feature})" if n.feature else ""))
        if self.components:
            lines.append("Reusable components (reuse by name, don't reinvent):")
            for c in self.components[:_MAX_ITEMS]:
                kind = f" [{c.kind}]" if c.kind else ""
                summary = f" — {_clip(c.summary)}" if c.summary else ""
                lines.append(f"  - {c.name}{kind}{summary}")
        if self.data_shapes:
            lines.append("Data shapes already seeded (reuse these tables/columns):")
            for d in self.data_shapes[:_MAX_ITEMS]:
                cols = ", ".join(d.columns)
                owner = f" owned by {d.owner}" if d.owner else ""
                notes = f" — {_clip(d.notes)}" if d.notes else ""
                lines.append(f"  - {d.table}({cols}){owner}{notes}")
        if self.features_done:
            lines.append("Features already built: " + ", ".join(self.features_done[:_MAX_ITEMS]))
        return "\n".join(lines)
