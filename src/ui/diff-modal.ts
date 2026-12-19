import { App, Modal, Setting } from 'obsidian';
import { diffLines } from '../core/diff';

const PREFIX: Record<'equal' | 'add' | 'remove', string> = {
	equal: ' ',
	add: '+',
	remove: '-',
};

export interface DiffModalOptions {
	/** Sections that could not be polished, shown above the diff. */
	warnings?: string[];
}

export class DiffModal extends Modal {
	private readonly oldText: string;
	private readonly newText: string;
	private readonly onApply: () => void;
	private readonly options: DiffModalOptions;

	constructor(app: App, oldText: string, newText: string, onApply: () => void, options: DiffModalOptions = {}) {
		super(app);
		this.oldText = oldText;
		this.newText = newText;
		this.onApply = onApply;
		this.options = options;
	}

	onOpen(): void {
		this.modalEl.addClass('polish-notes-diff-modal-container');
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('polish-notes-diff-modal');
		new Setting(contentEl).setName('Preview polished note').setHeading();
		contentEl.createEl('p', {
			text: 'Review the changes below, then apply or cancel. Applying can be undone with Ctrl+Z.',
			cls: 'polish-notes-diff-hint',
		});

		const warnings = this.options.warnings ?? [];
		if (warnings.length > 0) {
			const warningEl = contentEl.createDiv({ cls: 'polish-notes-diff-warning' });
			warningEl.createEl('strong', { text: 'Some parts of the note were skipped:' });
			const list = warningEl.createEl('ul');
			for (const warning of warnings) {
				list.createEl('li', { text: warning });
			}
		}

		const lines = diffLines(this.oldText, this.newText);
		const diffEl = contentEl.createDiv({ cls: 'polish-notes-diff' });
		for (const line of lines) {
			const row = diffEl.createDiv({ cls: ['polish-notes-diff-line', `is-${line.op}`] });
			row.createSpan({ text: PREFIX[line.op], cls: 'polish-notes-diff-prefix' });
			row.createSpan({ text: line.text.length > 0 ? line.text : ' ', cls: 'polish-notes-diff-text' });
		}

		const added = lines.filter((line) => line.op === 'add').length;
		const removed = lines.filter((line) => line.op === 'remove').length;
		contentEl.createEl('p', {
			text: `${added} line${added === 1 ? '' : 's'} added, ${removed} line${removed === 1 ? '' : 's'} removed.`,
			cls: 'polish-notes-diff-hint',
		});

		new Setting(contentEl)
			.addButton((button) =>
				button
					.setButtonText('Apply changes')
					.setCta()
					.onClick(() => {
						this.close();
						this.onApply();
					}),
			)
			.addButton((button) => button.setButtonText('Cancel').onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
