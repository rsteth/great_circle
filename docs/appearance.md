# Appearance and color presentation

The header has independent **Dark mode** and **Accessibility** buttons. On a fresh visit the theme follows the device, including device preference changes while the app is open. A manual toggle persists an explicit choice. **Use device theme** removes that override. Palette and theme are stored separately under `great-circle.appearance.v1.*`; denied storage leaves controls usable for the visit. An inline head bootstrap applies validated choices before the application paints.

## Design language

The interface borrows from running and cycling apps: a dark-first "tarmac" ground, one loud neon, heavy italic capitals for headlines and big numbers, and circles wherever a circle means something (handles, the compass dial, the lap loader, pill buttons). All text is set in Jost, self-hosted from `@fontsource-variable/jost`, so no font request leaves the site.

| Token | Night ride (dark) | Day ride (light) | Used for |
| --- | --- | --- | --- |
| `--bg` / `--surface` / `--raised` | `#0d0b14` / `#16131f` / `#221e30` | `#f1eff8` / `#ffffff` / `#e6e3f1` | page, panels, inset controls |
| `--text` / `--muted` | `#f6f4ff` / `#b9b4d0` | `#0d0b14` / `#55506b` | copy |
| `--border` / `--hairline` | `#807aa6` / `#2c2740` | `#77718f` / `#d9d5e8` | control boundaries (3:1) / decorative dividers |
| `--accent` | volt `#d4ff3d` | ultraviolet `#4a2bd6` | links, focus, ring, Size handle |
| `--pop` / `--on-pop` | volt / ink | ink / volt | primary buttons |
| `--start` | infrared `#ff6b9a` | `#c2134f` | Start handle, start/finish dot |
| `--map-ink` / `--map-halo` | volt / ink | ink / volt | guide ring and route with its casing |

Volt cannot carry text on white, so the light theme inverts the pairing: ink buttons with volt lettering, and an ink route with a volt casing. Red–green friendly substitutes orange and blue, blue–yellow friendly uses magenta and teal, and high contrast is pure black and white with no glow. These are presentation options, not medical correction.

Map tiles are OpenStreetMap's standard tiles with one CSS filter on the tile pane: inverted and desaturated in the dark theme, lightly desaturated in the light theme, and unfiltered under forced colors. The filter is the same in every palette. **This replaces the earlier rule that tiles keep their original colors.** It has only been checked against synthetic fixture tiles in OpenStreetMap's colors, not live tiles.

The landing page (`index.html`, `src/Landing.tsx`) loads no map code and makes no third-party request. Its lap demo is decorative, exposed to assistive technology as a single described image, and static under reduced motion. The planner is a separate page (`plan/index.html`, `src/plan.tsx`).

The Accessibility dialog uses native modal semantics, a named radio group, initial selected-option focus, bounded Tab/Shift+Tab cycling, Escape/Close dismissal and trigger focus return. New buttons have 44px targets. Reduced motion removes interface animation, and forced colors has explicit outlines.

Map Start remains labeled S/Start with a double circular border. Size has a circular single-border 44px target in the palette accent, a centered decorative chevron and a visible Size label below it; its accessible slider name remains Circle radius. The sole chevron rotates continuously using the projected center-to-Size vector, so it points away from Center during resizing, center previews and camera changes. It inherits the handle's color and does not intercept pointer input. The radial connector is a plain line with no arrow marker. Center keeps its padlock icon and all shipped unlock/drag/keyboard behavior. Route strokes retain their casing. Once a route exists the solid guide ring gives way to the dashed ideal-circle overlay, which the Ideal circle button toggles. Palette/theme switches do not invalidate generated routes or GPX.

## Verification of the neon redesign (December 2, 2026)

