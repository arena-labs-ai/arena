# Aesthetic directions — token recipes (react-express / vue-fastapi)

Pick **ONE** direction per run and commit to it. Each recipe is a starting
point for the `:root` token block in `src/index.css` (React) or
`src/style.css` (Vue) — adjust to the specific lab, but stay inside that
direction. **Never** reuse the same direction + palette + font two runs in a
row. Tokens are `H S% L%` triplets consumed via `hsl(var(--token))`.

Reminder on what you may edit: the `:root` token values, the `--font-sans`
stack (plus a single `@import` font line at the very top of the CSS file if you
want a web font), the `BRAND` constant, and — for direction-appropriate depth —
you may also add the optional decorative tokens shown in
`layout-recipes.md` (e.g. a `--app-bg` gradient). Do **not** hand-roll per-page
CSS or inline hex on components.

---

## Web fonts (how)

The template ships `--font-sans: ui-sans-serif, system-ui, sans-serif`. To get a
characterful font, add ONE import line at the very top of the CSS file (above
`@tailwind base;`) and point `--font-sans` at it:

```css
@import url('https://fonts.googleapis.com/css2?family=Fraunces:wght@400;600&family=Inter+Tight:wght@400;600&display=swap');
/* then below, inside :root */
--font-sans: 'Inter Tight', system-ui, sans-serif;
--font-display: 'Fraunces', Georgia, serif;  /* optional extra token for headings */
```

If you add `--font-display`, use it on headings via an arbitrary-value class:
`className="font-[family-name:var(--font-display)]"`. Otherwise everything
inherits `--font-sans`. **Never** use Inter / Roboto / Arial / system-ui as the
*headline* font, and never use Space Grotesk (overused) — reach wider.

Font pairing ideas (display + body): Fraunces + Inter Tight · Libre Franklin +
Spectral · Archivo + Source Serif · Bricolage Grotesque + Newsreader ·
Instrument Serif + IBM Plex Sans · Sora + Lora · Syne + Hanken Grotesk ·
DM Serif Display + DM Sans · Unbounded + Public Sans · Familjen Grotesk + Gelasio.

---

## Directions

Each lists: **vibe**, **palette** (light or dark), **radius**, **fonts**,
**texture** (see `layout-recipes.md` for the decorative tokens/classes).

### 1. Refined / luxury
- Vibe: editorial restraint, expensive, lots of negative space.
- `--background: 40 30% 97%` (warm ivory), `--foreground: 25 20% 12%`,
  `--primary: 25 40% 22%` (espresso) or `350 40% 30%` (oxblood),
  `--border: 35 18% 86%`, `--muted-foreground: 30 10% 40%`.
- `--radius: 0.25rem` (tight, sharp corners read as premium).
- Fonts: Fraunces / Cormorant display + a humanist sans body.
- Texture: hairline borders, generous padding, one fine top-rule on the nav.

### 2. Brutally minimal
- Vibe: near-monochrome, type-led, almost no chrome.
- `--background: 0 0% 100%`, `--foreground: 0 0% 7%`, `--primary: 0 0% 7%`
  (black CTA), `--border: 0 0% 90%`, `--muted: 0 0% 96%`.
- `--radius: 0rem` (square).
- Fonts: a grotesque display (Archivo / Familjen Grotesk) + same family body.
- Texture: none — rely on weight, scale, and ruled dividers.

### 3. Brutalist / raw
- Vibe: loud, high-contrast, visible structure, oversized type.
- `--background: 48 100% 96%` (acid cream) or `0 0% 100%`,
  `--primary: 0 0% 0%`, an accent like `90 100% 50%` (lime) or `25 100% 50%`.
- `--radius: 0rem`, thick `--border: 0 0% 0%` (use `border-2`).
- Fonts: a heavy condensed display + mono-ish body.
- Texture: hard offset shadows (`shadow-[4px_4px_0_0_hsl(var(--foreground))]`).

### 4. Retro-futuristic / synth
- Vibe: dark, neon, glow. **Use dark mode** (`<html class="dark">` + a `.dark`
  token block — see below).
- `--background: 250 30% 8%`, `--foreground: 250 20% 92%`,
  `--primary: 280 90% 65%` (magenta) or `190 95% 55%` (cyan),
  `--card: 250 28% 12%`, `--border: 255 25% 22%`.
