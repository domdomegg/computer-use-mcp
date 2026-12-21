import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

const run = promisify(execFile);
const image = 'computer-use-mcp-desktop';

/** A fresh desktop in its own container, with no network. */
export class Desktop {
	readonly name = `computer-use-mcp-${randomUUID().slice(0, 8)}`;

	async start(): Promise<void> {
		// nut.js has no linux/arm64 build (#16), so an Apple silicon Mac needs the amd64 image too.
		await run('docker', ['run', '--platform', 'linux/amd64', '--rm', '--init', '--detach', '--network', 'none', '--cpus', '2', '--memory', '2g', '--shm-size', '256m', '--hostname', 'desktop', '--name', this.name, image]);
		await this.waitFor('xdotool search --onlyvisible --class pcmanfm && (exec 3<>/dev/tcp/localhost/8000)');
	}

	/** Run a shell command in the container and return what it prints. */
	async sh(script: string): Promise<string> {
		const {stdout} = await run('docker', ['exec', this.name, 'bash', '-c', script]);
		return stdout.trim();
	}

	/** Start an app and wait until a window that matches an `xdotool search` shows. */
	async open(command: string, search: string): Promise<void> {
		await run('docker', ['exec', '--detach', this.name, 'bash', '-c', command]);
		await this.waitFor(`xdotool search --onlyvisible ${search}`);
		await sleep(1000);
	}

	async waitFor(script: string, seconds = 30): Promise<void> {
		for (const end = Date.now() + (seconds * 1000); ;) {
			try {
				// eslint-disable-next-line no-await-in-loop
				await this.sh(script);
				return;
			} catch (error) {
				if (Date.now() > end) {
					throw new Error(`Gave up after ${seconds} seconds waiting for: ${script}`, {cause: error});
				}

				// eslint-disable-next-line no-await-in-loop
				await sleep(250);
			}
		}
	}

	/** Connect to computer-use-mcp the way a real client does, over stdio. */
	async connect(env: Record<string, string> = {}): Promise<Client> {
		const client = new Client({name: 'e2e', version: '1.0.0'});
		const flags = Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`]);
		await client.connect(new StdioClientTransport({command: 'docker', args: ['exec', '--interactive', ...flags, this.name, 'node', '/app/dist/main.js'], stderr: 'ignore'}));
		return client;
	}

	async stop(): Promise<void> {
		await run('docker', ['rm', '--force', this.name]);
	}
}
