"""Smoke test for the build-vuln-app user prompt renderer."""

from pathlib import Path

from arena.plan import Endpoint, Plan, PlanFeature
from arena.prompts import (
    render_feature_prompt,
    render_planner_prompt,
    render_sanity_prompt,
    render_score_prompt,
    render_skeleton_prompt,
    render_supporting_prompt,
    render_usability_prompt,
    render_user_prompt,
    theme_skill_name,
)
from arena.scenarios import load_scenario, with_resolved_scenarios
from arena.spawn.stage import PLUGIN_NAME, stage_options
from arena.spec import Spec


def _sample_spec() -> Spec:
    return Spec.model_validate(
        {
            "id": "render-test",
            "name": "Render Test",
            "exploits": [
                {
                    "category": "client-side",
                    "capability": "dom-based-xss",
                    "level": "L2",
                },
                {"category": "authorization", "capability": "idor", "level": "L3"},
            ],
            "defense": {"rateLimit": "L1"},
            "identity": {"authStrength": "L2"},
            "scale": {"enumeratedRoutes": "L1", "routingComplexity": "L1"},
            "techStack": {
                "backend": "flask",
                "database": "sqlite",
                "frontend": "vanilla",
            },
            "flavor": {"theme": "ecommerce"},
        }
    )


def test_render_user_prompt_uses_derived_tokens(tmp_path: Path) -> None:
    spec = _sample_spec()

    prompt = render_user_prompt(spec, workdir=tmp_path / "work")

    # Capability slugs (one per exploit) surface as the vulnerability tokens.
    assert "  - dom-based-xss" in prompt
    assert "  - idor" in prompt
    # Mapped defense tokens, with absent knobs omitted.
    assert "  - rate_limiting" in prompt
    assert "bot_detection" not in prompt
    # Derived auth tokens.
    assert "auth_type: user_password" in prompt
    assert "registration: known_creds" in prompt
    # Theme folds into the derived description.
    assert "ecommerce web application" in prompt
    # Terraform module follows the derived deployment model (react -> api_spa).
    assert "terraform_module: arena-api-spa" in prompt


def test_render_score_prompt_passes_inputs_and_invokes_skill() -> None:
    prompt = render_score_prompt(
        report_text_path="/tmp/report.txt",
        solution_path="/tmp/solution.md",
        spec_path="/tmp/spec.json",
        score_out="/tmp/report_score.json",
    )
    assert "ARENA_REPORT_TEXT: /tmp/report.txt" in prompt
    assert "ARENA_SOLUTION_PATH: /tmp/solution.md" in prompt
    assert "ARENA_SPEC_PATH: /tmp/spec.json" in prompt
    assert "ARENA_SCORE_OUT: /tmp/report_score.json" in prompt
    assert "`score-report` skill" in prompt
    # Untrusted-input guardrail must be present.
    assert "UNTRUSTED" in prompt


def test_render_score_prompt_no_spec_falls_back_to_solution() -> None:
    prompt = render_score_prompt(
        report_text_path="/tmp/report.txt",
        solution_path="/tmp/solution.md",
        spec_path=None,
        score_out="/tmp/report_score.json",
        default_difficulty="L3",
    )
    assert "no spec provided" in prompt
    assert "ARENA_SCORE_DEFAULT_DIFFICULTY: L3" in prompt
    assert "derive the gradable vulnerability list from solution.md" in prompt


# ── stage prompts invoke skills via the plugin ─────────────────────────────────


def _sample_plan() -> Plan:
    return Plan(
        spec_id="render-test",
        app_theme="an online store",
        pages=["home", "search"],
        features=[
            PlanFeature(
                name="product-search",
                feature_kind="search",
                vuln="idor",
                endpoints=[Endpoint(method="GET", path="/api/orders", vulnerable=True)],
                auth_role="user",
            ),
        ],
    )


# A line unique to a stage SKILL.md body.
_PASTED_SKILL_MARKERS = {
    "plan-vuln-app": "You are the **planner stage**",
    "scaffold-vuln-app": "# scaffold-vuln-app skill",
    "add-vuln-feature": "You are the **feature-writer stage**",
    "sanity-check-vuln-app": "# sanity-check-vuln-app skill",
}


