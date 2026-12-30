import {execFile} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import sharp from 'sharp';
import {
	afterEach, beforeAll, beforeEach, describe, expect, test, vi,
} from 'vitest';

// Tries the server on a Linux desktop in Docker. Runs in CI, or locally with `npm run test:e2e`.
const run = promisify(execFile);
const image = 'computer-use-mcp-desktop';
let container: string;
let client: Client;

/** Run a shell command on the desktop and return what it prints. */
async function sh(script: string): Promise<string> {
	return (await run('docker', ['exec', container, 'bash', '-c', script])).stdout.trim();
}

async function waitFor(script: string): Promise<void> {
	await vi.waitFor(async () => sh(script), {timeout: 30_000, interval: 250});
}

/** Start an app and wait until a window that matches an `xdotool search` shows. */
async function open(command: string, search: string): Promise<void> {
	await run('docker', ['exec', '--detach', container, 'bash', '-c', command]);
	await waitFor(`xdotool search --onlyvisible ${search}`);
	await sleep(1000);
}

async function callTool(name: string, args: Record<string, unknown> = {}): Promise<CallToolResult['content']> {
	const result = await client.callTool({name, arguments: args}) as CallToolResult;
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
	return result.content;
}

async function screenshot(args: Record<string, unknown> = {}): Promise<Buffer> {
	const image = (await callTool('get_screenshot', {max_long_edge: 1920, ...args})).find((block) => block.type === 'image');
	return Buffer.from(image!.data, 'base64');
}

/**
 * Compare a screenshot with the saved one. Up to 0.5% of the pixels may differ, so a font or
 * theme update doesn't fail the test but a missing window does. Set UPDATE_SCREENS=1 to save new ones.
 */
async function expectScreen(name: string): Promise<void> {
	const actual = await screenshot();
	const file = `e2e/screens/${name}.png`;
	if (process.env.UPDATE_SCREENS || !existsSync(file)) {
		expect(process.env.CI, `No saved screen for "${name}"`).toBeFalsy();
		writeFileSync(file, actual);
		return;
	}

	const [saved, seen] = await Promise.all([readFileSync(file), actual].map(async (png) => sharp(png).removeAlpha().raw().toBuffer()));
	expect(seen!.length, 'The screen size changed').toBe(saved!.length);
	let different = 0;
	for (let pixel = 0; pixel < saved!.length; pixel += 3) {
		if ([0, 1, 2].some((channel) => Math.abs(saved![pixel + channel]! - seen![pixel + channel]!) > 32)) {
			different += 1;
		}
	}

	const share = different / (saved!.length / 3);
	if (share > 0.005) {
		writeFileSync(file.replace('.png', '.actual.png'), actual);
	}

	expect(share, `${name}.actual.png shows what the screen looked like`).toBeLessThanOrEqual(0.005);
}

