import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { openBridgeStore } from '../database/bridge-store.ts';
import type { TelegramPrincipal } from '../database/conversation-routes.ts';
import { retainedHistory, sameIdentity, type MessageBody, type MessageIdentity } from '../database/general-checkpoint.ts';
import { READY_STABILITY_MS } from '../features/messaging/replies.ts';
import type { ManagedChat } from '../muse/managed-chat.ts';

type Store = ReturnType<typeof openBridgeStore>;

/** Both reads prove the same complete idle identity window and both pairs in the same document. */
export async function proveExternalContinuation(store: Store, principal: TelegramPrincipal, taskId: string,
  muse: ManagedChat, proof: { history: MessageIdentity[]; pair: MessageBody[]; bodies: MessageBody[] }, signal: AbortSignal) {
  signal.throwIfAborted();
  const observer = await muse.recover?.(store, principal, taskId);
  const resumed = await observer?.resume?.(proof.bodies[0].text);
  if (!resumed?.targetId || resumed.targetId !== observer?.targetId || !resumed.proveHeldTranscript ||
      !resumed.baseline.documentEpoch || resumed.baseline.busy) throw new Error('Continuation workspace unverified');
  const history = resumed.baseline.messages;
  const retained = retainedHistory(history, { history: proof.history, rows: [...proof.history, ...proof.pair],
    confirmed: true, released: true }, resumed.targetId);
  if (retained.trim !== 2 || retained.length !== 40 || history.length !== retained.length ||
      !proof.bodies.every((row, index) => sameIdentity(row, history[history.length - proof.bodies.length + index]))) {
    throw new Error('Continuation history unverified');
  }
  if (!await resumed.proveHeldTranscript(history, proof.bodies)) throw new Error('Continuation bodies unverified');
  await delay(READY_STABILITY_MS, undefined, { signal });
  if (!await resumed.proveHeldTranscript(history, proof.bodies)) throw new Error('Continuation changed');
  signal.throwIfAborted();
  return resumed.targetId;
}

/** Explicit maintenance only. The caller holds the controller lock and may open a writer after the dry proof. */
export async function reconcileExternalTurn({ store, evidence, principal, taskId, externalTaskId, muse, signal, openWriter }: {
  store: Store; evidence: Store; principal: TelegramPrincipal; taskId: string; externalTaskId: string;
  muse: ManagedChat; signal: AbortSignal; openWriter?: () => Store;
}) {
  const external = evidence.readReleasedExternalTurn(principal, externalTaskId);
  const original = store.inspectExternalContinuation(principal, taskId, external);
  const targetId = await proveExternalContinuation(store, principal, taskId, muse,
    { ...external, bodies: [...original.pair, ...external.pair] }, signal);
  if (targetId === original.targetId || !isDeepStrictEqual(external, evidence.readReleasedExternalTurn(principal, externalTaskId)) ||
      !isDeepStrictEqual(original, store.inspectExternalContinuation(principal, taskId, external))) {
    throw new Error('Continuation evidence changed');
  }
  if (!openWriter) return 'verified';
  using writer = openWriter();
  writer.reconcileExternalContinuation(principal, original, external, targetId);
  return 'applied';
}
