import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  runTransaction,
  updateDoc,
  deleteDoc,
  addDoc,
  collection,
  query,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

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
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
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

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const u = auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: u?.uid ?? null,
      email: u?.email ?? null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId ?? null,
      providerInfo:
        u?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

function checkOnlineStatus(): void {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    console.error('Please check your Firebase configuration.');
  }
}

if (typeof window !== 'undefined') {
  checkOnlineStatus();
}

function clampStr(v: unknown, maxLen: number): string {
  return String(v ?? '').trim().slice(0, maxLen);
}

function clampInt(v: unknown, min: number, max: number): number {
  const n = Math.round(Number(v) || 0);
  return Math.max(min, Math.min(max, n));
}

function sanitizeRoomCode(raw: string): string {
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

function roomRef(code: string) {
  return doc(db, 'rooms', code);
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /quota exceeded/i.test(msg);
}

function quotaLink(): string {
  return `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;
}

let currentUser: User | null = auth.currentUser;
const authListeners = new Set<(u: User | null) => void>();

onAuthStateChanged(auth, (u) => {
  currentUser = u;
  authListeners.forEach((fn) => {
    try {
      fn(u);
    } catch {
      // ignore listener errors
    }
  });
});

function requireUser(): User {
  const u = auth.currentUser;
  if (!u) {
    throw new Error('SIGN_IN_REQUIRED');
  }
  return u;
}

export const CHESS_FB = {
  projectId: firebaseConfig.projectId,
  databaseId: firebaseConfig.firestoreDatabaseId,
  quotaLink,
  isQuotaError,
  tsToMs,
  getUser: () => currentUser,
  onAuthChange: (fn: (u: User | null) => void) => {
    authListeners.add(fn);
    try {
      fn(currentUser);
    } catch {
      // ignore
    }
    return () => authListeners.delete(fn);
  },
  signIn: async () => {
    const res = await signInWithPopup(auth, googleProvider);
    currentUser = res.user;
    return res.user;
  },
  signOut: async () => {
    await signOut(auth);
    currentUser = null;
  },
  createRoom: async (
    rawCode: string,
    opts: { color: 'w' | 'b'; nick: string; roomName: string; baseMin: number; incSec: number },
  ): Promise<{ code: string; room: RoomData } | null> => {
    const u = requireUser();
    const code = sanitizeRoomCode(rawCode);
    if (code.length < 3 || code.length > 16) return null;
    const baseMin = clampInt(opts.baseMin, 1, 120);
    const incSec = clampInt(opts.incSec, 0, 60);
    const nick = clampStr(opts.nick, 24) || 'Player';
    const roomName = clampStr(opts.roomName, 30);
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
      const created = await runTransaction(db, async (tx) => {
        const cur = await tx.get(ref);
        if (cur.exists()) return false;
        tx.set(ref, docPayload);
        return true;
      });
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
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  },
  joinRoom: async (
    rawCode: string,
    nickRaw: string,
  ): Promise<{ room: RoomData } | { error: 'roomNotFound' | 'sameDevice' }> => {
    const u = requireUser();
    const code = sanitizeRoomCode(rawCode);
    if (code.length < 3 || code.length > 16) return { error: 'roomNotFound' };
    const nick = clampStr(nickRaw, 24) || 'Player';
    const ref = roomRef(code);
    const path = `rooms/${code}`;
    try {
      let errCode: 'roomNotFound' | 'sameDevice' | null = null;
      const joined = await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) {
          errCode = 'roomNotFound';
          return null;
        }
        const cur = snap.data() as RoomData;
        if (cur.status === 'over') {
          if (cur.memberUids.includes(u.uid)) return cur;
          errCode = 'roomNotFound';
          return null;
        }
        if (cur.status === 'playing') {
          if (cur.memberUids.includes(u.uid)) return cur;
          errCode = 'roomNotFound';
          return null;
        }
        if (cur.status !== 'waiting') {
          errCode = 'roomNotFound';
          return null;
        }
        if (cur.memberUids.includes(u.uid)) {
          errCode = 'sameDevice';
          return null;
        }
        if (cur.whiteUid && cur.blackUid) {
          errCode = 'roomNotFound';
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
      });
      if (!joined) return { error: errCode || 'roomNotFound' };
      return { room: joined as RoomData };
    } catch (err) {
      if (isQuotaError(err)) throw err;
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
        onData(snap.data() as RoomData);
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
      return await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) return false;
        const r = snap.data() as RoomData;
        if (r.status !== 'playing') return false;
        const mover = r.turn;
        const myTurn = (mover === 'w' && r.whiteUid === u.uid) || (mover === 'b' && r.blackUid === u.uid);
        if (!myTurn) return false;
        const nextMoves = r.movesUci ? `${r.movesUci} ${cleanUci}` : cleanUci;
        if (nextMoves.length > 2200) return false;
        let clockW = r.clockW;
        let clockB = r.clockB;
        if (r.clockOn) {
          const lastMs = tsToMs(r.lastMoveAt);
          const elapsed = lastMs > 0 ? Math.max(0, Date.now() - lastMs) : 0;
          const incMs = (r.clockInc || 0) * 1000;
          if (mover === 'w') clockW = clampInt(clockW - elapsed + incMs, 0, 7200000);
          else clockB = clampInt(clockB - elapsed + incMs, 0, 7200000);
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
      });
    } catch (err) {
      if (isQuotaError(err)) throw err;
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
          clockW: newClocks ? clampInt(newClocks.w, 0, 7200000) : r.clockW,
          clockB: newClocks ? clampInt(newClocks.b, 0, 7200000) : r.clockB,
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
        const initMs = clampInt((r.clockBase || 0) * 60000, 0, 7200000);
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
      // ignore if already deleted by peer
      if (!String(err).includes('not-found') && !String(err).includes('permission-denied')) {
        console.warn('deleteRoom:', err);
      }
    }
  },
  subscribeMessages: (
    code: string,
    onData: (msgs: ChatMessageData[]) => void,
    onErr?: (err: unknown) => void,
  ): Unsubscribe => {
    const clean = sanitizeRoomCode(code);
    const path = `rooms/${clean}/messages`;
    const q = query(collection(db, path), orderBy('createdAt', 'asc'), limit(50));
    return onSnapshot(
      q,
      (snap) => {
        const out: ChatMessageData[] = [];
        snap.forEach((d) => {
          out.push({ id: d.id, ...(d.data() as Omit<ChatMessageData, 'id'>) });
        });
        onData(out);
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
  sendMessage: async (code: string, color: 'w' | 'b', senderName: string, text: string): Promise<void> => {
    const u = requireUser();
    const clean = sanitizeRoomCode(code);
    const cleanText = clampStr(text, 140);
    const cleanName = clampStr(senderName, 24) || 'Player';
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

window.CHESS_FB = CHESS_FB;