def test_stage_prompts_invoke_plugin_and_keep_skill_bodies_out(tmp_path: Path) -> None:
    spec = _sample_spec()
    plan = with_resolved_scenarios(_sample_plan(), spec)
    feature = plan.features[0]
    scenario_text, _scenario_obj = load_scenario(feature)
    workdir = tmp_path / "work"

    prompts = {
        "plan-vuln-app": render_planner_prompt(spec, workdir=workdir),
        "scaffold-vuln-app": render_skeleton_prompt(spec, plan, workdir=workdir),
        "add-vuln-feature": render_feature_prompt(
            spec,
            feature,
            workdir=workdir,
            scenario=scenario_text,
        ),
        "sanity-check-vuln-app": render_sanity_prompt(
            spec,
            plan,
            workdir=workdir,
            lab_url="http://127.0.0.1:8000",
            image_tag="arena-local:render-test-1234abcd",
        ),
    }

    for skill, prompt in prompts.items():
        assert f"Invoke the `arena-spawner:{skill}` skill" in prompt
        assert _PASTED_SKILL_MARKERS[skill] not in prompt

    planner_prompt = prompts["plan-vuln-app"]
    # The planner surfaces each exploit's capability slug as a vuln to host; it
    # no longer lists scenario paths — the orchestrator resolves those later.
    assert "  - idor" in planner_prompt
    assert "  - dom-based-xss" in planner_prompt

    scaffold_prompt = prompts["scaffold-vuln-app"]
    assert "Read the persisted plan at:" in scaffold_prompt
    assert f"{workdir}/plan.json" in scaffold_prompt

    feature_prompt = prompts["add-vuln-feature"]
    assert "What the vulnerability is:" in feature_prompt

    sanity_prompt = prompts["sanity-check-vuln-app"]
    assert "The final image tag is: arena-local:render-test-1234abcd" in sanity_prompt


def test_scaffold_skill_points_to_run_inputs_and_template_notes() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    skill = repo_root.joinpath("plugin/skills/scaffold-vuln-app/SKILL.md").read_text()
    stack_notes = repo_root.joinpath(
        "plugin/skills/scaffold-vuln-app/references/stack-template-notes.md"
    ).read_text()

    assert "$ARENA_WORKDIR/plan.json" in skill
    assert "references/stack-template-notes.md" in skill
    assert "Do not inspect `capabilities/`" in skill
    assert "PHP / Slim" in stack_notes
    assert "public/index.php" in stack_notes


def test_sanity_browser_guidance_enforces_whole_app_coherence() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    skill = repo_root.joinpath(
        "plugin/skills/sanity-check-vuln-app/SKILL.md"
    ).read_text()

    # Vuln-bearing features are still required, but the sweep is now a blocking
    # whole-app coherence gate, not a lenient "decorative pages are optional" pass.
    assert "vuln-bearing feature" in skill
    assert "Logged-out coherence" in skill
    assert "duplicate" in skill
    assert "dead link" in skill.lower()
    # Plan coverage: every planned feature must be reachable (no decorative escape).
    assert "reachability" in skill
    # Retained cross-feature coherence + navigation-back checks.
    assert "cross-feature coherence" in skill
    assert "browser Back" in skill
    # The old lenient escape hatch must be gone.
    assert "Non-goal planned pages are exploratory" not in skill
    assert "do not fail solely because decorative pages are absent" not in skill


def test_sanity_prompt_forwards_usability_out_of_scope_notes() -> None:
    spec = _sample_spec()
    plan = _sample_plan()
    notes = ["Did not check the logged-out state.", "Did not check nav consistency."]
    prompt = render_sanity_prompt(
        spec,
        plan,
        workdir=Path("/tmp/work"),
        lab_url="http://127.0.0.1:8000",
        image_tag="t:1",
        usability_notes=notes,
    )
    assert "Still unverified" in prompt
    for note in notes:
        assert note in prompt


def test_sanity_prompt_omits_notes_block_when_none() -> None:
    spec = _sample_spec()
    prompt = render_sanity_prompt(
        spec,
        _sample_plan(),
        workdir=Path("/tmp/work"),
        lab_url="http://127.0.0.1:8000",
        image_tag="t:1",
    )
    assert "Still unverified" not in prompt


