import { defineConfig } from 'vitest/config'

// Coverage feeds fallow's CRAP scores (coverage/coverage-final.json is auto-detected).
export default defineConfig({
	test: {
		coverage: {
			enabled: true,
			provider: 'v8',
			include: ['src/core/**'],
			reporter: ['json'],
		},
	},
})
