import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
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
import {isDeepStrictEqual} from 'node:util';
import Jimp from 'jimp';
import sharp from 'sharp';
import {listDisplays, screencapture, type Display} from '../utils/displays.js';
import {toKeys} from '../utils/xdotoolStringToKeys.js';
import {jsonResult} from '../utils/response.js';

/**
 * Read a PNG. Jimp can do this too, but its PNG library doesn't work on Node 27.
 */
async function readPng(png: Buffer): Promise<Jimp> {
	const {data, info: {width, height}} = await sharp(png).ensureAlpha().raw().toBuffer({resolveWithObject: true});
	return new Jimp({data, width, height});
}

/**
 * Grab the primary display, or on Linux the whole desktop. Falls back to the macOS `screencapture` CLI
 * if nut-js fails (e.g. on macOS 26+ where CGDisplayCreateImageForRect was removed).
 */
async function grabScreen(): Promise<ReturnType<typeof imageToJimp>> {
	try {
		// The fourth byte of a pixel isn't always alpha (X11 leaves it undefined), so ignore it.
		return imageToJimp(await screen.grab()).opaque();
	} catch {
		// Fallback: use screencapture CLI (macOS only)
		return readPng(screencapture());
	}
}

/**
 * What nut.js calls the screen: the primary display, or on Linux the whole desktop.
 */
async function getMainScreen(): Promise<Display> {
	return {
		id: 'main', name: 'main', x: 0, y: 0, width: await screen.width(), height: await screen.height(), primary: true,
	};
}

async function getDisplays(): Promise<Display[]> {
	const displays = await listDisplays();
	return displays.length > 0 ? displays : [await getMainScreen()];
}

/**
 * Get the display with this id, or the primary one.
 */
async function getDisplay(id?: string): Promise<Display> {
	// Listing displays takes a while on macOS, and we don't need to if we want the primary one
	if (id === undefined && process.platform !== 'linux') {
		return getMainScreen();
	}

	const display = (await getDisplays()).find((display) => id === undefined ? display.primary : display.id === id);
	if (!display) {
		throw new Error(`There's no display with the id "${id}". Use list_displays to get the ids.`);
	}

	return display;
}

/**
 * Grab one display (may be at Retina resolution).
 */
