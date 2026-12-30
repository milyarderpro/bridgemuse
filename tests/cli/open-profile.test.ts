import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runOpenProfile } from '../../src/cli/open-profile.ts';
import { parseBrowserProfileBinding } from '../../src/config/browser-profile-bindings.ts';
import type { BlockReason } from '../../src/browser/session-control.ts';

test('only the literal 01 reaches the binding reader; an unregistered 01 never reaches startup', async () => {
  for (const args of [[], ['1'], [' 01'], ['01 '], ['02'], ['synthetic-profile-id'], ['01', '01']]) {
    assert.equal(await runOpenProfile(args, {
      readBinding: () => assert.fail('unexpected binding read'),
      workspace: () => assert.fail('unexpected browser startup'),
      report: () => {},
    }), 1);
  }
  const messages: string[] = [];
  assert.equal(await runOpenProfile(['01'], {
    readBinding: () => parseBrowserProfileBinding('{}'),
    workspace: () => assert.fail('unexpected browser startup'),
    report: (message) => messages.push(message),
  }), 1);
  assert.deepEqual(messages, ['Profile 01: private binding missing or invalid.']);
});

test('the private profile binding preserves the exact ID and rejects ambiguous or invalid JSON', () => {
  assert.equal(parseBrowserProfileBinding('{"01":"synthetic-profile-id"}'), 'synthetic-profile-id');
  assert.equal(parseBrowserProfileBinding('{"01":"00"}'), '00');
  for (const json of ['{}', 'null', '[]', '{"1":"id"}', '{"01":""}', '{"01":" id"}', '{"01":1}',
    '{"01":[]}', '{"01":"id","02":"id"}', '{"01":"id","01":"other"}', '{"01":"id","0\\u0031":"other"}']) {
    assert.throws(() => parseBrowserProfileBinding(json), json);
  }
});

test('the CLI starts the bound workspace, waits for owner close and then disconnects', async () => {
  const calls: string[] = [];
  const waiting = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const command = runOpenProfile(['01'], {
    readBinding: () => parseBrowserProfileBinding('{"01":"bound-profile"}'),
    workspace: (profileId) => {
      assert.equal(profileId, 'bound-profile');
      return {
        async start() { calls.push('start'); },
        async ensureReady(id) { assert.equal(id, profileId); calls.push('ensureReady'); return { status: 'ready' }; },
        async waitForNormalClose() { calls.push('wait'); waiting.resolve(); await closed.promise; },
        async disconnect() { calls.push('disconnect'); },
      };
    },
    report: (message) => { assert.match(message, /Profile 01 ready/); calls.push('ready'); },
  });
  await waiting.promise;
  assert.deepEqual(calls, ['start', 'ensureReady', 'ready', 'wait']);
  closed.resolve();
  assert.equal(await command, 0);
  assert.equal(calls.at(-1), 'disconnect');
});

test('blocked, startup failure and lost control never retry or close the workspace', async () => {
  for (const outcome of ['startup', 'open-uncertain', 'control-lost']) {
    const calls: string[] = [];
    const messages: string[] = [];
    assert.equal(await runOpenProfile(['01'], {
      readBinding: () => 'private-id',
      workspace: () => ({
        async start() {
          calls.push('start');
          if (outcome === 'startup') throw new Error('private startup error');
        },
        async ensureReady() {
          calls.push('ensureReady');
          return outcome === 'open-uncertain' ? { status: 'blocked', reason: outcome satisfies BlockReason } : { status: 'ready' };
        },
        async waitForNormalClose() { calls.push('wait'); throw new Error('private transport error'); },
        async disconnect() { calls.push('disconnect'); },
      }),
      report: (message) => messages.push(message),
    }), 1);
    const expected = ['start'];
    if (outcome !== 'startup') expected.push('ensureReady');
    if (outcome === 'control-lost') expected.push('wait');
    assert.deepEqual(calls, [...expected, 'disconnect']);
    assert.doesNotMatch(messages.join(), /private/);
  }
});

test('the package command locks the CLI before starting project Node', async (context) => {
  const root = new URL('../../', import.meta.url);
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  const command = '/usr/bin/flock --nonblock --no-fork src/cli/open-profile.ts .tools/node24/bin/node src/cli/open-profile.ts';
  assert.equal(pkg.scripts['open-profile'], command);
  assert.equal(pkg.scripts.m1, undefined);

  const directory = mkdtempDisposableSync(join(tmpdir(), 'bridgemuse-open-profile-'));
  context.after(() => directory.remove());
  const cwd = directory.path;
  mkdirSync(join(cwd, 'src/cli'), { recursive: true });
  writeFileSync(join(cwd, 'src/cli/open-profile.ts'), "console.log('fixture launcher ran');\n");
  mkdirSync(join(cwd, '.tools/node24/bin'), { recursive: true });
  symlinkSync(process.execPath, join(cwd, '.tools/node24/bin/node'));

  const lock = spawn('/usr/bin/flock', ['--exclusive', 'src/cli/open-profile.ts', '/usr/bin/cat'], {
    cwd, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lockExit = once(lock, 'exit');
  try {
    const acquired = once(lock.stdout, 'data');
    lock.stdin.write('locked\n');
    await Promise.race([acquired, lockExit.then(() => assert.fail('could not acquire fixture lock'))]);
    const [executable, ...args] = command.split(' ');
    const duplicate = spawn(executable, [...args, 'invalid-test-label'], {
      cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000,
    });
    let output = '';
    duplicate.stdout.on('data', (data) => { output += String(data); });
    duplicate.stderr.on('data', (data) => { output += String(data); });
    assert.deepEqual(await once(duplicate, 'close'), [1, null]);
    assert.equal(output, '');
  } finally {
    lock.stdin.end();
    await lockExit;
  }
});