- `--radius: 0.75rem`.
- Fonts: a wide techy display (Orbitron sparingly / Sora) + clean sans.
- Texture: gradient mesh background, glow shadows (`shadow-[0_0_30px_-5px_hsl(var(--primary))]`).

### 5. Organic / natural
- Vibe: earthy, warm, soft, calm.
- `--background: 90 25% 96%`, `--foreground: 120 15% 15%`,
  `--primary: 140 35% 32%` (forest) or `30 45% 45%` (terracotta),
  `--border: 90 20% 86%`.
- `--radius: 1.25rem` (very rounded, pebble-like).
- Fonts: a soft serif (Newsreader / Lora) display + humanist sans.
- Texture: subtle noise grain, soft layered shadows.

### 6. Editorial / magazine
- Vibe: print-inspired, strong hierarchy, columns, big headlines.
- `--background: 0 0% 99%`, `--foreground: 0 0% 10%`,
  `--primary: 5 75% 45%` (vermillion) as an accent on a mostly B/W page.
- `--radius: 0.125rem`.
- Fonts: a high-contrast serif display (Playfair / Fraunces) + a workhorse sans.
- Texture: ruled hairlines, drop-cap-style large numerals, asymmetric grid.

### 7. Playful / toy
- Vibe: friendly, bouncy, candy colors.
- `--background: 40 100% 98%`, `--foreground: 230 30% 20%`,
  `--primary: 350 85% 60%` (coral) or `260 85% 65%`, bright `--accent`.
- `--radius: 1.5rem` (pill everything).
- Fonts: a rounded display (Quicksand / Baloo) + rounded sans.
- Texture: soft chunky shadows, blob backgrounds, oversized emoji-free icons.

### 8. Industrial / utilitarian (dashboards, devops)
- Vibe: dense, technical, data-first. Often **dark**.
- `--background: 220 15% 13%`, `--foreground: 210 15% 88%`,
  `--primary: 200 90% 50%` (signal blue) or `150 70% 45%` (terminal green),
  `--card: 220 15% 17%`, `--border: 220 12% 26%`.
- `--radius: 0.375rem`.
- Fonts: a neutral grotesque + a mono for figures (IBM Plex Mono / JetBrains Mono).
- Texture: tight spacing, thin dividers, monospaced numerals.

### 9. Soft / pastel (wellness, health, kids)
- Vibe: gentle, airy, low-contrast but accessible.
- `--background: 200 40% 98%`, `--foreground: 215 30% 25%`,
  `--primary: 175 50% 45%` (teal) or `265 45% 60%` (lavender),
  `--border: 200 30% 90%`.
- `--radius: 1rem`.
- Fonts: a friendly serif or soft sans (Hanken Grotesk / Gelasio).
- Texture: pastel gradient wash background, very soft shadows.

### 10. Art-deco / geometric
- Vibe: symmetrical, gold-on-dark, strong geometric framing.
- `--background: 220 30% 10%`, `--foreground: 40 30% 90%`,
  `--primary: 42 65% 55%` (gold), `--border: 42 30% 35%`.
- `--radius: 0rem` with decorative double borders.
- Fonts: a geometric display (Poiret / Unbounded) + elegant serif body.
- Texture: thin double-rule borders, centered symmetric layouts.

### 11. Glassmorphism / frosted
- Vibe: translucent panels floating over a vivid gradient; depth from blur, not borders. Light or dark.
- `--background: 230 60% 96%`, `--foreground: 230 25% 18%`,
  `--primary: 265 85% 62%` (electric violet) or `200 90% 55%` (sky),
  `--card: 0 0% 100%` (used at low alpha), `--border: 230 40% 90%`.
- `--radius: 1rem`.
- Fonts: a clean geometric sans (Hanken Grotesk / Onest) + a soft display.
- Texture: a blurred multi-stop gradient `--app-bg`; frosted cards via
  `bg-card/60 backdrop-blur-xl` + a hairline `border-white/40` top-light; soft
  diffuse shadows. Dark variant: deep gradient + `bg-white/10` panels.

