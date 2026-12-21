---
name: frontend
description: "MUST USE for ANY frontend, web UI, UX, or visual work — building, styling, or redesigning pages/components, React project setup, performance audits, design QA. Routes two rulesets plus Visual QA: design (anti-slop taste router over 2 taste skills — taste-skill + taste-copywriting — and 153 Layer B brand & aesthetic-archetype DESIGN.md refs including Apple, Stripe, Linear, Notion, Vercel, Claude, Nike, Aside, minimal, editorial, brutalism, premium, dashboard, plus optional Dribbble visual craft research, composable interaction mechanics, runtime URL extraction, and the React dev tooling gate: react-grab, react-scan, react-doctor), perfection (Lighthouse 100 in every category via real Playwright Chromium audits, NEVER the lighthouse CLI, never by weakening UX, plus state-and-flow verification), and visual-qa. Triggers: frontend, UI, UX, design, redesign, styling, layout, animation, motion, interaction, interaction mechanics, state, reduced-motion, taste, copywriting, premium, luxury, minimal, brutalist, editorial, Awwwards, anti-slop, polish, DESIGN.md, dribbble, mockup, react setup, react-scan, react-doctor, lighthouse, performance, Core Web Vitals, LCP, CLS, INP, SEO, accessibility, a11y, WCAG, audit my site, make this faster, color palette, font pairing, looks generic, make it pretty, like X brand, clone site, clone from url."
---

## DSH resource and authority contract

This is a DSMM-maintained native DSH skill; product names in examples, paths, and attribution remain descriptive, not a host switch.

- **Resources:** Load via the native skill tool only when triggered. Resolve relative references, scripts, and assets from the returned `resourceBase` directory, not from project cwd or a sibling checkout.
- **Tools and roles:** Use only exposed tools, schemas, and admitted native roles/categories; never invent APIs, legacy control fields, or synthetic suffix roles. Active role permissions, read-only ceilings, depth limits, and the terminal delegation contract override broader skill examples.
- **Language and shell:** Follow explicit user output-language requests or this Agent's captured locale (preserving code, identifiers, paths, commands, and quotes verbatim), and write commands in the active shell dialect.
- **Authorization and safety:** Installation, downloads, login/credential access, Git writes, and destructive actions require explicit authorization for that exact action. Read before editing, preserve unrelated work, keep browser/debug QA isolated, and report unverified surfaces honestly.

# Frontend

This file is a router, not a rulebook. The rules live under `references/` across two rulesets (`design` and `perfection`) plus `visual-qa.md`; your first job is to load the smallest set of files that covers the request, state which you loaded in one sentence, then execute under their guidance. Loading nothing and freestyling produces the generic AI-slop output this skill exists to prevent; loading everything wastes context and creates contradictory instructions.

## Phase 0 — Route (before any UI work)

| Request involves… | Read |
|---|---|
| ANY UI implementation, styling, redesign, copywriting, or visual decision | `references/design/README.md` FIRST. Governs the Brief → Build → Subtract → Verify workflow: restrained defaults for internal tools/dashboards/reports/charts; small adjustments inspect touched tokens/components without forcing `DESIGN.md`; subtracts decorative clutter while strictly preserving required content; checks already available React dev tooling without unauthorized installs; routes to taste skills, Layer B design systems, and optional Dribbble visual craft research. |
| Writing or modifying frontend code, OR auditing performance / SEO / accessibility / quality | ALSO `references/perfection/README.md`. Lighthouse 100 in every category, measured on real Playwright Chromium (never the `lighthouse` CLI), achieved through architecture — never by dropping animations or hiding/deleting required content. |
| Any state or flow change: loading, saving, requests, preconditions, saved/restored state, or a multi-step flow | ALSO `references/perfection/state-and-flow.md`. Write the state table before code; bind responses to their request and target, and define re-entry plus keep/clear behavior. |
| Visual QA, before/after verification, screenshot audits, UI defect triage, or checking responsive breakpoints | `references/visual-qa.md`. Enforces fixed-state before/after comparison, defect vs. taste distinction, bounded progress, and distinguishing harness failures from product defects. |

**For implementation work, design + perfection load together.** A page that hits Lighthouse 100 but looks like AI slop has failed; a page that looks beautiful but ships a 2 MB bundle has failed. Both win or neither does.

## Brief — decide what the screen is for

Before building or changing a screen, record the brief in `DESIGN.md` beside the screen or, when the project has none, in the change description:

- **Goal and primary action**: what the user needs to accomplish and the single main action.
- **Information priorities**: the first three things the screen must communicate, in reading order.
- **Required content**: every required input, datum, label, action, and piece of copy. Subtraction must preserve all of it.
- **State table** for any state or flow change: use `references/perfection/state-and-flow.md` to record every reachable state, what decides it, what the user sees, the next action, requests that run, and what must not show. Include request-target binding, re-entry, and keep/clear behavior where applicable.

