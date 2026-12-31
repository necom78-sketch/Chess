import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const html = readFileSync(join(root, 'index.html'), 'utf8');
const fbSrc = readFileSync(join(root, 'src', 'firebase-online.ts'), 'utf8');
const sm = html.match(/<script id="gameScript">([\s\S]*?)<\/script>/);
assert.ok(sm, 'gameScript block must exist');
const src = sm[1];
const a = src.indexOf('/*__ENGINE_START__*/');
const b = src.indexOf('/*__ENGINE_END__*/');
assert.ok(a >= 0 && b > a, 'engine markers must exist');
const engineCode = src.slice(a + 20, b);
const api = new Function(
  engineCode +
    '\n;return {initialState,cloneState,legalMoves,doMove,undoMove,inCheck,kingSq,toFen,stateFromFen,sanFor,positionKey,insufficient,canCaptureEpLegally};'
)();

// Extract flagWinAllowed directly from index.html
const flagMatch = src.match(/function flagWinAllowed\(b,winner\)\{[\s\S]*?return true\}/);
assert.ok(flagMatch, 'flagWinAllowed must exist');
const flagWinAllowed = new Function(flagMatch[0] + '\nreturn flagWinAllowed;')();

test('TZ #1 & #3: en passant legality & pinned EP repetition key', () => {
  // Valid EP capture
  const validEp = api.stateFromFen('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2');
  assert.ok(validEp);
  assert.equal(api.canCaptureEpLegally(validEp), true);
  assert.ok(api.positionKey(validEp).endsWith('19'), 'legal EP square d6 (19) must appear in positionKey');

  // Horizontal pin: White king on a5, white pawn on e5, black pawn on d5 (just double pushed), black rook on h5
  // Taking exd6 would expose White king to rook on h5!
  const pinnedEp = api.stateFromFen('4k3/8/8/K2pP2r/8/8/8/8 w - d6 0 2');
  assert.ok(pinnedEp);
  assert.equal(api.canCaptureEpLegally(pinnedEp), false, 'horizontally pinned EP capture must NOT be legal');
  assert.ok(api.positionKey(pinnedEp).endsWith('-1'), 'pinned EP must NOT change repetition positionKey');
  assert.equal(api.legalMoves(pinnedEp).some((m) => m.ep), false, 'pinned EP move must NOT be generated');

  // Phantom EP without opposing pawn rejected by stateFromFen
  assert.equal(api.stateFromFen('4k3/8/8/4P3/8/8/8/4K3 w - d6 0 2'), null);
  // Phantom EP with occupied origin square rejected
  assert.equal(api.stateFromFen('4k3/3n4/8/3pP3/8/8/8/4K3 w - d6 0 2'), null);
});

