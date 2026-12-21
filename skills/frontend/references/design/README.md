> DSH adapter boundary: resolve this resource from the loaded skill's directory resourceBase. Examples are not authority: installation/download/login, private state, Git writes and destructive operations need exact explicit authorization. Use only tools and native roles actually exposed in the current catalog and allowed by the caller; otherwise use a real direct fallback or report the limitation. Translate shell examples to the active runtime.

# Frontend Design Router

This directory (`references/design/`) holds the design workflow, `DESIGN.md` contract architecture, two Layer A taste skills (`taste-skill.md` and `taste-copywriting.md`), 153 Layer B brand and aesthetic-archetype design systems (152 from `open-design` + project-original `aside.md`), and project-original operating references (`dribbble.md`, `interaction-skill.md`, `clone-from-url.md`, `react-dev-tooling-skill.md`). Read `_INDEX.md` to browse the full catalog, load only the files that cover the current task, then execute under their guidance.

## Phase 0 — Design System Gate & Workflow (Brief → Build → Subtract → Verify)

Before touching UI code, ground the task in the core four-stage workflow:

### 1. BRIEF — Define Intent & Scope Upfront
- **Clarify intent**: user goal, primary action (if any), information hierarchy, and required content (inputs, fields, table columns, essential copy).
- **Internal tools, dashboards, reports, and charts**: default to restrained, clear, content-first typography, structured alignment, and dense data layouts. Expressive branding, lavish atmosphere, and elaborate motion are strictly opt-in for landing pages, marketing surfaces, and branded consumer experiences.
- **Small adjustments**: for localized changes to existing UI, inspect touched tokens or adjacent styled components directly. Do not force creating a full `DESIGN.md`, research logs, or a whole-page redesign for localized changes.

### 2. DESIGN SYSTEM CHECK
#### Does the project have a `DESIGN.md`?
**Search for it:** Look at project root, then `docs/`, then `src/`. Any file named `DESIGN.md`, `design-system.md`, or `design-tokens.md`.

#### If YES design system exists → READ IT, FOLLOW IT
1. Read the `DESIGN.md` tokens into context.
2. Every color, font size, spacing value, and component pattern you produce MUST reference tokens from this file.
3. If you need a token that doesn't exist, **add it to `DESIGN.md` first**, then use it.
4. Never introduce raw hex codes, arbitrary px values, or ad-hoc component patterns that bypass the system.

#### If NO design system exists
- **For localized edits / existing codebases**: extract implicit tokens (colors, fonts, spacing already in use) or adhere to adjacent styled components.
- **For greenfield product UI**:
  1. Read `design-system-architecture.md` — it defines the exact structure.
  2. Explore the project: product domain, user persona, intended atmosphere.
  3. Start `DESIGN.md` with `## 0. Research Log`: record 2–3 relevant Layer B design-system candidates, the selected Layer A + Layer B and rationale, and any optional evidence from `dribbble.md` (visually inspected shots), a user-provided image, local mockup, or runtime extraction from `clone-from-url.md`. If a source/tool is unavailable or irrelevant, record why; do not force network research.
  4. Write `DESIGN.md` at project root following the structure from the reference before implementing product screens.

### Primitive Showcase Gate (for greenfield product UI)
Before building a product screen, add the intended primitives and states to `DESIGN.md` Section 5 under `Planned Showcase Primitives`. This is a pre-implementation verification checklist, not reusable component documentation. Verify each relevant primitive in a component showcase or equivalent state page: default, hover, focus, disabled, loading, empty, and error. Keep component documentation only for implemented reusable patterns used 2+ times. For runnable UI, retain real-browser validation at 375 / 768 / 1280px; when a runnable surface is unavailable, state exactly which states and breakpoints were not verified rather than claiming the gate passed.

