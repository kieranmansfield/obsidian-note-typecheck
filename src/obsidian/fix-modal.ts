import { App, Modal, Setting, TFile } from 'obsidian'
import type { Fix } from '../core/types'

export interface PlannedFix {
	file: TFile
	fixes: Fix[]
}

export interface Preview {
	title: string
	summary: string
	groups: { heading: string; items: string[] }[]
}

/** Dry run: lists every change, applies only on confirm. */
export class PreviewModal extends Modal {
	constructor(
		app: App,
		private preview: Preview,
		private onApply: () => Promise<void>
	) {
		super(app)
	}

	onOpen(): void {
		const { contentEl } = this
		this.setTitle(this.preview.title)
		contentEl.createEl('p', { text: this.preview.summary })

		const list = contentEl.createDiv({ cls: 'note-typecheck-fix-list' })
		for (const { heading, items } of this.preview.groups) {
			list.createEl('strong', { text: heading })
			const ul = list.createEl('ul')
			for (const item of items) ul.createEl('li', { text: item })
		}

		new Setting(contentEl)
			.addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText('Apply')
					.setCta()
					.onClick(async () => {
						b.setDisabled(true)
						await this.onApply()
						this.close()
					})
			)
	}

	onClose(): void {
		this.contentEl.empty()
	}
}

export function fixPreview(plan: PlannedFix[]): Preview {
	const total = plan.reduce((n, p) => n + p.fixes.length, 0)
	return {
		title: 'Fix all safe problems',
		summary: `${total} fixes in ${plan.length} notes. The core File recovery plugin keeps snapshots if you need to undo.`,
		groups: plan.map(({ file, fixes }) => ({
			heading: file.path,
			items: fixes.map((f) => f.label),
		})),
	}
}
