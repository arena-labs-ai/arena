# Aesthetic directions — token recipes (php / vanilla-flask)

Pick **ONE** direction per run and commit. Each recipe is a starting point for
the `:root` token block in `public/app.css` (php) or `static_assets/style.css`
(vanilla). The token vocabulary is **hex/value based**, not HSL:

```
--font-sans  --radius  --bg  --surface  --text  --muted  --border
--brand  --brand-hover  --on-brand  --on-brand-muted
```

What you may edit: the `:root` token values, the `--font-sans` stack (plus a
single `@import url(...)` web-font line at the very TOP of the CSS file), and the
brand name (`render_page()` `$brand` arg / `.brand` text). You may **add a few
new tokens** to `:root` (e.g. `--accent`, `--shadow`, `--app-bg`) and reference
them from the existing component rules only if needed — but never add per-page
`<style>` blocks or inline hex. php must always render through `render_page()`.

> `--on-brand` / `--on-brand-muted` are the text colors on the brand-colored
> nav. When you change `--brand`, pick `--on-brand` for contrast (white on dark
> brand, near-black on a light/acid brand).

---

## Web fonts (how)

Add ONE import at the very top of the CSS file, then point `--font-sans` at it:

```css
@import url('https://fonts.googleapis.com/css2?family=Fraunces:wght@400;600&family=Inter+Tight:wght@400;600&display=swap');
:root {
  --font-sans: 'Inter Tight', system-ui, sans-serif;
}
```

For a display headline font without touching component rules, you can add a
`--font-display` token and the canonical sheet's headings will use it if you
also add one rule like `h1, h2, .brand { font-family: var(--font-display); }`
to the **shared** sheet (still global, not per-page). Pairings to vary across
runs: Fraunces + Inter Tight · Libre Franklin + Spectral · Archivo + Source Serif
· Bricolage Grotesque + Newsreader · DM Serif Display + DM Sans · Syne + Hanken
Grotesk · Instrument Serif + IBM Plex Sans. **Never** use Inter/Roboto/Arial as
the headline, and avoid the overused Space Grotesk.

---

## Directions (hex values)

### 1. Refined / luxury
- `--bg: #f6f3ec` (ivory) `--surface: #fffdf8` `--text: #211b14` `--muted: #6b5f4f`
  `--border: #e4dccb` `--brand: #3a2a1c` (espresso) or `#5a1f2b` (oxblood)
  `--brand-hover: #2a1d12` `--on-brand: #fffdf8` `--on-brand-muted: #d8cab2`
- `--radius: 3px`. Fonts: Fraunces / Cormorant + humanist sans.

### 2. Brutally minimal
- `--bg: #ffffff` `--surface: #ffffff` `--text: #111111` `--muted: #6b6b6b`
  `--border: #e6e6e6` `--brand: #111111` `--brand-hover: #000000`
  `--on-brand: #ffffff` `--on-brand-muted: #bdbdbd`
- `--radius: 0px`. Fonts: one grotesque family throughout.

### 3. Brutalist / raw
- `--bg: #fdfbe9` (acid cream) `--surface: #ffffff` `--text: #000000`
  `--muted: #3a3a3a` `--border: #000000` `--brand: #000000`
  accent via `--brand: #ff5c00` or `#aaff00` `--on-brand: #000000`/`#ffffff`
- `--radius: 0px`. Add `--shadow: 4px 4px 0 #000;` and use it on `.card`.

### 4. Retro-futuristic / synth (dark)
- `--bg: #0d0b1a` `--surface: #16132b` `--text: #e7e3ff` `--muted: #a59fce`
  `--border: #2c2752` `--brand: #b14bff` (magenta) or `#22d3ee` (cyan)
  `--brand-hover: #9a36e6` `--on-brand: #0d0b1a` `--on-brand-muted: #d9c7ff`
- `--radius: 12px`. Optional `--app-bg` gradient mesh (see snippets).

### 5. Organic / natural
- `--bg: #f1f3ec` `--surface: #fbfcf8` `--text: #1f2a1c` `--muted: #5a6b4f`
  `--border: #dde2d3` `--brand: #3f6b43` (forest) or `#b5673a` (terracotta)
  `--brand-hover: #345738` `--on-brand: #fbfcf8` `--on-brand-muted: #cfe0c5`
- `--radius: 18px`. Fonts: soft serif + humanist sans.

### 6. Editorial / magazine
- `--bg: #fcfcfa` `--surface: #ffffff` `--text: #141414` `--muted: #5c5c5c`
  `--border: #e2e2dd` `--brand: #cc3b24` (vermillion accent on B/W)
  `--brand-hover: #a82f1c` `--on-brand: #ffffff` `--on-brand-muted: #f3c9c0`
- `--radius: 2px`. Fonts: high-contrast serif display + workhorse sans.