describe.skipIf(!process.env.CI && !process.env.RUN_E2E_TEST)('Linux desktop', {timeout: 60_000}, () => {
	beforeAll(async () => {
		// nut.js has no linux/arm64 build (#16), so an Apple silicon Mac needs the amd64 image too.
		await run('docker', ['build', '--platform', 'linux/amd64', '--file', 'e2e/Dockerfile', '--tag', image, '.']);
	}, 600_000);

	beforeEach(async () => {
		client = new Client({name: 'e2e', version: '1.0.0'});
		container = (await run('docker', ['run', '--platform', 'linux/amd64', '--rm', '--init', '--detach', '--network', 'none', '--shm-size', '256m', image])).stdout.trim();
		await waitFor('xdotool search --onlyvisible --class pcmanfm');
		await client.connect(new StdioClientTransport({command: 'docker', args: ['exec', '--interactive', container, 'node', '/app/dist/main.js'], env: process.env as Record<string, string>}));
		// Coordinates refer to the last screenshot, so take one at the screen's real size
		await screenshot();
	}, 60_000);

	afterEach(async () => {
		await client.close();
		await run('docker', ['rm', '--force', container]);
	});

	describe('screenshots', () => {
		test('a bare desktop', async () => {
			await expectScreen('desktop');
		});

		test('are solid, with no see-through pixels', async () => {
			expect((await sharp(await screenshot()).stats()).isOpaque).toBe(true);
		});

		test('a terminal', async () => {
			await open('xterm -geometry 80x24+400+300 -e "echo The quick brown fox; sleep 60"', '--class xterm');
			await expectScreen('terminal');
		});

		test('Firefox on a local page', async () => {
			await open('firefox-esr file:///page.html', '--name ^0,0');
			await expectScreen('firefox');
		});

		test('a settings dialog', async () => {
			await open('mousepad --preferences', '--name Preferences');
			await expectScreen('settings');
		});
	});

	describe('actions', () => {
		test('mouse_move puts the cursor where it was told', async () => {
			for (const coordinate of [[0, 0], [960, 540], [1919, 1079]] as [number, number][]) {
				// eslint-disable-next-line no-await-in-loop
				await callTool('mouse_move', {coordinate});
				// eslint-disable-next-line no-await-in-loop
				const [position] = await callTool('get_cursor_position');
				const {x, y} = JSON.parse(position!.type === 'text' ? position!.text : '') as {x: number; y: number};
				expect([x, y]).toEqual(coordinate);
			}
		});

		test('type and key land in the terminal', async () => {
			await open('xterm -geometry 80x24+400+300', '--class xterm');
			const text = 'echo "Tabs; colons: & CAPS" > /tmp/typed';
			await callTool('type', {text});
			await expectScreen('typed');
			await callTool('key', {text: 'Return'});
			await waitFor('test -s /tmp/typed');
			expect(await sh('cat /tmp/typed')).toBe('Tabs; colons: & CAPS');
		});

		test('double_click opens a desktop icon', async () => {
			await callTool('double_click', {coordinate: [60, 52]});
			await waitFor('xdotool search --onlyvisible --class galculator');
		});

		test('left_click_drag moves a window', async () => {
			await open('xterm -geometry 80x24+400+300', '--class xterm');
			const position = async () => sh('xdotool search --onlyvisible --class xterm getwindowgeometry | grep Position');
			const before = await position();
			await callTool('left_click_drag', {start_coordinate: [551, 306], coordinate: [813, 437]});
			expect(await position()).not.toBe(before);
		});

		test('left_click_drag drops a file into a folder', async () => {
			await sh('mkdir -p /tmp/files/Folder && touch /tmp/files/note.txt');
			await open('pcmanfm /tmp/files', '--name ^files$');
			await sh('xdotool search --onlyvisible --name ^files$ windowmove 100 100 windowsize 900 600');
			await sleep(1000);
			await callTool('left_click_drag', {start_coordinate: [421, 226], coordinate: [311, 226]});
			await waitFor('test -e /tmp/files/Folder/note.txt');
		});

		test('scroll goes the right way, about as far as it was told', async () => {
			await open('firefox-esr file:///page.html', '--name ^0,0');
			const scroll = async (direction: string, amount: number) => {
				await callTool('scroll', {coordinate: [960, 656], direction, amount});
				await sleep(1000);
				return (await sh('xdotool search --onlyvisible --name "Mozilla Firefox" getwindowname')).split(' ')[0]!.split(',').map(Number) as [number, number];
			};

			const [, down] = await scroll('down', 600);
			expect(down).toBeGreaterThan(300);
			expect(down).toBeLessThan(1200);
			expect((await scroll('up', 300))[1]).toBeLessThan(down);
			const [right] = await scroll('right', 600);
			expect(right).toBeGreaterThan(0);
			expect((await scroll('left', 300))[0]).toBeLessThan(right);
		});
	});

	describe('two displays', () => {
		beforeEach(async () => {
			// Split the screen into a wide display and a tall one, which sits a bit lower
			await sh('xrandr --setmonitor wide 1280/339x720/191+0+0 screen && xrandr --setmonitor tall 640/169x960/254+1280+100 none');
		});

		test('list_displays finds both', async () => {
			const [list] = await callTool('list_displays');
			const {displays} = JSON.parse(list!.type === 'text' ? list!.text : '') as {displays: unknown[]};
			expect(displays).toEqual([
				{
					id: 'wide', name: 'wide', x: 0, y: 0, width: 1280, height: 720, primary: true,
				},
				{
					id: 'tall', name: 'tall', x: 1280, y: 100, width: 640, height: 960, primary: false,
				},
			]);
		});

		test('a screenshot shows one of them', async () => {
			expect(await sharp(await screenshot()).metadata()).toMatchObject({width: 1280, height: 720});
			expect(await sharp(await screenshot({display: 'tall'})).metadata()).toMatchObject({width: 640, height: 960});
		});

		test('clicks, drags and typing land on the one in the last screenshot', async () => {
			await open('xterm -geometry 60x10+1400+300', '--class xterm');
			await screenshot({display: 'tall'});
			await callTool('left_click', {coordinate: [200, 270]});
			await callTool('type', {text: 'echo hello > /tmp/typed'});
			await callTool('key', {text: 'Return'});
			await waitFor('test -s /tmp/typed');

			const position = async () => sh('xdotool search --onlyvisible --class xterm getwindowgeometry | grep Position');
			const before = await position();
			await callTool('left_click_drag', {start_coordinate: [200, 206], coordinate: [200, 606]});
			expect(await position()).not.toBe(before);
			expect(await sh('xdotool getmouselocation')).toContain('x:1480 y:706');
		});

		test('displays can be unplugged and plugged in', async () => {
			await sh('xrandr --delmonitor tall && xrandr --output screen --off --fb 1280x720');
			expect(await sharp(await screenshot()).metadata()).toMatchObject({width: 1280, height: 720});
			await sh('xrandr --fb 1920x1080 && xrandr --setmonitor tall 640/169x960/254+1280+100 none');
			expect(await sharp(await screenshot({display: 'tall'})).metadata()).toMatchObject({width: 640, height: 960});
		});

		test('nothing is clicked if the display has gone', async () => {
			await screenshot({display: 'tall'});
			await sh('xrandr --delmonitor tall');
			const before = await sh('xdotool getmouselocation');
			expect(await client.callTool({name: 'left_click', arguments: {coordinate: [200, 270]}})).toMatchObject({isError: true});
			expect(await sh('xdotool getmouselocation')).toBe(before);
		});
	});
});
