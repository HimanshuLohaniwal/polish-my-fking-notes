import { App, Modal, Setting } from 'obsidian';

export type PolishRunStatus = 'applied' | 'preview' | 'no-change' | 'failed' | 'cancelled' | 'stale';

export interface PolishReport {
	startedAt: number;
	durationMs: number;
	notePath: string;
	mode: 'auto' | 'manual' | 'force' | 'selection';
	status: PolishRunStatus;
	totalChunks: number;
	cachedChunks: number;
	sentChunks: number;
	changedChunks: number;
	failedChunks: number;
	failures: string[];
	message: string;
	applied: boolean;
}

const STATUS_TEXT: Record<PolishRunStatus, string> = {
	applied: 'Applied',
	preview: 'Preview opened',
	'no-change': 'No changes needed',
	failed: 'Failed',
	cancelled: 'Cancelled',
	stale: 'Discarded (note changed)',
};

const MODE_TEXT: Record<PolishReport['mode'], string> = {
	auto: 'Automatic (while writing)',
	manual: 'Manual preview',
	force: 'Force re-polish',
	selection: 'Selection polish',
};

export function formatDuration(durationMs: number): string {
	const seconds = durationMs / 1000;
	if (seconds < 1) {
		return `${Math.round(durationMs)} ms`;
	}
	if (seconds < 60) {
		return `${seconds.toFixed(1)} s`;
	}
	const minutes = Math.floor(seconds / 60);
	const rest = Math.round(seconds % 60);
	return `${minutes} min ${rest} s`;
}

/**
 * Shows what happened in the last polish run: how many sections were reused
 * from the cache, how many were sent to the model, and which sections failed.
 */
export class ReportModal extends Modal {
	private readonly report: PolishReport;

	constructor(app: App, report: PolishReport) {
		super(app);
		this.report = report;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('polish-notes-report-modal');
		new Setting(contentEl).setName('Last polish report').setHeading();

		const report = this.report;
		const statusText = `${STATUS_TEXT[report.status]}${report.applied && report.status === 'applied' ? ' · changes applied' : ''}`;
		const rows: Array<[string, string]> = [
			['Status', statusText],
			['Note', report.notePath],
			['Run', `${MODE_TEXT[report.mode]} · ${new Date(report.startedAt).toLocaleString()}`],
			['Duration', formatDuration(report.durationMs)],
			[
				'Sections',
				`${report.totalChunks} total · ${report.cachedChunks} from cache · ${report.sentChunks} sent to model · ${report.changedChunks} rewritten · ${report.failedChunks} left unchanged`,
			],
		];

		const table = contentEl.createEl('table', { cls: 'polish-notes-report-table' });
		for (const [label, value] of rows) {
			const row = table.createEl('tr');
			row.createEl('th', { text: label });
			row.createEl('td', { text: value });
		}

		contentEl.createEl('p', { text: report.message, cls: 'polish-notes-report-message' });

		if (report.failures.length > 0) {
			new Setting(contentEl).setName('Sections left unchanged').setHeading();
			const list = contentEl.createEl('ul');
			for (const failure of report.failures) {
				list.createEl('li', { text: failure });
			}
		}

		new Setting(contentEl).addButton((button) => button.setButtonText('Close').setCta().onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
