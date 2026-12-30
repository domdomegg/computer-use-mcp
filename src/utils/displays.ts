import {execFileSync} from 'node:child_process';
import {readFileSync, unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export type Display = {
	id: string;
	name: string;
	/** Where its top left corner is on the desktop. This is negative if it's left of or above the primary display. */
	x: number;
	y: number;
	/** Logical size, in the same units as the mouse. A Retina display is captured at twice this. */
	width: number;
	height: number;
	primary: boolean;
};

const run = (command: string, args: string[]): string => execFileSync(command, args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']});

// e.g. " 0: +*DP-1 1920/527x1080/296+0+0  DP-1". The * marks the primary monitor, and the number after each slash is in mm.
const xrandrMonitor = /^ *\d+: \+?(\*?)(.+) (\d+)\/\d+x(\d+)\/\d+\+(-?\d+)\+(-?\d+)/gm;

async function listLinuxDisplays(): Promise<Display[]> {
	let output;
	try {
		// Without --current, it asks each output what's connected, which is slow
		output = run('xrandr', ['--current', '--listmonitors']);
	} catch {
		return []; // e.g. xrandr isn't installed
	}

	// nut.js remembers the size the desktop had when it connected to the X server. If a display was plugged in since, it
	// can't capture the new part, and if the desktop got smaller, it crashes. So make it connect again, which is quick.
	const {default: libnut} = await import('@nut-tree-fork/libnut-linux') as unknown as {default: {setXDisplayName: (name: string) => void}};
	libnut.setXDisplayName(process.env.DISPLAY!);

	const displays = [...output.matchAll(xrandrMonitor)].map(([, star, name, width, height, x, y]) => ({
		id: name!, name: name!, x: Number(x), y: Number(y), width: Number(width), height: Number(height), primary: star === '*',
	}));
	// Not every desktop marks a primary monitor
	if (displays[0] && !displays.some(({primary}) => primary)) {
		displays[0].primary = true;
	}

	return displays;
}

type MacScreen = {id: number; name: string; frame: {origin: {x: number; y: number}; size: {width: number; height: number}}};

const macScript = `
ObjC.import('AppKit');
JSON.stringify($.NSScreen.screens.js.map((screen) => ({
	id: screen.deviceDescription.objectForKey('NSScreenNumber').js,
	name: screen.localizedName.js,
	frame: screen.frame,
})));`;

function listMacDisplays(): Display[] {
	const screens = JSON.parse(run('osascript', ['-l', 'JavaScript', '-e', macScript])) as MacScreen[];
	// The first screen is always the primary one. AppKit measures up from its bottom left corner, but the mouse measures down from its top left.
	return screens.map(({id, name, frame: {origin, size}}, index) => ({
		id: String(id), name, x: origin.x, y: screens[0]!.frame.size.height - origin.y - size.height, ...size, primary: index === 0,
	}));
}

/**
 * List the displays, or return an empty list if we can't tell them apart.
 */
export async function listDisplays(): Promise<Display[]> {
	if (process.platform === 'linux') {
		return listLinuxDisplays();
	}

	if (process.platform === 'darwin') {
		return listMacDisplays();
	}

	throw new Error(`Choosing a display isn't supported on ${process.platform} yet. Screenshots show the primary display.`);
}

/**
 * Take a screenshot with the macOS `screencapture` CLI, and return it as a PNG.
 */
export function screencapture(...args: string[]): Buffer {
	const path = join(tmpdir(), `computer-use-mcp-${Date.now()}.png`);
	try {
		execFileSync('screencapture', ['-x', ...args, path]);
		return readFileSync(path);
	} finally {
		try {
			unlinkSync(path);
		} catch {
			/* ignore cleanup errors */
		}
	}
}
