import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import sharp from 'sharp';
import {
	afterEach, beforeEach, describe, expect, test,
} from 'vitest';
import {Desktop} from './desktop.ts';

let desktop: Desktop;
let client: Client;

beforeEach(async () => {
	desktop = new Desktop();
	await desktop.start();
	client = await desktop.connect();
});

afterEach(async () => {
	await client.close();
	await desktop.stop();
});

async function computer(action: string, args: {coordinate?: [number, number]; text?: string} = {}): Promise<CallToolResult['content']> {
	const result = await client.callTool({name: 'computer', arguments: {action, ...args}}) as CallToolResult;
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
	return result.content;
}

async function screenshot(): Promise<Buffer> {
	const image = (await computer('get_screenshot')).find((block) => block.type === 'image');
	return Buffer.from(image!.data, 'base64');
}

/**
 * Compare a screenshot with the saved one. Up to 0.5% of the pixels may differ, so a font or
 * theme update doesn't fail the test but a missing window does. Set UPDATE_SCREENS=1 to save new ones.
 */
async function expectScreen(name: string): Promise<void> {
	const actual = await screenshot();
	const file = fileURLToPath(new URL(`screens/${name}.png`, import.meta.url));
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

describe('screenshots', () => {
	test('a bare desktop', async () => {
		await expectScreen('desktop');
	});

	test('are solid, with no see-through pixels', async () => {
		expect((await sharp(await screenshot()).stats()).isOpaque).toBe(true);
	});

	test('a terminal', async () => {
		await desktop.open('xterm -geometry 80x24+400+300 -e "echo The quick brown fox; sleep 60"', '--class xterm');
		await expectScreen('terminal');
	});

	test('Firefox on a local page', async () => {
		await desktop.open('firefox-esr http://localhost:8000/', '--class firefox-esr');
		await desktop.waitFor('grep -q shown /tmp/site.jsonl');
		await sleep(1000);
		await expectScreen('firefox');
	});

	test('a settings dialog', async () => {
		await desktop.open('mousepad --preferences', '--name Preferences');
		await expectScreen('settings');
	});
});

describe('actions', () => {
	test('mouse_move puts the cursor where it was told', async () => {
		for (const coordinate of [[0, 0], [732, 411], [1463, 822]] as [number, number][]) {
			// eslint-disable-next-line no-await-in-loop
			await computer('mouse_move', {coordinate});
			// eslint-disable-next-line no-await-in-loop
			const [position] = await computer('get_cursor_position');
			const {x, y} = JSON.parse(position!.type === 'text' ? position!.text : '') as {x: number; y: number};
			expect([x, y]).toEqual(coordinate);
		}
	});

	test('type and key land in the terminal', async () => {
		await desktop.open('xterm -geometry 80x24+400+300', '--class xterm');
		const text = 'echo "Tabs; colons: & CAPS" > /tmp/typed';
		await computer('type', {text});
		await expectScreen('typed');
		await computer('key', {text: 'Return'});
		await desktop.waitFor('test -s /tmp/typed');
		expect(await desktop.sh('cat /tmp/typed')).toBe('Tabs; colons: & CAPS');
	});

	test('double_click opens a desktop icon', async () => {
		await computer('double_click', {coordinate: [46, 40]});
		await desktop.waitFor('xdotool search --onlyvisible --class galculator');
	});

	test('left_click_drag moves a window', async () => {
		await desktop.open('xterm -geometry 80x24+400+300', '--class xterm');
		const position = async () => desktop.sh('xdotool search --onlyvisible --class xterm getwindowgeometry | grep Position');
		const before = await position();
		await computer('mouse_move', {coordinate: [420, 233]});
		await computer('left_click_drag', {coordinate: [620, 333]});
		expect(await position()).not.toBe(before);
	});

	test('left_click_drag drops a file into a folder', async () => {
		await desktop.sh('mkdir -p /tmp/files/Folder && touch /tmp/files/note.txt');
		await desktop.open('pcmanfm /tmp/files', '--name ^files$');
		await desktop.sh('xdotool search --onlyvisible --name ^files$ windowmove 100 100 windowsize 900 600');
		await sleep(1000);
		await computer('mouse_move', {coordinate: [321, 172]});
		await computer('left_click_drag', {coordinate: [237, 172]});
		await desktop.waitFor('test -e /tmp/files/Folder/note.txt', 5);
	});

	test('scroll goes the right way, about as far as it was told', async () => {
		await desktop.sh('echo "<title>0,0</title><p style=width:9999px;height:9999px><script>onscroll = () => { document.title = [scrollX, scrollY]; }</script>" > /tmp/big.html');
		await desktop.open('firefox-esr file:///tmp/big.html', '--name ^0,0');
		const scroll = async (text: string) => {
			await computer('scroll', {coordinate: [732, 500], text});
			await sleep(1000);
			return (await desktop.sh('xdotool search --onlyvisible --name "Mozilla Firefox" getwindowname')).split(' ')[0]!.split(',').map(Number) as [number, number];
		};

		const [, down] = await scroll('down:600');
		expect(down).toBeGreaterThan(300);
		expect(down).toBeLessThan(1200);
		expect((await scroll('up:300'))[1]).toBeLessThan(down);
		const [right] = await scroll('right:600');
		expect(right).toBeGreaterThan(0);
		expect((await scroll('left:300'))[0]).toBeLessThan(right);
	});
});
