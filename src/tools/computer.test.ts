import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import type * as NutJs from '@nut-tree-fork/nut-js';
import {mouse, screen} from '@nut-tree-fork/nut-js';
import Jimp from 'jimp';
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import sharp from 'sharp';
import {
	afterEach, beforeEach, describe, expect, test, vi,
} from 'vitest';

vi.mock('node:child_process', () => ({execFileSync: vi.fn()}));

vi.mock('@nut-tree-fork/nut-js', async (importOriginal) => ({
	...await importOriginal<typeof NutJs>(),
	imageToJimp: (image: Jimp) => image,
	mouse: {config: {}, setPosition: vi.fn(), getPosition: vi.fn()},
	screen: {width: vi.fn(), height: vi.fn(), grab: vi.fn()},
}));

// Makes nut.js look at the size of the desktop again
const {setXDisplayName} = vi.hoisted(() => ({setXDisplayName: vi.fn()}));
vi.mock('@nut-tree-fork/libnut-linux', () => ({default: {setXDisplayName}}));

// Resizing a 4K screenshot can take a few seconds on a busy machine
vi.setConfig({testTimeout: 30_000});

let client: Client;

/** Pretend to have a screen that is captured at `density` times its logical size. */
function setScreen(width: number, height: number, density: number): void {
	vi.mocked(screen.width).mockResolvedValue(width);
	vi.mocked(screen.height).mockResolvedValue(height);
	vi.mocked(screen.grab).mockImplementation(async () => new Jimp(width * density, height * density) as never);
}

async function callTool(name: string, args: Record<string, unknown> = {}): Promise<Record<string, number>> {
	const result = await client.callTool({name, arguments: args}) as CallToolResult;
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
	const [block] = result.content;
	return JSON.parse(block!.type === 'text' ? block!.text : '') as Record<string, number>;
}

beforeEach(async () => {
	// The server remembers the last screenshot, so start each test with a new one
	vi.resetModules();
	vi.clearAllMocks();
	vi.mocked(execFileSync).mockImplementation((command) => {
		throw new Error(`${command} isn't installed`);
	});
	const {createServer} = await import('../index.js');
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	client = new Client({name: 'test', version: '1.0.0'});
	await Promise.all([createServer().connect(serverTransport), client.connect(clientTransport)]);
});

test.each([
	[1024, 768, {}, 1024, 768],
	[1920, 1080, {}, 1280, 720],
	[3840, 2160, {}, 1280, 720],
	[1920, 1080, {max_long_edge: 2576}, 1920, 1080],
	// The rest are from Claude's docs, or have to fit its patch limit
	[3840, 2160, {max_long_edge: 2576}, 2576, 1449],
	[1920, 1080, {max_long_edge: 1568}, 1456, 819],
	[1075, 1520, {max_long_edge: 1568}, 924, 1307],
	[5120, 1080, {max_long_edge: 2576}, 2576, 543],
])('a %ix%i screen with %o gives a %ix%i screenshot', async (width, height, args, imageWidth, imageHeight) => {
	setScreen(width, height, 1);
	expect(await callTool('get_screenshot', args)).toEqual({image_width: imageWidth, image_height: imageHeight});
});

test('clicks follow the size of the last screenshot', async () => {
	setScreen(1920, 1080, 2);
	for (const args of [{max_long_edge: 1568}, {max_long_edge: 2576}, {}]) {
		// eslint-disable-next-line no-await-in-loop
		const image = await callTool('get_screenshot', args);
		// eslint-disable-next-line no-await-in-loop
		await callTool('mouse_move', {coordinate: [image.image_width! / 4, image.image_height! / 4]});
		expect(mouse.setPosition).toHaveBeenLastCalledWith({x: 480, y: 270});
	}
});

describe('zoom', () => {
	/** Zoom, and return the picture's size and the colour in its middle. */
	const zoom = async (region: number[]) => {
		const result = await client.callTool({name: 'zoom', arguments: {region}}) as CallToolResult;
		const block = result.content.find((block) => block.type === 'image');
		const {data, info: {width, height, channels}} = await sharp(Buffer.from(block!.data, 'base64')).raw().toBuffer({resolveWithObject: true});
		const middle = ((Math.floor(height / 2) * width) + Math.floor(width / 2)) * channels;
		return {width, height, colour: [...data.subarray(middle, middle + 3)]};
	};

	beforeEach(() => {
		// A black Retina screen with a red square around (1650, 870)
		setScreen(1920, 1080, 2);
		vi.mocked(screen.grab).mockImplementation(async () => new Jimp(3840, 2160, 0x000000FF)
			.composite(new Jimp(20, 20, 0xFF0000FF), 3290, 1730) as never);
	});

	test.each([1280, 2576])('shows the right part of the screen, after a screenshot of %i pixels', async (maxLongEdge) => {
		const {image_width: width} = await callTool('get_screenshot', {max_long_edge: maxLongEdge});
		const [x, y] = [1650, 870].map((position) => position * width! / 1920) as [number, number];
		const picture = await zoom([x - 16, y - 9, x + 16, y + 9]);
		expect(picture.colour).toEqual([255, 0, 0]);
		// It fills the size of the screenshot
		expect(picture.width).toBeGreaterThan(width! * 0.95);
		expect(picture.width).toBeLessThanOrEqual(width!);
	});

	test('keeps the shape of the region', async () => {
		await callTool('get_screenshot');
		const {width, height} = await zoom([100, 100, 200, 500]);
		expect(height).toBe(720);
		expect(width).toBe(180);
	});

	test('doesn\'t change where clicks go', async () => {
		await callTool('get_screenshot');
		await zoom([0, 0, 100, 100]);
		await callTool('mouse_move', {coordinate: [640, 360]});
		expect(mouse.setPosition).toHaveBeenLastCalledWith({x: 960, y: 540});
	});

	test.each([[[200, 100, 100, 200]], [[100, 100, 100, 200]], [[0, 0, 1281, 720]]])('rejects %o', async (region) => {
		await callTool('get_screenshot');
		expect((await client.callTool({name: 'zoom', arguments: {region}})).isError).toBe(true);
	});
});

