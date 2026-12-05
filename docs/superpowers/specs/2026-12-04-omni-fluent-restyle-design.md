# Omni Fluent restyle — design

Status: approved 2026-12-04. Size: small change.

## Intent
A Raycast-style command palette inside Brave for the user's own daily use. The user runs Raycast on Windows with its Windows theme, so the palette should look and feel like Windows 11 itself (Start search, PowerToys Command Palette), not like a web popup.

## Goals
- Keep all of Omni's behavior: tabs, bookmarks, history, ~30 browser actions.
- Windows 11 look in light and dark, following the system theme.
- Palette renders identically on every site.
- Close Omni's HTML-injection hole.

## Non-goals
- No new features or commands; no rewrite (no TypeScript/framework migration, jQuery stays).
- No Chrome Web Store publishing; no push to GitHub unless asked.
- No Firefox build changes (`omni/firefox/` untouched).

## Anti-goals
- A palette that looks right on some sites and broken on others.
- Any page-controlled text (tab title, URL, bookmark/history entry) interpreted as HTML.

## Approaches considered
1. **Patch Omni in place (chosen):** restyle via its CSS variables, move UI into Shadow DOM, escape inserted text. Smallest change, keeps upstream mergeable.
2. Rewrite Omni in modern TS: weeks of work, no user-visible gain.
3. Use PowerToys Command Palette: system-wide, cannot see browser tabs/history.

## Design
1. **Look** — replace the light/dark token sets in `src/content.css` with Windows 11 values:
   - Segoe UI Variable (system font, fallback `Segoe UI`, sans-serif); Windows type ramp (14px body, 12px caption). Remove bundled Inter font files and their `@font-face` rules.
   - Acrylic-like surface: semi-opaque background + `backdrop-filter: blur(...) saturate(...)`, 1px subtle border, 8px corner radius, soft layered shadow.
   - Accent: Windows default blue (dark `#4CC2FF`, light `#005FB8`); extensions cannot read the user's accent. If the user has a custom accent, hard-code it.
   - Selected row: subtle fill + 3px rounded accent bar at the left (Windows 11 list selection).
   - Keyboard shortcuts shown as key chips; footer in secondary text.
   - Motion: open/close ~167 ms, scale + fade, decelerate easing `cubic-bezier(0,0,0,1)`; respect `prefers-reduced-motion`.
2. **Isolation** — inject Omni's UI into a Shadow DOM host instead of the page DOM, with its stylesheet inside the shadow root. Page CSS cannot reach it; Omni CSS cannot leak out. Keyboard handling and focus must keep working.
3. **Security** — every value from tabs/bookmarks/history/actions (title, desc, url, favicon url) is inserted as text or set via attributes/properties, never concatenated into HTML.
4. **Shortcut** — keep Ctrl+Shift+K default; test whether Brave allows Ctrl+K for an extension command and note the result.

## Location
`fluent-browser/omni` — clone of `alyssaxuu/omni` (remote `upstream`), work on branch `fluent`. Installed via Brave → Extensions → Load unpacked → `omni/src`. Ignored by the parent repo's git.

## Left to the builder
- Exact token values within the Windows 11 palette; blur strength.
- How to load the stylesheet into the shadow root (`<link>` to the extension URL vs inline) — must keep `__MSG_@@extension_id__`-style URLs working or drop them.
- Verification: load unpacked in Brave, check light/dark, several hostile-CSS sites, and a tab titled with HTML (e.g. `<img src=x onerror=alert(1)>`) rendering as text.
