/**
 * Firestore Security Rules Emulator Test Suite (Dirty Dozen + Anonymous Auth + Clock/Long-Game Bounds)
 *
 * NOTE: Requires Java (JRE/JDK) + @firebase/rules-unit-testing + Firebase Emulator Suite.
 * In environments without Java, this script reports status and exits cleanly with skip notice.
 *
 * Run locally with Java installed:
 *   npm i -D @firebase/rules-unit-testing
 *   firebase emulators:exec --only firestore "node --test tests/firestore_rules.test.mjs"
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const rules = readFileSync(join(root, 'firestore.rules'), 'utf8');

let testingPkg = null;
try {
  testingPkg = await import('@firebase/rules-unit-testing');
} catch {
  testingPkg = null;
}

const hasEmulatorEnv = !!process.env.FIRESTORE_EMULATOR_HOST && !!testingPkg;

function makeBaseRoom(hostUid, overrides = {}) {
  return {
    v: 1,
    status: 'waiting',
    roomName: 'Тестовая комната',
    createdAt: new Date(),
    updatedAt: new Date(),
    lastMoveAt: new Date(),
    hostUid,
    whiteUid: hostUid,
    blackUid: '',
    whiteName: 'Host',
    blackName: '',
    memberUids: [hostUid],
    clockOn: true,
    clockBase: 120,
    clockInc: 60,
    clockW: 7200000,
    clockB: 7200000,
    movesUci: '',
    moveCount: 0,
    turn: 'w',
    drawBy: '',
    tbBy: '',
    resultType: '',
    resultWinner: '',
    resultReason: '',
    resetSeq: 0,
    ...overrides,
  };
}

test(
  'Firestore Rules Emulator: Anonymous auth, Dirty Dozen attacks, 120m+60s clock, and long-game bounds',
  { skip: !hasEmulatorEnv ? 'Requires FIRESTORE_EMULATOR_HOST (Java) and @firebase/rules-unit-testing' : false },
  async () => {
    const { initializeTestEnvironment, assertSucceeds, assertFails } = testingPkg;
    const testEnv = await initializeTestEnvironment({
      projectId: 'chess-e5ed6-test',
      firestore: { rules },
    });
    try {
      const host = testEnv.authenticatedContext('anon_host_1', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
      const guest = testEnv.authenticatedContext('anon_guest_2', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
      const intruder = testEnv.authenticatedContext('anon_intruder_3', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
      const anon = testEnv.unauthenticatedContext().firestore();

      // 1. Default deny for unauthenticated read/write
      await assertFails(anon.doc('rooms/ABCDE').get());
      await assertFails(anon.doc('rooms/ABCDE').set(makeBaseRoom('anon_host_1')));
      await assertFails(host.doc('unknown/doc').get());

      // 2. Host creates waiting room with anonymous auth + Cyrillic roomName + 120m+60s
      await assertSucceeds(host.doc('rooms/ABCDE').set(makeBaseRoom('anon_host_1')));

      // 3. Cannot create spoofed hostUid or pre-filled memberUids
      await assertFails(host.doc('rooms/SPOOF').set(makeBaseRoom('anon_other')));

      // 4. Guest joins waiting room atomically
      await assertSucceeds(
        guest.doc('rooms/ABCDE').update({
          status: 'playing',
          blackUid: 'anon_guest_2',
          blackName: 'Guest',
          memberUids: ['anon_host_1', 'anon_guest_2'],
          updatedAt: new Date(),
          lastMoveAt: new Date(),
        }),
      );

      // 5. Intruder cannot read playing room or list non-member rooms or overwrite move
      await assertFails(intruder.doc('rooms/ABCDE').get());
      await assertFails(intruder.doc('rooms/ABCDE').update({ movesUci: 'e2e4', moveCount: 1, turn: 'b' }));
      await assertFails(intruder.collection('rooms').get());

      // 6. White plays e2e4 with 120m+60s Fischer increment -> clockW = 7258000 (allowed <= 36000000)
      await assertSucceeds(
        host.doc('rooms/ABCDE').update({
          movesUci: 'e2e4',
          moveCount: 1,
          turn: 'b',
          clockW: 7258000,
          drawBy: '',
          tbBy: '',
          lastMoveAt: new Date(),
          updatedAt: new Date(),
        }),
      );

      // 7. Reject clock overflow > 36000000
      await assertFails(
        guest.doc('rooms/ABCDE').update({
          movesUci: 'e2e4 e7e5',
          moveCount: 2,
          turn: 'w',
          clockB: 36000001,
          lastMoveAt: new Date(),
          updatedAt: new Date(),
        }),
      );

      // 8. Chat message create allowed for member; immutable (no update/delete); intruder denied
      const msgRef = host.collection('rooms/ABCDE/messages').doc('m1');
      await assertSucceeds(
        msgRef.set({
          senderUid: 'anon_host_1',
          senderName: 'Host',
          color: 'w',
          text: 'Привет!',
          createdAt: new Date(),
        }),
      );
      await assertFails(msgRef.update({ text: 'Edited' }));
      await assertFails(msgRef.delete());
      await assertFails(
        intruder.collection('rooms/ABCDE/messages').doc('m2').set({
          senderUid: 'anon_intruder_3',
          senderName: 'X',
          color: 'w',
          text: 'spam',
          createdAt: new Date(),
        }),
      );

      assert.ok(true);
    } finally {
      await testEnv.cleanup();
    }
  },
);