describe.each([
	['a small screen', 1280, 720, 1],
	['a big screen', 1920, 1080, 1],
	['a small Retina screen', 1280, 800, 2],
	['a big Retina screen', 1920, 1080, 2],
])('on %s', (_, width, height, density) => {
	beforeEach(() => {
		setScreen(width, height, density);
	});

	test.each([true, false])('the middle of the screenshot is the middle of the screen (screenshot first: %s)', async (screenshotFirst) => {
		const size = async () => callTool('get_screenshot');
		let image = screenshotFirst ? await size() : undefined;
		vi.mocked(mouse.getPosition).mockResolvedValue({x: width / 2, y: height / 2});
		const cursor = await callTool('get_cursor_position');
		image ??= await size();
		expect(Math.abs(cursor.x! - (image.image_width! / 2))).toBeLessThanOrEqual(1);
		expect(Math.abs(cursor.y! - (image.image_height! / 2))).toBeLessThanOrEqual(1);

		await callTool('mouse_move', {coordinate: [image.image_width! / 2, image.image_height! / 2]});
		expect(mouse.setPosition).toHaveBeenCalledWith({x: width / 2, y: height / 2});
	});
});

describe.each(['linux', 'darwin'] as const)('with several displays on %s', (platform) => {
	type Monitor = {name: string; x: number; y: number; width: number; height: number; density: number; colour: number};
	const main = {
		name: 'main', x: 0, y: 0, width: 1280, height: 720, density: 1, colour: 0xFF0000FF,
	};
	const tall = {
		name: 'tall', x: 1280, y: -400, width: 1080, height: 1920, density: 1, colour: 0x00FF00FF,
	};
	const left = {
		name: 'left', x: -1280, y: 100, width: 1280, height: 720, density: 1, colour: 0x0000FFFF,
	};
	if (platform === 'linux') {
		// X11 starts counting at the top left of the whole desktop, so nothing is negative
		for (const monitor of [main, tall, left]) {
			monitor.x += 1280;
			monitor.y += 400;
		}
	} else {
		main.density = 2;
	}

	const paint = ({width, height, density, colour}: Monitor) => new Jimp(width * density, height * density, colour);

	/** Pretend to have these monitors, with the primary one first. */
	async function setMonitors(...monitors: Monitor[]): Promise<void> {
		const [first] = monitors as [Monitor];
		if (platform === 'linux') {
			// X11 has one big screen, with every monitor on it. nut.js doesn't see it change until it connects again.
			const desktop = new Jimp(Math.max(...monitors.map(({x, width}) => x + width)), Math.max(...monitors.map(({y, height}) => y + height)));
			for (const monitor of monitors) {
				desktop.composite(paint(monitor), monitor.x, monitor.y);
			}

			setXDisplayName.mockImplementation(() => {
				setScreen(desktop.getWidth(), desktop.getHeight(), 1);
				vi.mocked(screen.grab).mockImplementation(async () => desktop.clone() as never);
			});
			vi.mocked(execFileSync).mockImplementation(() => [
				`Monitors: ${monitors.length}`,
				// Monitors aren't always listed with the primary one first
				...monitors.map(({name, x, y, width, height}, index) => ` ${index}: +${name === first.name ? '*' : ''}${name} ${width}/527x${height}/296+${x}+${y}  ${name}`).reverse(),
			].join('\n'));
			return;
		}

		setScreen(first.width, first.height, first.density);
		vi.mocked(screen.grab).mockImplementation(async () => paint(first) as never);
		const pictures = await Promise.all(monitors.map(async (monitor) => paint(monitor).getBufferAsync('image/png')));
		vi.mocked(execFileSync).mockImplementation((command, args) => {
			if (command === 'osascript') {
				return JSON.stringify(monitors.map(({name, x, y, width, height}, index) => ({
					id: index + 1, name, frame: {origin: {x, y: first.height - y - height}, size: {width, height}},
				})));
			}

			const index = monitors.findIndex(({x, y, width, height}) => args![1] === `-R${x},${y},${width},${height}`);
			writeFileSync(args!.at(-1)!, pictures[index]!);
			return '';
		});
	}

	const getId = async (name: string) => {
		const {displays} = await callTool('list_displays') as unknown as {displays: {id: string; name: string}[]};
		return displays.find((display) => display.name === name)!.id;
	};

	/** Take a screenshot, and return its size and colour. */
	const look = async (args = {}) => {
		const result = await client.callTool({name: 'get_screenshot', arguments: args}) as CallToolResult;
		expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
		const block = result.content.find((block) => block.type === 'image');
		const {data, info: {width, height}} = await sharp(Buffer.from(block!.data, 'base64')).raw().toBuffer({resolveWithObject: true});
		return {width, height, colour: data.readUIntBE(0, 3)};
	};

	const expectError = async (name: string, args: Record<string, unknown>, message: RegExp) => {
		const result = await client.callTool({name, arguments: args}) as CallToolResult;
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).toMatch(message);
	};

	const {platform: realPlatform} = process;
	beforeEach(async () => {
		Object.defineProperty(process, 'platform', {value: platform});
		await setMonitors(main, tall, left);
	});
	afterEach(() => {
		Object.defineProperty(process, 'platform', {value: realPlatform});
	});

	test('list_displays says where each one is', async () => {
		const {displays} = await callTool('list_displays') as unknown as {displays: Record<string, unknown>[]};
		expect(displays).toHaveLength(3);
		for (const {name, x, y, width, height} of [main, tall, left]) {
			expect(displays).toContainEqual({
				id: expect.any(String), name, x, y, width, height, primary: name === 'main',
			});
		}
	});

	test('a screenshot shows one display, which is the primary one by default', async () => {
		expect(await look()).toEqual({width: 1280, height: 720, colour: 0xFF0000});
		expect(await look({display: await getId('tall')})).toEqual({width: 720, height: 1280, colour: 0x00FF00});
		expect(await look({display: await getId('left')})).toEqual({width: 1280, height: 720, colour: 0x0000FF});
		expect(await look({display: await getId('main')})).toEqual({width: 1280, height: 720, colour: 0xFF0000});
	});

	test('the mouse goes to the display in the last screenshot', async () => {
		for (const [name, coordinate, x, y] of [
			['left', [1279, 0], left.x + 1279, left.y],
			['tall', [360, 640], tall.x + 540, tall.y + 960],
			['main', [640, 360], main.x + 640, main.y + 360],
		] as const) {
			// eslint-disable-next-line no-await-in-loop
			await look({display: await getId(name)});
			// eslint-disable-next-line no-await-in-loop
			await callTool('mouse_move', {coordinate});
			expect(mouse.setPosition).toHaveBeenLastCalledWith({x, y});
			vi.mocked(mouse.getPosition).mockResolvedValue({x, y});
			// eslint-disable-next-line no-await-in-loop
			expect(await callTool('get_cursor_position')).toEqual({x: coordinate[0], y: coordinate[1]});
		}

		await expectError('mouse_move', {coordinate: [1280, 360]}, /outside display bounds/);
	});

	test('get_cursor_position says when the cursor is on another display', async () => {
		vi.mocked(mouse.getPosition).mockResolvedValue({x: main.x + 10, y: main.y + 10});
		await look({display: await getId('left')});
		expect(await callTool('get_cursor_position')).toHaveProperty('note');
	});

	test('zoom looks at the display in the last screenshot', async () => {
		await look({display: await getId('tall')});
		const result = await client.callTool({name: 'zoom', arguments: {region: [0, 0, 72, 128]}}) as CallToolResult;
		const block = result.content.find((block) => block.type === 'image');
		const {channels} = await sharp(Buffer.from(block!.data, 'base64')).stats();
		expect(channels.slice(0, 3).map(({mean}) => mean)).toEqual([0, 255, 0]);
	});

	test('nothing is clicked if the display has gone or moved since the last screenshot', async () => {
		await look({display: await getId('left')});
		await setMonitors(main, tall);
		await expectError('mouse_move', {coordinate: [100, 100]}, /take another screenshot/i);
		await setMonitors(main, tall, {...left, y: left.y + 200});
		await expectError('mouse_move', {coordinate: [100, 100]}, /take another screenshot/i);
		expect(mouse.setPosition).not.toHaveBeenCalled();
	});

	test('a display can be plugged in, resized or unplugged later', async () => {
		await setMonitors(main);
		await look();
		await setMonitors(main, tall);
		expect(await look({display: await getId('tall')})).toEqual({width: 720, height: 1280, colour: 0x00FF00});
		await setMonitors(main, {...tall, width: 1000, height: 1000});
		expect(await look({display: await getId('tall')})).toEqual({width: 1000, height: 1000, colour: 0x00FF00});
		await setMonitors(main);
		expect(await look()).toEqual({width: 1280, height: 720, colour: 0xFF0000});
	});

	test('get_screenshot rejects a display that doesn\'t exist', async () => {
		await expectError('get_screenshot', {display: 'nope'}, /list_displays/);
	});
});
