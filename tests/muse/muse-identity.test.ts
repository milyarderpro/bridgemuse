import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import type { Page } from 'puppeteer-core';
import type { BrowserSessionOptions } from '../../src/browser/session-control.ts';
import { observeMuse, type MuseEvaluationRealm, type MuseWindow } from '../../src/muse/muse-identity.ts';

const provider = 'a:"AuthContextProvider"\n';
const moduleRow = 'b:I[42,[],"$a"]\n';
const authLinks = provider + moduleRow;
const rootRow = '0:{"t":{"t":{"c":"$Q10"}}}\n';
const cacheRow = '10:[["route",{"d":{"r":["$","div",null,{"children":[null,"$L11"]}]}}]]\n';
const routeRow = '11:[null,null,"$Lc"]\n';
const rootLinks = rootRow + cacheRow + routeRow;
const links = rootLinks + authLinks;
const composerSelector = 'textarea[data-hatch-composer-prehydration-input]';

function element(props: object, moduleId = 'b') {
  return `c:${JSON.stringify(['$', `$L${moduleId}`, null, props])}\n`;
}

function push(chunk: string) {
  return `self.__next_f.push(${JSON.stringify([1, chunk])});`;
}

function snapshot(...scripts: string[]) {
  const editors = [textarea(true)];
  return {
    location: { origin: 'https://muse.ai' },
    document: {
      scripts: scripts.map(textContent => ({ textContent, hasAttribute: (_name: string): boolean => false })),
      querySelectorAll: (selector: string) => editors.filter(editor => editor.matches(selector)),
    },
    get top(): object { return this; },
    editors,
  };
}

function textarea(isComposer: boolean) {
  const editor = {
    value: '',
    readOnly: false,
    closest: () => null,
    matches: (selector: string): boolean => selector === ':enabled' || selector === 'textarea' ||
      (selector === composerSelector && isComposer),
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ width: 120, height: 30 }),
  };
  return editor;
}

function observe(scope: MuseWindow) {
  const observer = observeMuse satisfies BrowserSessionOptions<Page>['observeMuse'];
  return observer({
    profileId: 'profile', targetId: 'target',
    page: evaluationPage(async (inspect, mode) => inspect(mode, scope)),
  });
}

type EvaluationPage = Parameters<typeof observeMuse>[0]['page'];
function evaluationPage(evaluate: MuseEvaluationRealm['evaluate']): EvaluationPage {
  return { mainFrame: () => ({ isolatedRealm: () => ({ evaluate }) }) };
}

test('only direct linked auth props establish the exact decimal ID across chunks', async () => {
  const viewerId = '90071992547409931234';
  const row = element({ viewerId, children: { viewerId }, isAuthenticated: true });
  const scope = snapshot(push(links + row.slice(0, 12)), push(row.slice(12)));
  assert.deepEqual(await observe(scope), { status: 'editor-ready', nativeAccountId: viewerId });
});

const signedIn = { viewerId: '12345', isAuthenticated: true };
const unavailable = { status: 'unavailable' };

function textFrame(rowId: string, text: string) {
  return `${rowId}:T${Buffer.byteLength(text, 'utf8').toString(16)},${text}`;
}

test('four UTF-8 text frames across five chunks hide fake rows and end exactly before real rows', async () => {
  const fakeRows = links + element({ ...signedIn, viewerId: '9' });
  const first = textFrame('1', `é水🪴\n${fakeRows}end`);
  const emoji = first.indexOf('🪴');
  const scope = snapshot(
    push(':HL["/app.css","style"]\n0:HC"/assets"\n' + rootLinks + first.slice(0, 3)),
    push(first.slice(3, emoji + 1)),
    push(first.slice(emoji + 1) + provider + textFrame('2', '日\n本') + moduleRow),
    push(textFrame('3', '\n🪴') + textFrame('4', 'á\nend')),
    push(element(signedIn)),
  );
  assert.deepEqual(await observe(scope), { status: 'editor-ready', nativeAccountId: signedIn.viewerId });
});

