// The Pro features of this plugin, one line each. The "What Pro adds" window, the README Pro section and notemods.com
// use these lines word for word. Each gate is a text of the Pro check in src; tests/what-pro.test.ts checks it.
// No imports with code: tools and tests read this file as plain data.
import type { WhatProFeature } from './license/github-obsidian';

export const PRO_FEATURES: WhatProFeature[] = [
	{
		id: 'batch',
		line: 'Run vault-wide batch burn and refresh across any folder or tag scope in one step.',
		gate: { file: 'src/main.ts', text: "if (!this.needPro('Vault-wide batch burn and refresh')) return;" },
	},
	{
		id: 'diff',
		line: 'Inspect a line-by-line diff preview modal before overwriting existing snapshots.',
		gate: { file: 'src/main.ts', text: "if (!this.needPro('Snapshot diff preview')) return;" },
	},
	{
		id: 'rules',
		line: 'Automate scheduled and on-save snapshot refreshes with rules matched to note properties.',
		gate: { file: 'src/main.ts', text: "if (!this.needPro('Auto-refresh property rules')) return;" },
	},
	{
		id: 'export',
		line: 'Export clean Markdown without comment markers and revert updates with a one-click undo stack.',
		gate: { file: 'src/main.ts', text: "if (!this.needPro('Clean Markdown export')) return;" },
	},
];
