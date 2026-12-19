# Polish Notes

A local-first Obsidian plugin that reformats the note you are writing with your own [Ollama](https://ollama.com) model. No API keys, no cloud, no telemetry — your notes never leave your machine.

> Repository: `polish-my-fking-notes` · Plugin id: `polish-notes` · Display name: **Polish Notes**

## What it does

- **Auto-polish while writing** — after you stop typing for a configurable idle delay (default 20 s), the active note is sent to your local Ollama model, reformatted, and written back in a single undoable edit. If you keep typing while the model is working, the result is discarded — it never overwrites fresher text.
- **Manual polish with diff preview** — run *Polish current note (preview changes)* from the command palette, the ribbon sparkles icon, or a hotkey. Review a line-by-line diff and choose **Apply changes** or **Cancel**.
- **Readable structure** — adds a clear heading hierarchy, converts dense paragraphs to bullets where useful, bolds key terms sparingly, fixes spelling/grammar, and can add a `> [!summary]` callout at the top of longer notes.
- **Guardrails for everything that matters** — protected snippets are replaced with `@@PN<n>@@` placeholder tokens before the note reaches the model and restored afterwards:
  - YAML frontmatter (never sent to the model, put back verbatim)
  - fenced code blocks and inline code
  - display/inline math, Obsidian comments, HTML comments
  - `[[wikilinks]]`, `![[embeds]]`, Markdown links/images, bare URLs
  - `#tags`, footnotes, block ids (`^block-id`), Templater snippets
  - If the model drops or invents a placeholder, the result is rejected and nothing changes.
- **Safe, minimal edits** — only the changed lines are replaced through Obsidian's editor API. The cursor outside those lines stays put, Ctrl+Z reverts the polish in one step, and results are dropped if the note changed while the model was running.
- **Per-note opt-out** — add `polish: false` to a note's frontmatter to skip it everywhere.
- **Status bar** — shows `polishing…`, `polished`, or `error` at a glance.

## Requirements

- Obsidian **1.13.0+** (desktop only)
- [Ollama](https://ollama.com) running locally, with at least one model pulled. Default: `qwen2.5-coder:7b` (any installed model works; the model name is configurable in settings).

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
npm run test       # run the Vitest suite
npm run lint       # ESLint with eslint-plugin-obsidianmd
```

### Auto-deploy into your vault

Create a git-ignored `.deploy.json` in the project root:

```json
{ "pluginDir": "C:/Users/you/YourVault/.obsidian/plugins/polish-notes" }
```

Every successful build copies `main.js`, `manifest.json` and `styles.css` there. Reload Obsidian (Ctrl+P → *Reload app without saving*) to pick up the new build.

### Project structure

```
src/
  main.ts            Plugin lifecycle, commands, idle timer, safe apply, status bar
  settings.ts        Settings model + declarative settings tab (Obsidian 1.13+)
  ollama.ts          Local Ollama client via Obsidian requestUrl
  ui/diff-modal.ts   Review modal with line-by-line diff
  core/              Pure, unit-tested logic with no Obsidian imports
    prompt.ts        Default instructions, code-fence stripping
    protect.ts       Placeholder protect/restore for links, code, tags...
    diff.ts          Minimal text edit + line diff (LCS)
    pipeline.ts      Frontmatter split, prepare/assemble, opt-out flag
tests/               Vitest suites for core modules
styles.css           Diff modal and prompt textarea styling
```

### How a polish pass works

```
note content
  → splitFrontmatter()         keep YAML aside
  → protectMarkdown()          replace protected snippets with @@PN<n>@@ tokens
  → POST /api/chat (Ollama)    model rewrites the body only
  → stripOuterCodeFence()      remove accidental wrapping fence
  → restoreMarkdown()          restore snippets; reject missing/invented tokens
  → computeTextEdit()          smallest line-aligned edit
  → editor.replaceRange()      single undo step; cursor mapped by Obsidian
```

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| Ollama URL | `http://localhost:11434` | Address of your local Ollama server |
| Model | `qwen2.5-coder:7b` | Any installed model (`ollama list`) |
| Connection test | — | Checks reachability and lists installed models |
| Auto-polish while writing | on | Polish after an idle pause; undo with Ctrl+Z |
| Idle delay | 20 s | Wait after the last keystroke (5–60 s) |
| Temperature | 0.1 | Lower is more consistent (0–1) |
| Formatting instructions | built-in prompt | Editable system prompt; reset button restores it |

### Opting a note out

```yaml
---
polish: false
---
```

`false`, `no` and `off` are accepted.

## Quality checks

- `npm run test` — 54 unit tests covering protection/restoration, minimal edits, diffing, frontmatter handling and the assemble pipeline.
- `npm run lint` — official `eslint-plugin-obsidianmd` recommended rules.
- GitHub Actions: `.github/workflows/ci.yml` (lint, test, build on every push/PR) and `.github/workflows/release.yml` (builds and drafts a GitHub release on version tags; bump with `npm version patch|minor|major`).

## Roadmap

- [ ] Per-hunk accept/reject in the diff modal
- [ ] Slash-command style "polish selection" command
- [ ] Optional AI-suggested tags/summary in frontmatter (deterministic YAML merge)
- [ ] Excluded folders setting
- [ ] Streaming preview of the model output
- [ ] Publish to the Obsidian community plugin directory

## License

[MIT](LICENSE)
