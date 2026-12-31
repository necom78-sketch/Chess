import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  onAuthStateChanged,
  signInAnonymously,
  signOut,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  getDocs,
  runTransaction,
  updateDoc,
  deleteDoc,
  addDoc,
  collection,
  query,
  orderBy,
  limit,
  startAfter,
  onSnapshot,
  serverTimestamp,
  type DocumentSnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export const CLOCK_MAX_MS = 36000000; // 10 hours — avoids truncating 120m+60s Fischer clocks
export const MAX_MOVES_UCI_LEN = 7200; // Covers up to 1200 plies including promotions & spaces
export const MAX_MOVE_COUNT = 1200; // 600 full moves
export const ROOM_NAME_MAX_LEN = 30;
export const NICK_MAX_LEN = 24;
export const CHAT_TEXT_MAX_LEN = 140;
export const DEFAULT_AUTH_TIMEOUT_MS = 12000;
export const DEFAULT_OP_TIMEOUT_MS = 15000;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  code?: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    signedIn: boolean;
    isAnonymous: boolean | null;
  };
}

export interface RoomData {
  v: 1;
  status: 'waiting' | 'playing' | 'over';
  roomName: string;
  createdAt: unknown;
  updatedAt: unknown;
  lastMoveAt: unknown;
  hostUid: string;
  whiteUid: string;
  blackUid: string;
  whiteName: string;
  blackName: string;
  memberUids: string[];
  clockOn: boolean;
  clockBase: number;
  clockInc: number;
  clockW: number;
  clockB: number;
  movesUci: string;
  moveCount: number;
  turn: 'w' | 'b';
  drawBy: '' | 'w' | 'b';
  tbBy: '' | 'w' | 'b';
  resultType: '' | 'mate' | 'stalemate' | 'timeout' | 'resign' | 'draw';
  resultWinner: '' | 'w' | 'b';
  resultReason: '' | 'r50' | 'mat' | 'rep' | 'agree' | 'conn';
  resetSeq: number;
}

export interface ChatMessageData {
  id: string;
  senderUid: string;
  senderName: string;
  color: 'w' | 'b';
  text: string;
  createdAt: unknown;
}

export type AuthErrorKind =
  | 'cancelled'
  | 'timeout'
  | 'network'
  | 'anonymous-disabled'
  | 'storage-unavailable'
  | 'unauthorized-domain'
  | 'unavailable'
  | 'unknown';

export type JoinRoomError =
  | 'roomNotFound'
  | 'roomFull'
  | 'roomOver'
  | 'roomUnavailable'
  | 'sameDevice';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const u = auth.currentUser;
  const errCode = (error && typeof error === 'object' && 'code' in error)
    ? String((error as { code?: unknown }).code || '')
    : undefined;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    ...(errCode ? { code: errCode } : {}),
    authInfo: {
      signedIn: !!u,
      isAnonymous: u ? !!u.isAnonymous : null,
    },
    operationType,
    path: path ? path.replace(/[^a-zA-Z0-9_\/\-]/g, '') : null,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function classifyAuthError(err: unknown): AuthErrorKind {
  const code = (err && typeof err === 'object' && 'code' in err)
    ? String((err as { code?: unknown }).code || '').toLowerCase()
    : '';
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  if (code.includes('cancelled') || code.includes('abort') || msg === 'auth_cancelled') {
    return 'cancelled';
  }
  if (code.includes('timeout') || msg === 'auth_timeout') {
    return 'timeout';
  }
  if (
    code.includes('operation-not-allowed') ||
    code.includes('admin-restricted-operation') ||
    msg.includes('anonymous sign-in is disabled')
  ) {
    return 'anonymous-disabled';
  }
  if (code.includes('web-storage-unsupported') || msg.includes('storage')) {
    return 'storage-unavailable';
  }
  if (code.includes('network-request-failed') || msg.includes('network') || msg.includes('offline')) {
    return 'network';
  }
  if (code.includes('unauthorized-domain') || code.includes('invalid-api-key') || code.includes('app-not-authorized')) {
    return 'unauthorized-domain';
  }
  if (code.includes('too-many-requests') || code.includes('internal-error') || code.includes('unavailable')) {
    return 'unavailable';
  }
  return 'unknown';
}

