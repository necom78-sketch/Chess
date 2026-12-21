# Security Specification — Online Chess (Firestore Enterprise)

## 1. Data Invariants
1. **No PII in shared rooms**: `rooms/{roomCode}` stores only opaque Firebase UIDs and short display nicknames (`<= 24` chars). Emails, phone numbers, and tokens are never stored.
2. **Strict Room Membership**: Only the creator (`hostUid`) occupies a seat on creation; a second distinct verified user joins the empty seat. Once `status == 'playing'`, `memberUids` is immutable.
3. **Turn-Enforced Moves**: Only the verified user assigned to `existing().turn` may append a move, incrementing `moveCount` by exactly `+1` and flipping `turn`.
4. **Immutable Terminal Results**: Once `status == 'over'`, no move/draw/takeback/result override is permitted; only a color-swapping rematch incrementing `resetSeq` by exactly `+1` may restart the match.
5. **Isolated Immutable Chat**: `rooms/{roomCode}/messages/{msgId}` requires verified parent room membership via `get()`, matches `senderUid == request.auth.uid`, matches the player's actual color, and forbids updates/deletes.
6. **Temporal Integrity**: `createdAt`, `updatedAt`, and `lastMoveAt` must always equal `request.time`.
7. **Compact Free-Tier Bounds**: `movesUci <= 2200` chars (strictly matching `^[a-h1-8qrbn ]*$`), `roomName <= 30`, `text <= 140`, `memberUids.size() <= 2`, `roomCode` matches `^[A-Z0-9_\-]{3,16}$`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Unauthenticated Room Create**: `request.auth == null` creating `/rooms/ABCDE`.
2. **Unverified Email Create**: `email_verified: false` creating `/rooms/ABCDE`.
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
