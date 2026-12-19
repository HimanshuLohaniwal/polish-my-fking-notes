# Polish Notes

A local-first Obsidian plugin that turns rough lecture notes into polished, academically structured Obsidian Markdown using your own [Ollama](https://ollama.com) model. No API keys, no cloud, no telemetry — your notes never leave your machine.

> Repository: `polish-my-fking-notes` · Plugin id: `polish-notes` · Display name: **Polish Notes**

## What it does

- **Academic note formatter** — the default prompt (the *Academic Note Architect*) restructures notes with a clear `#` / `##` / `###` hierarchy, selective Obsidian callouts (`[!definition]`, `[!important]`, `[!warning]`, `[!example]`, `[!formula]`, …), purposeful bold/highlight/inline-code usage, Markdown tables for comparisons, proper fenced code blocks and LaTeX math — while preserving every fact and never summarizing. The prompt is fully editable in settings.
- **Manual by default — nothing runs on its own** — the plugin never touches a note until you run a command or press your own hotkey. Optional auto-polish while writing still exists in settings but is **off by default**.
- **Polish only what you select** — select a passage in the editor and run *Polish selection* (assign it a hotkey in *Settings → Hotkeys*, e.g. `Ctrl+Shift+L`). Only the selected text is sent to the model and replaced in place with a single undo step (Ctrl+Z). Surrounding whitespace and layout are preserved, and protected snippets inside the selection are kept intact. Use *Polish selection (preview changes)* to review a diff first.
- **Incremental, section-by-section processing** — long notes and selections are split at heading boundaries (and oversized sections at paragraph/sentence boundaries, never inside code, math or comments) into chunks of at most ~200 words. Each chunk has its own token cap, and polished sections of whole notes are cached per note. On later whole-note runs, **only sections you actually edited are sent to the model**; everything else is reused from the cache instantly.
- **Never re-polishes untouched notes** — the plugin remembers a content hash per note. Whole-note commands skip notes that have not been edited since their last polish, even after restarting Obsidian.
- **Preview with diff** — run *Polish current note (preview changes)* from the command palette or the ribbon sparkles icon to review a line-by-line diff and choose **Apply changes** or **Cancel**. If a note has no edits since its last polish, the command says so; use *Re-polish current note (ignore last polished state)* to force it.
- **Optional auto-polish while writing** — if you turn it on in settings, the active note is polished after a configurable idle pause (default 20 s); only sections edited since the last polish are sent, and the result is one undoable edit. If you keep typing while the model is working, the result is discarded.
- **Progress, cancel, timeouts and recovery** — the status bar shows `polishing section 2/5…`, clicking it cancels the run, and every model request has a timeout plus a `num_predict` output cap so a looping model cannot hang the plugin. Failed sections are retried once, then left unchanged instead of aborting the whole note.
- **Diagnostics** — disabled *Polish Notes: error (click for report)* status or run *Show last polish report* to see how many sections were cached, sent to the model, rewritten or skipped, along with the exact failure reasons.
- **Guardrails for everything that matters** — protected snippets are replaced with `@@PN<n>@@` placeholder tokens before the text reaches the model and restored afterwards:
  - YAML frontmatter (never sent to the model, put back verbatim)
  - fenced code blocks and inline code
  - display/inline math, Obsidian comments, HTML comments
  - `[[wikilinks]]`, `![[embeds]]`, Markdown links/images, bare URLs
  - `#tags`, footnotes, block ids (`^block-id`), thematic breaks, Templater snippets
  - If the model drops or invents a placeholder in a section, that section is rejected and retried before falling back to leaving it unchanged.
- **Safe, minimal edits** — only the changed lines are replaced through Obsidian's editor API, cursor position outside those lines is preserved, and results are dropped if the note changed while the model was running.
- **Per-note opt-out** — add `polish: false` to a note's frontmatter to skip it in automatic and manual polishing.

## Requirements

- Obsidian **1.13.0+** (desktop only)
- [Ollama](https://ollama.com) running locally with at least one model pulled. Default: `qwen2.5-coder:7b` (any installed model works; change it in settings).

## Network use and privacy

- The plugin sends the text of the note or selected passage being polished **only** to the Ollama server at the URL configured in settings (default `http://localhost:11434`).
- Nothing is sent anywhere else: no cloud APIs, no telemetry, no analytics, no update checks.
- YAML frontmatter is never sent to the model. Fenced code blocks, inline code, math, comments, wikilinks/embeds, Markdown links, bare URLs, tags, footnotes, block ids and Templater snippets are replaced with placeholder tokens before the request and restored afterwards.
- Polished section text and per-note content hashes are cached locally in the plugin's `data.json` inside your vault.
- Ollama is a separate application that you install and run yourself; this plugin does not install, download or update models.

## Commands

| Command | What it does |
| --- | --- |
| Polish selection | Polish the selected text and replace it in place (one undo step). Only the selection is sent to the model |
| Polish selection (preview changes) | Polish the selected text and show a diff preview limited to the selection before applying |
| Polish current note (preview changes) | Polish the active note (skips it if it was not edited since the last polish) and show a diff preview |
| Re-polish current note (ignore last polished state) | Force a preview even if the note is unchanged (unchanged sections still come from the cache) |
| Cancel current polish | Stop the running polish; a late model reply is ignored |
| Show last polish report | Open the diagnostics window for the most recent run |

Clicking the status bar item cancels a run while polishing, and opens the last report otherwise.

### Assigning a shortcut

This plugin deliberately ships **no default hotkey** (Obsidian community guidelines). To polish a selection with a shortcut:

1. Open *Settings → Hotkeys*.
2. Search for `Polish selection`.
3. Click the `+` button and press your preferred combination (for example `Ctrl+Shift+L`).

Now select any rough passage in a note and press that shortcut. Polish Notes shows progress in the status bar, then formats only the selected text; press `Ctrl+Z` to undo. If you edit or replace the selection while the model is working, the result is discarded instead of overwriting your changes.

## Install (manual)

1. Build the plugin:
   ```bash
   npm install
   npm run build
   ```
2. Copy `main.js`, `manifest.json` and `styles.css` into `<your-vault>/.obsidian/plugins/polish-notes/`.
3. Restart or reload Obsidian, then enable **Polish Notes** in *Settings → Community plugins*.

## Development

```bash
npm install        # install dependencies
npm run dev        # watch + rebuild main.js on change
npm run build      # type-check + production build
npm run test       # run the Vitest suite (94 unit tests)
npm run lint       # ESLint (eslint-plugin-obsidianmd) + Stylelint (stylelint-config-obsidianmd)
```

Live end-to-end check against your own Ollama (takes ~20–60 s on CPU):

```bash
# PowerShell
$env:POLISH_NOTES_LIVE='1'; npm test -- tests/ollama.integration.test.ts
```

### Auto-deploy into your vault

Create a git-ignored `.deploy.json` in the project root:

```json
{ "pluginDir": "C:/Users/you/YourVault/.obsidian/plugins/polish-notes" }
```

Every successful build copies `main.js`, `manifest.json` and `styles.css` there. Reload Obsidian (`Ctrl+P` → *Reload app without saving*) to pick up the new build.

### Project structure

```
src/
  main.ts              Plugin lifecycle, commands, idle timer, incremental state, cancel, status bar
  settings.ts          Settings model + sanitization + declarative settings tab (Obsidian 1.13+)
  ollama.ts            Local Ollama client via Obsidian requestUrl (timeout, num_predict cap)
  ui/diff-modal.ts     Review modal with line-by-line diff and skipped-section warnings
  ui/report-modal.ts   "Last polish report" diagnostics window
  core/                Pure, unit-tested logic with no Obsidian imports
    prompt.ts          Academic Note Architect prompt, note/section/selection contexts, code-fence stripping
    selection.ts       Preserve whitespace around a polished selection
    protect.ts         Placeholder protect/restore for code, math, links, tags, ...
    chunks.ts          Section-aware chunking (headings, paragraphs, sentences, fences)
    polisher.ts        Chunked polish pipeline with per-section cache, retries and cancellation
    state.ts           Persisted per-note hashes and bounded section cache (LRU)
    hash.ts            Fast deterministic string hash (cyrb53)
    cancel.ts          Cancellation token
    errors.ts          User-safe error classes
    diff.ts            Minimal text edit + line diff (LCS)
    pipeline.ts        Frontmatter split, prepare/assemble helpers, opt-out flag
tests/                 Vitest suites for the core modules + optional live Ollama test
styles.css             Status bar, diff modal and report modal styling
.stylelintrc.json      Official Obsidian CSS rules used when linting styles.css
```

### How a polish pass works

```
note content
  → isAlreadyPolished()        skip if unedited since the last polish
  → splitFrontmatter()         keep YAML aside
  → chunkBody()                split at headings / paragraphs / sentences (≤ 200 words)
  for each chunk:
      cache.get(chunk)         hit → reuse polished output (no model call)
      protectMarkdown()        replace protected snippets with @@PN<n>@@ tokens
      POST /api/chat (Ollama)  temperature 0.1, num_ctx 4096, num_predict capped, timeout
      stripOuterCodeFence()    remove accidental wrapping fence
      restoreMarkdown()        restore snippets; reject missing/invented tokens → retry once
      cache.set(...)           remember both the source and polished chunk
  → computeTextEdit()          smallest line-aligned edit
  → editor.replaceRange()      single undo step; cursor mapped by Obsidian
  → markPolished()             remember the content hash so auto mode skips it until edited
```

Settings and incremental state (per-note hashes + section cache, bounded to the 50 most recent notes and 1.5 M characters) are stored together in the plugin's `data.json`.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| Ollama URL | `http://localhost:11434` | Address of your local Ollama server |
| Model | `qwen2.5-coder:7b` | Any installed model (`ollama list`) |
| Connection test | — | Checks reachability and lists installed models |
| Auto-polish while writing | off | Manual-only by default. When enabled, polish the active note after an idle pause, only if edited since the last polish |
| Idle delay | 20 s | Wait after the last keystroke (5–60 s) |
| Temperature | 0.1 | Lower is more consistent (0–1) |
| Request timeout | 120 s | Abandon a section if the model has not answered in time (30–600 s) |
| Formatting instructions | Academic Note Architect prompt | Editable base system prompt; the note/section context is appended automatically; reset button restores the default |

### Opting a note out

```yaml
---
polish: false
---
```

`false`, `no` and `off` are accepted.

## Tips for slow CPUs

- Polish small selections with the *Polish selection* shortcut: a short passage is one request and usually returns far faster than a whole note, and nothing runs unless you press it.
- In whole-note mode, only edited sections are sent to the model, so keeping sections near 200 words keeps re-polishes fast.
- If a request times out, raise *Request timeout*, or select a smaller part and polish it on its own.

## Quality checks

- `npm run test` — 94 unit tests covering protection/restoration, section chunking, selection polishing/whitespace, note/section/selection prompt modes, incremental state/cache, retries, cancellation, minimal edits, diffing, frontmatter handling and the polish pipeline; plus an opt-in live Ollama test.
- `npm run lint` — official `eslint-plugin-obsidianmd` recommended rules for TypeScript, plus `stylelint-config-obsidianmd` for `styles.css` (the same CSS rules used by the community review).
- GitHub Actions: `.github/workflows/ci.yml` (lint, test, build on every push/PR) and `.github/workflows/release.yml` (builds and drafts a GitHub release on version tags; bump with `npm version patch|minor|major`).

## Roadmap

- [ ] Per-hunk accept/reject in the diff modal
- [ ] Excluded folders setting
- [ ] Optional streaming preview of model output
- [ ] Publish to the Obsidian community plugin directory

## License

[MIT](LICENSE)
