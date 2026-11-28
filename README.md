# Dataview Snapshot Burn

Dataview Snapshot Burn freezes live Dataview queries in Obsidian into static, portable Markdown tables, lists, and task lists wrapped in HTML comment markers. Keep your notes readable in plain Markdown editors, GitHub repositories, static site generators, and shared exports while refreshing any snapshot in one click.

All query evaluation, snapshot burning, diff previews, batch refreshes, property rules, clean Markdown exports, and undo history run locally on desktop and mobile. Free features need no account and make zero network requests.

## Features

<img src="https://raw.githubusercontent.com/theluckystrike/dataview-snapshot-burn/HEAD/docs/dataview-snapshot-burn.gif" alt="Burning a live Dataview TABLE query into a static Markdown table and refreshing it in Obsidian" width="720">

Pro costs $15 one time or $5 a month. Choose [GitHub Sponsors](https://github.com/sponsors/theluckystrike/sponsorships?tier_id=666162&metadata_source=dataview-snapshot-burn) or the [$15 one-time offer](https://github.com/sponsors/theluckystrike/sponsorships?tier_id=666162&frequency=one-time&metadata_source=dataview-snapshot-burn).

### Burn TABLE, LIST, and TASK blocks into static Markdown

<img src="https://raw.githubusercontent.com/theluckystrike/dataview-snapshot-burn/HEAD/docs/burn-snapshot.png" alt="Static Markdown table wrapped in dv-burn HTML comment markers below a Dataview query" width="720">

Place the cursor inside any `dataview` code block and run "Burn query at cursor", or run "Burn all queries in active note" to freeze every query in the open note at once. Each rendered table, bullet list, or task list is wrapped between `<!-- dv-burn:start ... -->` and `<!-- dv-burn:end -->` markers. Choose between keeping the live `dataview` block directly above the snapshot or freezing the original query inside a hidden `<!-- dv-burn:source ... -->` comment so only static Markdown appears in Reading view.

### One-click refresh and standalone local query evaluator

<img src="https://raw.githubusercontent.com/theluckystrike/dataview-snapshot-burn/HEAD/docs/refresh-local.png" alt="Refreshing a burned Dataview snapshot using the local DQL evaluator fallback" width="720">

Run "Refresh snapshots in active note" or click the status bar badge (`DV Burn: 1 live, 1 snap`) to update every burned block in place without duplicating content. When the Dataview community plugin is installed and enabled, Dataview Snapshot Burn calls its Markdown query API directly. When Dataview is not installed or disabled, the built-in local DQL evaluator handles `TABLE`, `TABLE WITHOUT ID`, `LIST`, `TASK`, `FROM`, `WHERE`, `SORT`, and `LIMIT` locally against your vault notes.

### Unfreeze snapshots back to live queries

<img src="https://raw.githubusercontent.com/theluckystrike/dataview-snapshot-burn/HEAD/docs/unfreeze-query.png" alt="Restoring a frozen snapshot back to a live Dataview fenced code block" width="720">

Frozen snapshots stored with `<!-- dv-burn:source ... -->` never lose your original query. Run "Unfreeze burned snapshots in active note" at any time to restore every frozen snapshot back to a standard `dataview` fenced code block.

### Vault-wide batch burn and refresh (Pro)

<img src="https://raw.githubusercontent.com/theluckystrike/dataview-snapshot-burn/HEAD/docs/batch-burn.png" alt="Batch burn and refresh modal scoped by folder prefix or tag" width="720">

Update dozens of dashboard or index notes in one step. Open "Batch burn or refresh vault snapshots", pick a folder prefix or `#tag` filter, choose whether to burn all queries or only refresh existing snapshots, scan matching files, and apply updates across the vault with automatic undo tracking.

### Line-by-line diff preview modal (Pro)

<img src="https://raw.githubusercontent.com/theluckystrike/dataview-snapshot-burn/HEAD/docs/diff-preview.png" alt="Diff preview modal showing added and removed Markdown lines before overwriting" width="720">

Inspect exact additions and removals before overwriting any existing snapshot. Both "Preview snapshot diff before updating" on the active note and the batch modal's preview toggle display changed lines per note so you confirm every update before a file is modified.

### Property-driven auto-refresh rules and clean Markdown export (Pro)

<img src="https://raw.githubusercontent.com/theluckystrike/dataview-snapshot-burn/HEAD/docs/export-clean.png" alt="Clean Markdown export modal with all dv-burn HTML comment markers removed" width="720">

Configure rules matched to YAML frontmatter properties such as `dv-auto-burn: true` or `publish: ready` to refresh snapshots automatically on note save or on a scheduled interval. When publishing a note outside Obsidian, run "Export clean Markdown without markers" to strip every `dv-burn` HTML comment and paired live query fence, copy the result to the clipboard, or save a `<name>-clean.md` copy. Every update is pushed onto an in-memory undo stack so "Undo last snapshot update" restores previous note content in one click.

## Install

Open Settings, then Community plugins, then Browse, and search for "Dataview Snapshot Burn". Select Install, then Enable.

To install by hand, download `main.js`, `manifest.json`, and `styles.css` from the latest release. Place the three files in `<vault>/.obsidian/plugins/dataview-snapshot-burn/`. Reload the list of community plugins, then enable Dataview Snapshot Burn.

Dataview Snapshot Burn requires Obsidian 1.13.4 or newer and works on both desktop and mobile.

## Usage

1. Open any Markdown note containing one or more `dataview` (`TABLE`, `LIST`, or `TASK`) fenced code blocks.
2. Run "Burn query at cursor" to freeze the block under your cursor, or "Burn all queries in active note" to burn every block in the note.
3. Click the `DV Burn` status bar indicator or run "Refresh snapshots in active note" whenever your vault notes change.
4. For Pro workflows, run "Batch burn or refresh vault snapshots", "Preview snapshot diff before updating", "Manage auto-refresh property rules", "Export clean Markdown without markers", or "Undo last snapshot update".

## Pro

The command "What Pro adds" shows each paid feature with an interactive demo on sample data.

<img src="https://raw.githubusercontent.com/theluckystrike/dataview-snapshot-burn/HEAD/docs/what-pro.png" alt="The What Pro adds window with Try it demos" width="720">

- Run vault-wide batch burn and refresh across any folder or tag scope in one step.
- Inspect a line-by-line diff preview modal before overwriting existing snapshots.
- Automate scheduled and on-save snapshot refreshes with rules matched to note properties.
- Export clean Markdown without comment markers and revert updates with a one-click undo stack.

Sponsor $5 a month, or $15 once. When you have paid $15 in total, Pro stays on.

<img src="https://raw.githubusercontent.com/theluckystrike/dataview-snapshot-burn/HEAD/docs/settings.png" alt="Settings panel with placement, timestamp, evaluator, status bar, and Pro controls" width="720">

Sponsor through the links above, then sign in from the plugin settings.

## Settings

After a minor or major update, this plugin opens one What's new tab in the background. The tab and settings card suggest other NoteMods plugins and Zovo Chat and link to notemods.com for feedback ([privacy](https://notemods.com/privacy/)). The tab sends no data. Turn the tab off in Settings.

| Setting | Default | Allowed values |
| --- | --- | --- |
| Snapshot placement | Keep live query above snapshot | Keep live query above snapshot (`below`) or freeze query inside HTML comment (`replace`). |
| Include update timestamp | On | On or off. |
| Prefer Dataview API when available | On | On or off. |
| Show status bar indicator | On | On or off. |
| Strip live query blocks on clean export | On | On or off. |
| Auto-refresh property rules (Pro) | 1 starter rule (`dv-auto-burn: true` on save) | Any number of property rules with `on-save` or `interval` triggers. |

## FAQ

### Does Dataview Snapshot Burn require the Dataview plugin?

No. When Dataview is installed, the plugin calls the Dataview Markdown query API first. Otherwise, the local DQL evaluator parses `TABLE`, `TABLE WITHOUT ID`, `LIST`, `TASK`, `FROM`, `WHERE`, `SORT`, and `LIMIT` from your vault notes.

### Does refreshing a snapshot duplicate my table or overwrite surrounding prose?

No. Refreshing replaces only the lines between `<!-- dv-burn:start ... -->` and `<!-- dv-burn:end -->`. Headings, paragraphs, frontmatter, and other blocks remain untouched. Burned snapshots contain standard Markdown wikilinks and checkboxes that Obsidian indexes normally, and ticking a burned checkbox does not edit the source note.

### How does the undo stack work after a single or batch burn?

Each update saves prior file contents to an in-memory undo stack (up to 20 recent operations). Running "Undo last snapshot update" restores those files.

### Does it work on mobile?

Yes. All query evaluation, diff calculation, batch updates, and clean exports run in pure JavaScript inside Obsidian without native dependencies.

## Payment, account and network

The core features are free. Pro features need a GitHub Sponsors sponsorship of theluckystrike: $5 a month or more, or $15 once. A total payment of $15 meets the payment requirement for Pro without further payment. Sign-in and the checks below still apply. Your notes stay readable and editable with or without Pro.

[One payment turns on Pro in every NoteMods plugin](https://notemods.com/pro/).

GitHub handles the payment. Sponsor at https://notemods.com/pro/go?p=dataview-snapshot-burn&s=readme. You need no account for the free features. Pro needs the GitHub account that sponsors.

Until you select "Sign in with GitHub" in the settings, Dataview Snapshot Burn makes no network requests. Sign in uses the GitHub device flow. Dataview Snapshot Burn sends its public client ID and the scope `read:user` to `https://github.com/login/device/code` and shows you a code. While you enter the code at https://github.com/login/device, it asks `https://github.com/login/oauth/access_token` every few seconds to check the sign-in status. The scope permits profile reads only. GitHub needs this access to show the sponsorship tier. It grants no repository scope and no write access.

After sign in, Dataview Snapshot Burn sends one query to `https://api.github.com/graphql`. It checks if the signed-in account sponsors theluckystrike. It asks for the tier and the total payment to theluckystrike. The plugin reuses a successful check for 7 days. Failed checks can retry after 6 hours. Select Refresh to request an earlier check. It sends no note content, file names or other vault data, and it has no telemetry.

After a successful check, Pro can work offline for up to 14 days. Sign out or a negative sponsorship answer turns Pro off. The plugin stores the GitHub token through the secret storage API of Obsidian. It does not put the token in its saved settings or its local sponsorship data. The local storage of this device keeps your GitHub login, the tier and the time of the last check. Sign out clears the token. You can also revoke the access in your GitHub settings, under Applications.

## More tools from the same developer

If you also work in Visual Studio Code, browse [vscode.zovo.one](https://vscode.zovo.one/) for 145 offline VS Code extensions that each do one job.

## Support

Plugin page: [dataview-snapshot-burn](https://notemods.com/plugins/dataview-snapshot-burn/).

Report a bug or ask for a feature in the issue tracker of this repository. Include your Obsidian version and a minimal sample note.

To build from source:

```
npm ci
npm run build
npm test
```

## License

MIT

## Community

Questions, bugs or plugin ideas? Talk to me and other Obsidian users in [Zovo Chat](https://t.me/+k2MM-BIc7SQ5OWM0) on Telegram. It has a topic for these plugins. You can also open an issue here.