### 3. SUBTRACT — Prune Decorative Noise
- Prune superfluous borders, redundant nested containers, decorative gradients, visual noise, and pointless animations that do not aid hierarchy or state transitions.
- **Hard invariant**: NEVER delete, omit, or merge required content (user inputs, forms, data columns, essential copy, actions) to fit a visual layout or buy performance points. Subtraction applies strictly to decorative excess, not content.

## Phase 0.5 — React Dev Tooling Capability Gate

For React projects, inspect `package.json`, existing scripts/binaries and entry wiring for `react-grab`/`react-scan`/`react-doctor` before implementation. Reuse already available tools; no install/init/agent-skill setup happens by default. Software/dependency/CDN loading and installer changes require separate explicit authorization. A reference command is not that authorization.

If tools are absent and installation is not authorized, use existing project/browser/static evidence and identify the missing render/static-scan coverage. Never claim a tool or audit ran, never weaken UX for a score, and never disguise missing declared skill resources as a tooling fallback. Non-React/library/legacy projects use only applicable existing capabilities.

For already wired runtime tools, inspect development-only gates (`NODE_ENV`/`import.meta.env.DEV`) and production leakage. Correct project code only within the authorized assignment. Read `react-dev-tooling-skill.md` for already-installed usage or separately authorized setup examples; do not run `npx @latest` or bootstrap a tool implicitly.

## Routing decision flow

Run through this in order and stop at the first match. Do not skip — earlier rules dominate later ones.

### Step 1 — Did the user provide a live URL to extract or clone?

**Action:** Load `clone-from-url.md` + `design-system-architecture.md`. Extract runtime computed styles, declared CSS rules, interaction states, and motion from the running browser into `DESIGN.md`, then implement reusable token-driven primitives.

### Step 2 — Did the user name a specific brand or aesthetic archetype?

Phrasings: "make it look like Linear", "Stripe-style buttons", "Notion-feel sidebar", "Aside-style", "minimal", "editorial", "brutalist", "premium", "glassmorphism", "dashboard", "trading terminal".