test('TZ #2: legalMoves never mutates state even on repeated calls', () => {
  const st = api.stateFromFen('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  const beforeFen = api.toFen(st);
  const beforeZ1 = st.z1;
  const beforeZ2 = st.z2;
  const moves = api.legalMoves(st);
  assert.equal(moves.length, 48);
  assert.equal(api.toFen(st), beforeFen);
  assert.equal(st.z1, beforeZ1);
  assert.equal(st.z2, beforeZ2);
  assert.match(engineCode, /try\{if\(!inCheck\(st,m\.piece<'a'\?'w':'b'\)\)out\.push\(m\)\}finally\{undoMove\(st,u\)\}/);
});

test('TZ #4 & #5: multi-bishop insufficient material and exact flagWinAllowed', () => {
  // 3 light-squared bishops after promotions vs bare king -> dead position!
  const b3Light = api.stateFromFen('4k3/8/8/8/8/2B1B3/5B2/4K3 w - - 0 1');
  assert.ok(b3Light);
  assert.equal(api.insufficient(b3Light.board), true);
  assert.equal(flagWinAllowed(b3Light.board, 'w'), false);

  // Check square colors: c3=(5,2)->1, e3=(5,4)->1, f2=(6,5)->1 — all same color
  // Opposite-color bishops -> NOT dead position (cooperative mate exists!)
  const bOpp = api.stateFromFen('4k3/8/8/8/8/2B5/4b3/4K3 w - - 0 1');
  assert.ok(bOpp);
  assert.equal(api.insufficient(bOpp.board), false);
  assert.equal(flagWinAllowed(bOpp.board, 'w'), true);

  // Bare king never wins on time even if opponent has a queen
  const bareVsQ = api.stateFromFen('4k3/8/8/8/8/8/4q3/4K3 w - - 0 1');
  assert.equal(flagWinAllowed(bareVsQ.board, 'w'), false);
  assert.equal(flagWinAllowed(bareVsQ.board, 'b'), true);

  // Single knight or single bishop vs bare king -> cannot win on time
  const nVsK = api.stateFromFen('4k3/8/8/8/8/8/4N3/4K3 w - - 0 1');
  assert.equal(flagWinAllowed(nVsK.board, 'w'), false);
  const bVsK = api.stateFromFen('4k3/8/8/8/8/8/4B3/4K3 w - - 0 1');
  assert.equal(flagWinAllowed(bVsK.board, 'w'), false);

  // Two knights vs bare king or K+N vs K+N -> cooperative mate IS possible under FIDE
  const nnVsK = api.stateFromFen('4k3/8/8/8/8/3NN3/8/4K3 w - - 0 1');
  assert.equal(flagWinAllowed(nnVsK.board, 'w'), true);
  const nVsN = api.stateFromFen('4k3/8/8/4n3/8/8/4N3/4K3 w - - 0 1');
  assert.equal(flagWinAllowed(nVsN.board, 'w'), true);
});

test('TZ #9: strict FEN validation rejects impossible positions', () => {
  assert.ok(api.stateFromFen('4k3/8/8/8/8/8/4K3/8 w - - 0 1'));
  assert.equal(api.stateFromFen('8/8/8/4k3/4K3/8/8/8 w - - 0 1'), null, 'adjacent kings must be rejected');
  assert.equal(api.stateFromFen('4k2P/8/8/8/8/8/8/4K3 w - - 0 1'), null, 'white pawn on 8th rank must be rejected');
  assert.equal(api.stateFromFen('4k3/8/8/8/8/8/8/4K2p w - - 0 1'), null, 'black pawn on 1st rank must be rejected');
  assert.equal(api.stateFromFen('4k3/8/8/8/8/8/4R3/4K3 w - - 0 1'), null, 'non-active side already in check must be rejected');
  assert.equal(api.stateFromFen('4k3/8/8/8/8/8/8/4K3 w - - abc 1'), null, 'non-integer halfmove must be rejected');
  assert.equal(api.stateFromFen('4k3/8/8/8/8/8/8/4K3 w - - 0 0'), null, 'fullmove < 1 must be rejected');
  assert.equal(api.stateFromFen('4k3/pppppppp/p7/8/8/8/8/4K3 w - - 0 1'), null, '>8 pawns must be rejected');
  assert.equal(api.stateFromFen('4k3/8/8/8/8/8/8/4K3 w - - 0 1 extra'), null, 'extra garbage field must be rejected');
});

test('TZ #6–#20: clocks, PGN, saves, gameId, stats dedup, and draw rules invariants', () => {
  assert.ok(html.includes('function commitClockTick('), 'exact clock tick helper must exist');
  assert.ok(html.includes("if(!commitClockTick())return"), 'human moves must commit clock & reject expired moves');
  assert.ok(html.includes("['TimeControl',(G.clockOn?(G.baseMin*60)+'+'+G.incSec:'-')]"), 'PGN TimeControl must use seconds');
  assert.ok(html.includes("if(fm.turn==='b'&&sans.length){line+=num+'... '+sans[0]+' ';i=1;num++}"), 'PGN export must number Black-to-move FEN correctly');
  assert.ok(html.includes('ignoreNonTerminalDraw:true'), 'PGN import must not abort on non-terminal draws');
  assert.ok(html.includes('v:2,gameId:G.gameId||genGameId()'), 'save format v2 must include gameId');
  assert.ok(html.includes('clocksAfter:G.history.map('), 'save format v2 must persist per-ply clocks');
  assert.ok(html.includes('if(saved&&(!saved.gameId||saved.gameId===G.gameId))store.del'), 'endGame must only clear matching gameId autosave');
  assert.ok(html.includes('if(s.countedIds.includes(gameId))return'), 'statsBump must deduplicate by gameId');
  assert.ok(html.includes('data-key="drawRule"') && html.includes('function canClaimDraw('), 'FIDE vs Simple draw rule setting and claim button must exist');
});

test('TZ #22–#36: 3D Mega Realistic DPR/SSAA unified budget, dirty InstancedMesh, and non-destructive fallback', () => {
  assert.ok(html.includes('curDpr<baseMaxDpr||nativeDpr>=2||wantDpr>=2'), 'SSAA must stay off when adaptive DPR drops below baseMaxDpr');
  assert.ok(html.includes('_dirtyInst[key]=true;') && html.includes('if(nc&&changed)mesh.instanceMatrix.needsUpdate=true;'), 'InstancedMesh must upload only dirty piece groups');
  assert.ok(html.includes('avgFrameMs=avgFrameMs*0.88+Math.min(180,rawDt)*0.12;'), 'adaptive DPR must use smoothed frame-time EMA');
  assert.ok(html.includes("resetInstDirty();TD.lastCount=-1;lastResizeW=0;T.resize();"), 'webglcontextrestored must reset instance dirty cache and resize');
  assert.ok(!html.includes("S.pieceStyle='realistic';store.set('chess.settings',S);applySettingsUI();toast('3D unavailable')"), 'transient 3D init failure must NOT overwrite saved pieceStyle');
});

test('TZ #43–#60: Firebase anonymous auth, chat pagination, clock offset, and PII-free diagnostics', () => {
  assert.ok(!fbSrc.includes('GoogleAuthProvider') && !fbSrc.includes('signInWithPopup') && !fbSrc.includes('signInWithRedirect'), 'Google popup/redirect auth must be removed');
  assert.ok(fbSrc.includes('signInAnonymously(auth)'), 'must use Firebase Anonymous Authentication');
  assert.ok(fbSrc.includes('waitAuthReady: () => authReadyPromise') && fbSrc.includes('if (!signInPromise)'), 'authReady promise and single-flight sign-in lock must exist');
  assert.ok(fbSrc.includes('cancelAuth: cancelPendingAuth') && fbSrc.includes('withTimeoutAndAbort('), 'auth timeout and cancel support must exist');
  assert.ok(fbSrc.includes("orderBy('createdAt', 'desc'), limit(50)") && fbSrc.includes('out.reverse();'), 'chat must fetch newest 50 descending and reverse client-side');
  assert.ok(fbSrc.includes('loadOlderMessages:'), 'chat pagination helper must exist');
  assert.ok(fbSrc.includes('serverNow') && fbSrc.includes('observeServerTs'), 'network clock offset calibration must exist');
  assert.ok(!fbSrc.includes('email: u?.email') && !fbSrc.includes('userId: u?.uid') && !fbSrc.includes('providerInfo:'), 'handleFirestoreError must NOT log or throw PII');
  assert.ok(fbSrc.includes("new CustomEvent('chess-fb-ready'"), 'Firebase module must dispatch ready event');
  assert.ok(html.includes("window.addEventListener('chess-fb-ready',hookFbAuth)"), 'index.html must listen to ready event instead of polling');
});
