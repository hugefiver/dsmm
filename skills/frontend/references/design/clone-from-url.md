> DSH adapter boundary: resolve this resource from the loaded skill's directory resourceBase. Examples are not authority: installation/download/login, private state, Git writes and destructive operations need exact explicit authorization. Use only tools and native roles actually exposed in the current catalog and allowed by the caller; otherwise use a real direct fallback or report the limitation. Translate shell examples to the active runtime.

# Clone From URL — Runtime Design-System Extraction

Use this when the user gives a **live site or a URL** to clone: "clone aside.com", "rebuild this page", "make it look exactly like `<url>`". A live URL affords what a screenshot cannot — the browser's **runtime truth**. Extract that truth with the real browser, make it the `DESIGN.md` contract, then build reusable primitives against it. Never eyeball a screenshot into a one-off.

## Outcome and stop rule

A `DESIGN.md` whose every token, interaction state, and motion value was read from the running page with `getComputedStyle`, plus a component-level clone built from extensible, token-driven primitives (live DOM, reused primitives) — not a screenshot-matched or pasted-image fake. Done is defined by passing visual and interaction verification under `../visual-qa.md` against the source captures on fresh browser evidence, not by your own glance.

## Phase 1 — Extract the runtime truth (never guess a value)

Use a **run-owned temporary empty browser profile or isolated empty context** for source extraction. **Do not sign in to any browser, vendor, site, or account, including disposable or test accounts.** **Do not import, copy, reuse, or sync user browser settings, extensions, cookies, authentication, or storage state.** If the source or a required state is gated, **report authentication as a verification limitation** and omit that unverified surface rather than attaching to a live browser or bypassing access controls.

Drive a real browser using an actually exposed browser tool, pre-installed Playwright CLI, or existing project Playwright scripts (never install browser binaries autonomously). Treat `getComputedStyle` as the rendered truth, and pair it with declarative stylesheet rules (`document.styleSheets` / DevTools rules where readable) so you capture underlying responsive/state rules rather than overfitting to a single viewport snapshot.

Sweep the page and read, for every meaningful element and every repeated pattern:

- **Tokens** — color, background, border, font family/size/weight, line-height, letter-spacing, radius, shadow, and spacing (padding/margin/gap). Cluster the repeated values into the token scale.
- **Interaction states** — capture `default/hover/focus/active` (plus disabled/loading/empty/error where they exist) by DRIVING the state with real pointer, keyboard, and `wheel` input, then re-reading the computed style. A system with only the resting state is incomplete.
- **Motion** — `transition` (property, duration, timing function, delay), `@keyframes` (walk `document.styleSheets` for `CSSKeyframesRule`), and `transform`. Motion is part of the contract, not decoration.
- **Assets** — `<img>` and background-image URLs, inline SVG, `@font-face` files, video sources. Download the REAL assets; never substitute stock or placeholders.
- **Responsive** — re-run the sweep at 375 / 768 / 1280 (and wide desktop 1920 / 2560 where container max-width or fluid scaling applies) and record what actually changes per breakpoint.

A compact sweep payload to inject through the browser's evaluate action (extend the recorded fields as needed):

```js
() => {
  const out = [];
  for (const el of document.querySelectorAll("*")) {
    const s = getComputedStyle(el);
    out.push({
      tag: el.tagName,
      color: s.color, background: s.backgroundColor, border: s.borderColor,
      font: s.fontFamily, size: s.fontSize, weight: s.fontWeight,
      lineHeight: s.lineHeight, letterSpacing: s.letterSpacing,
      radius: s.borderRadius, shadow: s.boxShadow,
      padding: s.padding, margin: s.margin, gap: s.gap,
      transition: s.transition, animation: s.animation, transform: s.transform,
    });
  }
  return out;
}
```

## Phase 2 — Write the DESIGN.md contract

Turn the extraction into `DESIGN.md` per `design-system-architecture.md`: token scales, typography, spacing, the component anatomy with every captured state, the motion rules, and the responsive deltas. Name which source each value came from. If a value is not in `DESIGN.md`, it may not appear in code.

## Phase 3 — Clone-code reusable primitives (one at a time)

Build primitives against the contract, not the screenshot. One component per cycle: implement, render, compare to the source region, fix, then move on. Use the downloaded assets. Never paste a raster or `background-image` where a live element belongs. Never approximate a token you already extracted.

## Phase 4 — Reference-fidelity QA (mandatory, motion included)

Verify through `../visual-qa.md` against the source captures for every page and every breakpoint (375 / 768 / 1280, plus wide desktop 1920 / 2560 where applicable). Interaction states, scroll behavior, and animations are IN SCOPE: drive real hover/focus/click/`wheel` interactions, then compare the settled states and motion against the source on fresh browser evidence.

## Anti-patterns

- Parsing CSS files instead of `getComputedStyle` — the rendered truth is the only source.
- "CORS blocked" as an excuse — computed styles bypass it.
- Resting state only — capture hover/focus/active and the rest.
- Screenshot-matched one-off — build reusable, token-driven primitives.
- Placeholder or stock assets — download and use the originals.
- Desktop only — re-extract at each breakpoint.

## Provenance

This runtime-extraction workflow follows the MIT-licensed **[JCodesMore/ai-website-cloner-template](https://github.com/JCodesMore/ai-website-cloner-template)** clone-website approach: browser automation plus a `getComputedStyle` sweep, state/motion/asset capture, spec files, and visual QA. It is a project-original synthesis, not a copy of that template. Do not treat this file as a license to copy any target site's trademarks, brand assets, logos, or proprietary copy — extract the design *system* (tokens, layout grammar, component anatomy, interaction states, motion) and apply it to the user's own product and content.
