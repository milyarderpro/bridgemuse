import type { MuseDocumentEvidence, ProfilePage } from '../browser/session-control.ts';

type MuseIdentityReadiness = (
  | { status: 'editor-ready' | 'editor-not-ready'; nativeAccountId: string }
  | { status: 'login-required' | 'unavailable' }
) & { document?: MuseDocumentEvidence };

interface NavigationEvidence {
  readonly type: string;
  readonly activationStart?: number;
  readonly workerStart: number;
  readonly responseStatus: number;
  readonly transferSize: number;
  readonly encodedBodySize: number;
}

interface MuseTextarea {
  readonly value: string;
  readonly readOnly: boolean;
  matches(selector: string): boolean;
  closest(selector: string): Element | null;
  checkVisibility?(options: CheckVisibilityOptions): boolean;
  getBoundingClientRect(): { width: number; height: number };
}

export interface MuseWindow {
  readonly top: object | null;
  readonly location: { readonly origin: string };
  readonly performance?: {
    readonly timeOrigin: number;
    now(): number;
    getEntriesByType(type: 'navigation'): readonly object[];
  };
  readonly document: {
    readonly scripts: ArrayLike<Pick<HTMLScriptElement, 'textContent' | 'hasAttribute'>>;
    querySelectorAll(selector: 'textarea[data-hatch-composer-prehydration-input]'): ArrayLike<MuseTextarea>;
  };
}

export interface MuseEvaluationRealm {
  evaluate(inspect: (mode?: 'document-only', scope?: MuseWindow) => MuseIdentityReadiness,
    mode?: 'document-only'): Promise<MuseIdentityReadiness>;
}

interface MuseEvaluationPage {
  mainFrame(): object;
}

function hasIsolatedRealm(frame: object): frame is { isolatedRealm(): unknown } {
  return 'isolatedRealm' in frame && typeof frame.isolatedRealm === 'function';
}

function isEvaluationRealm(realm: unknown): realm is MuseEvaluationRealm {
  return typeof realm === 'object' && realm !== null && 'evaluate' in realm && typeof realm.evaluate === 'function';
}