- `npm run build`: pass, emitting `index.html` (landing) and `plan/index.html` (planner). `npm test`: 175 tests pass in 25 files.
- Offline Chromium suite (`npm run test:browser`): **116 passed, 10 expected project-specific skips, 0 failed**, including the new `tests/browser/landing.spec.ts`. Before the redesign the same suite had 107 passed and one failing phone case (`size-chevron.spec.ts`, small projected radii); that case passes now.
- ORS-mode suite (`playwright.ors.config.ts`): **43 passed, 3 expected skips**, same as before.
- `review/contrast-*.json` across all eight combinations: minimum text **6.00:1**, minimum essential control boundary **4.58:1**. `review/route-contrast-*.json`: minimum route/casing **8.41:1**. The landing page is checked the same way in every combination.
- The phone radius editor now opens as one row in place of the slider, so the dock keeps its height and the page no longer scrolls when editing starts.
- `review/redesign-*.png` are Chromium captures of the landing page and planner on desktop and an emulated iPhone 13. Their map is synthetic street tiles in OpenStreetMap's colors with a synthetic lumpy road, not a real place. The other `review/` captures written by the suite were regenerated; captures no test writes (`center-alignment-*`, `size-chevron-{up,down,left,right,small}-*`) still show the previous design.
- Not checked: live OpenStreetMap tiles under the new tint (the tile host was unreachable from the build environment), physical devices, and screen readers.

## Earlier verification (previous design, historical)

- `npm run build` / `npm run typecheck`: pass.
- `npm test`: all 135 tests pass (22 files), including mocked backend requests. The localhost suite requires permission to listen outside the restricted sandbox.
- `tests/browser/appearance.spec.ts`: desktop and mobile tests cover all eight combinations, computed rendered foreground/background contrast (4.5:1 regular text, 3:1 qualifying large text), rendered control boundaries and route/casing contrast (3:1), independent persistence, live system fallback, explicit override/reset, denied storage, native dialog keyboard/focus behavior, 390px layout, 200% text enlargement, reduced motion and forced colors.
- Follow-up review checks: **22 passed, 4 expected project-specific skips** across appearance, mobile layout and search. Disabled Locate sits alongside zoom with pointer events disabled; explicit pre-edit assertions cover the historical 1.59 km circle and fresh defaults at portrait/landscape sizes. Palette/theme changes retain primary-button contrast in the same event task with normal motion enabled; color transitions are disabled. All synthetic screenshots were refreshed after these corrections.
- Full offline Chromium browser suite: **88 passed, 8 expected project-specific skips**. The extra 200% text-enlargement overflow/screenshot checks also pass on both projects. Existing offline browser suite exercises circle/center/start/size interaction, map gestures, route generation, failures/cancellation and closed GPX export. No routing/provider calls are made by these tests; tiles and road data use fixtures.
- `review/contrast-*.json` records computed text/input/placeholder and essential boundary pairs in each combination: minimum text **5.8466:1**, minimum essential control boundary **3.1512:1**. `review/route-contrast-*.json` records minimum route/casing contrast **8.8827:1**.
- `review/` contains actual Chromium captures at desktop and emulated iPhone dimensions. Map content is a labeled offline fixture, not a live map screenshot. The light/dark Standard and high-contrast views, generated red–green route, and accessibility dialog are represented.

These checks do not replace physical-device or assistive-technology testing. Text zoom doubles computed text sizes in the browser. Browser page zoom and hardware/OS color rendering remain manual checks. No claim of complete WCAG conformance is made.


## Local Size-chevron overlay revision

This overlay refinement is local only and has not been published. Build and eight circle unit tests pass. Canonical-name app, center, radius and focused chevron browser regressions cover all eight theme/palette combinations, contrast between the currentColor icon and handle background, 44px dimensions, Size/Start identity, keyboard sizing, eight cardinal/diagonal pointer-drag placements, continuous intermediate rotations, center-drag previews and camera/viewport updates. The canonical control suite passed 32 cases with four expected desktop touch-only skips. The final focused overlay suite passed nine cases with one expected desktop skip for the native mobile-touch case. It covers native CDP touch dragging in the mobile profile, including orientation and centering while the finger remains down. Tests compare the rendered icon direction with the projected radial vector and check that its bounds remain centered and within the button.

Synthetic offline captures are `review/size-chevron-overlay-{0,45,90,135,180,225,270,315,small}-{desktop,mobile}.png`. The icon now sits over Size rather than the connector, avoiding connector occlusion beneath nearby handles. Existing small-circle visibility rules remain: the Size handle can be hidden below a projected 34px radius until focused, and existing handle overlap behavior is unchanged. Untracked duplicate `* 2.*` files were preserved and excluded from targeted checks. Physical-device and screen-reader checks remain manual; no routing provider calls, push, publication or Library screenshot transfer were used for this local revision.
