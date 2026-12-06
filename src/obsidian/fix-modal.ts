import { App, Modal, Setting, TFile } from 'obsidian'
import type { Fix } from '../core/types'

export interface PlannedFix {
	file: TFile
	fixes: Fix[]
}

/** Dry run: lists every safe fix, applies only on confirm. */
export class FixModal extends Modal {
	constructor(
		app: App,
		private plan: PlannedFix[],
		private onApply: () => Promise<void>
	) {
		super(app)
	}

	onOpen(): void {
		const { contentEl } = this
		const total = this.plan.reduce((n, p) => n + p.fixes.length, 0)
		this.setTitle('Fix all safe problems')
		contentEl.createEl('p', {
			text: `${total} fixes in ${this.plan.length} notes. The core File recovery plugin keeps snapshots if you need to undo.`,
		})

		const list = contentEl.createDiv({ cls: 'note-typecheck-fix-list' })
		for (const { file, fixes } of this.plan) {
			list.createEl('strong', { text: file.path })
			const ul = list.createEl('ul')
			for (const fix of fixes) ul.createEl('li', { text: fix.label })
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
