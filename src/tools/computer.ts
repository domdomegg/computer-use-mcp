import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {
	mouse,
	keyboard,
	Point,
	screen,
	Button,
	straightTo,
	imageToJimp,
} from '@nut-tree-fork/nut-js';
import {execFileSync} from 'node:child_process';
import {readFileSync, unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Jimp from 'jimp';
import sharp from 'sharp';
import {toKeys} from '../utils/xdotoolStringToKeys.js';
import {jsonResult} from '../utils/response.js';

/**
 * Grab the screen, falling back to the macOS `screencapture` CLI if nut-js fails
 * (e.g. on macOS 26+ where CGDisplayCreateImageForRect was removed).
 */
async function grabScreen(): Promise<ReturnType<typeof imageToJimp>> {
	try {
		// The fourth byte of a pixel isn't always alpha (X11 leaves it undefined), so ignore it.
		return imageToJimp(await screen.grab()).opaque();
	} catch {
		// Fallback: use screencapture CLI (macOS only)
		const tmpPath = join(tmpdir(), `computer-use-mcp-${Date.now()}.png`);
		try {
			execFileSync('screencapture', ['-x', tmpPath]);
			const buffer = readFileSync(tmpPath);
			return await Jimp.read(buffer);
		} finally {
			try {
				unlinkSync(tmpPath);
			} catch {
				/* ignore cleanup errors */
			}
		}
	}
}

// Configure nut-js
mouse.config.autoDelayMs = 100;
mouse.config.mouseSpeed = 1000;
keyboard.config.autoDelayMs = 10;

/**
 * Check if xdotool is available on this system.
 * Cached after first check.
 */
let xdotoolAvailable: boolean | undefined;
function hasXdotool(): boolean {
	if (xdotoolAvailable === undefined) {
		try {
			execFileSync('which', ['xdotool'], {stdio: 'ignore'});
			xdotoolAvailable = true;
		} catch {
			xdotoolAvailable = false;
		}
	}

	return xdotoolAvailable;
}

/**
 * Type text using xdotool, which correctly respects the X11 keyboard layout.
 *
 * nut-js's keyboard.type() uses libnut's typeString which maps characters to
 * X keycodes using a hardcoded US QWERTY lookup. This breaks when the X server's
 * keyboard layout differs, causing characters like : and ; to be swapped.
 * xdotool type uses XSendEvent with proper keymap lookups, so it works regardless
 * of the active keyboard layout.
 */
function xdotoolType(text: string): void {
	execFileSync('xdotool', [
		'type',
		'--clearmodifiers',
		'--delay',
		String(keyboard.config.autoDelayMs),
		'--',
		text,
	], {
		env: {...process.env, DISPLAY: process.env.DISPLAY || ':1'},
	});
}

// The Claude API automatically downsamples images larger than ~1.15MP or 1568px on the long edge.
// We already downsampled screenshots to fit these limits and reported the original screen
// dimensions via display_width_px/display_height_px, but Claude wasn't correctly using those
// reported dimensions - it was using coordinates from the downsampled image space directly.
// As a workaround, we now report the actual image dimensions and scale Claude's coordinates
// back up to logical screen coordinates.
// See: https://docs.anthropic.com/en/docs/build-with-claude/vision#evaluate-image-size
const maxLongEdge = 1568;
const maxPixels = 1.15 * 1024 * 1024; // 1.15 megapixels

/**
 * Calculate the scale factor to downsample an image to fit API limits.
 * Returns a value <= 1 representing how much to shrink the image.
 */
function getSizeToApiScale(width: number, height: number): number {
	const longEdge = Math.max(width, height);
	const totalPixels = width * height;

	const longEdgeScale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
	const pixelScale = totalPixels > maxPixels ? Math.sqrt(maxPixels / totalPixels) : 1;

	return Math.min(longEdgeScale, pixelScale);
}

type Size = {width: number; height: number};

/** The size a screenshot is sent at. */
function getImageSize({width, height}: Size): Size {
	const scale = getSizeToApiScale(width, height);
	return {width: Math.floor(width * scale), height: Math.floor(height * scale)};
}

/**
 * The size of the last screenshot, which is what Claude's coordinates refer to.
 *
 * This can't be worked out from the logical screen size: a Retina screen is captured at twice that,
 * so the screenshot can be shrunk even when the logical size is within the limits.
 */
let lastImageSize: Size | undefined;

/**
 * Get how many logical screen pixels one screenshot pixel covers, across and down.
 */
async function getImageToLogicalScale(): Promise<{x: number; y: number}> {
	if (!lastImageSize) {
		// No screenshot yet, e.g. because the server restarted. Use the size one would have.
		const image = await grabScreen();
		lastImageSize = getImageSize({width: image.getWidth(), height: image.getHeight()});
	}

	return {
		x: await screen.width() / lastImageSize.width,
		y: await screen.height() / lastImageSize.height,
	};
}

/**
 * Scale a coordinate from screenshot space to logical screen space, and check it's on the screen.
 */
async function toLogicalCoordinate(coordinate: [number, number]): Promise<[number, number]> {
	const scale = await getImageToLogicalScale();
	const x = Math.round(coordinate[0] * scale.x);
	const y = Math.round(coordinate[1] * scale.y);

	const [width, height] = [await screen.width(), await screen.height()];
	if (x < 0 || x >= width || y < 0 || y >= height) {
		throw new Error(`Coordinates (${x}, ${y}) are outside display bounds of ${width}x${height}`);
	}

	return [x, y];
}

// Clients show Claude tool descriptions, but not always server instructions. So this goes on get_screenshot, which every task needs.
const generalAdvice = `Use a mouse and keyboard to interact with a computer, and take screenshots.
* This is an interface to a desktop GUI. You do not have access to a terminal or applications menu. You must click on desktop icons to start applications.
* If you see boxes with two letters in them, typing these letters will click that element. Use this instead of other shortcuts or clicking, where possible.
* Screenshots are taken immediately, and don't wait for your last action to finish. After an action that can take time, like opening an app, loading a page or submitting a form, wait a second or two before taking a screenshot if you're able to. If the screen still looks unchanged or half-loaded, take another screenshot.
* If an action seems to have had no effect, take another screenshot before repeating it. The first screenshot may have been too early, and repeating an action that did work can undo it, e.g. by unticking a checkbox you just ticked.
* Whenever you intend to move the cursor to click on an element like an icon, you should consult a screenshot to determine the coordinates of the element before moving the cursor.
* If you tried clicking on a program or link but it failed to load, even after waiting, try adjusting your cursor position so that the tip of the cursor visually falls on the element that you want to click.
* Make sure to click any buttons, links, icons, etc with the cursor tip in the center of the element. Don't click boxes on their edges unless asked.

Window focus:
* On macOS, clicking on a window that is not focused (e.g. behind another application) may only bring that window to the front without triggering the actual click on the element. If your click doesn't seem to have had an effect, take a screenshot to verify and click again — the window should now be focused and the second click will register.`;

const coordinateSchema = z
	.array(z.number())
	.length(2)
	.describe('(x, y): The x (pixels from the left edge) and y (pixels from the top edge) coordinates');

const clickInput = z.object({
	coordinate: coordinateSchema.optional().describe('(x, y): Where to click. Defaults to the current cursor position'),
}).strict();

// The schema makes sure there are two numbers, but its type is number[]
async function moveTo(coordinate: number[]): Promise<void> {
	const [x, y] = await toLogicalCoordinate(coordinate as [number, number]);
	await mouse.setPosition(new Point(x, y));
}

const readOnly = {readOnlyHint: true};
const notReadOnly = {readOnlyHint: false};

export function registerComputer(server: McpServer): void {
	server.registerTool(
		'get_screenshot',
		{
			title: 'Take Screenshot',
			description: `Take a screenshot of the screen.\n\n${generalAdvice}`,
			inputSchema: z.object({}).strict(),
			annotations: readOnly,
		},
		async () => {
			// Capture the entire screen (may be at Retina resolution)
			const image = await grabScreen();

			// Then resize to fit within API limits
			const size = getImageSize({width: image.getWidth(), height: image.getHeight()});
			if (size.width < image.getWidth()) {
				image.resize(size.width, size.height);
			}

			lastImageSize = size;

			// Get PNG buffer from Jimp
			const pngBuffer = await image.getBufferAsync('image/png');

			// Compress PNG using sharp, to fit size limits
			const optimizedBuffer = await sharp(pngBuffer)
				.png({quality: 80, compressionLevel: 9})
				.toBuffer();

			// Convert optimized buffer to base64
			const base64Data = optimizedBuffer.toString('base64');

			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							// Report the image dimensions - Claude should use coordinates within this space
							// These may differ from the actual display due to scaling for API limits
							image_width: image.getWidth(),
							image_height: image.getHeight(),
						}),
					},
					{
						type: 'image',
						data: base64Data,
						mimeType: 'image/png',
					},
				],
			};
		},
	);

	server.registerTool(
		'get_cursor_position',
		{
			title: 'Get Cursor Position',
			description: 'Get the current (x, y) pixel coordinate of the cursor on the screen.',
			inputSchema: z.object({}).strict(),
			annotations: readOnly,
		},
		async () => {
			const pos = await mouse.getPosition();
			const scale = await getImageToLogicalScale();
			// Return coordinates in API image space (scaled down from logical)
			// so Claude can correlate with what it sees in screenshots
			return jsonResult({
				x: Math.round(pos.x / scale.x),
				y: Math.round(pos.y / scale.y),
			});
		},
	);

	server.registerTool(
		'key',
		{
			title: 'Press Key',
			description: 'Press a key or key-combination on the keyboard.',
			inputSchema: z.object({
				text: z.string().min(1).describe('Key or key-combination to press, e.g. "Return" or "ctrl+c"'),
			}).strict(),
			annotations: notReadOnly,
		},
		async ({text}) => {
			const keys = toKeys(text);
			await keyboard.pressKey(...keys);
			await keyboard.releaseKey(...keys);
			return jsonResult({ok: true});
		},
	);

	server.registerTool(
		'type',
		{
			title: 'Type Text',
			description: 'Type a string of text on the keyboard.',
			inputSchema: z.object({
				text: z.string().min(1).describe('Text to type'),
			}).strict(),
			annotations: notReadOnly,
		},
		async ({text}) => {
			if (process.platform === 'linux' && hasXdotool()) {
				xdotoolType(text);
			} else {
				await keyboard.type(text);
			}

			return jsonResult({ok: true});
		},
	);

	server.registerTool(
		'mouse_move',
		{
			title: 'Move Mouse',
			description: 'Move the cursor to a specified (x, y) pixel coordinate on the screen.',
			inputSchema: z.object({coordinate: coordinateSchema}).strict(),
			annotations: notReadOnly,
		},
		async ({coordinate}) => {
			await moveTo(coordinate);
			return jsonResult({ok: true});
		},
	);

	const clicks = [
		{
			name: 'left_click', title: 'Left Click', verb: 'Click the left mouse button', click: async () => mouse.leftClick(),
		},
		{
			name: 'right_click', title: 'Right Click', verb: 'Click the right mouse button', click: async () => mouse.rightClick(),
		},
		{
			name: 'middle_click', title: 'Middle Click', verb: 'Click the middle mouse button', click: async () => mouse.click(Button.MIDDLE),
		},
		{
			name: 'double_click', title: 'Double Click', verb: 'Double-click the left mouse button', click: async () => mouse.doubleClick(Button.LEFT),
		},
	];
	for (const {name, title, verb, click} of clicks) {
		server.registerTool(
			name,
			{
				title,
				description: `${verb}. If coordinate is provided, moves to that position first.`,
				inputSchema: clickInput,
				annotations: notReadOnly,
			},
			async ({coordinate}) => {
				if (coordinate) {
					await moveTo(coordinate);
				}

				await click();
				return jsonResult({ok: true});
			},
		);
	}

	server.registerTool(
		'left_click_drag',
		{
			title: 'Drag',
			description: 'Click and drag the cursor from start_coordinate to coordinate.',
			inputSchema: z.object({
				start_coordinate: coordinateSchema.describe('(x, y): Where to start the drag'),
				coordinate: coordinateSchema.describe('(x, y): Where to end the drag'),
			}).strict(),
			annotations: notReadOnly,
		},
		async ({start_coordinate: startCoordinate, coordinate}) => {
			// Check the end before pressing the button, so a bad coordinate can't leave it held down
			const [x, y] = await toLogicalCoordinate(coordinate as [number, number]);
			await moveTo(startCoordinate);

			// Move there in small steps. If the cursor jumps, some apps don't see a drag.
			await mouse.drag(straightTo(new Point(x, y)));
			return jsonResult({ok: true});
		},
	);

	server.registerTool(
		'scroll',
		{
			title: 'Scroll',
			description: 'Scroll the screen in a specified direction. Moves to the coordinate first.',
			inputSchema: z.object({
				coordinate: coordinateSchema,
				direction: z.enum(['up', 'down', 'left', 'right']),
				amount: z.number().int().positive().default(300).describe('Pixels to scroll'),
			}).strict(),
			annotations: notReadOnly,
		},
		async ({coordinate, direction, amount}) => {
			await moveTo(coordinate);

			// On Linux nut.js counts wheel clicks instead of pixels. One click is worth about 120 pixels.
			const distance = process.platform === 'linux' ? Math.max(1, Math.round(amount / 120)) : amount;

			// nut.js has left and right the wrong way round.
			switch (direction) {
				case 'up':
					await mouse.scrollUp(distance);
					break;
				case 'down':
					await mouse.scrollDown(distance);
					break;
				case 'left':
					await mouse.scrollRight(distance);
					break;
				case 'right':
					await mouse.scrollLeft(distance);
					break;
			}

			return jsonResult({ok: true});
		},
	);
}
