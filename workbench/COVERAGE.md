# Great Circle redesign workbench

Run `npm run workbench` and open `http://127.0.0.1:5197/workbench/`. The old worktree may keep using port 5187.

- Fixtures use the production Landing, App and Appearance components. The fixture entry intercepts provider requests and keeps preferences in memory. App preview settings are opt-in and skip writing selections.
- `design/tokens.json` records only standard light and dark, from the authored `src/style.css` values. The production app retains its alternate palettes; `npm run test:workbench` detects any drift in the two Foundation modes.
- Tile graphics, place responses and routes are synthetic. The separate viewer intentionally sandboxes the workbench; public preview is not evidence of provider health or route quality.

Use the app-owned collection and inventory as the source for an explicit central registry refresh. Refreshing a registry does not publish the viewer.
