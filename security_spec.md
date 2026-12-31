# Security Specification — Online Chess 2.0 (Anonymous Auth + Firestore)

## 1. Data Invariants
1. **No PII in shared rooms**: `rooms/{roomCode}` stores only opaque Firebase UIDs (anonymous or legacy signed-in) and short display nicknames (`<= 24` chars). Emails, phone numbers, and tokens are never required or stored.
2. **Strict Room Membership**: Only the creator (`hostUid`) occupies a seat on creation; a second distinct authenticated user (`request.auth.uid`) joins the empty seat. Once `status == 'playing'`, `memberUids` is immutable.
3. **Anonymous Auth Compatibility**: Rules enforce `isSignedIn()` with a valid non-empty UID (`1..128` chars) rather than `email_verified`, supporting Firebase Anonymous Auth and preserving access for existing legacy signed-in users.
4. **Turn-Enforced Moves**: Only the authenticated UID assigned to `existing().turn` may append a move, incrementing `moveCount` by exactly `+1` and flipping `turn`.
5. **Immutable Terminal Results**: Once `status == 'over'`, no move/draw/takeback/result override is permitted; only a color-swapping rematch incrementing `resetSeq` by exactly `+1` may restart the match.
6. **Isolated Immutable Chat**: `rooms/{roomCode}/messages/{msgId}` requires authenticated parent room membership via `get()`, matches `senderUid == request.auth.uid`, matches the player's actual color, and forbids updates/deletes.
7. **Temporal Integrity**: `createdAt`, `updatedAt`, and `lastMoveAt` must always equal `request.time`.
8. **Aligned Bounds**: `movesUci <= 7200` chars (strictly matching `^[a-h1-8qrbn ]*$`) and `moveCount <= 1200` (600 full moves, including promotions), `clockW`/`clockB` `0..36000000` ms (10h ceiling preventing Fischer 120m+60s truncation), `roomName <= 30` chars (supports Unicode/Russian), `text <= 140`, `memberUids.size() <= 2`, `roomCode` matches `^[A-Z0-9_\-]{3,16}$`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Unauthenticated Room Create**: `request.auth == null` creating `/rooms/ABCDE`.
2. **Empty/Oversized UID Create**: Malformed `hostUid` (`""` or `> 128` chars) creating `/rooms/ABCDE`.
3. **Identity Spoofing on Create**: `hostUid: "victim-uid"` when `request.auth.uid == "attacker-uid"`.
4. **Shadow Ghost Field**: Valid room payload plus `isAdmin: true`.
5. **Invalid Room Code Poisoning**: Document ID `"bad!@#"` or 200-character junk string.
6. **Self-Join Same Room**: Host joins their own `waiting` room to fill both seats.
7. **Out-of-Turn Move**: Black UID submits a move while `existing().turn == 'w'`.
8. **Skip Move Counter**: Playing move sets `moveCount: existing().moveCount + 5`.
9. **Client Timestamp Forgery**: `updatedAt: 1700000000000` instead of `serverTimestamp()`.
10. **Opponent Forced Resign**: White UID writes `status: 'over', resultType: 'resign', resultWinner: 'w'`.
11. **Chat Impersonation / Outsider**: Non-member creates `/rooms/ABCDE/messages/m1`, or White player sets `color: 'b'`.
12. **Blanket List Scraping**: Listing `/rooms` without `where('memberUids', 'array-contains', request.auth.uid)`.

## 3. Additional Boundary Tests
- **Clock Poisoning**: `clockW: 999999999` (`> 36000000`) rejected.
- **Move String Poisoning**: `movesUci` containing `;DROP` or `> 7200` chars rejected.
- **Long Valid Game Accepted**: `moveCount: 450` with 450 valid UCI tokens (`~2300` chars) accepted by rules.
- **120m+60s Fischer Clock Accepted**: `clockW: 7258000` (`120:58`) accepted by rules.