/** Sample browser timing and Flight in the same top-level document, without navigating. */
export async function observeMuse(
  { page }: ProfilePage<MuseEvaluationPage>, mode?: 'document-only',
): Promise<MuseIdentityReadiness> {
  try {
    // Pinned Puppeteer implements this internal API, but strips it from the public Frame type.
    // The isolated world keeps page scripts from replacing the timing APIs.
    const frame = page.mainFrame();
    const realm = hasIsolatedRealm(frame) ? frame.isolatedRealm() : undefined;
    return isEvaluationRealm(realm) ? await realm.evaluate(inspectMusePage, mode) : { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
}

function inspectMusePage(mode?: 'document-only', scope: MuseWindow = window): MuseIdentityReadiness {
  // Puppeteer serializes this function alone, including these local helpers.
  if (scope.top !== scope || scope.location.origin !== 'https://muse.ai') return { status: 'unavailable' };
  const timing = readDocumentEvidence();
  const document = timing && { document: timing };
  const unavailable = { status: 'unavailable', ...document } satisfies MuseIdentityReadiness;
  if (mode === 'document-only') return unavailable;

  try {
    const rows = readFlightRows();
    if (!rows) return unavailable;

    const props = findAuthProps(rows);
    if (!props) return unavailable;

    if (!Object.hasOwn(props, 'isAuthenticated')) return unavailable;
    const { isAuthenticated } = props;
    const viewerId = Object.hasOwn(props, 'viewerId') ? props.viewerId : undefined;
    if (isAuthenticated === false && (viewerId === null || viewerId === undefined)) {
      return { status: 'login-required', ...document };
    }
    if (isAuthenticated !== true || typeof viewerId !== 'string' ||
        !/^[1-9]/u.test(viewerId) || /[^0-9]/u.test(viewerId)) return unavailable;
    return { status: isEditorReady() ? 'editor-ready' : 'editor-not-ready', nativeAccountId: viewerId, ...document };
  } catch {
    return unavailable;
  }

  function readDocumentEvidence(): MuseDocumentEvidence | undefined {
    const performance = scope.performance;
    if (!performance) return undefined;
    const startedAtMs = performance.timeOrigin;
    const observedAtMs = startedAtMs + performance.now();
    if (!Number.isFinite(startedAtMs) || startedAtMs <= 0 || !Number.isFinite(observedAtMs) ||
        observedAtMs < startedAtMs) return undefined;
    const entries = performance.getEntriesByType('navigation');
    const entry = entries.length === 1 ? entries[0] : undefined;
    const networkNavigation = !!entry && isNetworkNavigation(entry);
    return { startedAtMs, observedAtMs, networkNavigation };
  }

  function isNetworkNavigation(entry: object): boolean {
    // Chromium reports zero transfer for a local cache hit and header bytes only for revalidation.
    const navigation: Partial<NavigationEvidence> = entry;
    const { type, activationStart, workerStart, responseStatus, transferSize, encodedBodySize } = navigation;
    return (type === 'navigate' || type === 'reload') && activationStart === 0 && workerStart === 0 &&
      responseStatus === 200 && typeof transferSize === 'number' && typeof encodedBodySize === 'number' &&
      encodedBodySize > 0 && transferSize > 300 && transferSize > encodedBodySize;
  }

  function readFlightRows(): Map<string, string> | undefined {
    const prefix = 'self.__next_f.push(';
    const chunks: string[] = [];
    for (const script of Array.from(scope.document.scripts)) {
      if (script.hasAttribute('src')) continue;
      const text = script.textContent?.trimEnd();
      if (!text?.startsWith(prefix)) continue;
      const call = text.endsWith(';') ? text.slice(0, -1) : text;
      if (!call.endsWith(')')) return undefined;

      const frame: unknown = JSON.parse(call.slice(prefix.length, -1));
      if (!Array.isArray(frame) || frame.length !== 2 || frame[0] !== 1 ||
          typeof frame[1] !== 'string') return undefined;
      chunks.push(frame[1]);
    }

    return parseFlightRows(chunks.join(''));
  }

  function parseFlightRows(stream: string): Map<string, string> | undefined {
    const rows = new Map<string, string>();
    const openIterableIds = new Set<string>();
    const header = /(0|[1-9a-f][0-9a-f]*)?:/uy;
    let offset = 0;
    while (offset < stream.length) {
      header.lastIndex = offset;
      const match = header.exec(stream);
      if (!match) return undefined;
      const rowId = match[1];
      offset = header.lastIndex;

      if (stream[offset] === 'T') {
        if (!rowId || rows.has(rowId)) return undefined;
        const end = skipFlightText(stream, offset);
        if (end === undefined) return undefined;
        rows.set(rowId, 'T'); // Reserve the ID without exposing text as model data.
        offset = end;
        continue;
      }

      const newline = stream.indexOf('\n', offset);
      if (newline === -1) return undefined;
      const payload = stream.slice(offset, newline);
      offset = newline + 1;
      if (!payload || /^[ \t]/u.test(payload) || payload.includes('\r')) return undefined;
      // Next resource hints may omit or reuse ID 0. They never define model references.
      if (payload.startsWith('H')) {
        if (!/^H[DCLmXSM]/u.test(payload)) return undefined;
        JSON.parse(payload.slice(2));
        continue;
      }
      if (!rowId) return undefined;
      // Only an empty iterable's close can reuse its ID. Keep the opening row reserved.
      if (payload === 'C') {
        if (!openIterableIds.delete(rowId)) return undefined;
        continue;
      }
      if (rows.has(rowId)) return undefined;
      if (payload === 'X') openIterableIds.add(rowId);
      else if (/^[XCAOoUSsLlGgMmV]/u.test(payload)) return undefined;
      rows.set(rowId, payload);
    }
    return openIterableIds.size === 0 ? rows : undefined;
  }

  function skipFlightText(stream: string, offset: number): number | undefined {
    const header = /T([0-9a-f]+),/uy;
    header.lastIndex = offset;
    const match = header.exec(stream);
    if (!match) return undefined;
    let remainingBytes = Number.parseInt(match[1], 16);
    if (!Number.isSafeInteger(remainingBytes)) return undefined;

    // Flight counts UTF-8 bytes; JavaScript offsets count UTF-16 code units.
    let cursor = header.lastIndex;
    while (remainingBytes > 0) {
      const point = stream.codePointAt(cursor);
      if (point === undefined || (point >= 0xd800 && point <= 0xdfff)) return undefined;
      if (point <= 0x7f) remainingBytes -= 1;
      else if (point <= 0x7ff) remainingBytes -= 2;
      else if (point <= 0xffff) remainingBytes -= 3;
      else remainingBytes -= 4;
      cursor += point > 0xffff ? 2 : 1;
    }
    return remainingBytes === 0 ? cursor : undefined;
  }

  function findAuthProps(rows: Map<string, string>): Record<string, unknown> | undefined {
    const activeElementId = findActiveAuthElementId(rows);
    if (!activeElementId) return undefined;

    const providerRows = [...rows].filter(([, payload]) =>
      payload.startsWith('"') && JSON.parse(payload) === 'AuthContextProvider');
    if (providerRows.length !== 1) return undefined;
    const providerReference = `$${providerRows[0][0]}`;

    let moduleId: string | undefined;
    for (const [rowId, payload] of rows) {
      if (!payload.startsWith('I')) continue;
      const metadata: unknown = JSON.parse(payload.slice(1));
      if (!Array.isArray(metadata) || metadata.at(-1) !== providerReference) continue;
      if (moduleId || !isImportMetadata(metadata)) return undefined;
      moduleId = rowId;
    }
    if (!moduleId) return undefined;

    // Other top-level provider tuples can veto the active element, never replace it.
    const moduleReference = `$L${moduleId}`;
    let authProps: Record<string, unknown> | undefined;
    for (const [rowId, payload] of rows) {
      if (!payload.startsWith('[')) continue;
      const tuple: unknown = JSON.parse(payload);
      if (!Array.isArray(tuple) || tuple[0] !== '$' || tuple[1] !== moduleReference) continue;
      if (rowId !== activeElementId || tuple.length !== 4 || tuple[2] !== null ||
          !isRecord(tuple[3]) || hasDuplicateKeys(payload)) return undefined;
      authProps = tuple[3];
    }
    return authProps;
  }

  function findActiveAuthElementId(rows: Map<string, string>): string | undefined {
    const root = readUniqueModel(rows.get('0'));
    if (!isRecord(root) || !isRecord(root.t) || !isRecord(root.t.t)) return undefined;
    const cacheId = readReferenceId(root.t.t.c, '$Q');
    if (!cacheId || cacheId === '0') return undefined;

    const cache = readUniqueModel(rows.get(cacheId));
    if (!Array.isArray(cache) || cache.length === 0) return undefined;
    const cacheKeys = new Set<unknown>();
    for (const pair of cache) {
      if (!Array.isArray(pair) || pair.length !== 2 || cacheKeys.has(pair[0])) return undefined;
      cacheKeys.add(pair[0]);
    }
    const firstEntry: unknown = cache[0][1];
    if (!isRecord(firstEntry) || !isRecord(firstEntry.d)) return undefined;
    const wrapper = firstEntry.d.r;
    if (!Array.isArray(wrapper) || wrapper.length !== 4 || wrapper[0] !== '$' ||
        typeof wrapper[1] !== 'string' || wrapper[1] === '' ||
        (wrapper[2] !== null && typeof wrapper[2] !== 'string') || !isRecord(wrapper[3])) return undefined;
    const children: unknown = wrapper[3].children;
    if (!Array.isArray(children)) return undefined;
    const routeId = readReferenceId(children[1], '$L');
    if (!routeId || routeId === '0' || routeId === cacheId) return undefined;

    const route = readUniqueModel(rows.get(routeId));
    if (!Array.isArray(route)) return undefined;
    const authElementId = readReferenceId(route[2], '$L');
    if (!authElementId || authElementId === '0' || authElementId === cacheId || authElementId === routeId) {
      return undefined;
    }
    return authElementId;
  }

  function readReferenceId(value: unknown, prefix: '$Q' | '$L'): string | undefined {
    if (typeof value !== 'string' || !value.startsWith(prefix)) return undefined;
    const rowId = value.slice(prefix.length);
    return rowId && /^(?:0|[1-9a-f][0-9a-f]*)$/u.test(rowId) ? rowId : undefined;
  }

  function readUniqueModel(payload: string | undefined): unknown {
    if (!payload || !/^[{[]/u.test(payload)) return undefined;
    const model: unknown = JSON.parse(payload);
    return hasDuplicateKeys(payload) ? undefined : model;
  }

  function isImportMetadata(metadata: unknown[]): boolean {
    const [moduleKey, chunks] = metadata;
    const hasModuleKey = (typeof moduleKey === 'string' && moduleKey.length > 0) ||
      (typeof moduleKey === 'number' && Number.isSafeInteger(moduleKey) && moduleKey >= 0);
    return metadata.length === 3 && hasModuleKey && Array.isArray(chunks) &&
      chunks.every(chunk => typeof chunk === 'string');
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  function hasDuplicateKeys(payload: string): boolean {
    // JSON.parse keeps only the last duplicate key. Inspect keys in the already validated JSON.
    const objectKeys: Set<string>[] = [];
    for (const [token, colon] of payload.matchAll(/"(?:\\[\s\S]|[^"\\])*"\s*(:)?|[{}]/gu)) {
      if (token === '{') objectKeys.push(new Set());
      if (token === '}') objectKeys.pop();
      if (!colon) continue;

      const keys = objectKeys.at(-1);
      const key: unknown = JSON.parse(token.slice(0, -1));
      if (!keys || typeof key !== 'string' || keys.has(key)) return true;
      keys.add(key);
    }
    return false;
  }

  function isEditorReady(): boolean {
    const selector = 'textarea[data-hatch-composer-prehydration-input]';
    const visibleEditors = Array.from(scope.document.querySelectorAll(selector)).filter(editor => {
      if (!editor.checkVisibility?.({
        opacityProperty: true,
        visibilityProperty: true,
        contentVisibilityAuto: true,
      })) return false;
      const { width, height } = editor.getBoundingClientRect();
      return width > 0 && height > 0;
    });
    if (visibleEditors.length !== 1) return false;

    const [editor] = visibleEditors;
    return editor.matches(':enabled') && !editor.readOnly &&
      !editor.closest('[inert], [aria-disabled="true"], [aria-readonly="true"]') && editor.value === '';
  }
}
