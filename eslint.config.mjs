import domdomegg from 'eslint-config-domdomegg';

/** @type {import('@typescript-eslint/utils').TSESLint.FlatConfig.ConfigFile} */
export default [
	...domdomegg,
	{
		files: ['e2e/**/*.ts', 'vitest.e2e.config.ts'],
		languageOptions: {parserOptions: {project: './e2e/tsconfig.json'}},
	},
];