### 7. Playful / toy
- `--bg: #fff7ee` `--surface: #ffffff` `--text: #2a2350` `--muted: #6a648c`
  `--border: #ffe1d1` `--brand: #ff5a7a` (coral) or `#7c5cff`
  `--brand-hover: #e64868` `--on-brand: #ffffff` `--on-brand-muted: #ffd5de`
- `--radius: 22px` (pill). Fonts: rounded display (Quicksand/Baloo).

### 8. Industrial / utilitarian (dashboards, dark)
- `--bg: #191c22` `--surface: #21252e` `--text: #dfe4ec` `--muted: #97a1b3`
  `--border: #353b47` `--brand: #2aa3ff` (signal) or `#37d089` (terminal green)
  `--brand-hover: #1f8fe6` `--on-brand: #0e1116` `--on-brand-muted: #b9d8ff`
- `--radius: 6px`. Fonts: neutral grotesque + a mono for figures.

### 9. Soft / pastel (wellness, health)
- `--bg: #f3f9fb` `--surface: #ffffff` `--text: #2b3a45` `--muted: #6b8290`
  `--border: #dbeaef` `--brand: #2bb5a8` (teal) or `#8a6fd1` (lavender)
  `--brand-hover: #1f9b8f` `--on-brand: #ffffff` `--on-brand-muted: #c7ece8`
- `--radius: 16px`. Fonts: friendly soft serif / sans.

### 10. Art-deco / geometric (dark + gold)
- `--bg: #11141f` `--surface: #1a1f2e` `--text: #ece3cf` `--muted: #b3a987`
  `--border: #4a4327` `--brand: #c8a24b` (gold) `--brand-hover: #b08f3c`
  `--on-brand: #11141f` `--on-brand-muted: #e6d49a`
- `--radius: 0px` with a double-rule border treatment on `.card`.

### 11. Glassmorphism / frosted
- `--bg: #eef1fb` `--surface: rgba(255,255,255,0.6)` `--text: #232a3d`
  `--muted: #5b6480` `--border: rgba(255,255,255,0.55)` `--brand: #7c5cff` (violet)
  or `#1f9bd6` `--brand-hover: #6a48ee` `--on-brand: #ffffff` `--on-brand-muted: #e3dcff`
- `--radius: 16px`. Add a vivid `--app-bg` gradient and `backdrop-filter: blur(16px)`
  on `.card` (surface is intentionally a translucent `rgba`). Fonts: clean geometric sans.

### 12. Claymorphism / soft 3D
- `--bg: #eceaff` `--surface: #f7f6ff` `--text: #34304f` `--muted: #6f6a92`
  `--border: #ddd9f5` `--brand: #8b7bff` (periwinkle) or `#ff8a73` (coral)
  `--brand-hover: #7766ec` `--on-brand: #ffffff` `--on-brand-muted: #e7e2ff`
- `--radius: 24px`. Add a clay `--shadow: 0 8px 16px -4px rgba(120,110,210,.5),
  inset 0 2px 4px rgba(255,255,255,.8), inset 0 -4px 8px rgba(120,110,210,.25);`
  and use it on `.card` / buttons. Fonts: rounded display (Baloo 2 / Quicksand).

### 13. Dark academia (dark)
- `--bg: #161009` `--surface: #1f1810` `--text: #ece0c8` `--muted: #b09a78`
  `--border: #463726` `--brand: #8c2f39` (oxblood) or `#5d6b3f` (moss)
  `--brand-hover: #74262f` `--on-brand: #f3e8d2` `--on-brand-muted: #d8b48a`
- `--radius: 2px`. Fonts: Cormorant / EB Garamond + Spectral body; generous leading.

### 14. Memphis / 80s pop
- `--bg: #fffdf0` `--surface: #ffffff` `--text: #141414` `--muted: #4a4a4a`
  `--border: #141414` `--brand: #ff3d77` (hot pink) with `#19c4d6` (cyan) and
  `#ffd23f` (yellow) accents `--brand-hover: #e62e64` `--on-brand: #ffffff` `--on-brand-muted: #ffd0e0`
- `--radius: 8px`. Add `--shadow: 4px 4px 0 #141414;` on `.card`. Fonts: chunky display (Fredoka) + grotesque.

### 15. Signal — deep-navy & gold (dark)
- `--bg: #001428` `--surface: #103457` `--text: #faf9f6` `--muted: #8aa6c4`
  `--border: #294f77` `--brand: #fdc12d` (gold) `--brand-hover: #d99700`
  `--on-brand: #001428` `--on-brand-muted: #e6d49a`
- `--radius: 10px`. Add `--glow: 0 0 16px rgba(217,151,0,.26);` on primary/focus.
  Fonts: Hanken / Schibsted Grotesk + JetBrains Mono for figures/labels. Light alt:
  `--bg: #faf9f6` `--surface: #fefefd` `--text: #001e3c` `--brand: #d99700`. A quiet
  brand homage — no logo, wordmark, or name; keep the glow restrained (an accent, not neon).

---

Vary light vs dark, the brand family, the radius scale, and the font pairing
every run. Two consecutive labs must not share a direction.
