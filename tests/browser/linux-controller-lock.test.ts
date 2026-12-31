import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ControllerAlreadyRunning, lockLinuxController } from '../../src/browser/linux-controller-lock.ts';

if (process.argv[2] === '--lock-holder') {
  using lock = lockLinuxController(process.argv[3]);
  process.send?.('locked');
  await once(process, 'disconnect');
} else {
  test('controller lock survives the flock helper and is released by process death', { timeout: 5_000 }, async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-controller-'));
    const path = join(directory.path, 'controller.lock');
    const child = fork(fileURLToPath(import.meta.url), ['--lock-holder', path], { execArgv: [] });
    const exit = once(child, 'exit');
    try {
      const [result] = await Promise.race([once(child, 'message'), exit]);
      assert.equal(result, 'locked');
      assert.throws(() => lockLinuxController(path), ControllerAlreadyRunning);
    } finally {
      child.kill('SIGKILL');
      await exit;
    }
    {
      using lock = lockLinuxController(path);
      assert.throws(() => lockLinuxController(path), ControllerAlreadyRunning);
    }
    using lock = lockLinuxController(path);
  });
}