function makeCodedError(message: string, code: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function withTimeoutAndAbort<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
  timeoutCode = 'auth/timeout',
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(makeCodedError('AUTH_CANCELLED', 'auth/cancelled'));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(makeCodedError('AUTH_CANCELLED', 'auth/cancelled'));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(makeCodedError(timeoutCode === 'auth/timeout' ? 'AUTH_TIMEOUT' : 'OP_TIMEOUT', timeoutCode));
    }, Math.max(500, timeoutMs));
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      },
    );
  });
}

// Explicit connection probe kept available on demand (NOT called at boot to preserve offline-first & quota)
export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return false;
  }
}

function clampStr(v: unknown, maxLen: number): string {
  return String(v ?? '').trim().slice(0, maxLen);
}

function clampInt(v: unknown, min: number, max: number): number {
  const n = Math.round(Number(v) || 0);
  return Math.max(min, Math.min(max, n));
}

export function sanitizeRoomCode(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);
}

function tsToMs(v: unknown): number {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  const obj = v as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
  if (typeof obj.toMillis === 'function') return obj.toMillis();
  if (typeof obj.seconds === 'number') return obj.seconds * 1000 + Math.floor((obj.nanoseconds || 0) / 1e6);
  return 0;
}

// Estimated server clock offset (serverMs - localDateNow) updated from fresh server timestamps
let serverOffsetMs = 0;
let hasServerOffset = false;
function observeServerTs(ts: unknown, maxExpectedAgeMs = 15000): void {
  const ms = tsToMs(ts);
  if (ms <= 0) return;
  const sample = ms - Date.now();
  if (!hasServerOffset) {
    if (Math.abs(sample) < 300000) {
      serverOffsetMs = sample;
      hasServerOffset = true;
    }
  } else if (Math.abs(sample - serverOffsetMs) < maxExpectedAgeMs) {
    serverOffsetMs = serverOffsetMs * 0.7 + sample * 0.3;
  } else if (sample > serverOffsetMs) {
    serverOffsetMs = sample;
  }
}
function serverNow(): number {
  return Date.now() + (hasServerOffset ? serverOffsetMs : 0);
}

/**
 * Pure helper for Fischer clock update after a completed move.
 * - Never resurrects an already-expired clock (<= 0 before increment).
 * - Never truncates 120m+60s down to 120m (caps at CLOCK_MAX_MS).
 */
export function applyFischerClock(
  currentMs: number,
  elapsedMs: number,
  incrementSec: number,
  maxMs = CLOCK_MAX_MS,
): number {
  const safeCurrent = Math.max(0, Math.round(Number(currentMs) || 0));
  const safeElapsed = Math.max(0, Math.min(maxMs, Math.round(Number(elapsedMs) || 0)));
  const remBeforeInc = safeCurrent - safeElapsed;
  if (remBeforeInc <= 0) return 0;
  const incMs = Math.max(0, Math.round((Number(incrementSec) || 0) * 1000));
  return clampInt(remBeforeInc + incMs, 0, maxMs);
}

function roomRef(code: string) {
  return doc(db, 'rooms', code);
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /quota exceeded/i.test(msg);
}

function isPermissionDenied(err: unknown): boolean {
  const code = (err && typeof err === 'object' && 'code' in err)
    ? String((err as { code?: unknown }).code || '').toLowerCase()
    : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();
  return code.includes('permission-denied') || msg.includes('missing or insufficient permissions');
}