For a familiar interaction, you can reference a specific screen or flow in a released product, such as filtering the issue list on GitHub. Name the product and screen, identify the behavior worth carrying over, and adapt it to your own interface. Don't copy the reference product's logos, branded illustrations, or other brand assets.

When showing your own product in a landing page or other promotional graphic, use a screenshot of the actual running product in the state you're describing. You can crop or frame it without changing what it shows. Don't use generated or redrawn UI as a product screenshot.

## Ruleset 1 — design (`references/design/`)

The reference library has one architecture file (Layer 0), two taste skills (Layer A — *how to execute* and *how to write plain factual copy*), 153 brand and aesthetic-archetype design systems (Layer B — *what it should look like*: 152 from `open-design` + project-original `aside.md`), and project-original operating references (`dribbble.md`, `interaction-skill.md`, `clone-from-url.md`, `react-dev-tooling-skill.md`). Most non-trivial tasks load **`taste-skill.md` + one Layer B design system** (plus `taste-copywriting.md` when authoring copy, and operating references as needed). `README.md` carries the full routing flow, stacking rules, anti-patterns, and Design QA phase; `_INDEX.md` catalogs all 153 Layer B systems with mood-based shortcuts.

### Layer 0 — architecture

| File | Read when |
|---|---|
| `design-system-architecture.md` | The project has no `DESIGN.md` (defines the structure you must create first for greenfield UI), or you are extracting a design system from existing UI code. |

### Layer A — taste skills (stack cleanly with any single Layer B design system)

| File | Read when |
|---|---|
| `taste-skill.md` | Default frontend execution discipline across websites, landing pages, product pages, portfolios, and web dashboards — brief-specific art direction, opening clarity, section cadence, anti-slop guardrails, and responsive verification. |
| `taste-copywriting.md` | Writing or editing UI copy, hero headlines, navigation, button labels, forms, errors, empty states, or dashboard captions. Stacks cleanly on `taste-skill.md` or runs standalone for copy-only edits. |

### Layer B — brand & aesthetic-archetype design systems (153 files; pick ONE)

