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

/** All known rows from the first common identity onward must survive in order. */
export function matchHistoryOverlap(current: MessageIdentity[], known: MessageIdentity[], historyLength: number,
  trimThrough: number, targetId?: string) {
  if (!hasHistory({ history: current }) || !hasHistory({ history: known })) throw new KnownHistoryUnverified();
  if (!known.length && !current.length) return { trim: 0, prefix: 0, end: 0 };
  const positions = new Map(known.map((row, index) => [row.id, index]));
  const prefix = current.findIndex(row => positions.has(row.id));
  const trim = positions.get(current[prefix]?.id);
  if (trim === undefined || trim > trimThrough || ((trim || prefix) && !targetId) || (trim && prefix)) {
    throw new KnownHistoryUnverified();
  }
  const leading = known[trim];
  const visibleLeading = current[prefix];
  const clipped = known[trim - 1];
  const expanded = current[prefix - 1];
  // A clipped assistant group is labelled by the first retained ID. Expansion can restore its original turn.
  const regrouped = leading.turn !== visibleLeading.turn && leading.role === 'assistant' && visibleLeading.role === 'assistant' &&
    ((clipped?.role === 'assistant' && clipped.turn === leading.turn && visibleLeading.turn === leading.id) ||
      (expanded?.role === 'assistant' && expanded.turn === visibleLeading.turn && leading.turn === leading.id));
  let inLeadingGroup = regrouped;
  for (let index = trim; index < known.length; index++) {
    const row = known[index];
    const visible = current[prefix + index - trim];
    inLeadingGroup = inLeadingGroup && row.role === 'assistant' && row.turn === leading.turn && index < historyLength;
    const expectedTurn = inLeadingGroup ? visibleLeading.turn : row.turn;
    if (visible?.id !== row.id || visible.role !== row.role || visible.turn !== expectedTurn) throw new KnownHistoryUnverified();
  }
  const end = prefix + known.length - trim;
  if (current.slice(end).some(row => positions.has(row.id))) throw new KnownHistoryUnverified();
  return { trim, prefix, end };
}

/** Only observation may classify fresh assistants; admission requires a previously verified tail. */
export function retainedHistory(current: MessageIdentity[], proof: {
  rows: MessageIdentity[]; history: MessageIdentity[]; trimThrough?: number;
}, targetId?: string, allowAppendedReplies = false) {
  const match = matchHistoryOverlap(current, proof.rows, proof.history.length, proof.trimThrough ?? proof.history.length, targetId);
  const appended = current.slice(match.end);
  if (appended.some(row => !allowAppendedReplies || row.role !== 'assistant')) throw new KnownHistoryUnverified();
  return { ...match, appended };
}

/** Conversation observation also proves the unclassified assistant tail after known history. */
export function readConversationAppend(current: MessageIdentity[], proof: {
  rows: MessageIdentity[]; history: MessageIdentity[]; trimThrough: number;
}, targetId: string) {
  return retainedHistory(current, proof, targetId, true);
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

export interface ChatWorkspaceIdentity {
  targetId: string;
  documentEpoch: number;
}

export function readCheckpointWorkspace(value: { history: MessageIdentity[] }): ChatWorkspaceIdentity | undefined {
  if (!('workspace' in value)) return;
  const { workspace } = value;
  if (!workspace || typeof workspace !== 'object' || !('targetId' in workspace) || !isIdentifier(workspace.targetId) ||
      !('documentEpoch' in workspace) || typeof workspace.documentEpoch !== 'number' ||
      !Number.isFinite(workspace.documentEpoch) || workspace.documentEpoch <= 0) throw new KnownHistoryUnverified();
  return { targetId: workspace.targetId, documentEpoch: workspace.documentEpoch };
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