function quotaLink(): string {
  return `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;
}

let currentUser: User | null = auth.currentUser;
let authReadyResolved = false;
let resolveAuthReady: ((u: User | null) => void) | null = null;
const authReadyPromise = new Promise<User | null>((res) => {
  resolveAuthReady = res;
});
const authListeners = new Set<(u: User | null) => void>();

// Single-flight anonymous auth promise + cancel controller so repeated taps never create duplicate users
let signInPromise: Promise<User> | null = null;
let authAbortCtrl: AbortController | null = null;

onAuthStateChanged(auth, (u) => {
  currentUser = u;
  if (!authReadyResolved) {
    authReadyResolved = true;
    resolveAuthReady?.(u);
    resolveAuthReady = null;
  }
  authListeners.forEach((fn) => {
    try {
      fn(u);
    } catch {
      // listener isolation
    }
  });
});

function requireUser(): User {
  const u = auth.currentUser;
  if (!u) {
    throw makeCodedError('SIGN_IN_REQUIRED', 'auth/not-signed-in');
  }
  return u;
}

function cancelPendingAuth(): void {
  if (authAbortCtrl) {
    try {
      authAbortCtrl.abort();
    } catch {
      // ignore
    }
    authAbortCtrl = null;
  }
}

async function runAnonymousSignIn(opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<User> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw makeCodedError('NETWORK_OFFLINE', 'auth/network-request-failed');
  }
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const externalSignal = opts?.signal;

  // Reuse already-signed-in user (anonymous OR legacy Google session) without calling network
  if (auth.currentUser) {
    currentUser = auth.currentUser;
    return auth.currentUser;
  }

  // Wait for persisted session recovery before deciding whether to create a new anonymous account
  const recovered = await withTimeoutAndAbort(authReadyPromise, timeoutMs, externalSignal, 'auth/timeout');
  if (recovered) {
    currentUser = recovered;
    return recovered;
  }
  if (auth.currentUser) {
    currentUser = auth.currentUser;
    return auth.currentUser;
  }

  // Single-flight anonymous sign-in: never start two concurrent signInAnonymously calls
  if (!signInPromise) {
    const raw = signInAnonymously(auth).then((res) => {
      currentUser = res.user;
      return res.user;
    });
    signInPromise = raw.finally(() => {
      signInPromise = null;
    });
  }

  authAbortCtrl = new AbortController();
  const localSignal = authAbortCtrl.signal;
  const onExtAbort = () => authAbortCtrl?.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      authAbortCtrl.abort();
    } else {
      externalSignal.addEventListener('abort', onExtAbort, { once: true });
    }
  }
  try {
    return await withTimeoutAndAbort(signInPromise, timeoutMs, localSignal, 'auth/timeout');
  } finally {
    if (externalSignal) externalSignal.removeEventListener('abort', onExtAbort);
    if (authAbortCtrl?.signal === localSignal) authAbortCtrl = null;
  }
}

export const CHESS_FB = {
  projectId: firebaseConfig.projectId,
  databaseId: firebaseConfig.firestoreDatabaseId,
  clockMaxMs: CLOCK_MAX_MS,
  maxMovesUciLen: MAX_MOVES_UCI_LEN,
  maxMoveCount: MAX_MOVE_COUNT,
  quotaLink,
  isQuotaError,
  classifyAuthError,
  tsToMs,
  serverNow,
  getServerOffset: () => serverOffsetMs,
  observeServerTs,
  applyFischerClock,
  testConnection,
  isAuthReady: () => authReadyResolved,
  waitAuthReady: () => authReadyPromise,
  isSigningIn: () => !!signInPromise,
  getUser: () => currentUser,
  onAuthChange: (fn: (u: User | null) => void) => {
    authListeners.add(fn);
    if (authReadyResolved) {
      try {
        fn(currentUser);
      } catch {
        // ignore
      }
    }
    return () => authListeners.delete(fn);
  },
  cancelAuth: cancelPendingAuth,
  ensureAuth: async (opts?: { timeoutMs?: number; signal?: AbortSignal }) => runAnonymousSignIn(opts),
  // Keep signIn alias for callers while strictly using anonymous auth (zero Google/popup/redirect)
  signIn: async (opts?: { timeoutMs?: number; signal?: AbortSignal }) => runAnonymousSignIn(opts),
  signOut: async () => {
    cancelPendingAuth();
    await signOut(auth);
    currentUser = null;
  },
  createRoom: async (
    rawCode: string,
    opts: { color: 'w' | 'b'; nick: string; roomName: string; baseMin: number; incSec: number; signal?: AbortSignal },
  ): Promise<{ code: string; room: RoomData } | null> => {
    const u = requireUser();
    const code = sanitizeRoomCode(rawCode);
    if (code.length < 3 || code.length > 16) return null;
    const baseMin = clampInt(opts.baseMin, 1, 120);
    const incSec = clampInt(opts.incSec, 0, 60);
    const nick = clampStr(opts.nick, NICK_MAX_LEN) || 'Player';
    const roomName = clampStr(opts.roomName, ROOM_NAME_MAX_LEN);
    const initMs = baseMin * 60000;
    const ref = roomRef(code);
    const path = `rooms/${code}`;
    try {
      const docPayload = {
        v: 1,
        status: 'waiting',
        roomName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lastMoveAt: serverTimestamp(),
        hostUid: u.uid,
        whiteUid: opts.color === 'w' ? u.uid : '',
        blackUid: opts.color === 'b' ? u.uid : '',
        whiteName: opts.color === 'w' ? nick : '',
        blackName: opts.color === 'b' ? nick : '',
        memberUids: [u.uid],
        clockOn: true,
        clockBase: baseMin,
        clockInc: incSec,
        clockW: initMs,
        clockB: initMs,
        movesUci: '',
        moveCount: 0,
        turn: 'w',
        drawBy: '',
        tbBy: '',
        resultType: '',
        resultWinner: '',
        resultReason: '',
        resetSeq: 0,
      };
      const created = await withTimeoutAndAbort(
        runTransaction(db, async (tx) => {
          const cur = await tx.get(ref);
          if (cur.exists()) return false;
          tx.set(ref, docPayload);
          return true;
        }),
        DEFAULT_OP_TIMEOUT_MS,
        opts.signal,
        'firestore/timeout',
      );
      if (!created) return null;
      return {
        code,
        room: {
          ...(docPayload as unknown as RoomData),
          createdAt: Date.now(),
          updatedAt: Date.now(),
          lastMoveAt: Date.now(),
        },
      };
    } catch (err) {
      if (isQuotaError(err)) throw err;
      const k = classifyAuthError(err);
      if (k === 'cancelled' || k === 'timeout') throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  },
  joinRoom: async (
    rawCode: string,
    nickRaw: string,
    opts?: { signal?: AbortSignal },
  ): Promise<{ room: RoomData } | { error: JoinRoomError }> => {
    const u = requireUser();
    const code = sanitizeRoomCode(rawCode);
    if (code.length < 3 || code.length > 16) return { error: 'roomNotFound' };
    const nick = clampStr(nickRaw, NICK_MAX_LEN) || 'Player';
    const ref = roomRef(code);
    const path = `rooms/${code}`;
    try {
      let errCode: JoinRoomError | null = null;
      const joined = await withTimeoutAndAbort(
        runTransaction(db, async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists()) {
            errCode = 'roomNotFound';
            return null;
          }
          const cur = snap.data() as RoomData;
          if (cur.status === 'over') {
            if (Array.isArray(cur.memberUids) && cur.memberUids.includes(u.uid)) return cur;
            errCode = 'roomOver';
            return null;
          }
          if (cur.status === 'playing') {
            if (Array.isArray(cur.memberUids) && cur.memberUids.includes(u.uid)) return cur;
            errCode = 'roomFull';
            return null;
          }
          if (cur.status !== 'waiting') {
            errCode = 'roomUnavailable';
            return null;
          }
          if (Array.isArray(cur.memberUids) && cur.memberUids.includes(u.uid)) {
            errCode = 'sameDevice';
            return null;
          }
          if (cur.whiteUid && cur.blackUid) {
            errCode = 'roomFull';
            return null;
          }
          const fillWhite = !cur.whiteUid;
          const patch = {
            status: 'playing' as const,
            whiteUid: fillWhite ? u.uid : cur.whiteUid,
            blackUid: fillWhite ? cur.blackUid : u.uid,
            whiteName: fillWhite ? nick : cur.whiteName,
            blackName: fillWhite ? cur.blackName : nick,
            memberUids: [cur.hostUid, u.uid],
            clockW: cur.clockW,
            clockB: cur.clockB,
            lastMoveAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          tx.update(ref, patch);
          return {
            ...cur,
            ...patch,
            lastMoveAt: Date.now(),
            updatedAt: Date.now(),
          };
        }),
        DEFAULT_OP_TIMEOUT_MS,
        opts?.signal,
        'firestore/timeout',
      );
      if (!joined) return { error: errCode || 'roomNotFound' };
      return { room: joined as RoomData };
    } catch (err) {
      if (isQuotaError(err)) throw err;
      const k = classifyAuthError(err);
      if (k === 'cancelled' || k === 'timeout') throw err;
      // Non-members attempting to read a playing/finished room receive permission-denied from rules
      if (isPermissionDenied(err)) {
        return { error: 'roomUnavailable' };
      }
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  },
  subscribeRoom: (
    code: string,
    onData: (room: RoomData | null) => void,
    onErr?: (err: unknown) => void,
  ): Unsubscribe => {
    const clean = sanitizeRoomCode(code);
    const path = `rooms/${clean}`;
    return onSnapshot(
      roomRef(clean),
      (snap) => {
        if (!snap.exists()) {
          onData(null);
          return;
        }
        const data = snap.data() as RoomData;
        if (!snap.metadata.fromCache && data.status === 'playing') {
          observeServerTs(data.updatedAt || data.lastMoveAt);
        }
        onData(data);
      },
      (err) => {
        if (onErr) onErr(err);
        else {
          try {
            handleFirestoreError(err, OperationType.GET, path);
          } catch {
            // logged cleanly
          }
        }
      },
    );
  },
  sendMove: async (
    code: string,
    uci: string,
    overResult: { type: string; winner?: string; reason?: string } | null,
  ): Promise<boolean> => {
    const u = requireUser();
    const clean = sanitizeRoomCode(code);
    const cleanUci = String(uci || '').toLowerCase().trim();
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(cleanUci)) return false;
    const ref = roomRef(clean);
    const path = `rooms/${clean}`;
    try {
      return await withTimeoutAndAbort(
        runTransaction(db, async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists()) return false;
          const r = snap.data() as RoomData;
          if (r.status !== 'playing') return false;
          const mover = r.turn;
          const myTurn = (mover === 'w' && r.whiteUid === u.uid) || (mover === 'b' && r.blackUid === u.uid);
          if (!myTurn) return false;
          if ((r.moveCount || 0) >= MAX_MOVE_COUNT) return false;
          const nextMoves = r.movesUci ? `${r.movesUci} ${cleanUci}` : cleanUci;
          if (nextMoves.length > MAX_MOVES_UCI_LEN) return false;
          let clockW = r.clockW;
          let clockB = r.clockB;
          if (r.clockOn) {
            const lastMs = tsToMs(r.lastMoveAt);
            const nowMs = serverNow();
            const rawElapsed = lastMs > 0 ? nowMs - lastMs : 0;
            const elapsed = rawElapsed > 0 ? Math.min(rawElapsed, CLOCK_MAX_MS) : 0;
            if (mover === 'w') clockW = applyFischerClock(clockW, elapsed, r.clockInc || 0);
            else clockB = applyFischerClock(clockB, elapsed, r.clockInc || 0);
          }
          let status: RoomData['status'] = 'playing';
          let resultType: RoomData['resultType'] = '';
          let resultWinner: RoomData['resultWinner'] = '';
          let resultReason: RoomData['resultReason'] = '';
          if (overResult) {
            if (overResult.type === 'mate') {
              status = 'over';
              resultType = 'mate';
              resultWinner = mover;
            } else if (overResult.type === 'stalemate') {
              status = 'over';
              resultType = 'stalemate';
            } else if (
              overResult.type === 'draw' &&
              (overResult.reason === 'r50' || overResult.reason === 'mat' || overResult.reason === 'rep')
            ) {
              status = 'over';
              resultType = 'draw';
              resultReason = overResult.reason;
            }
          }
          tx.update(ref, {
            movesUci: nextMoves,
            moveCount: r.moveCount + 1,
            turn: mover === 'w' ? 'b' : 'w',
            clockW,
            clockB,
            drawBy: '',
            tbBy: '',
            status,
            resultType,
            resultWinner,
            resultReason,
            lastMoveAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return true;
        }),
        DEFAULT_OP_TIMEOUT_MS,
        undefined,
        'firestore/timeout',
      );
    } catch (err) {
      if (isQuotaError(err)) throw err;
      const k = classifyAuthError(err);
      if (k === 'timeout') throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  },
  setDrawOffer: async (code: string, drawBy: '' | 'w' | 'b'): Promise<void> => {
    const clean = sanitizeRoomCode(code);
    const path = `rooms/${clean}`;
    try {
      await updateDoc(roomRef(clean), {
        drawBy,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (isQuotaError(err)) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  },
  setTakebackOffer: async (code: string, tbBy: '' | 'w' | 'b'): Promise<void> => {
    const clean = sanitizeRoomCode(code);
    const path = `rooms/${clean}`;
    try {
      await updateDoc(roomRef(clean), {
        tbBy,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (isQuotaError(err)) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  },
  acceptTakeback: async (code: string, newClocks?: { w: number; b: number }): Promise<void> => {
    const clean = sanitizeRoomCode(code);
    const ref = roomRef(clean);
    const path = `rooms/${clean}`;
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) return;
        const r = snap.data() as RoomData;
        if (r.status !== 'playing' || r.moveCount < 2 || !r.tbBy) return;
        const list = r.movesUci ? r.movesUci.split(' ').filter(Boolean) : [];
        if (list.length !== r.moveCount || list.length < 2) return;
        const trimmed = list.slice(0, list.length - 2).join(' ');
        tx.update(ref, {
          movesUci: trimmed,
          moveCount: r.moveCount - 2,
          turn: r.turn,
          clockW: newClocks ? clampInt(newClocks.w, 0, CLOCK_MAX_MS) : r.clockW,
          clockB: newClocks ? clampInt(newClocks.b, 0, CLOCK_MAX_MS) : r.clockB,
          tbBy: '',
          drawBy: '',
          lastMoveAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      if (isQuotaError(err)) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  },
  finishRoom: async (
    code: string,
    result: { type: 'resign' | 'timeout' | 'draw'; winner?: '' | 'w' | 'b'; reason?: '' | 'r50' | 'mat' | 'rep' | 'agree' | 'conn' },
  ): Promise<void> => {
    const clean = sanitizeRoomCode(code);
    const ref = roomRef(clean);
    const path = `rooms/${clean}`;
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) return;
        const r = snap.data() as RoomData;
        if (r.status !== 'playing') return;
        tx.update(ref, {
          status: 'over',
          resultType: result.type,
          resultWinner: result.winner || '',
          resultReason: result.reason || '',
          drawBy: '',
          tbBy: '',
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      if (isQuotaError(err)) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  },
  rematchRoom: async (code: string): Promise<void> => {
    const clean = sanitizeRoomCode(code);
    const ref = roomRef(clean);
    const path = `rooms/${clean}`;
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) return;
        const r = snap.data() as RoomData;
        if (r.status !== 'over' || (r.resetSeq || 0) >= 500) return;
        const initMs = clampInt((r.clockBase || 0) * 60000, 0, CLOCK_MAX_MS);
        tx.update(ref, {
          status: 'playing',
          whiteUid: r.blackUid,
          blackUid: r.whiteUid,
          whiteName: r.blackName,
          blackName: r.whiteName,
          movesUci: '',
          moveCount: 0,
          turn: 'w',
          clockW: initMs,
          clockB: initMs,
          drawBy: '',
          tbBy: '',
          resultType: '',
          resultWinner: '',
          resultReason: '',
          resetSeq: (r.resetSeq || 0) + 1,
          lastMoveAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      if (isQuotaError(err)) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  },
  deleteRoom: async (code: string): Promise<void> => {
    const clean = sanitizeRoomCode(code);
    try {
      await deleteDoc(roomRef(clean));
    } catch (err) {
      if (!String(err).includes('not-found') && !String(err).includes('permission-denied')) {
        console.warn('deleteRoom:', err);
      }
    }
  },
  subscribeMessages: (
    code: string,
    onData: (msgs: ChatMessageData[], meta?: { hasMore: boolean; oldestDoc: DocumentSnapshot | null }) => void,
    onErr?: (err: unknown) => void,
  ): Unsubscribe => {
    const clean = sanitizeRoomCode(code);
    const path = `rooms/${clean}/messages`;
    const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(50));
    return onSnapshot(
      q,
      (snap) => {
        const out: ChatMessageData[] = [];
        snap.forEach((d) => {
          out.push({ id: d.id, ...(d.data() as Omit<ChatMessageData, 'id'>) });
        });
        out.reverse();
        const oldestDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
        onData(out, { hasMore: snap.docs.length >= 50, oldestDoc });
      },
      (err) => {
        if (onErr) onErr(err);
        else {
          try {
            handleFirestoreError(err, OperationType.LIST, path);
          } catch {
            // logged cleanly
          }
        }
      },
    );
  },
  loadOlderMessages: async (
    code: string,
    beforeDoc: DocumentSnapshot,
  ): Promise<{ msgs: ChatMessageData[]; hasMore: boolean; oldestDoc: DocumentSnapshot | null }> => {
    const clean = sanitizeRoomCode(code);
    const path = `rooms/${clean}/messages`;
    try {
      const q = query(collection(db, path), orderBy('createdAt', 'desc'), startAfter(beforeDoc), limit(50));
      const snap = await getDocs(q);
      const out: ChatMessageData[] = [];
      snap.forEach((d) => {
        out.push({ id: d.id, ...(d.data() as Omit<ChatMessageData, 'id'>) });
      });
      out.reverse();
      const oldestDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
      return { msgs: out, hasMore: snap.docs.length >= 50, oldestDoc };
    } catch (err) {
      if (isQuotaError(err)) throw err;
      handleFirestoreError(err, OperationType.LIST, path);
    }
  },
  sendMessage: async (code: string, color: 'w' | 'b', senderName: string, text: string): Promise<void> => {
    const u = requireUser();
    const clean = sanitizeRoomCode(code);
    const cleanText = clampStr(text, CHAT_TEXT_MAX_LEN);
    const cleanName = clampStr(senderName, NICK_MAX_LEN) || 'Player';
    if (!cleanText) return;
    const path = `rooms/${clean}/messages`;
    try {
      await addDoc(collection(db, path), {
        senderUid: u.uid,
        senderName: cleanName,
        color,
        text: cleanText,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      if (isQuotaError(err)) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  },
};

declare global {
  interface Window {
    CHESS_FB?: typeof CHESS_FB;
  }
}

if (typeof window !== 'undefined') {
  window.CHESS_FB = CHESS_FB;
  if (typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent('chess-fb-ready', { detail: CHESS_FB }));
    } catch {
      // ignore in restricted environments
    }
  }
}