### 12. Claymorphism / soft 3D
- Vibe: puffy, rounded, tactile — toy-like but dimensional. Light.
- `--background: 250 40% 96%`, `--foreground: 250 25% 25%`,
  `--primary: 255 80% 70%` (periwinkle) or `15 90% 68%` (coral),
  `--card: 250 50% 99%`, `--border: 250 30% 90%`.
- `--radius: 1.5rem`.
- Fonts: a rounded display (Baloo 2 / Quicksand) + a rounded sans (Nunito / Varela Round).
- Texture: clay shadow = outer drop + inset highlight & shade, e.g.
  `shadow-[0_8px_16px_-4px_hsl(255_40%_70%/0.5),inset_0_2px_4px_hsl(0_0%_100%/0.7),inset_0_-4px_8px_hsl(255_40%_60%/0.3)]`.
  No hard edges. Differs from playful/toy (flat candy) by the 3D shadow treatment.

### 13. Dark academia
- Vibe: warm, moody, scholarly — a candlelit library. **Dark.**
- `--background: 28 20% 10%` (ink-brown), `--foreground: 38 35% 88%` (parchment),
  `--primary: 350 45% 42%` (oxblood) or `95 25% 40%` (moss),
  `--card: 30 18% 14%`, `--border: 35 18% 26%`.
- `--radius: 0.125rem` (near-sharp).
- Fonts: an old-style serif display (Cormorant Garamond / EB Garamond) + a quiet
  serif body (Spectral / Source Serif).
- Texture: hairline sepia rules, generous leading, drop-cap initials, a faint vignette `--app-bg`.

### 14. Memphis / 80s pop
- Vibe: bold primaries, squiggles, dots & zigzags, asymmetric confetti, thick outlines. Light, high-energy.
- `--background: 50 100% 97%`, `--foreground: 0 0% 8%`,
  `--primary: 350 90% 60%` (hot pink), bright `--accent: 190 90% 50%` (cyan)
  with a yellow `48 100% 55%` in play, thick `--border: 0 0% 8%` (use `border-2`).
- `--radius: 0.5rem`, pill on chips.
- Fonts: a chunky geometric display (Fredoka / heavy Bricolage Grotesque) + a plain grotesque body.
- Texture: hard offset shadows (`shadow-[4px_4px_0_0_hsl(var(--foreground))]`) +
  decorative squiggle/dot shapes via `--app-bg`. Differs from brutalist/raw by the multi-color playful palette.

### 15. Signal — deep-navy & gold
- Vibe: security-grade, premium-technical — a deep navy field, a single gold
  "signal" accent with a faint glow, mono micro-labels. Understated and
  restrained. **Default dark.** (A quiet brand homage — no logo, wordmark, or name.)
- `--background: 210 100% 8%`, `--foreground: 40 30% 97%`,
  `--primary: 43 98% 58%` (gold), `--card: 209 70% 20%`, `--border: 209 40% 30%`,
  `--muted-foreground: 210 20% 70%`.
  Light alt: `--background: 40 30% 97%`, `--foreground: 210 100% 12%`, `--primary: 42 100% 43%` (gold reads better on light).
- `--radius: 0.625rem` (10px; sm 6px / lg 14px).
- Fonts: Hanken Grotesk or Schibsted Grotesk (display + body) + JetBrains Mono for figures/labels.
- Texture: a faint gold glow on primary/focus
  (`shadow-[0_0_16px_-2px_hsl(43_98%_58%/0.4)]`), hairline borders, uppercase
  mono micro-labels. The glow is an accent, not neon (vs retro-futuristic/synth).

---

## Dark mode (React + Vue)

The React Tailwind config has `darkMode: ["class"]`. To ship a dark app:

1. Add `class="dark"` to `<html>` in `index.html`.
2. Add a `.dark { … }` token block next to `:root` overriding the same tokens
   with dark values (still `H S% L%`). Example skeleton:

```css
.dark {
  --background: 220 15% 10%;
  --foreground: 210 15% 90%;
  --card: 220 15% 14%;
  --primary: 200 90% 55%;
  --border: 220 12% 24%;
  /* …override every token you set in :root… */
}
```

Vue's config does not enable `darkMode: class`, so for a dark Vue app just set
the dark values directly in `:root` (there is no light/dark toggle to support).

Pick light vs dark deliberately per run — varying this alone makes labs feel
distinct.
