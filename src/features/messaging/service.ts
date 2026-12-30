import type { AccountAccess } from '../../config/account-access.ts';
import { BusyChat } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { GeneralText } from '../../telegram/general.ts';
import { admitGeneralText, type BridgeStore } from './general.ts';
import { submitPrompt, type PromptContext } from './prompt.ts';
import { mirrorReplies, type DeliverText } from './replies.ts';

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
        store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: snapshot.task.checkpointRevision,
          checkpoint: snapshot.task.checkpoint, problemCode: 'observation-held' });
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
    const worker = processText({ store, principal: input.principal, task: result.task, signal })
      .catch(() => report('messaging: operation held'))
      .finally(() => workers.delete(worker));
    workers.add(worker);
  }

  return { receive, drain: async () => { await Promise.all(workers); } };
}
