import { Component, ItemView, Keymap, MarkdownRenderer, type WorkspaceLeaf } from 'obsidian'

export const REPORT_VIEW = 'note-typecheck-report'

export interface Report {
	markdown: string
	safeFixes: number
}

interface Host {
	report: Report | null
	checkVault(): Promise<void>
	fixAllSafe(): Promise<void>
}

/** The "Check vault" report as a tab, not a note: nothing else syncs, lints or rewrites it. */
export class ReportView extends ItemView {
	private body = new Component()

	constructor(
		leaf: WorkspaceLeaf,
		private host: Host
	) {
		super(leaf)
	}

	getViewType(): string {
		return REPORT_VIEW
	}

	getDisplayText(): string {
		return 'Typecheck report'
	}

	getIcon(): string {
		return 'shield-check'
	}

	async onOpen(): Promise<void> {
		this.addAction('refresh-cw', 'Check vault again', () => this.host.checkVault())
		this.contentEl.addClass('markdown-rendered', 'note-typecheck-report')
		// Rendered wikilinks are plain anchors outside a note; open them ourselves.
		this.registerDomEvent(this.contentEl, 'click', (evt) => {
			const link = (evt.target as HTMLElement).closest('a.internal-link')
			if (!link) return
			evt.preventDefault()
			const href = link.getAttribute('data-href') ?? ''
			// New tab by default, so the report stays open.
			void this.app.workspace.openLinkText(href, '', Keymap.isModEvent(evt) || 'tab')
		})
		await this.render()
	}

	async onClose(): Promise<void> {
		this.removeChild(this.body)
	}

	async render(): Promise<void> {
		this.removeChild(this.body)
		this.body = this.addChild(new Component())
		const el = this.contentEl
		el.empty()
		const report = this.host.report
		if (!report) {
			el.createEl('p', { text: 'Run "Note Typecheck: Check vault" to fill this in.' })
			return
		}
		if (report.safeFixes) {
			const button = el.createEl('button', {
				cls: 'mod-cta',
				text: `Fix ${report.safeFixes} safe problems…`,
			})
			button.addEventListener('click', () => void this.host.fixAllSafe())
		}
		await MarkdownRenderer.render(this.app, report.markdown, el.createDiv(), '', this.body)
	}
}
