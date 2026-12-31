import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export class ControllerAlreadyRunning extends Error {}

export function lockBridgeController() {
  return lockLinuxController(fileURLToPath(new URL('../../storage/private/browser-controller.lock', import.meta.url)));
}

export function lockLinuxController(path: string): Disposable {
  const directory = dirname(path);
  const owner = process.getuid?.();
  const parent = lstatSync(directory);
  if (owner === undefined || !parent.isDirectory() || parent.uid !== owner || (parent.mode & 0o077) ||
      realpathSync(directory) !== directory) throw new Error('Controller lock directory is untrusted');
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.uid !== owner || file.nlink !== 1 || (file.mode & 0o777) !== 0o600) {
      throw new Error('Controller lock file is untrusted');
    }
    // flock takes the lock on the parent's open file description via the inherited descriptor.
    const result = spawnSync('/usr/bin/flock', ['--exclusive', '--nonblock', '--conflict-exit-code', '73', '3'], {
      stdio: ['ignore', 'ignore', 'ignore', fd], timeout: 2_000,
    });
    if (!result.error && result.status === 73) throw new ControllerAlreadyRunning();
    if (result.error || result.status !== 0) throw new Error('Controller lock is unavailable');
    return { [Symbol.dispose]: () => closeSync(fd) };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