test('hints and framed text cannot supply identity or mask duplicate or conflicting rows', async () => {
  const auth = links + element(signedIn);
  const cases = {
    hintOnly: links + element(signedIn).replace('c:', 'c:HL'),
    fakeModule: rootLinks + provider + textFrame('1', `\n${moduleRow}`) + element(signedIn),
    duplicateId: textFrame('a', 'x') + auth,
    duplicateFrame: auth + textFrame('d', 'x') + textFrame('d', 'y'),
    duplicateProvider: auth + textFrame('1', 'é') + 'd:"AuthContextProvider"\n',
    conflict: auth + textFrame('1', 'x') + element({ ...signedIn, viewerId: '9' }).replace('c:', 'd:'),
    paddedConflict: auth + element({ ...signedIn, viewerId: '9' }).replace('c:', 'd: '),
    malformedHint: auth + ':HL[\n',
  };
  for (const [name, stream] of Object.entries(cases)) {
    assert.deepEqual(await observe(snapshot(push(stream))), unavailable, name);
  }
});

test('invalid or incomplete text frames invalidate even previously verified rows', async () => {
  for (const frame of ['T,x', 'T-1,x', 'T1g,x', 'T 1,x', 'T1', 'T3,é', 'T1,é',
    'T20000000000000,x', 'T1,x\n', 'T1,xz', 'T2,x\nextra']) {
    assert.deepEqual(await observe(snapshot(push(links + element(signedIn) + `d:${frame}`))), unavailable, frame);
  }
});

test('Flight async iterable accepts an empty X then C pair alongside real auth rows', async () => {
  const scope = snapshot(push('2f:X\n:HC"/assets"\n' + links), push('2f:C\n' + element(signedIn)));
  assert.deepEqual(await observe(scope), { status: 'editor-ready', nativeAccountId: signedIn.viewerId });
});

test('Flight async iterable reserves its ID and rejects incomplete pairs or payloads', async () => {
  const auth = links + element(signedIn);
  const fakeElement = element(signedIn).slice(2);
  const cases = {
    unmatchedOpen: 'd:X\n',
    unmatchedClose: 'd:C\n',
    differentIds: 'd:X\ne:C\n',
    closeBeforeOpen: 'd:C\nd:X\n',
    duplicateOpen: 'd:X\nd:X\nd:C\n',
    duplicateClose: 'd:X\nd:C\nd:C\n',
    reopened: 'd:X\nd:C\nd:X\nd:C\n',
    idless: ':X\n:C\n',
    priorModel: 'd:null\nd:X\nd:C\n',
    modelBetween: 'd:X\nd:null\nd:C\n',
    modelAfter: 'd:X\nd:C\nd:null\n',
    textAfter: 'd:X\nd:C\n' + textFrame('d', 'data'),
    unrelatedDuplicate: 'd:X\nd:C\ne:null\ne:null\n',
    openWithPayload: `d:X${fakeElement}d:C\n`,
    closeWithPayload: `d:X\nd:C${fakeElement}`,
  };
  for (const [name, stream] of Object.entries(cases)) {
    assert.deepEqual(await observe(snapshot(push(auth + stream))), unavailable, name);
  }
  assert.deepEqual(await observe(snapshot(push(links + `c:X\nc:C${fakeElement}`))), unavailable);
  assert.deepEqual(await observe(snapshot(push(links + 'c:X\nc:C\n'))), unavailable);
});

test('the observer serializes on its own and accepts a push without a semicolon', async () => {
  const scope = snapshot(push(links + element(signedIn)).slice(0, -1));
  let evaluations = 0;
  const result = await observeMuse({
    profileId: 'profile', targetId: 'target',
    page: evaluationPage(async inspect => {
      evaluations += 1;
      // Execute only the trusted application callback; the synthetic page is input data.
      return runInNewContext(`(${inspect.toString()})()`, { window: scope }, {
        contextCodeGeneration: { strings: false, wasm: false },
      });
    }),
  });
  assert.equal(evaluations, 1);
  assert.equal(JSON.stringify(result), JSON.stringify({ status: 'editor-ready', nativeAccountId: '12345' }));
});

