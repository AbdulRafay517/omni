# Omni Fluent Restyle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Omni command palette look like Windows 11, render the same on every site, and stop page-controlled text from being interpreted as HTML.

**Architecture:** Patch Omni in place on branch `fluent` of `omni/` (remote `upstream` = alyssaxuu/omni). The UI moves into a Shadow DOM root that loads its own stylesheet; all list rows are built with DOM APIs instead of HTML strings; the CSS token sets are swapped for Windows 11 values. jQuery stays.

**Tech Stack:** Manifest V3 extension, plain JS + jQuery 3, CSS. Tests: Playwright (Node) driving Chromium with the unpacked extension.

**Spec:** `docs/superpowers/specs/2026-12-04-omni-fluent-restyle-design.md`

## Global Constraints

- All work in `omni/src/` on branch `fluent`; never touch `omni/firefox/`.
- No new runtime dependencies in the extension. Test-only deps live in `omni/test/`.
- Keep every existing action and keyboard behaviour (↑/↓, Enter, Esc, Alt+Shift+P/M/C, Ctrl+Shift+K command).
- Accent: dark `#4CC2FF`, light `#005FB8`. Corner radius 8px. Font stack `"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`. Open/close 167 ms, easing `cubic-bezier(0, 0, 0, 1)`.
- Commit after each task with the `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` trailer.

## Review Focus

- **Inherited page styles through the shadow host** (`body { font-family; color; line-height }`): palette must keep its own font/colors → `:host { all: initial }`; covered by the hostile-CSS test in Task 1.
- **Favicon URL containing quotes** (`favIconUrl = "x' onerror='..."`): must not create an attribute/handler → covered by Task 2 test.
- **Event delegation after the move into shadow root** (hover, click on active item, overlay click, typing to search): must still work → Task 1 test clicks a row and types a query.
- **Esc while focus is inside the shadow input on pages that swallow keydown**: existing keyup workaround must still close → Task 1 test.
- **Reduced motion users**: no scale/fade animation → Task 3 test.

---

### Task 1: Test harness + Shadow DOM isolation

**Files:**
- Create: `omni/test/package.json` (devDependency `playwright` `1.63.0`, `"type": "module"`, script `"test": "node e2e.mjs"`)
- Create: `omni/test/e2e.mjs`
- Create: `omni/test/fixtures/hostile.html`
- Create: `omni/test/.gitignore` (`node_modules/`, `out/`)
- Modify: `omni/src/manifest.json` (remove `"css": ["content.css"]` from `content_scripts`; add `"content.css"` to `web_accessible_resources.resources`)
- Modify: `omni/src/content.js` (injection + every Omni selector)
- Modify: `omni/src/content.css` (`:host` reset)

**Interfaces:**
- Produces (in `content.js`, inside the `$(document).ready` closure):
  - `shadow: ShadowRoot` — open shadow root on `<div id="omni-host">` appended to `document.documentElement`.
  - `$o(selector: string): jQuery` — `$(shadow).find(selector)`; every Omni selector uses it.
  - Delegated handlers bound with `$(shadow).on(event, selector, fn)`.
- Produces (test harness, `e2e.mjs`): `openOmni(page)` — finds the extension service worker and runs `chrome.tabs.sendMessage(tabId, {request: "open-omni"})` for the page's tab, then waits for `#omni-host` shadow `input` to be visible. Later tasks add tests to this file.

- [ ] **Step 1: Write `hostile.html`**: a page whose `<style>` sets `* { font-family: "Comic Sans MS" !important; color: red !important; line-height: 3 !important; } div { display: none !important; } body { font-size: 30px; }`.

- [ ] **Step 2: Write tests in `e2e.mjs`** using `chromium.launchPersistentContext('', { channel: 'chromium', args: ['--disable-extensions-except=../src', '--load-extension=../src'] })`, serving fixtures via `file://`. Use `node:assert`. Tests:
  - `isolation_hostile_css`: open `hostile.html`, `openOmni`; assert shadow `#omni` is visible; assert computed `font-family` of the shadow `input` does not contain `Comic Sans`; assert computed `color` of `.omni-item-name` is not `rgb(255, 0, 0)`.
  - `no_style_leak`: on `hostile.html`, assert `document.styleSheets` contains no sheet whose `href` ends with `content.css`.
  - `delegation_works`: type `Pin` into the shadow input; assert at least one visible `.omni-item-name` contains `Pin`; hover then click the active row and assert no exception in `page.on('pageerror')`.
  - `esc_closes`: press `Escape`; assert shadow `#omni-extension` has class `omni-closing`.

- [ ] **Step 3: Run and confirm failure**
  Run: `cd omni/test && npm install && npx playwright install chromium && npm test`
  Expected: FAIL — `#omni-host` not found.

- [ ] **Step 4: Implement shadow injection.** In `content.js`: create host + `attachShadow({mode: "open"})`, add `<link rel="stylesheet" href=chrome.runtime.getURL("content.css")>` to the shadow, then insert the fetched `content.html` body markup into the shadow. Replace every `$("…omni…")` selector with `$o(…)` and every `$(document).on(…, ".omni…", …)` with `$(shadow).on(…)`. Leave page-level selectors (`html, body`) and `$(document).keydown/keyup` as they are. In `content.css` add `:host { all: initial; }`. Apply the manifest changes listed above.

- [ ] **Step 5: Run tests** — `npm test` → all 4 PASS.

- [ ] **Step 6: Commit** — `git -C omni add -A && git -C omni commit -m "feat: isolate Omni UI in Shadow DOM, add e2e harness"`

---

### Task 2: Build rows with DOM APIs (HTML-injection fix)