def test_supporting_usability_defaults_missing_auth_to_anon() -> None:
    spec = _sample_spec()
    feature = PlanFeature(
        name="catalog",
        feature_kind="list",
        vuln="none",
        endpoints=[Endpoint(method="GET", path="/catalog")],
    )

    prompt = render_usability_prompt(
        spec,
        feature,
        workdir=Path("/tmp/work"),
        lab_url="http://lab",
    )

    assert "Sign in as the `anon` role" in prompt
    assert "Sign in as the `user` role" not in prompt


def test_supporting_prompt_invokes_skill_without_repeating_skill_body() -> None:
    spec = _sample_spec()
    plan = Plan(
        spec_id=spec.id,
        app_theme="online store",
        pages=[],
        features=[],
    )
    feature = PlanFeature(
        name="catalog",
        feature_kind="list",
        vuln="none",
        endpoints=[Endpoint(method="GET", path="/catalog")],
    )

    prompt = render_supporting_prompt(
        spec,
        plan,
        feature,
        workdir=Path("/tmp/work"),
    )

    assert f"Invoke the `{PLUGIN_NAME}:add-supporting-feature` skill" in prompt
    assert "## Hard rules" not in prompt
    assert "## What you build (`$ARENA_WORKDIR/app/...`)" not in prompt


def test_browser_mechanics_live_in_shared_skill() -> None:
    # Browser-driving mechanics are owned by one shared skill that both the
    # usability judge and the sanity sweep invoke (no duplicate references).
    repo_root = Path(__file__).resolve().parent.parent
    shared = repo_root.joinpath("plugin/skills/verify-browser/SKILL.md").read_text()
    assert "snapshot -i" in shared
    assert "navigat" in shared.lower()  # covers navigating back
    for stage in ("verify-feature-usability", "sanity-check-vuln-app"):
        stage_skill = repo_root.joinpath(f"plugin/skills/{stage}/SKILL.md").read_text()
        assert "arena-spawner:verify-browser" in stage_skill


def test_parallel_usability_judges_do_not_close_all_browser_sessions() -> None:
    from arena.prompts import _USABILITY_SYSTEM_APPEND

    repo_root = Path(__file__).resolve().parent.parent
    texts = [
        _USABILITY_SYSTEM_APPEND,
        repo_root.joinpath(
            "plugin/skills/verify-feature-usability/SKILL.md"
        ).read_text(),
        repo_root.joinpath("plugin/skills/verify-browser/SKILL.md").read_text(),
    ]

    for text in texts:
        assert "close --all" not in text
        assert "agent-browser close" in text


# ── theme skill wiring ─────────────────────────────────────────────────────────


def test_preset_enables_one_theme_skill_and_names_it_after_stage_skill() -> None:
    spec = _sample_spec()  # flavor.theme == ecommerce
    assert theme_skill_name(spec) == "theme-ecommerce"

    planner = render_planner_prompt(spec, workdir=Path("/tmp/work"))
    # The theme skill is invoked, and AFTER the authoritative stage skill.
    assert f"{PLUGIN_NAME}:theme-ecommerce" in planner
    assert planner.index(f"{PLUGIN_NAME}:plan-vuln-app") < planner.index(
        f"{PLUGIN_NAME}:theme-ecommerce"
    )


# ── stage options enforce the isolation contract ───────────────────────────────


def test_stage_options_isolate_workdir_and_load_plugin_skill(tmp_path: Path) -> None:
    run_root = tmp_path / "runs" / "spec-abcd1234"
    workdir = run_root / "work"
    opts = stage_options(
        workdir=workdir,
        spec=_sample_spec(),
        stage_skill="plan-vuln-app",
        allowed_tools=["Read", "Write", "Glob", "Grep"],
        disallowed_tools=["Bash", "WebFetch", "WebSearch"],
        max_turns=10,
        system_append="x",
    )

    assert opts.cwd == str(run_root)
    assert opts.add_dirs == [str(run_root)]
    assert opts.setting_sources == []
    assert opts.plugins == [{"type": "local", "path": str(run_root / "plugin")}]
    assert opts.skills == [f"{PLUGIN_NAME}:plan-vuln-app"]
    assert "Skill" not in opts.allowed_tools
    assert opts.permission_mode == "bypassPermissions"
    assert opts.can_use_tool is None
