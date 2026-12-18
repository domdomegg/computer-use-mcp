import {describe, it, expect} from 'vitest';
import {
	buildCoordinateGridSvg,
	defaultCoordinateGridStep,
	isCoordinateGridEnabled,
	parseCoordinateGridStep,
} from './coordinateGrid.js';

describe('isCoordinateGridEnabled', () => {
	it('accepts truthy values', () => {
		for (const value of ['1', 'true', 'TRUE', 'yes', 'on', ' true ']) {
			expect(isCoordinateGridEnabled(value)).toBe(true);
		}
	});

	it('rejects missing or falsey values', () => {
		expect(isCoordinateGridEnabled(undefined)).toBe(false);
		expect(isCoordinateGridEnabled('')).toBe(false);
		expect(isCoordinateGridEnabled('0')).toBe(false);
		expect(isCoordinateGridEnabled('false')).toBe(false);
		expect(isCoordinateGridEnabled('off')).toBe(false);
	});
});

describe('parseCoordinateGridStep', () => {
	it('uses the default step when unset or invalid', () => {
		expect(parseCoordinateGridStep(undefined)).toBe(defaultCoordinateGridStep);
		expect(parseCoordinateGridStep('')).toBe(defaultCoordinateGridStep);
		expect(parseCoordinateGridStep('abc')).toBe(defaultCoordinateGridStep);
		expect(parseCoordinateGridStep('19')).toBe(defaultCoordinateGridStep);
		expect(parseCoordinateGridStep('-100')).toBe(defaultCoordinateGridStep);
	});

	it('parses valid steps', () => {
		expect(parseCoordinateGridStep('20')).toBe(20);
		expect(parseCoordinateGridStep('50')).toBe(50);
		expect(parseCoordinateGridStep('120.9')).toBe(120);
	});
});

describe('buildCoordinateGridSvg', () => {
	it('sets the image size and viewBox', () => {
		const svg = buildCoordinateGridSvg(250, 130, 100);
		expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg" width="250" height="130" viewBox="0 0 250 130">');
		expect(svg.endsWith('</svg>')).toBe(true);
	});

	it('draws lines only at multiples of the step within the image', () => {
		const svg = buildCoordinateGridSvg(250, 130, 100);
		expect(svg).toContain('<line x1="100" y1="0" x2="100" y2="130"');
		expect(svg).toContain('<line x1="200" y1="0" x2="200" y2="130"');
		expect(svg).toContain('<line x1="0" y1="100" x2="250" y2="100"');
		expect(svg.match(/<line /g)).toHaveLength(3);
	});

	it('labels each grid line on both edges', () => {
		const svg = buildCoordinateGridSvg(250, 130, 100);
		expect(svg.match(/<text /g)).toHaveLength(6);
		expect(svg).toContain('>100</text>');
		expect(svg).toContain('>200</text>');
	});

	it('draws nothing when the grid step is larger than the image', () => {
		const svg = buildCoordinateGridSvg(90, 90, 100);
		expect(svg.match(/<line /g)).toBeNull();
		expect(svg.match(/<text /g)).toBeNull();
	});

	it('falls back to the default step when given an invalid step', () => {
		for (const invalidStep of [0, -100, Number.NaN]) {
			const svg = buildCoordinateGridSvg(250, 130, invalidStep);
			expect(svg.match(/<line /g)).toHaveLength(3);
		}
	});

	it('covers a downscaled 1920x1080 screenshot', () => {
		const svg = buildCoordinateGridSvg(1464, 823, 100);
		expect(svg.match(/<line /g)).toHaveLength(14 + 8);
		expect(svg.match(/<text /g)).toHaveLength((14 + 8) * 2);
		expect(svg).toContain('>1400</text>');
		expect(svg).toContain('>800</text>');
	});
});
