import assert from 'node:assert/strict';
import fs, { chmodSync, mkdtempDisposableSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyLinuxReconnect } from '../../src/browser/linux-browser-process.ts';
import {
  launchCommandLine, loopbackEndpointPort, loopbackListenerInode, readBrowserProvenance, readEndpointListener, saveBrowserProvenance,
  type BrowserProvenance,
} from '../../src/browser/linux-browser-provenance.ts';
import type { WorkspaceStage } from '../../src/browser/local-browser-platform.ts';

test('only the pinned 1Browser flattened process title with exact local launch suffix is recognized', () => {
  const exe = '/opt/1browser.com/1browser/1browser';
  const title = `${exe} --disable-extensions --remote-debugging-port=0 --user-data-dir=/home/admin/.config/muse-bridge-vnc/1browser --no-first-run --no-startup-window\0`;
  assert.equal(launchCommandLine(title, exe), title.replaceAll(' ', '\0'));
  assert.equal(launchCommandLine(title, '/other'), title);
  for (const bad of ['--type=renderer', '--user-data-dir=other', '--remote-debugging-port=9', '--log=bad value', '--name=x\0']) {
    const raw = title.replace('--disable-extensions', bad);
    assert.equal(launchCommandLine(raw, exe), raw);
  }
});

const record: BrowserProvenance = {
  pid: 401, startTime: '123456', bootId: '01234567-89ab-cdef-0123-456789abcdef', executable: '1:2000',
  endpoint: 'ws://127.0.0.1:12345/devtools/browser/01234567-89ab-cdef-0123-456789abcdef', listener: '60000',
  profileId: 'synthetic-profile', targetId: '0123456789ABCDEF0123456789ABCDEF', windowId: 2, xWindow: '0x2',
};

test('only a complete private provenance record from this app can be reused', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'bridgemuse-restart-'));
  assert.equal(readBrowserProvenance(directory.path), undefined);
  saveBrowserProvenance(record, directory.path);
  assert.deepEqual(readBrowserProvenance(directory.path), record);
  saveBrowserProvenance({ ...record, startTime: '999999' }, directory.path);
  assert.equal(readBrowserProvenance(directory.path)?.startTime, '999999');
  const files = readdirSync(directory.path);
  assert.equal(files.length, 1);
  const path = join(directory.path, files[0]);
  chmodSync(path, 0o644);
  assert.equal(readBrowserProvenance(directory.path), undefined);
  chmodSync(path, 0o600);
  renameSync(path, `${path}.other`);
  symlinkSync(`${path}.other`, path);
  assert.equal(readBrowserProvenance(directory.path), undefined);
  saveBrowserProvenance(record, directory.path);
  writeFileSync(path, JSON.stringify({ ...record, version: 1, appRoot: '/different/checkout/' }));
  assert.equal(readBrowserProvenance(directory.path), undefined);
});

test('restart identifies PID reuse, another boot, lost singleton proof and a foreign endpoint before attach', () => {
  const stages: WorkspaceStage[] = [];
  const report = (stage: WorkspaceStage) => stages.push(stage);
  let endpointReads = 0;
  const evidence = {
    readLaunchIdentity(pid: number, startTime: string) {
      assert.equal(pid, record.pid);
      assert.equal(startTime, record.startTime);
      return record;
    },
    readEndpointListener(pid: number, endpoint: string) {
      assert.equal(pid, record.pid);
      assert.equal(endpoint, record.endpoint);
      endpointReads += 1;
      return record.listener;
    },
  };
  for (const identity of [undefined, { ...record, startTime: '999999' }, { ...record, bootId: 'different' },
    { ...record, executable: '1:9999' }]) {
    assert.throws(() => verifyLinuxReconnect(record, report, { ...evidence, readLaunchIdentity: () => identity }), /identity/);
    assert.equal(stages.at(-1), 'startup-reconnect-process');
  }
  assert.equal(endpointReads, 0);
  assert.throws(() => verifyLinuxReconnect(record, report, { ...evidence, readEndpointListener: () => '60001' }), /endpoint/);
  assert.equal(stages.at(-1), 'startup-reconnect-endpoint');
  verifyLinuxReconnect(record, report, evidence);
  assert.equal(endpointReads, 1);
});

test('endpoint evidence requires an exact IPv4 loopback listener with a unique inode', () => {
  assert.equal(loopbackEndpointPort(record.endpoint), 12345);
  for (const endpoint of [record.endpoint.replace('127.0.0.1', '127.0.0.2'), `${record.endpoint}?x=1`,
    record.endpoint.replace('12345', '65536')]) assert.equal(loopbackEndpointPort(endpoint), undefined);
  const listener = '0: 0100007F:3039 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1001 0 60000 1';
  const table = `header\n${listener}`;
  assert.equal(loopbackListenerInode(table, 12345), '60000');
  assert.equal(loopbackListenerInode(table.replace('0100007F', '00000000'), 12345), undefined);
  assert.equal(loopbackListenerInode(table.replace(' 0A ', ' 01 '), 12345), undefined);
  assert.equal(loopbackListenerInode(`${table}\n${listener}`, 12345), undefined);
});

test('the proc TCP listener must belong to a descriptor in the locked browser process', context => {
  let descriptorInode = '60000';
  let socketNamespace = 'net:[10]';
  const mocks = [
    context.mock.method(fs, 'readFileSync', (path: fs.PathLike) => {
      assert.equal(path, '/proc/401/net/tcp');
      return 'header\n0: 0100007F:3039 00000000:0000 0A 0:0 0:0 0 1001 0 60000 1';
    }),
    context.mock.method(fs, 'readdirSync', (path: fs.PathLike) => {
      assert.equal(path, '/proc/401/fd');
      return ['3'];
    }),
    context.mock.method(fs, 'readlinkSync', (path: fs.PathLike) => {
      if (path === '/proc/self/ns/net') return 'net:[10]';
      if (path === '/proc/401/ns/net') return socketNamespace;
      assert.equal(path, '/proc/401/fd/3');
      return `socket:[${descriptorInode}]`;
    }),
  ];
  syncBuiltinESMExports();
  try {
    assert.equal(readEndpointListener(record.pid, record.endpoint), record.listener);
    descriptorInode = '60001';
    assert.equal(readEndpointListener(record.pid, record.endpoint), undefined);
    descriptorInode = '60000';
    socketNamespace = 'net:[11]';
    assert.equal(readEndpointListener(record.pid, record.endpoint), undefined);
  } finally {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
  }
});