**Action:** Open `_INDEX.md`, find the matching system under "Layer B — Design Systems" (153 files: 152 from `open-design` + `aside.md`), then load `<system>.md` as the token source of truth (color hex values, type scale, component specs, do/don'ts).

**Then also load `taste-skill.md`** for execution discipline (Layer B says *what*, `taste-skill.md` says *how* to write clean UI without slop).

If the user gives no brand or direction ("make a good UI"), pick one fitting Layer B archetype via the "Mood-based shortcuts" in `_INDEX.md` (for example `default.md`, `clean.md`, `minimal.md`, or `dashboard.md` for operational surfaces) and pair it with `taste-skill.md`.

### Step 3 — Does the task author or revise UI / marketing copy?

**Action:** Stack `taste-copywriting.md` on top of `taste-skill.md` (or run it standalone for copy-only edits) to keep headlines, navigation, button labels, forms, errors, empty states, and dashboard captions plain and factual.

### Step 4 — Does greenfield UI, redesign, or mood calibration need visual craft research?

**Action:** Optionally load `dribbble.md` when isolated visual inspection is available. Query by product category + aesthetic mood, visually inspect 3–5 shots (never judge from titles alone), extract concrete visual hierarchy/whitespace/color/elevation principles into `DESIGN.md` `## 0. Research Log`, and filter out non-functional eye-candy.

### Step 5 — Does the surface require interaction mechanics?

**Action:** Stack `interaction-skill.md` alongside the selected Layer B reference and `taste-skill.md` when the work includes meaningful hover/focus/press states, open/close transitions, spatial continuity, loading/success/error transitions, keyboard focus behavior, or reduced-motion behavior.

## Stacking rules

1. **Pick ONE Layer B design system per surface.** Mixing two Layer B token sets creates conflicting color, typography, and depth grammar.
2. **`taste-skill.md` is the Layer A execution baseline** and stacks cleanly with any single Layer B design system.
3. **`taste-copywriting.md` stacks freely** on `taste-skill.md` or runs standalone for copy-only work.
4. **Operating references (`dribbble.md`, `interaction-skill.md`, `clone-from-url.md`, `react-dev-tooling-skill.md`) stack freely** — they add research, interaction mechanics, runtime extraction, or tooling checks without introducing competing token systems.

## Anti-patterns — do not do these

- **Don't load nothing and just freestyle.** That produces generic AI SaaS slop — purple-blue gradient backgrounds, rounded-2xl-on-everything, three feature cards in a grid, generic Inter font, lorem ipsum.
- **Don't load multiple competing Layer B systems "to be safe".** That blows context and creates contradictory token rules. Shortlist 2–3 in `_INDEX.md`, then pick one.
- **Don't ignore the user's named brand or mood.** If they say "Linear-style" and you build something unrelated to `linear.app.md`, routing failed.
- **Don't apply a Layer B brand verbatim as if the project were that brand.** Extract the tokens and layout grammar and apply them to the project's own content. Never copy logos or trademarked imagery.
- **Don't judge Dribbble or external visual references from titles or tags alone.** Open and visually inspect rendered shots before borrowing hierarchy, spacing, or color principles.
- **Don't shift layout on hover or focus.** Never mutate `padding`, `margin`, `border-width`, `font-weight`, `font-size`, or `letter-spacing` on `:hover` or `:focus`.
- **Don't suppress style differences with `as any` or `@ts-ignore` to make a borrowed component work.** Adapt the component cleanly.

## Execution checklist after routing

Once references are loaded, before writing any UI code:

1. **`DESIGN.md` was read** (or created) in Phase 0. If you skipped it, stop and go back now.
2. **Verify dependencies.** Read `package.json`. Do not assume `framer-motion`, `gsap`, `lucide-react`, `tailwindcss` (and which version!) are installed. If missing, do not install implicitly; use available evidence or return a material capability/authorization limitation. Any install command is conditional on separate authorization.
3. **Tailwind version lock.** Tailwind v4 uses `@tailwindcss/postcss` or the Vite plugin, NOT `tailwindcss` in `postcss.config.js`. v3 uses different config syntax. Pick based on what's in `package.json`.
4. **No emojis in code, markup, alt text, or visible UI.** Replace with proper icons (Radix, Phosphor, Lucide) or clean SVG. Emojis are slop signal.
5. **Viewport stability.** Use `min-h-[100dvh]`, never `h-screen`, for full-height heroes — `h-screen` causes catastrophic jumps on iOS Safari.
6. **Server vs client components (Next.js).** If motion/state/portals are involved, isolate as a `'use client'` leaf component. Don't bleed `'use client'` to the page level.
7. **Match the project's existing patterns FIRST.** If the codebase already uses CSS Modules, don't introduce Tailwind. If it uses styled-components, don't introduce CSS-in-JS variants. The references guide *style*, not *infrastructure*.
8. **All tokens trace back to `DESIGN.md`.** No orphan hex codes, no magic px values. If you need a new token, update `DESIGN.md` first.
9. **Implemented reusable patterns used 2+ times get documented back into `DESIGN.md` Section 5.**
10. **Greenfield product screens passed the Primitive Showcase Gate.** Complete the Section 5 `Planned Showcase Primitives` pre-implementation verification checklist for default, hover, focus, disabled, loading, empty, and error states before composing them into a product screen; the checklist is not reusable component documentation.
11. **Hover/focus layout stability.** Reserve resting border width with `border-color: transparent` when borders highlight on hover/focus; vary only color, shadow, outline, or composited `transform`/`opacity` — never `padding`, `margin`, `border-width`, `font-weight`, `font-size`, or `letter-spacing`.

## Quick lookup table — most common requests

| User asks for... | Load these |
|---|---|
| "Build me a landing page" (no other info) | `taste-skill.md` + one Layer B archetype from `_INDEX.md` (+ optional `dribbble.md`) |
| "Build me a Linear-style landing page" | `linear.app.md` + `taste-skill.md` |
| "Make it Notion-like and minimal" | `notion.md` (or `minimal.md`) + `taste-skill.md` |
| "Premium SaaS hero, like Stripe" | `stripe.md` (or `premium.md`) + `taste-skill.md` |
| "Brutalist portfolio" | `brutalism.md` (or `neobrutalism.md`) + `taste-skill.md` |
| "Internal tool / operational dashboard" | `dashboard.md` (or `clean.md` / `shadcn.md`) + `taste-skill.md` + `../visual-qa.md` |
| "Polish these interactions" / "add motion and states" | `interaction-skill.md` + selected Layer B reference + `taste-skill.md` |
| "Tighten UI copy / error messages / hero copy" | `taste-copywriting.md` |
| "Clone / extract tokens from `<url>`" | `clone-from-url.md` + `design-system-architecture.md` |
| "Check or wire React dev tooling" | `react-dev-tooling-skill.md` |

## Phase Final — Design QA & Visual QA (MANDATORY, runs after implementation)

After implementation is complete, **before declaring the task done**, run visual quality assurance following the detailed protocol in **`../visual-qa.md`**.

### Core Visual QA Protocol

Code that "looks correct" in an editor is not verified. Colors render differently, spacing collapses, fonts fail to load, responsive breakpoints break, states are missing. Verify on the rendered surface.

1. **Fixed-State Baseline**:
   - For modifications to existing UI, capture a real baseline BEFORE making code edits. Lock route, view state, viewports (375 / 768 / 1280px, plus wide desktop 1920 / 2560px where applicable), theme (light/dark), test data, and scroll position.
   - Treat a single viewport capture as one sample of the underlying rules: inspect declarative CSS rules, check varying heights/content/input states, and exercise real `wheel`, pointer, and keyboard interactions.
   - Post-change screenshots MUST be captured with identical parameters.
   - **No fake baselines**: If baseline was not captured prior to code edits, do not fabricate one or disguise post-change captures as baselines; disclose baseline absence honestly and verify the post-change state on its own merits.

2. **Defect vs. Taste**:
   - Prioritize objective defects (layout breaks, clipped text, alignment bugs, contrast/a11y violations, broken interactions, missing required content) over subjective taste (minor radius/shade nuance).
   - Do not churn on subjective aesthetic preferences. Localize fixes to affected components.

3. **Distinguish Harness Failures from Product Defects**:
   - Check test harness conditions (CDP timeout, missing browser binary, auth walls, render timeouts) before attributing failures to product code. Harness failures do not prove product failure or success.

4. **Browser Isolation & Safety Boundaries**:
   - Use a **run-owned temporary empty browser profile or isolated empty context** for every verification run.
   - **Strictly NO login**: Do not sign in to any browser, vendor, site, or account, including disposable or test accounts.
   - **NO user state reuse**: Do not import, copy, reuse, or sync user browser settings, extensions, cookies, authentication, or storage state.
   - If a page is authentication-gated, **report authentication as a verification limitation** rather than attempting to bypass or authenticate.
   - **NO autonomous software installs**: Never install browser software, binaries, or npm packages autonomously.

5. **Bounded Progress**:
   - Only re-verify when there is concrete progress (new defect identified, defect fixed, or new diagnostic evidence).
   - If repeated attempts produce the same symptom without new diagnostic insight, stop and disclose the blocker.
   - Avoid fixed review count quotas, dual-oracle rituals, or synthetic status ledgers.

### Visual QA Report Format

Keep reports compact and evidence-based:
- **Viewports & states checked**: list exact routes, viewports, themes, and states verified.
- **Baseline status**: confirmed fixed-state baseline, or explicit disclosure that baseline was unavailable/skipped.
- **Objective defects found & resolved**: concrete description + file/element + verification status.
- **Limitations / unverified surfaces**: auth walls, unavailable browser harness, or untested states.
- **Browser cleanup**: confirm temporary profile/context closed and cleaned.
