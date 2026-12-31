import type { AccountAccess } from '../../config/account-access.ts';
import { setTimeout as delay } from 'node:timers/promises';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import { BusyChat, WorkspaceBlocked } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { GeneralText } from '../../telegram/general.ts';
import { admitGeneralText, type BridgeStore } from './general.ts';
import { REPLY_PROVENANCE_HELD, submitPrompt, type PromptContext } from './prompt.ts';
import { mirrorReplies } from './replies.ts';
import type { DeliverText } from './text-delivery.ts';
import { recoverGeneralTask, recoverStoredDelivery } from './recover.ts';

const BUSY = 'Muse masih sibuk. Pesan ini belum dikirim. Silakan kirim lagi nanti.';
const HELD = 'BridgeMuse: status belum pasti. Perlu pemeriksaan.';

export function createMessaging(options: {
  store: BridgeStore;
  access: AccountAccess;
  muse: ManagedChat;
  send: DeliverText;
  notify(text: string): Promise<void>;
  signal: PromptContext['signal'];
  report(code: string): void;
}) {
  const { store, access, muse, signal, notify, report } = options;
  const workers = new Set<Promise<void>>();

  function startWorker(work: Promise<void>) {
    const worker = work.catch(() => report('messaging: operation held')).finally(() => workers.delete(worker));
    workers.add(worker);
  }

  async function recover(context: PromptContext) {
    try {
      await recoverGeneralTask(context, muse, options.send);
    } catch (error) {
      if (!signal.aborted && error instanceof WorkspaceBlocked &&
          (error.reason === 'control-disconnected' || error.reason === 'control-unavailable')) {
        await delay(1_000);
        await recoverGeneralTask(context, muse, options.send);
        return;
      }
      throw error;
    }
  }

  function recoverAtStartup(principal: TelegramPrincipal) {
    const route = store.findTelegramRoute(principal);
    if (!route || route.navigation.kind !== 'main') return;
    const tasks = store.listActiveGeneralTasks(principal, route.conversationId);
    if (tasks.length > 1) return report('messaging: recovery held');
    const [task] = tasks;
    if (task) startWorker(recover({ store, principal, task, signal }).catch(async () => {
      hold({ store, principal, task, signal });
      if (!signal.aborted) await notify(HELD);
    }));
  }

  function hold({ principal, task }: PromptContext) {
    const saved = store.getTask(principal, task.taskId);
    if (saved.problemCode === 'observation-held' || saved.problemCode === REPLY_PROVENANCE_HELD) return;
    store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: saved.checkpointRevision,
      checkpoint: saved.checkpoint, problemCode: 'observation-held' });
  }

  async function processText(context: PromptContext) {
    const { principal, task } = context;
    try {
      const accepted = await submitPrompt(context, muse);
      if (accepted) await mirrorReplies(context, accepted, options.send);
    } catch (error) {
      const snapshot = store.readTaskRecoverySnapshot(principal, task.taskId);
      const attempted = snapshot.actions.some(action => action.kind === 'prompt');
      if (!attempted) {
        store.finishTask(principal, task.taskId, 'cancelled');
      } else {
        if (!signal.aborted && error instanceof WorkspaceBlocked &&
            (error.reason === 'control-disconnected' || error.reason === 'control-unavailable') &&
            snapshot.actions.some(action => action.kind === 'prompt' && action.status === 'confirmed')) {
          try {
            await recover(context);
            return;
          } catch {
            report('messaging: recovery held');
          }
        } else if (!signal.aborted) {
          try {
            await recoverStoredDelivery(context, options.send);
          } catch {
            report('messaging: delivery recovery held');
          }
        }
        hold(context);
      }
      if (signal.aborted) return;
      if (error instanceof BusyChat && !attempted) return notify(BUSY);
      await notify(attempted ? HELD :
        'BridgeMuse: pesan belum dikirim. Periksa sesi dan editor Muse.');
    }
  }

  async function receive(input: GeneralText) {
    const result = admitGeneralText(store, access, input);
    if (result?.decision === 'held') return notify(HELD);
    if (result?.decision === 'busy') return notify(BUSY);
    if (result?.decision !== 'accepted') return;
    // The durable slot is occupied before the first browser await. Polling can reject the next update now.
    startWorker(processText({ store, principal: input.principal, task: result.task, signal }));
  }

  return { receive, recoverAtStartup, drain: async () => { await Promise.all(workers); } };
}
