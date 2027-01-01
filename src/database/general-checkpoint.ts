import { isIdentifier } from './sqlite.ts';

export interface MessageIdentity {
  id: string;
  turn: string;
  role: 'user' | 'assistant';
}

export interface MessageBody extends MessageIdentity {
  text: string;
  conversationOnly?: true;
  /** A native parent identity, when independently established by the observer. */
  replyTo?: MessageIdentity;
  /** The original request, only if the observer has explicit task provenance. */
  requestOrigin?: MessageIdentity;
}

export function readExternalSuccessor(value: unknown) {
  if (!hasHistory(value) || !('pair' in value) || !Array.isArray(value.pair) || value.pair.length !== 2) {
    throw new KnownHistoryUnverified();
  }
  const [prompt, reply]: unknown[] = value.pair;
  const hasBody = (row: unknown): row is MessageBody => isMessageIdentity(row) && 'text' in row && typeof row.text === 'string';
  if (!hasBody(prompt) || !hasBody(reply) || prompt.role !== 'user' || reply.role !== 'assistant' || prompt.id === reply.id ||
      value.history.some(row => row.id === prompt.id || row.id === reply.id || row.turn === prompt.turn || row.turn === reply.turn)) {
    throw new KnownHistoryUnverified();
  }
  return { history: value.history, pair: [prompt, reply] };
}

export const KNOWN_HISTORY_UNVERIFIED = 'known-history-unverified';
export class KnownHistoryUnverified extends Error {
  constructor(options?: ErrorOptions) { super(KNOWN_HISTORY_UNVERIFIED, options); }
}

export const OBSERVED_HISTORY_WINDOW = 40;
const MAX_LEADING_ASSISTANT_TRIM = 2;
const MAX_LEADING_ASSISTANT_RELABELS = 2;
/** Admission and recovery share the same bounded rollover proof; never trim the prompt or its replies. */
export function retainedHistory(current: MessageIdentity[], proof: {
  rows: MessageIdentity[]; history: MessageIdentity[]; confirmed: boolean; released: boolean; trimThrough?: number;
}, targetId?: string, allowAppendedReplies = false) {
  const { rows: known, history: previousBaseline, confirmed, released } = proof;
  const spansWindow = released ? known.length >= OBSERVED_HISTORY_WINDOW || (allowAppendedReplies && proof.trimThrough !== undefined) :
    confirmed && previousBaseline.length === OBSERVED_HISTORY_WINDOW;
  const rollover = !!targetId && spansWindow && current.length === OBSERVED_HISTORY_WINDOW;
  const trim = known.findIndex(row => row.id === current[0]?.id);
  const allowedTrim = released ? trim <= (proof.trimThrough ?? previousBaseline.length) : trim <= MAX_LEADING_ASSISTANT_TRIM &&
    known.slice(0, trim).every(row => row.role === 'assistant');
  // Muse can append after clipping to 40. Above 40, require a full retained window
  // with exact turns and keep the prompt and every observed reply in that window.
  const exactRetainedWindow = trim > 0 && !!targetId && confirmed && released && current.length > OBSERVED_HISTORY_WINDOW &&
    trim <= previousBaseline.length && known.length - trim >= OBSERVED_HISTORY_WINDOW;
  if (trim < 0 || (trim > 0 && (!(rollover || exactRetainedWindow) || !allowedTrim))) throw new KnownHistoryUnverified();
  let canRelabel = rollover;
  const retained = known.slice(trim);
  for (const [index, row] of retained.entries()) {
    const visible = current[index];
    if (visible?.id !== row.id || visible.role !== row.role) throw new KnownHistoryUnverified();
    canRelabel = canRelabel && row.role === 'assistant' && index < MAX_LEADING_ASSISTANT_RELABELS && trim + index < previousBaseline.length;
    // When a group is clipped, Muse can regroup the entire leading assistant fragment
    // under its first remaining ID. Only history may regroup, never a prompt or its reply.
    const regrouped = rollover && trim > 0 && trim + index < previousBaseline.length &&
      visible.turn === current[0].id && retained.slice(0, index + 1).every((prior, i) =>
        prior.role === 'assistant' && prior.turn === row.turn && current[i].turn === visible.turn);
    if (visible.turn !== row.turn && !canRelabel && !regrouped) throw new KnownHistoryUnverified();
  }
  const tail = current.slice(retained.length);
  if (allowAppendedReplies) {
    if (tail.some(row => row.role !== 'assistant')) throw new KnownHistoryUnverified();
    if (exactRetainedWindow) {
      const trimmedIds = new Set(known.slice(0, trim).map(row => row.id));
      if (!hasHistory({ history: current }) || tail.some(row => trimmedIds.has(row.id))) throw new KnownHistoryUnverified();
    }
  } else {
    if (released && tail.length) throw new KnownHistoryUnverified();
    if ((trim || (rollover && retained[0].turn !== current[0].turn)) &&
        (tail.length > 1 || tail.some(row => row.role !== 'assistant'))) throw new KnownHistoryUnverified();
  }
  return { trim, length: retained.length };
}

