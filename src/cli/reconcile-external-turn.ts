import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ControllerAlreadyRunning, lockBridgeController } from '../browser/linux-controller-lock.ts';
import { readTelegramConfig } from '../config/telegram.ts';
import { openBridgeStore } from '../database/bridge-store.ts';
import type { TelegramPrincipal } from '../database/conversation-routes.ts';
import { createManagedChat } from '../muse/managed-chat.ts';
import { reconcileExternalTurn } from '../recovery/external-continuation.ts';

function privateStoreIdentity(path: string) {
  const owner = process.getuid?.();
  if (!isAbsolute(path) || owner === undefined || realpathSync(path) !== path) throw new Error('Store path unverified');
  const directory = lstatSync(dirname(path));
  const file = lstatSync(path, { bigint: true });
  if (!directory.isDirectory() || directory.uid !== owner || (directory.mode & 0o077) || !file.isFile() ||
      file.uid !== BigInt(owner) || file.nlink !== 1n || (file.mode & 0o022n)) throw new Error('Store ownership unverified');
  return `${file.dev}:${file.ino}`;
}

async function main(args: string[]): Promise<number> {
  const [mode, evidencePath, taskId, externalTaskId] = args;
  if (args.length !== 4 || (mode !== '--check' && mode !== '--apply') || !evidencePath || !taskId || !externalTaskId) {
    console.error('Usage: reconcile-external-turn.ts --check|--apply <absolute-evidence-db> <original-task-id> <evidence-task-id>');
    return 1;
  }
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  let stage = 'controller';
  let result: 'verified' | 'applied' | undefined;
  try {
    using controller = lockBridgeController();
    stage = 'stores';
    const primaryPath = fileURLToPath(new URL('../../storage/private/bridge.sqlite', import.meta.url));
    const primaryId = privateStoreIdentity(primaryPath);
    const evidenceId = privateStoreIdentity(evidencePath);
    if (primaryId === evidenceId) throw new Error('Expected two independent stores');
    const { binding, access, ownerTelegramUserId } = readTelegramConfig();
    const principal: TelegramPrincipal = { kind: 'telegram', botId: binding.botId, senderUserId: ownerTelegramUserId,
      chatId: ownerTelegramUserId, chatType: 'private', location: { kind: 'main' } };
    using store = openBridgeStore(primaryPath, access, { readOnly: true });
    using evidence = openBridgeStore(evidencePath, access, { readOnly: true });
    const muse = createManagedChat(binding, async () => {});
    try {
      stage = 'evidence';
      result = await reconcileExternalTurn({ store, evidence, principal, taskId, externalTaskId, signal: stop.signal,
        muse: { ...muse, async recover(...args) {
          stage = 'workspace';
          await muse.reconnectAtStartup?.();
          if (!muse.hasWorkspace?.() || !muse.recover) throw new Error('Verified running workspace required');
          const observer = await muse.recover(...args);
          stage = 'transcript';
          return observer;
        } },
        openWriter: mode === '--apply' ? () => {
          stage = 'apply';
          if (privateStoreIdentity(primaryPath) !== primaryId || privateStoreIdentity(evidencePath) !== evidenceId) {
            throw new Error('Store was replaced');
          }
          return openBridgeStore(primaryPath, access);
        } : undefined,
      });
    } finally {
      await muse.disconnect().catch(error => { stage = 'disconnect'; throw error; });
    }
    console.info(`BridgeMuse continuation: ${result}.`);
    return 0;
  } catch (error) {
    const failure = error instanceof ControllerAlreadyRunning ? 'controller already running' :
      stage === 'disconnect' ? `${result ?? 'held'}; disconnect failed` : `${stage} held`;
    console.error(`BridgeMuse continuation: ${failure}.`);
    return 1;
  } finally {
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