test('only explicit signed-out auth props report login required', async () => {
  assert.deepEqual(await observe(snapshot(push(links + element({
    viewerId: null, isAuthenticated: false,
  })))), { status: 'login-required' });
  assert.deepEqual(await observe(snapshot(push(links + element({
    viewerId: '12345', isAuthenticated: false,
  })))), unavailable);
});

test('unlinked, nested-only, malformed, ambiguous and inconsistent evidence is unavailable', async () => {
  const cases = {
    missing: '',
    unlinked: links + element(signedIn, 'dead'),
    nestedOnly: links + element({ children: signedIn }),
    wrappedElement: links + `c:${JSON.stringify(['$', '$Ldead', null, {
      children: ['$', '$Lb', null, signedIn],
    }])}\n`,
    missingState: links + element({ viewerId: '12345' }),
    unknownState: links + element({ ...signedIn, isAuthenticated: 'true' }),
    malformed: links + 'c:["$","$Lb",null,{"viewerId":"12345"\n',
    lengthFramedText: `d:T${(`\n${links}${element(signedIn)}`).length.toString(16)},\n${links}${element(signedIn)}`,
    duplicateProp: links + 'c:["$","$Lb",null,{"viewerId":"9","viewer\\u0049d":"12345","isAuthenticated":true}]\n',
    duplicateElement: links + element(signedIn) + element(signedIn).replace(/^c:/, 'd:'),
    duplicateModule: links + 'd:I[42,[],"$a"]\n' + element(signedIn),
    duplicateProvider: links + 'd:"AuthContextProvider"\n' + element(signedIn),
    conflictingProvider: links + element(signedIn) + element({ ...signedIn, viewerId: '9' }).replace(/^c:/, 'd:'),
  };
  for (const [name, chunk] of Object.entries(cases)) {
    assert.deepEqual(await observe(snapshot(push(chunk))), unavailable, name);
  }
  for (const viewerId of ['0', '01', '-2', '1\n', 12345]) {
    assert.deepEqual(await observe(snapshot(push(links + element({ ...signedIn, viewerId })))), unavailable);
  }
});

test('identity requires the exact active root path and genuine import metadata', async () => {
  const auth = authLinks + element(signedIn);
  const cases = {
    orphan: auth,
    missingMap: rootRow + routeRow + auth,
    missingRoute: rootRow + cacheRow + auth,
    mapInWrongBranch: '0:{"other":{"t":{"t":{"c":"$Q10"}}}}\n' + cacheRow + routeRow + auth,
    wrongMapReference: rootRow.replace('$Q10', '$L10') + cacheRow + routeRow + auth,
    duplicateRootKey: rootRow.replace('"c":', '"\\u0063":"$Q12","c":') + cacheRow + routeRow + auth,
    fakeWrapper: rootRow + cacheRow.replace('["$","div",null,', '["fake","div",null,') + routeRow + auth,
    wrapperDuplicateKey: rootRow + cacheRow.replace('"children":', '"children":[],"children":') + routeRow + auth,
    wrongChild: rootRow + cacheRow.replace('[null,"$L11"]', '["$L11",null]') + routeRow + auth,
    wrongArraySlot: rootRow + cacheRow + '11:[null,"$Lc",null]\n' + auth,
    ambiguousMapKey: rootRow + cacheRow.replace(/\]\n$/u, ',["route",null]]\n') + routeRow + auth,
    selfReference: rootRow + cacheRow + routeRow.replace('$Lc', '$L11') + auth,
    malformedImport: rootLinks + provider + 'b:I[{},[],"$a"]\n' + element(signedIn),
    fakeImport: rootLinks + provider + 'b:I["fake","$a"]\n' + element(signedIn),
  };
  for (const [name, stream] of Object.entries(cases)) {
    assert.deepEqual(await observe(snapshot(push(stream))), unavailable, name);
  }
});

