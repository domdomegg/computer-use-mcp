import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import type * as NutJs from '@nut-tree-fork/nut-js';
import {mouse, screen} from '@nut-tree-fork/nut-js';
import Jimp from 'jimp';
import {
	beforeEach, describe, expect, test, vi,
} from 'vitest';

vi.mock('@nut-tree-fork/nut-js', async (importOriginal) => ({
	...await importOriginal<typeof NutJs>(),
	imageToJimp: (image: Jimp) => image,
	mouse: {config: {}, setPosition: vi.fn(), getPosition: vi.fn()},
	screen: {width: vi.fn(), height: vi.fn(), grab: vi.fn()},
}));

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
