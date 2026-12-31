import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const html = readFileSync(join(root, 'index.html'), 'utf8');
const fbSrc = readFileSync(join(root, 'src', 'firebase-online.ts'), 'utf8');
const rulesSrc = readFileSync(join(root, 'firestore.rules'), 'utf8');
const blueprint = JSON.parse(readFileSync(join(root, 'firebase-blueprint.json'), 'utf8'));

const sm = html.match(/<script id="gameScript">([\s\S]*?)<\/script>/);
assert.ok(sm, 'gameScript block must exist');
const gameScript = sm[1];
const a = gameScript.indexOf('/*__ENGINE_START__*/');
const b = gameScript.indexOf('/*__ENGINE_END__*/');
assert.ok(a >= 0 && b > a, 'engine markers must exist');
const engineCode = gameScript.slice(a + 20, b);

const engineApi = new Function(
  engineCode +
    '\n;return {initialState,cloneState,legalMoves,doMove,undoMove,inCheck,toFen,stateFromFen,sanFor,positionKey,store,copyText,STORE_CRIT,_storeValid};',
)();

// Extract applyFischerClock from src/firebase-online.ts without importing Firebase SDK
const fischerMatch = fbSrc.match(/export function applyFischerClock\([\s\S]*?\n\}/);
assert.ok(fischerMatch, 'applyFischerClock must be exported in src/firebase-online.ts');
const fischerJs = fischerMatch[0]
  .replace('export function applyFischerClock', 'function applyFischerClock')
  .replace(/:\s*number/g, '')
  .replace('maxMs = CLOCK_MAX_MS', 'maxMs = 36000000');
const clampJs = 'function clampInt(v,min,max){const n=Math.round(Number(v)||0);return Math.max(min,Math.min(max,n));}';
const applyFischerClock = new Function(clampJs + '\n' + fischerJs + '\nreturn applyFischerClock;')();

test('V2 #1: Anonymous auth migration removes Google Sign-In completely', () => {
  for (const banned of ['GoogleAuthProvider', 'signInWithPopup', 'signInWithRedirect', 'getRedirectResult', 'switchAccount']) {
    assert.ok(!fbSrc.includes(banned), `src/firebase-online.ts must not contain ${banned}`);
  }
  for (const bannedUi of ['id="fbAuthBox"', 'id="btnFbSignIn"', 'id="btnFbSwitch"', 'id="btnFbSignOut"']) {
    assert.ok(!html.includes(bannedUi), `index.html must not contain ${bannedUi}`);
  }
  assert.ok(fbSrc.includes('signInAnonymously(auth)'), 'Anonymous sign-in must be implemented');
  assert.ok(html.includes('id="onlineConnBar"'), 'minimal onlineConnBar UI must exist');
  assert.ok(html.includes('id="roomCodeInput"'), 'separate optional roomCodeInput must exist');
  const rulesNoComments = rulesSrc.replace(/\/\/[^\n]*/g, '');
  assert.ok(rulesNoComments.includes('function isAuthedPlayer()') && !rulesNoComments.includes('email_verified'));
});

test('V2 #2: Fischer clock never truncates 120m+60s and never resurrects expired flag', () => {
  const start = 120 * 60 * 1000; // 7_200_000 ms
  assert.equal(applyFischerClock(start, 2000, 60), 7258000, '120m+60s after 2s move must be 7258000 ms');
  assert.equal(applyFischerClock(5000, 5000, 60), 0, 'expired clock at 0 must stay 0');
  assert.equal(applyFischerClock(3000, 4500, 30), 0, 'overdue clock must stay 0');
  assert.equal(applyFischerClock(10000, -500, 5), 15000, 'negative elapsed must be clamped to 0');
  assert.ok(!fbSrc.includes('7200000'), 'hardcoded 7200000 clock cap must be removed from firebase-online.ts');
  assert.ok(!html.includes('Math.min(7200000,'), 'onlineClocks must not clamp elapsed to 7200000');
  assert.ok(rulesSrc.includes('36000000'), 'firestore.rules must allow up to 36000000 ms');
});

test('V2 #3: Long-game limits parity across client TS, firestore.rules, blueprint, and index.html', () => {
  assert.ok(fbSrc.includes('MAX_MOVES_UCI_LEN = 7200'));
  assert.ok(fbSrc.includes('MAX_MOVE_COUNT = 1200'));
  assert.ok(rulesSrc.includes('d.movesUci.size() <= 7200'));
  assert.ok(rulesSrc.includes('d.moveCount <= 1200'));
  const roomProps = blueprint.entities.Room.properties;
  assert.equal(roomProps.movesUci.maxLength, 7200);
  assert.equal(roomProps.moveCount.maximum, 1200);
  assert.equal(roomProps.clockW.maximum, 36000000);
  assert.equal(roomProps.clockB.maximum, 36000000);
  assert.ok(html.includes('++rg>1500') && html.includes('guard++<1500'), 'bulk replay guards must allow >=1200 plies');
});