test('unrelated chat viewer IDs neither override auth nor supply it', async () => {
  const children = [{ viewerId: '9', isAuthenticated: false }];
  assert.deepEqual(await observe(snapshot(push(links + element({ ...signedIn, children })))), {
    status: 'editor-ready', nativeAccountId: signedIn.viewerId,
  });
  assert.deepEqual(await observe(snapshot(push(links + element({ isAuthenticated: false, children })))), {
    status: 'login-required',
  });
  assert.deepEqual(await observe(snapshot(push(links + element({ children })))), unavailable);
});

test('unrelated textareas neither establish readiness nor compete with the Muse composer', async () => {
  const scope = snapshot(push(links + element(signedIn)));
  scope.editors.push(textarea(false));
  assert.deepEqual(await observe(scope), { status: 'editor-ready', nativeAccountId: signedIn.viewerId });
  scope.editors.shift();
  assert.deepEqual(await observe(scope), { status: 'editor-not-ready', nativeAccountId: signedIn.viewerId });
});

test('only an inline JSON envelope on the Muse top frame can establish identity', async () => {
  const script = push(links + element(signedIn));
  const wrongOrigin = snapshot(script);
  wrongOrigin.location.origin = 'https://muse.ai.example';
  const subframe = { ...snapshot(script), top: {} };
  const external = snapshot(script);
  external.document.scripts[0].hasAttribute = name => name === 'src';
  for (const scope of [wrongOrigin, subframe, external, snapshot(`// ${script}`),
    snapshot(`${script} arbitraryCode()`), snapshot(script, 'self.__next_f.push([1,broken]);')]) {
    assert.deepEqual(await observe(scope), unavailable);
  }
});

test('a verified account remains editor-not-ready with no usable empty editor', async () => {
  for (const condition of ['missing', 'disabled', 'hidden', 'zero-size', 'readonly', 'draft', 'multiple']) {
    const scope = snapshot(push(links + element(signedIn)));
    const [editor] = scope.editors;
    if (condition === 'missing') scope.editors.pop();
    if (condition === 'disabled') {
      const matches = editor.matches;
      editor.matches = selector => selector !== ':enabled' && matches(selector);
    }
    if (condition === 'hidden') editor.checkVisibility = () => false;
    if (condition === 'zero-size') editor.getBoundingClientRect = () => ({ width: 0, height: 30 });
    if (condition === 'readonly') editor.readOnly = true;
    if (condition === 'draft') editor.value = ' ';
    if (condition === 'multiple') scope.editors.push(textarea(true));
    assert.deepEqual(await observe(scope), { status: 'editor-not-ready', nativeAccountId: '12345' }, condition);
  }
});

test('evaluation failure returns only unavailable', async () => {
  let evaluations = 0;
  const result = await observeMuse({
    profileId: 'profile', targetId: 'target',
    page: evaluationPage(async () => { evaluations += 1; throw new Error('private error'); }),
  });
  assert.equal(evaluations, 1);
  assert.deepEqual(result, unavailable);
});

test('document-only sampling needs the isolated realm and does not inspect Flight or the editor', async () => {
  const scope: MuseWindow = {
    ...snapshot(),
    get top() { return this; },
    get document(): never { throw new Error('must not inspect Muse content'); },
    performance: {
      timeOrigin: 100, now: () => 50,
      getEntriesByType: () => [{ type: 'reload', activationStart: 0, workerStart: 0,
        responseStatus: 200, transferSize: 1300, encodedBodySize: 1000 }],
    },
  };
  const page = evaluationPage(async (inspect, mode) => runInNewContext(`(${inspect.toString()})(mode)`, {
    window: scope, mode,
  }));
  const profile = { profileId: 'profile', targetId: 'target', page };
  const result = await observeMuse(profile, 'document-only');
  assert.equal(JSON.stringify(result), JSON.stringify({ status: 'unavailable', document: {
    startedAtMs: 100, observedAtMs: 150, networkNavigation: true,
  } }));
  assert.deepEqual(await observeMuse({ ...profile, page: { mainFrame: () => ({}) } }), unavailable);
});