async function grabDisplay({x, y, width, height, primary}: Display): Promise<Jimp> {
	if (process.platform === 'darwin') {
		return primary ? grabScreen() : readPng(screencapture(`-R${x},${y},${width},${height}`));
	}

	const image = await grabScreen();
	const isWholeScreen = width === await screen.width() && height === await screen.height();
	return isWholeScreen ? image : image.crop(x, y, width, height);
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

// Models shrink images over their limits, and may then give coordinates in the shrunk image. We can't
// see that happen, so we shrink screenshots to fit first, report the size we sent, and scale the
// model's coordinates back up to logical screen coordinates.
//
// Limits and token costs differ between models, and we don't know which one is calling. The default is
// small enough for all the ones we checked (Claude, GPT, Gemini and Qwen), and models can ask for more.
const defaultMaxLongEdge = 1280;
const biggestMaxLongEdge = 2576;

// Claude also limits the number of 28x28 pixel patches. Without this, a big 16:10 screenshot would be
// within its long edge limit but still get shrunk. Models before Claude 4.7 have the smaller limits.
// See: https://platform.claude.com/docs/en/build-with-claude/vision#evaluate-image-size
const patchSize = 28;
const getMaxPatches = (maxLongEdge: number) => maxLongEdge <= 1568 ? 1568 : 4784;

type Size = {width: number; height: number};

/**
 * The size to send a screenshot at: the biggest with the same shape that fits the limits.
 */
function getImageSize({width, height}: Size, maxLongEdge: number): Size {
	const patches = (pixels: number) => Math.ceil(pixels / patchSize);
	const fits = (size: Size) => patches(size.width) * patches(size.height) <= getMaxPatches(maxLongEdge);
	const longEdge = Math.max(width, height);
	const withLongEdge = (pixels: number): Size => ({
		width: Math.max(1, Math.round(width * pixels / longEdge)),
		height: Math.max(1, Math.round(height * pixels / longEdge)),
	});

	let pixels = Math.min(longEdge, maxLongEdge);
	while (pixels > 1 && !fits(withLongEdge(pixels))) {
		pixels -= 1;
	}

	return withLongEdge(pixels);
}

/**
 * The last screenshot, which is what Claude's coordinates refer to.
 *
 * Its size can't be worked out from the logical size of the display: a Retina display is captured at
 * twice that, so the screenshot can be shrunk even when the logical size is within the limits.
 */
let lastScreenshot: {size: Size; display: Display; displayId?: string | undefined} | undefined;

async function getLastScreenshot(): Promise<{size: Size; display: Display}> {
	if (!lastScreenshot) {
		// No screenshot yet, e.g. because the server restarted. Use the size and display one would have.
		const display = await getDisplay();
		const image = await grabDisplay(display);
		lastScreenshot = {size: getImageSize({width: image.getWidth(), height: image.getHeight()}, defaultMaxLongEdge), display};
		return lastScreenshot;
	}

	const display = await getDisplay(lastScreenshot.displayId).catch(() => undefined);
	if (!isDeepStrictEqual(display, lastScreenshot.display)) {
		throw new Error('The display in the last screenshot was unplugged, moved or resized, so its coordinates could now be somewhere else. Take another screenshot first.');
	}

	return lastScreenshot;
}

/**
 * Get how many logical screen pixels one screenshot pixel covers, across and down.
 */
const getImageToLogicalScale = ({size, display}: {size: Size; display: Display}) => ({
	x: display.width / size.width,
	y: display.height / size.height,
});

/**
 * Turn a coordinate in the last screenshot into where that is on the desktop, and check it's on the display.
 */
async function toLogicalCoordinate(coordinate: [number, number]): Promise<[number, number]> {
	const last = await getLastScreenshot();
	const scale = getImageToLogicalScale(last);
	const x = Math.round(coordinate[0] * scale.x);
	const y = Math.round(coordinate[1] * scale.y);

	const {display} = last;
	if (x < 0 || x >= display.width || y < 0 || y >= display.height) {
		throw new Error(`Coordinates (${x}, ${y}) are outside display bounds of ${display.width}x${display.height}`);
	}

	return [display.x + x, display.y + y];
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

/** Return an image, with some details about it. */
async function imageResult(image: Jimp, details: Record<string, unknown>): Promise<CallToolResult> {
	// Compress PNG using sharp, to fit size limits
	const png = await sharp(await image.getBufferAsync('image/png'))
		.png({quality: 80, compressionLevel: 9})
		.toBuffer();

	return {
		content: [
			{type: 'text', text: JSON.stringify(details)},
			{type: 'image', data: png.toString('base64'), mimeType: 'image/png'},
		],
	};
}

export function registerComputer(server: McpServer): void {
	server.registerTool(
		'get_screenshot',
		{
			title: 'Take Screenshot',
			description: `Take a screenshot of the screen.\n\nIf there are several displays, this shows the primary one. To use another, get its id from list_displays and pass it as display. Coordinates for other tools then refer to that display, until the next screenshot.\n\nBy default it's shrunk to ${defaultMaxLongEdge} pixels on its long edge, which is enough for most things. To read small text or click something small, use zoom to look closer. If there's a lot of small text, take another with a bigger max_long_edge.\n\n${generalAdvice}`,
			inputSchema: z.object({
				max_long_edge: z.number().int().min(256).max(biggestMaxLongEdge).default(defaultMaxLongEdge).describe('The most pixels the longer side of the screenshot can have. Bigger screenshots can cost more tokens.'),
				display: z.string().optional().describe('The id of the display to show, from list_displays. Defaults to the primary display'),
			}).strict(),
			annotations: readOnly,
		},
		async ({max_long_edge: maxLongEdge, display: displayId}) => {
			// Capture the entire display (may be at Retina resolution)
			const display = await getDisplay(displayId);
			const image = await grabDisplay(display);

			// Then resize to fit within API limits
			const size = getImageSize({width: image.getWidth(), height: image.getHeight()}, maxLongEdge);
			if (size.width < image.getWidth()) {
				image.resize(size.width, size.height);
			}

			lastScreenshot = {size, display, displayId};

			// Report the image dimensions - Claude should use coordinates within this space
			// These may differ from the actual display due to scaling for API limits
			return imageResult(image, {image_width: size.width, image_height: size.height});
		},
	);

	server.registerTool(
		'list_displays',
		{
			title: 'List Displays',
			description: 'List the displays, with where each one is on the desktop. Use this to find something that isn\'t on the primary display, by passing another display\'s id to get_screenshot.',
			inputSchema: z.object({}).strict(),
			annotations: readOnly,
		},
		async () => jsonResult({displays: await getDisplays()}),
	);

	server.registerTool(
		'zoom',
		{
			title: 'Zoom',
			description: 'Look closely at part of the screen, e.g. to read small text. This only returns a picture: nothing on the screen changes, and coordinates for other tools still refer to the last get_screenshot, not the zoomed picture.',
			inputSchema: z.object({
				region: z.array(z.number().nonnegative()).length(4).describe('[x0, y0, x1, y1]: The top-left and bottom-right corners of the area to look at, in pixels of the last get_screenshot'),
			}).strict(),
			annotations: readOnly,
		},
		async ({region}) => {
			const [x0, y0, x1, y1] = region as [number, number, number, number];
			const {size: frame, display} = await getLastScreenshot();
			const image = await grabDisplay(display);
			if (x0 >= x1 || y0 >= y1 || x1 > frame.width || y1 > frame.height) {
				throw new Error(`Region [${region.join(', ')}] must have x0 < x1 and y0 < y1, and be within the ${frame.width}x${frame.height} screenshot`);
			}

			// Crop the full-resolution capture, then fit it in the size of a screenshot so it's within the same limits
			const scale = {x: image.getWidth() / frame.width, y: image.getHeight() / frame.height};
			const left = Math.floor(x0 * scale.x);
			const top = Math.floor(y0 * scale.y);
			image.crop(left, top, Math.ceil(x1 * scale.x) - left, Math.ceil(y1 * scale.y) - top);
			image.scaleToFit(frame.width, frame.height);

			return imageResult(image, {zoomed_region: region, note: 'Coordinates for other tools still refer to the last get_screenshot, not this picture.'});
		},
	);

	server.registerTool(
		'get_cursor_position',
		{
			title: 'Get Cursor Position',
			description: 'Get the current (x, y) pixel coordinate of the cursor in the last screenshot.',
			inputSchema: z.object({}).strict(),
			annotations: readOnly,
		},
		async () => {
			const pos = await mouse.getPosition();
			const last = await getLastScreenshot();
			const scale = getImageToLogicalScale(last);
			const [x, y] = [pos.x - last.display.x, pos.y - last.display.y];
			const isOnDisplay = x >= 0 && x < last.display.width && y >= 0 && y < last.display.height;
			// Return coordinates in API image space (scaled down from logical)
			// so Claude can correlate with what it sees in screenshots
			return jsonResult({
				x: Math.round(x / scale.x),
				y: Math.round(y / scale.y),
				...(!isOnDisplay && {note: 'The cursor is on a different display from the last screenshot.'}),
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