**Files:**
- Modify: `omni/src/content.js` (`renderAction`, `populateOmni` row builder, search re-render, favicon fallback)
- Test: `omni/test/e2e.mjs`, Create: `omni/test/fixtures/evil-title.html`

**Interfaces:**
- Consumes: `shadow`, `$o` from Task 1.
- Produces: `buildRow(action: object, index: number, opts: {active: boolean, hidden: boolean, keys: string[], desc: string}): HTMLDivElement` in `content.js`. It is the only place rows are created; the four existing string-concatenation sites call it. Class names and `data-index` / `data-type` / `data-url` attributes are unchanged so existing handlers keep working.

- [ ] **Step 1: Write `evil-title.html`**: `<title><img src=x onerror="window.__pwned=1"></title>` and a `<link rel="icon" href="x' onerror='window.__pwned2=1">`.

- [ ] **Step 2: Write tests**
  - `title_is_text`: open `evil-title.html` in tab A and `fixtures/plain.html` (create: empty page) in tab B, `openOmni` on B; assert some `.omni-item-name` `textContent` contains `<img src=x`; assert `await pageB.evaluate(() => window.__pwned)` is `undefined` and shadow contains no `img[onerror]`.
  - `favicon_quote_safe`: same setup; assert `await pageB.evaluate(() => window.__pwned2)` is `undefined`.

- [ ] **Step 3: Run** `npm test` → `title_is_text` FAILS (title rendered as an `<img>`).

- [ ] **Step 4: Implement `buildRow`** with `document.createElement` + `textContent` for name/desc/keys/"Select ⏎", `img.src = favIconUrl` with an `error` listener that sets `assets/globe.svg`; emoji actions use a `span` with `textContent = action.emojiChar`; `hidden` sets `style.display = "none"`. Replace all four concatenation sites and the inline `onerror` / `onload` strings with it.

- [ ] **Step 5: Run** `npm test` → all tests PASS.

- [ ] **Step 6: Commit** — `git -C omni commit -am "fix: build Omni rows with DOM APIs, never HTML strings"`

---

### Task 3: Windows 11 look

**Files:**
- Modify: `omni/src/content.css` (token sets, font, surface, row selection, key chips, footer, motion)
- Delete: `omni/src/assets/Inter-*.ttf` and the four `@font-face` blocks
- Test: `omni/test/e2e.mjs`

**Interfaces:**
- Consumes: shadow stylesheet from Task 1. CSS variable names stay the same (`--background`, `--border`, `--text`, `--text-2`, `--text-3`, `--select`, `--accent`, `--accent-hover`, `--shortcut`, `--placeholder`, `--background-2`) so no selector changes are needed elsewhere.

- [ ] **Step 1: Write tests**
  - `theme_follows_system`: with `page.emulateMedia({colorScheme: 'dark'})` read computed `--accent` on shadow `.omni-extension` → `#4CC2FF` (case-insensitive, trimmed); with `'light'` → `#005FB8`.
  - `fluent_shape`: computed `border-radius` of `#omni` is `8px`; computed `font-family` of the input starts with `"Segoe UI Variable Text"`; computed `backdrop-filter` of `#omni` is not `none`.
  - `motion`: computed `transition-duration` of `#omni` is `0.167s`; after `emulateMedia({reducedMotion: 'reduce'})` it is `0s`.
  - `no_inter`: no `@font-face` with family `Inter` in the shadow stylesheet; `assets/Inter-Regular.ttf` fetch from the extension returns an error.

- [ ] **Step 2: Run** `npm test` → the four new tests FAIL.

- [ ] **Step 3: Implement the look** in `content.css` using the Global Constraints values: Windows 11 light/dark tokens (semi-transparent `--background` so the blur shows; subtle 1px `--border`), `backdrop-filter: blur(30px) saturate(125%)`, layered soft shadow, 14px body / 12px caption text, selected row = `--select` fill + 3px rounded `--accent` bar on the left via `::before`, `.omni-shortcut` as key chips, footer in `--text-3`, open/close = scale 0.98→1 + fade at 167 ms with the constraint easing, and a `@media (prefers-reduced-motion: reduce)` block setting transitions to none. Delete the Inter fonts and `@font-face` rules.

- [ ] **Step 4: Run** `npm test` → all tests PASS.

- [ ] **Step 5: Screenshot check** — add `screens` script to `e2e.mjs` (run with `node e2e.mjs --screens`) that saves `omni/test/out/{light,dark}.png` with Omni open on a plain page; open both and confirm they read as Windows 11 (no Inter, rounded 8px, blue selection bar). `omni/test/out/` is git-ignored.

- [ ] **Step 6: Commit** — `git -C omni add -A && git -C omni commit -m "feat: Windows 11 Fluent look for Omni"`

---

### Task 4: Verify in Brave + shortcut

**Files:** none changed unless a defect is found (then fix in the owning task's file and re-run `npm test`).

- [ ] **Step 1:** In Brave → `brave://extensions` → Developer mode → Load unpacked → `\\wsl$\Ubuntu\home\rafay\Code\personal\fluent-browser\omni\src`.
- [ ] **Step 2:** Open Omni with Ctrl+Shift+K on: github.com, youtube.com, a Gemini chat, `brave://newtab` (expected: not available on `brave://` pages — note it). Check light and dark Windows theme.
- [ ] **Step 3:** In `brave://extensions/shortcuts` try binding Omni to Ctrl+K. Record whether Brave accepts it and whether it fires on a normal page.
- [ ] **Step 4:** Report results to the user (what passed, Ctrl+K outcome, anything that looked off).
