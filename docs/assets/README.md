# How the README assets were made

The README leans on three hand-built assets in `docs/`:

| Asset | What it is | Source of truth |
| --- | --- | --- |
| `demo.svg` | The animated terminal cast at the top | `docs/assets/record-demo.sh` → recorded → rendered |
| `architecture.svg` | The logical spawn-pipeline diagram | the SVG itself (hand-edited) |
| `architecture-aws.svg` | The AWS deployment diagram | the SVG itself (hand-edited) |

Each has a recipe and a short list of things that bit us. Read the lessons
before touching an asset — most of them are non-obvious and cost real time.

---

## 1. The terminal cast (`demo.svg`)

**Recipe** — record real timing, then render. Do **not** hand-author the
animation.

```bash
# 1. record the script into an asciinema cast (native v2 — see lesson 2)
asciinema rec demo.cast -c "bash docs/assets/record-demo.sh" --overwrite

# 2. render the cast to an animated SVG
svg-term --in demo.cast --out docs/demo.svg --window --width 92 --height 30
```

`record-demo.sh` is a plain bash script that prints the spawn output with ANSI
truecolor, a braille spinner (`⠋⠙⠹…`), and `\r` line rewrites. The animation
*is* the recording — its timing is whatever the script actually did.

**Lessons learned**

1. **Don't hand-author the timing (SMIL/CSS keyframes).** The first version
   drove the progress bar with CSS opacity *and* SMIL width — two clocks that
   drift, so the bar emptied before its label appeared. Recording a real run
   collapses it to one clock. `svg-term` also emits a single `@keyframes`
   stepping one timeline, so it stays smooth; ~50 simultaneous hand-rolled
   keyframes janked.
2. **Pin asciinema `2.4.0` (native v2).** Newer asciinema records v3; the
   `v3 → v2` convert corrupts the `\r` progress bars and drops truecolor
   backgrounds. `svg-term` wants v2, so record v2 directly.
3. **`termtosvg` recorded nothing** under Python 3.14 / no real TTY. asciinema
   works where it didn't.
4. **Draw bars with background-colored spaces, not block glyphs.** `█`/`━`
   under a `\r` rewrite got mangled to garbage in `svg-term`. Printing spaces
   with an ANSI background color renders as solid rectangles and survives.
5. **An idle hold isn't captured** — idle emits no events, so the 10-second
   "finished" pause vanished. Re-emit output during the hold (toggle the
   cursor with `\e[?25l` / `\e[?25h`) so there's something on the timeline.
6. **Set the window first.** `stty rows 30 columns 92` at the top stops line
   wrap / scroll from shifting everything.

Render notes: reference it as `<img src="./docs/demo.svg">`. GitHub strips
inline `<svg>` in Markdown but plays an animated SVG loaded via `<img>`.

---

## 2 & 3. The diagrams (`architecture.svg`, `architecture-aws.svg`)

Both are hand-written SVG in the same visual language: a light canvas with a
faint grid, flat white node boxes, orthogonal (right-angle) connectors with
arrowhead markers, dashed group containers, and a Postgres cylinder. There is
no build step — edit the SVG and re-render to check it.

**Iterate loop** (via the `agent-browser` CLI):

```bash
agent-browser open "file://$PWD/docs/architecture-aws.svg" --width 1220 --height 832
agent-browser screenshot --full /tmp/check.png     # then look at the PNG, fix, repeat
```

**Lessons learned**

- **What read as "AI-generated" was the styling, not the content:** dark glass,
  gradients, glow shadows, and emoji. The fix is a flat *systems-diagram* look
  — light canvas + faint grid `<pattern>`, thin solid borders, no gradients, no
  glow, small flat icons, orthogonal connectors, a real DB cylinder.
- **Flow top-to-bottom in bands.** The README renders diagrams at `width=100%`;
  a wide left-to-right diagram shrinks to unreadable on a phone. Stacked bands
  survive the squeeze.
- **Group labels need a mask.** A dashed container border draws straight through
  its own corner label. Put a small white `<rect>` behind the label text (sized
  to the label) so the border doesn't strike through it.
- **`<use>` + `<symbol>` render inside an `<img>`-referenced SVG on GitHub.** Set
  both `href` and `xlink:href` for older renderers.

### AWS diagram extras

- **Map the real infra — don't guess.** The service list came from the
  terraform, not assumption:

  ```bash
  grep -rhoE 'resource "aws_[a-z_]+"' modules/ terraform/ | sort | uniq -c | sort -rn
  find modules terraform -maxdepth 2 -type d        # groupings
  ```

  (That's how we caught that S3 / CloudFront / API Gateway *are* used, and that
  the spawner runs on **EC2-backed ECS via Image Builder** because it needs
  docker-in-docker to build lab images.)
- **AWS-style icons, embedded, not the trademarked assets.** Each icon is a
  reusable `<symbol viewBox="0 0 26 26">` — a rounded rect in the official AWS
  *category* color plus a white glyph — placed with `<use>`. Self-contained (no
  external fetch, CSP-safe) and license-clean. Category colors:

  | Category | Color | Services |
  | --- | --- | --- |
  | Networking | `#8C4FFF` | Route 53, CloudFront, API Gateway, ELB |
  | Compute & containers | `#ED7100` | Lambda, ECS, ECR |
  | Storage | `#7AA116` | S3 |
  | Database | `#2E27AD` | RDS |
  | Security | `#DD344C` | ACM, Secrets Manager |
  | App integration | `#E7157B` | Step Functions |
  | AI / ML | `#01A88D` | Bedrock |

  If you ever need Amazon's *official* icon assets instead, note they carry
  trademark usage terms.
