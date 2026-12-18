export const defaultCoordinateGridStep = 100;
const minimumCoordinateGridStep = 20;
const labelCharWidth = 9;
const labelHeight = 17;

export function isCoordinateGridEnabled(value: string | undefined): boolean {
	if (value === undefined) {
		return false;
	}

	return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

export function parseCoordinateGridStep(value: string | undefined): number {
	return normalizeCoordinateGridStep(Number(value));
}

function normalizeCoordinateGridStep(step: number): number {
	if (!Number.isFinite(step) || step < minimumCoordinateGridStep) {
		return defaultCoordinateGridStep;
	}

	return Math.floor(step);
}

function labelBoxWidth(text: string): number {
	return (text.length * labelCharWidth) + 6;
}

function labelSvg(text: string, boxX: number, boxY: number): string {
	const boxWidth = labelBoxWidth(text);
	return `<rect x="${boxX}" y="${boxY}" width="${boxWidth}" height="${labelHeight}" rx="3" fill="#000" fill-opacity="0.65"/><text x="${boxX + 3}" y="${boxY + 13}" font-family="Arial, sans-serif" font-size="14" font-weight="bold" fill="#fff">${text}</text>`;
}

/**
 * Build an SVG overlay with a labelled coordinate grid in image pixel space.
 * Labels sit on the top/bottom edges for x coordinates and left/right edges for y coordinates.
 */
export function buildCoordinateGridSvg(width: number, height: number, step: number): string {
	const gridStep = normalizeCoordinateGridStep(step);
	const lines: string[] = [];
	const labels: string[] = [];

	for (let x = gridStep; x < width; x += gridStep) {
		const text = String(x);
		lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="#00e5ff" stroke-width="1" stroke-opacity="0.4"/>`);
		labels.push(labelSvg(text, x + 2, 2));
		labels.push(labelSvg(text, x + 2, height - labelHeight - 2));
	}

	for (let y = gridStep; y < height; y += gridStep) {
		const text = String(y);
		lines.push(`<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="#00e5ff" stroke-width="1" stroke-opacity="0.4"/>`);
		labels.push(labelSvg(text, 2, y + 2));
		labels.push(labelSvg(text, width - labelBoxWidth(text) - 4, y + 2));
	}

	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${lines.join('')}${labels.join('')}</svg>`;
}