test('V2 #4: Hardened localStorage store returns boolean, keeps .bak, rejects invalid writes, recovers corruption', () => {
  const mem = new Map();
  let failWrite = false;
  const origLS = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => {
      if (failWrite) throw new Error('QuotaExceededError');
      mem.set(k, String(v));
    },
    removeItem: (k) => {
      mem.delete(k);
    },
  };
  try {
    assert.equal(engineApi.store.set('chess.saves', [{ id: 1, data: { moves: [] }, info: {} }]), true);
    assert.equal(engineApi.store.set('chess.saves', [{ id: 2, data: { moves: [] }, info: {} }]), true);
    assert.ok(mem.has('chess.saves.bak'), '.bak must store previous valid snapshot');

    // Reject invalid type without overwriting valid primary
    assert.equal(engineApi.store.set('chess.saves', { bad: true }), false);
    assert.equal(engineApi.store.get('chess.saves', []).length, 1);
    assert.equal(engineApi.store.get('chess.saves', [])[0].id, 2);

    // Recover from .bak when primary is corrupted JSON
    mem.set('chess.saves', '{broken-json');
    const recovered = engineApi.store.get('chess.saves', []);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].id, 1);

    // Simulate QuotaExceededError on write
    failWrite = true;
    assert.equal(engineApi.store.set('chess.autosave', { v: 2, moves: [] }), false);
  } finally {
    globalThis.localStorage = origLS;
  }
});

test('V2 #5: copyText is async with zero optimistic return true on failure', async () => {
  assert.ok(gameScript.includes('async function copyText('), 'copyText must be async');
  assert.ok(!gameScript.includes('navigator.clipboard.writeText(txt).catch(()=>{});return true'), 'must not return true before clipboard resolves');
  const origNav = globalThis.navigator;
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  Object.defineProperty(globalThis, 'window', { value: { isSecureContext: true }, configurable: true });
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async () => { throw new Error('NotAllowedError'); } } },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: {
      createElement: () => ({ value: '', readOnly: false, style: {}, setAttribute() {}, focus() {}, select() {}, setSelectionRange() {}, remove() {} }),
      body: { appendChild() {} },
      execCommand: () => false,
    },
    configurable: true,
  });
  try {
    const ok = await engineApi.copyText('ABCDE');
    assert.equal(ok, false, 'copyText must return false when both clipboard API and execCommand fail');
  } finally {
    if (origWin !== undefined) Object.defineProperty(globalThis, 'window', { value: origWin, configurable: true });
    if (origNav !== undefined) Object.defineProperty(globalThis, 'navigator', { value: origNav, configurable: true });
    if (origDoc !== undefined) Object.defineProperty(globalThis, 'document', { value: origDoc, configurable: true });
  }
});

test('V2 #6: Online state machine, granular room errors, Unicode room name, DIAG buffer, fatal overlay, and 60s WebRTC grace', () => {
  assert.ok(gameScript.includes("const ONLINE_BACKOFF=[2000,4000,8000,16000,30000]"));
  assert.ok(gameScript.includes('function setOnlineState(') && gameScript.includes('O.epoch++'));
  assert.ok(gameScript.includes('const LOCAL_GRACE_MS=60000'));
  assert.ok(!gameScript.includes('},8000);return}leaveOnline()'), '8-second premature WebRTC abort must be removed');
  assert.ok(html.includes('id="connBanner"') && html.includes('id="fatalErr"'));
  assert.ok(gameScript.includes('const DIAG=(()=>{') && gameScript.includes('MAX=100'));
  assert.ok(gameScript.includes('function isValidUciToken('));
  assert.ok(gameScript.includes('function exportBackup(') && gameScript.includes('function importBackupFile('));
  assert.ok(gameScript.includes('roomFull:') && gameScript.includes('roomOver:') && gameScript.includes('roomUnavailable:'));
  assert.ok(!gameScript.includes('const code0=sanitizeCode(rawName)'), 'roomName must not be sanitized into invite code');
  assert.ok(fbSrc.includes("'roomFull'") && fbSrc.includes("'roomOver'") && fbSrc.includes("'roomUnavailable'"));
});

test('V2 #7: Perft special rules & exact undoMove state restoration', () => {
  const cases = [
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
    '4k3/8/8/K2pP2r/8/8/8/8 w - d6 0 2', // pinned EP
    '4k3/P7/8/8/8/8/7p/4K3 w - - 0 1', // promotions
  ];
  for (const fen of cases) {
    const st = engineApi.stateFromFen(fen);
    assert.ok(st, `valid FEN must parse: ${fen}`);
    const snapFen = engineApi.toFen(st);
    const snapZ1 = st.z1;
    const snapZ2 = st.z2;
    const moves = engineApi.legalMoves(st);
    for (const m of moves) {
      const u = engineApi.doMove(st, m);
      engineApi.undoMove(st, u);
      assert.equal(engineApi.toFen(st), snapFen, `undoMove must restore FEN for ${m.from}->${m.to}`);
      assert.equal(st.z1, snapZ1, 'undoMove must restore z1 hash');
      assert.equal(st.z2, snapZ2, 'undoMove must restore z2 hash');
    }
  }
});
