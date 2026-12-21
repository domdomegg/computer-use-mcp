import {execFileSync} from 'node:child_process';

/** Build the desktop image once before the tests. Docker reuses the parts that haven't changed. */
export default function build(): void {
	execFileSync('docker', ['build', '--quiet', '--platform', 'linux/amd64', '--file', 'e2e/Dockerfile', '--tag', 'computer-use-mcp-desktop', '.'], {stdio: 'inherit'});
}