When the user names a brand ("Linear-style", "like Stripe's landing", "Aside-style", "GitHub-like") or an aesthetic direction (`minimal`, `clean`, `editorial`, `warm-editorial`, `brutalism`, `neobrutalism`, `premium`, `luxury`, `glassmorphism`, `dashboard`, `enterprise`, `shadcn`, `trading-terminal`, `bento`), load `references/design/<system>.md` as the token source of truth (palette, type scale, components, do/don'ts). Full catalog with mood shortcuts is in `_INDEX.md`. Extract the tokens and apply them to the project's own content — never copy logos or trademarked imagery.

### Operating references (stack freely; not style choices)

| File | Read when |
|---|---|
| `dribbble.md` | Optional real-world visual direction and craft research: search by product category + mood, visually inspect 3–5 shots (never judge from titles alone), extract concrete hierarchy/whitespace/color/elevation principles into `DESIGN.md`, and filter out non-functional eye-candy. |
| `interaction-skill.md` | The work includes meaningful hover/focus/press states, open/close transitions, spatial continuity, loading/success/error transitions, keyboard focus behavior, or reduced-motion behavior. |
| `clone-from-url.md` | The user gives a live URL to extract runtime design tokens, states, and motion from a real browser. |
| `react-dev-tooling-skill.md` | A React project lacks react-grab / react-scan / react-doctor, or you need per-framework install snippets and the dev-only gating pattern (`NODE_ENV === 'development'`). |

## Ruleset 2 — perfection (`references/perfection/`)

| File | Read when |
|---|---|
| `README.md` | Any frontend code is written or audited. Carries the seven tenets: real-browser audits only, 100-in-every-category floor, fix-at-the-architecture, never weaken UX for points, design-system compliance checks, and the response format for audit reports. |
| `react-perf-tooling.md` | Before ANY React audit. The Playwright + `playwright-lighthouse` + `react-scan/lite` injection recipe, per-route render budgets, and the React-specific root-cause checklist. Lighthouse 100 with 30+ unnecessary renders is NOT done. |
| `state-and-flow.md` | Any loading, saving, request lifecycle, precondition, saved/restored state, or multi-step flow change. |

The retained `scripts/perfection/lighthouse-audit.py` is a legacy helper and **must not be used as a browser verification entry point**: it does not satisfy the run-owned endpoint contract and may install missing dependencies. Use the canonical TypeScript example in `references/perfection/README.md`; if its existing dependencies are unavailable, report the browser-verification limitation without installing anything. Run mobile AND desktop presets, 3–5 runs, take the median, and diagnose from the JSON report.

## Quick routes — most common requests

| Request | Load |
|---|---|
| "Build a landing page" (no direction given) | `design/README.md` + `design/taste-skill.md` + `design/_INDEX.md` (pick one Layer B) + `perfection/README.md` |
| "Linear-style landing page" | `design/README.md` + `design/linear.app.md` + `design/taste-skill.md` + `perfection/README.md` |
| "Premium SaaS hero like Stripe" | `design/README.md` + `design/stripe.md` + `design/taste-skill.md` + `perfection/README.md` |
| "Aside-style product-app landing" | `design/README.md` + `design/aside.md` + `design/taste-skill.md` + `perfection/README.md` |
| "Clone this site" / "rebuild `<url>`" | `design/README.md` + `design/clone-from-url.md` + `perfection/README.md` |
| "Improve this existing UI / dashboard" | `design/README.md` + `design/taste-skill.md` + `references/visual-qa.md` + `perfection/README.md` |
| "Internal tool" / "dashboard" / "report layout" | `design/README.md` (brief + restrained default) + `design/minimal.md` (or `design/dashboard.md`) + `design/taste-skill.md` + `references/visual-qa.md` |
| "Write or tighten UI / marketing copy" | `design/taste-copywriting.md` |
| "Explore visual direction / mood calibration" | `design/README.md` + `design/dribbble.md` + `design/_INDEX.md` |
| "Visual QA this page" / "check before and after" | `references/visual-qa.md` |
| "Polish these interactions" / "add motion and states" | `design/README.md` + `design/interaction-skill.md` + the selected Layer B reference + `perfection/README.md` |
| "Add or fix loading, saving, or restored state" / "build a multi-step flow" | `design/README.md` + `perfection/state-and-flow.md` + `references/visual-qa.md` + `perfection/README.md` |
| "Audit my site" / "make this page faster" | `perfection/README.md` (+ `perfection/react-perf-tooling.md` if React) |
| "Set up this React project" | `design/README.md` + `design/react-dev-tooling-skill.md` |

## Shared axioms (all rulesets agree — apply always)

- **Brief → Build → Subtract → Verify workflow**:
  - Clarify user goal, primary action, information hierarchy, and required content upfront.
  - Internal tools, dashboards, reports, and charts default to restrained, clear, content-first layouts; expressive atmosphere is opt-in.
  - For small adjustments, inspect touched tokens or adjacent styled components directly without forcing `DESIGN.md` or full-page redesigns.
  - Subtraction removes decorative excess; NEVER delete, omit, or merge required content (fields, inputs, columns, copy) to fit a layout or buy points.
- **Visual QA uses fixed-state before/after**:
  - Lock route, view state, viewport (375 / 768 / 1280px, plus wide desktop 1920 / 2560px where layout can stretch), theme, test data, and scroll position before editing.
  - Treat a single viewport capture as one sample of the underlying rules: inspect declarative CSS rules, test varying heights, content lengths, and input states, and exercise real `wheel`, pointer, and keyboard interactions.
  - Never fake or back-date a baseline if pre-change capture was missed; disclose baseline absence honestly.
  - Distinguish objective defects from subjective taste; prioritize defect resolution over aesthetic churning.
  - Distinguish test harness failures from product defects; disclose limitations honestly.
- **Browser isolation & security boundaries**:
  - Use a run-owned temporary empty browser profile or isolated context only.
  - Strictly NO login or account use (including disposable or test accounts).
  - NEVER copy, import, or reuse user browser profiles, cookies, extensions, or storage.
  - NEVER install browser binaries or software packages autonomously.
  - If a surface is authentication-gated, report authentication as a verification limitation rather than attempting to bypass or authenticate.
- **Never weaken UX to buy points.** No dropping animations, hiding content, or simplifying interactions for a score or a deadline.
- **No emojis as icons.** SVG icon sets only (Lucide, Heroicons, Radix, Phosphor).
- **GPU-composited animation only** — `transform`, `opacity`, `filter`; never animate layout properties.
- **Hover/focus layout stability** — Never change `padding`, `margin`, `border-width`, `font-weight`, `font-size`, or `letter-spacing` on hover or focus; reserve resting border width with `border-color: transparent` and vary only color, shadow, outline, or composited `transform`/`opacity`.

## When to load something else instead

| Situation | Load |
|---|---|
| Brand/style not among the 153 in `references/design/`, or the user says "Open Design" | Use `dribbble.md` or a closest Layer B mood match from `_INDEX.md`, or `open-design` only if actually exposed in the native skill catalog. Do not assume a local external checkout. |
| Driving a browser for the Design QA phase | Use an actually exposed browser skill/tool or already available, authorized isolated Playwright; if unavailable, report the browser QA blocker. |
| Pure TypeScript/logic work with zero visual surface | Use a fitting actual implementation role; an additional programming skill is optional only if exposed. This frontend skill adds nothing to nonvisual logic. |

## Activation

Use for any frontend, web UI, UX, visual, design, styling, layout, animation, performance, accessibility, or SEO work — building, redesigning, auditing, or generating mockups. Not for backend, CLI, or pure-logic tasks with no visual surface.