/** Only the established leading history rollover can change retained identities. */
export function readConversationAppend(current: MessageIdentity[], proof: {
  rows: MessageIdentity[]; history: MessageIdentity[]; trimThrough: number;
}, targetId: string) {
  const { trim, length } = retainedHistory(current, { ...proof, confirmed: true, released: true }, targetId, true);
  const appended = current.slice(length);
  const knownIds = new Set(proof.rows.map(row => row.id));
  if (!hasHistory({ history: current }) || appended.some(row => knownIds.has(row.id))) throw new KnownHistoryUnverified();
  return { trim, appended };
}

export interface ChatObservation {
  targetId: string;
  documentEpoch?: number;
  following: MessageIdentity[];
  backgroundProgress?: MessageIdentity;
  requiresExplicitOrigin?: true;
  conversationCount?: number;
}

export function isMessageIdentity(value: unknown): value is MessageIdentity {
  return !!value && typeof value === 'object' && 'id' in value && isIdentifier(value.id) &&
    'turn' in value && isIdentifier(value.turn) && 'role' in value && (value.role === 'user' || value.role === 'assistant');
}

export function sameIdentity(left: MessageIdentity, right: MessageIdentity | undefined): boolean {
  return right?.id === left.id && right.turn === left.turn && right.role === left.role;
}

export function excludeTurnsWithOldIds(turns: ReadonlySet<string>, ids: ReadonlySet<string>, following: MessageIdentity[]) {
  const excluded = new Set(turns);
  for (const row of following) if (ids.has(row.id)) excluded.add(row.turn);
  return excluded;
}

export function hasHistory(value: unknown): value is { history: MessageIdentity[] } {
  return !!value && typeof value === 'object' && 'history' in value && Array.isArray(value.history) &&
    value.history.every(isMessageIdentity) && new Set(value.history.map(row => row.id)).size === value.history.length;
}

function isChatObservation(value: unknown): value is ChatObservation {
  if (!value || typeof value !== 'object' || !('targetId' in value) || !isIdentifier(value.targetId) ||
      !('following' in value) || !Array.isArray(value.following) ||
      !value.following.every(row => isMessageIdentity(row) && row.role === 'assistant')) return false;
  if ('documentEpoch' in value && (typeof value.documentEpoch !== 'number' || !Number.isFinite(value.documentEpoch) || value.documentEpoch <= 0)) return false;
  if ('backgroundProgress' in value) {
    const progress = value.backgroundProgress;
    if (!('documentEpoch' in value) || !isMessageIdentity(progress) || progress.role !== 'assistant' ||
        !value.following.some(row => sameIdentity(progress, row))) return false;
  }
  if ('requiresExplicitOrigin' in value && value.requiresExplicitOrigin !== true) return false;
  return !('conversationCount' in value) || (typeof value.conversationCount === 'number' && Number.isSafeInteger(value.conversationCount) &&
    value.conversationCount > 0 && value.conversationCount === value.following.length);
}

export function eligibleGeneralReplies(turns: ReadonlySet<string>, oldIds: ReadonlySet<string>,
  observation: Pick<ChatObservation, 'following' | 'requiresExplicitOrigin'>) {
  const excluded = excludeTurnsWithOldIds(observation.requiresExplicitOrigin ? new Set<string>() : turns, oldIds, observation.following);
  return observation.following.filter(row => !excluded.has(row.turn));
}

export function readConfirmedCheckpoint(value: unknown, outgoingId: unknown) {
  if (!hasHistory(value) || !('outgoingId' in value) || !isIdentifier(value.outgoingId) || value.outgoingId !== outgoingId ||
      !('turn' in value) || !isIdentifier(value.turn)) throw new Error('Checkpoint unverified');
  const observation = 'observation' in value ? value.observation : undefined;
  if (observation !== undefined && !isChatObservation(observation)) throw new Error('Observation checkpoint unverified');
  const identities = [...value.history, ...(observation?.following ?? [])];
  if (identities.some(row => row.id === outgoingId) || value.history.some(row => row.turn === value.turn) ||
      new Set(identities.map(row => row.id)).size !== identities.length) throw new Error('Checkpoint identities unverified');
  return { history: value.history, outgoingId: value.outgoingId, turn: value.turn, observation };
}
