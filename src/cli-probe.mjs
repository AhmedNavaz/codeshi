import { execFile } from 'node:child_process';
import { withBinaryPath } from './resolve-binary.mjs';

// Read-only status probes must not block the server or leave a timed-out CLI running. env: an account's own (#186).
export function probeCli(bin, args, timeout, env = process.env) {
  return new Promise(resolve => {
    const child = execFile(bin, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL', shell: false, env: withBinaryPath(bin, env) }, (error, stdout, stderr) => {
      // execFile marks a child it killed at the timeout, so a slow CLI is not mistaken for a missing one.
      resolve({ status: error ? (typeof error.code === 'number' ? error.code : null) : 0, timedOut: error?.killed === true, stdout, stderr });
    });
    child.stdin?.end();
  });
}
