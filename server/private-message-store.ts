import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Viewer } from "./auth.ts";
import { row, rows, transaction } from "./db.ts";
import type { MessageDevice } from "./message-consent.ts";
import { isModerationRestricted } from "./moderation-policy.ts";
import { approvedOlmEnvelope } from "./olm-admission.ts";

type State =
  "issuing" | "unknown" | "proof" | "active" | "revoking" | "revoked";
export type Slot = {
  owner: string;
  session: string;
  generation: string;
  userId: string;
  deviceId: string;
  registered: number;
  state: State;
  bearer: string | null;
  curve25519: string | null;
  ed25519: string | null;
};

type Pair = {
  id: string;
  a: string;
  b: string;
  aGen: string;
  bGen: string;
  expiresAt: number;
  state: "pending" | "joining" | "active";
  roomId: string | null;
};

type Receipt = { id: string; expiresAt: number; digest: string };
export type MailEvent = { sender: string; type: string; content: object };

const hour = 3_600_000;
const pairLifetime = 7 * 24 * hour;
const payloadLifetime = 24 * hour;
const controlLifetime = 5 * 60_000;
const maxPeers = 8;
const maxMailbox = 96;
const maxReceipts = 128;
const maxGlobalReceipts = 8192;
const maxPrivateDevices = 128;

export function device(slot: Slot): MessageDevice | undefined {
  const { userId, deviceId, curve25519, ed25519 } = slot;
  if (slot.state === "active" && curve25519 && ed25519)
    return { userId, deviceId, curve25519, ed25519 };
}

export function makePrivateMessageStore(
  db: DatabaseSync,
  path: string,
  serverName: string,
  now: () => number,
) {
  // Application SQLite backups capture only main, never the independent private
  // relay state. All authorization decisions and writes use this connection.
  db.prepare("ATTACH DATABASE ? AS private_dm").run(path);
  db.exec(`
    PRAGMA private_dm.journal_mode = WAL;
    PRAGMA private_dm.synchronous = FULL;
    PRAGMA private_dm.secure_delete = ON;
    CREATE TABLE IF NOT EXISTS private_dm.slots(
      owner TEXT PRIMARY KEY, session TEXT NOT NULL,
      generation TEXT NOT NULL UNIQUE, userId TEXT NOT NULL UNIQUE,
      deviceId TEXT NOT NULL UNIQUE, registered INTEGER NOT NULL CHECK(registered IN (0,1)),
      state TEXT NOT NULL CHECK(state IN ('issuing','unknown','proof','active','revoking','revoked')),
      bearer TEXT, curve25519 TEXT, ed25519 TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS private_dm.pairs(
      id TEXT PRIMARY KEY, a TEXT NOT NULL, b TEXT NOT NULL,
      aGen TEXT NOT NULL, bGen TEXT NOT NULL, expiresAt INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','joining','active')), roomId TEXT,
      CHECK (a <> b)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS private_dm.pairs_a ON pairs(a);
    CREATE INDEX IF NOT EXISTS private_dm.pairs_b ON pairs(b);
    CREATE TABLE IF NOT EXISTS private_dm.queue(
      id TEXT PRIMARY KEY, pairId TEXT NOT NULL REFERENCES pairs(id) ON DELETE CASCADE,
      source TEXT NOT NULL, target TEXT NOT NULL,
      retry TEXT NOT NULL, digest TEXT NOT NULL,
      payload TEXT, expiresAt INTEGER NOT NULL, UNIQUE (pairId,source,retry)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS private_dm.queue_pending ON queue(target,expiresAt) WHERE payload IS NOT NULL;
    CREATE TABLE IF NOT EXISTS private_dm.room_cleanup (
      roomId TEXT PRIMARY KEY, first TEXT NOT NULL, second TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS private_dm.room_attempts (
      id TEXT PRIMARY KEY, a TEXT NOT NULL, b TEXT NOT NULL,
      first TEXT NOT NULL, second TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('creating','known','unknown')),
      roomId TEXT, inviteStarted INTEGER NOT NULL DEFAULT 0 CHECK(inviteStarted IN (0,1)),
      CHECK ((roomId IS NOT NULL) = (state='known'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS private_dm.room_attempts_pair ON room_attempts(a,b);

    DROP TRIGGER IF EXISTS private_dm.cleanup_pair;
    CREATE TRIGGER private_dm.cleanup_pair AFTER DELETE ON pairs
      WHEN OLD.roomId IS NOT NULL AND OLD.state='active'
      BEGIN
        INSERT OR IGNORE INTO room_cleanup(roomId,first,second)
          SELECT OLD.roomId,a.userId,b.userId
          FROM slots AS a, slots AS b WHERE a.owner=OLD.a AND b.owner=OLD.b;
      END;
    CREATE TABLE IF NOT EXISTS private_dm.clock (floor INTEGER NOT NULL);
    INSERT INTO private_dm.clock SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM private_dm.clock);
  `);
  // Previous preview builds invited during create; preserve the conservative
  // two-member cleanup disposition for their existing known attempts.
  if (
    !db
      .prepare("PRAGMA private_dm.table_info(room_attempts)")
      .all()
      .some((column) => column.name === "inviteStarted")
  )
    db.exec(`ALTER TABLE private_dm.room_attempts
      ADD COLUMN inviteStarted INTEGER NOT NULL DEFAULT 1 CHECK(inviteStarted IN (0,1))`);
  // A crash after dispatch cannot authorize retry or resurrect a generation.
  transaction(db, () => {
    db.exec(
      "UPDATE private_dm.slots SET state='unknown', bearer=NULL WHERE state='issuing'",
    );
    db.exec(`
      UPDATE private_dm.room_attempts SET state='unknown' WHERE state='creating';
      INSERT OR IGNORE INTO private_dm.room_cleanup(roomId,first,second)
        SELECT roomId,first,CASE inviteStarted WHEN 1 THEN second ELSE first END
        FROM private_dm.room_attempts WHERE state='known';
      DELETE FROM private_dm.pairs WHERE state='joining';
      DELETE FROM private_dm.room_attempts WHERE state='known';
    `);
  });

  function current(): number {
    const n = now();
    const floor =
      row<{ floor: number }>(db, "SELECT floor FROM private_dm.clock")?.floor ??
      0;
    if (
      !Number.isSafeInteger(n) ||
      n < floor ||
      n > Number.MAX_SAFE_INTEGER - pairLifetime
    )
      return 0;
    if (n > floor) db.prepare("UPDATE private_dm.clock SET floor=?").run(n);
    return n;
  }

  function slot(owner: string) {
    return row<Slot>(db, "SELECT * FROM private_dm.slots WHERE owner=?", owner);
  }

  function activeSession(s: Slot, t: number) {
    return (
      t > 0 &&
      !isModerationRestricted(db, s.owner) &&
      !!row(
        db,
        `SELECT 1 FROM sessions JOIN identities ON identities.id=sessions.identity_id
        WHERE sessions.identity_id=? AND sessions.id=? AND sessions.expires_at>?
          AND identities.deleted_at IS NULL`,
        s.owner,
        s.session,
        t,
      )
    );
  }

  function mine(viewer: Viewer, t: number, proof = false) {
    const s = slot(viewer.id);
    if (
      s?.session === viewer.session &&
      (s.state === "active" || (proof && s.state === "proof")) &&
      activeSession(s, t)
    )
      return s;
  }

  function exact(a: Slot) {
    const b = slot(a.owner);
    return b?.generation === a.generation && b?.session === a.session
      ? b
      : undefined;
  }

  function reserve(viewer: Viewer, t: number) {
    const prior = slot(viewer.id);
    if (prior && prior.state !== "revoked") return;
    if (
      prior === undefined &&
      row<{ n: number }>(db, "SELECT count(*) AS n FROM private_dm.slots")!.n >=
        maxPrivateDevices
    )
      return;
    const generation = randomUUID();
    const userId =
      prior?.userId ??
      "@dc_" + randomBytes(16).toString("hex") + ":" + serverName;
    const deviceId = "D" + randomBytes(16).toString("hex");
    db.prepare(
      `INSERT INTO private_dm.slots(owner,session,generation,userId,deviceId,registered,state)
      VALUES (?,?,?,?,?,?,'issuing')
      ON CONFLICT(owner) DO UPDATE SET session=excluded.session,generation=excluded.generation,
      deviceId=excluded.deviceId,state='issuing',bearer=NULL,curve25519=NULL,ed25519=NULL`,
    ).run(
      viewer.id,
      viewer.session,
      generation,
      userId,
      deviceId,
      prior?.registered ?? 0,
    );
    const target = slot(viewer.id)!;
    if (!activeSession(target, t)) {
      db.prepare(
        "UPDATE private_dm.slots SET state='revoked' WHERE generation=?",
      ).run(generation);
      return;
    }
    return target;
  }

  // The caller has seen a successful registration response and has not yet
  // issued a Matrix device token. Treat a concurrent cancellation as known
  // no-device rather than starting another upstream identity operation.
  function didRegister(s: Slot, t: number) {
    const present = exact(s);
    if (!present || !["issuing", "unknown"].includes(present.state))
      return false;
    const admit = present.state === "issuing" && activeSession(present, t);
    db.prepare(
      "UPDATE private_dm.slots SET registered=1,state=? WHERE generation=?",
    ).run(admit ? "issuing" : "revoked", s.generation);
    return admit;
  }

  function settleIssue(s: Slot, bearer: string, t: number) {
    const recovered = exact(s);
    if (!recovered || !["issuing", "unknown"].includes(recovered.state)) return;
    // A definite response to the original call can justify deleting the exact
    // late-issued device, never restoring access after cancellation.
    const usable = recovered.state === "issuing" && activeSession(recovered, t);
    db.prepare(
      "UPDATE private_dm.slots SET state=?,registered=1,bearer=? WHERE generation=?",
    ).run(usable ? "proof" : "revoking", usable ? bearer : null, s.generation);
    return usable ? slot(s.owner) : undefined;
  }

  function lostIssue(s: Slot) {
    db.prepare(
      "UPDATE private_dm.slots SET state='unknown',bearer=NULL WHERE generation=? AND state='issuing'",
    ).run(s.generation);
  }

  function reservePins(
    s: Slot,
    pins: { curve25519: string; ed25519: string },
    t: number,
  ) {
    const currentSlot = exact(s);
    if (
      !currentSlot ||
      !activeSession(currentSlot, t) ||
      !["proof", "active"].includes(currentSlot.state)
    )
      return false;
    if (currentSlot.curve25519 !== null || currentSlot.ed25519 !== null)
      return (
        currentSlot.curve25519 === pins.curve25519 &&
        currentSlot.ed25519 === pins.ed25519
      );
    if (currentSlot.state !== "proof") return false;
    return !!db
      .prepare(
        "UPDATE private_dm.slots SET curve25519=?,ed25519=? WHERE generation=? AND state='proof'",
      )
      .run(pins.curve25519, pins.ed25519, s.generation).changes;
  }

  function confirm(
    s: Slot,
    pins: { curve25519: string; ed25519: string },
    t: number,
  ) {
    const currentSlot = exact(s);
    if (!currentSlot || !activeSession(currentSlot, t)) return;
    if (
      currentSlot.state === "active" &&
      currentSlot.curve25519 === pins.curve25519 &&
      currentSlot.ed25519 === pins.ed25519
    )
      return currentSlot;
    if (
      currentSlot.state !== "proof" ||
      currentSlot.curve25519 !== pins.curve25519 ||
      currentSlot.ed25519 !== pins.ed25519
    )
      return;
    db.prepare(
      "UPDATE private_dm.slots SET state='active',curve25519=?,ed25519=? WHERE generation=?",
    ).run(pins.curve25519, pins.ed25519, s.generation);
    return slot(s.owner);
  }

  function invalidatePair(a: string, b: string) {
    db.prepare(
      "DELETE FROM private_dm.pairs WHERE (a=?1 AND b=?2) OR (a=?2 AND b=?1)",
    ).run(a, b);
  }

  function revoke(s: Slot) {
    db.prepare("DELETE FROM private_dm.pairs WHERE a=?1 OR b=?1").run(s.owner);
    db.prepare(
      "UPDATE private_dm.slots SET state='unknown' WHERE generation=? AND state='issuing'",
    ).run(s.generation);
    db.prepare(
      `UPDATE private_dm.slots SET state='revoking', bearer=NULL, curve25519=NULL, ed25519=NULL
      WHERE generation=? AND state IN ('proof','active')`,
    ).run(s.generation);
  }

  function finishDelete(s: Slot) {
    db.prepare(
      "UPDATE private_dm.slots SET state='revoked' WHERE generation=? AND state='revoking'",
    ).run(s.generation);
  }

  function pairBlocked(a: string, b: string) {
    return !!row(
      db,
      "SELECT 1 FROM blocks WHERE (owner=?1 AND target=?2) OR (owner=?2 AND target=?1)",
      a,
      b,
    );
  }

  function resolved(p: Pair, t: number) {
    if (!t || p.expiresAt <= t || pairBlocked(p.a, p.b)) return;
    const a = slot(p.a),
      b = slot(p.b);
    if (
      !a ||
      !b ||
      a.generation !== p.aGen ||
      b.generation !== p.bGen ||
      !device(a) ||
      !device(b) ||
      !activeSession(a, t) ||
      !activeSession(b, t)
    )
      return;
    return { p, a, b };
  }

  function readPairs(viewer: Viewer, t: number) {
    const own = mine(viewer, t);
    if (!own) return [];
    return rows<Pair>(
      db,
      "SELECT * FROM private_dm.pairs WHERE a=?1 OR b=?1 ORDER BY rowid DESC",
      viewer.id,
    ).flatMap((p) => {
      const r = resolved(p, t);
      if (!r) return [];
      return [{ p, own, other: p.a === viewer.id ? r.b : r.a }];
    });
  }

  function onePair(viewer: Viewer, id: string, t: number) {
    return readPairs(viewer, t).find((item) => item.p.id === id);
  }

  function request(viewer: Viewer, username: string, t: number) {
    const own = mine(viewer, t);
    const recipient = row<{ id: string }>(
      db,
      "SELECT id FROM identities WHERE username=? AND deleted_at IS NULL",
      username,
    )?.id;
    if (
      !own ||
      !recipient ||
      recipient === own.owner ||
      pairBlocked(own.owner, recipient)
    )
      return;
    if (hasRoomAttempt(own.owner, recipient)) return;
    const other = slot(recipient);
    if (!other || !device(other) || !activeSession(other, t)) return;
    const currentPairs = readPairs(viewer, t);
    if (
      currentPairs.length >= maxPeers ||
      currentPairs.some((x) => x.other.owner === recipient)
    )
      return;
    const matches = rows<Pair>(
      db,
      "SELECT * FROM private_dm.pairs WHERE a=?1 OR b=?1",
      recipient,
    );
    if (matches.filter((p) => resolved(p, t)).length >= maxPeers) return;
    const id = randomUUID();
    db.prepare(
      `INSERT INTO private_dm.pairs(id,a,b,aGen,bGen,expiresAt,state)
      VALUES (?,?,?,?,?,?,'pending')`,
    ).run(
      id,
      own.owner,
      other.owner,
      own.generation,
      other.generation,
      t + pairLifetime,
    );
    return id;
  }

  function hasRoomAttempt(a: string, b: string) {
    return !!row(
      db,
      "SELECT 1 FROM private_dm.room_attempts WHERE (a=?1 AND b=?2) OR (a=?2 AND b=?1)",
      a,
      b,
    );
  }

  function reconciliation(viewer: Viewer, t: number) {
    if (!t) return 0;
    return row<{ n: number }>(
      db,
      `SELECT count(*) AS n FROM private_dm.room_attempts
      WHERE state='unknown' AND (a=?1 OR b=?1)`,
      viewer.id,
    )!.n;
  }

  function admitAccept(viewer: Viewer, id: string, t: number) {
    const item = onePair(viewer, id, t);
    if (item?.p.b !== viewer.id || item.p.state !== "pending") return;
    if (
      row<{ n: number }>(
        db,
        "SELECT count(*) AS n FROM private_dm.room_cleanup",
      )!.n >= 256
    )
      return;
    if (
      hasRoomAttempt(item.p.a, item.p.b) ||
      row<{ n: number }>(
        db,
        "SELECT count(*) AS n FROM private_dm.room_attempts",
      )!.n >= 256
    )
      return;
    db.prepare(
      `INSERT INTO private_dm.room_attempts(id,a,b,first,second,state,inviteStarted)
      VALUES(?,?,?,?,?,'creating',0)`,
    ).run(id, item.p.a, item.p.b, item.other.userId, item.own.userId);
    db.prepare("UPDATE private_dm.pairs SET state='joining' WHERE id=?").run(
      id,
    );
    return item;
  }

  function noteRoom(id: string, roomId: string, first: Slot, second: Slot) {
    const updated = db
      .prepare(
        `UPDATE private_dm.room_attempts SET state='known',roomId=?
      WHERE id=? AND first=? AND second=? AND state='creating'`,
      )
      .run(roomId, id, first.userId, second.userId).changes;
    if (
      updated &&
      db
        .prepare(
          "UPDATE private_dm.pairs SET roomId=? WHERE id=? AND state='joining'",
        )
        .run(roomId, id).changes
    )
      return true;
    db.prepare(
      "INSERT OR IGNORE INTO private_dm.room_cleanup(roomId,first,second) VALUES (?,?,?)",
    ).run(roomId, first.userId, first.userId);
    return false;
  }

  function canJoinRoom(
    viewer: Viewer,
    id: string,
    roomId: string,
    first: Slot,
    second: Slot,
    t: number,
  ) {
    const item = onePair(viewer, id, t);
    return Boolean(
      item?.p.b === viewer.id &&
      item.p.state === "joining" &&
      item.p.roomId === roomId &&
      item.other.generation === first.generation &&
      item.other.userId === first.userId &&
      item.own.generation === second.generation &&
      item.own.userId === second.userId &&
      row(
        db,
        `SELECT 1 FROM private_dm.room_attempts
        WHERE id=? AND roomId=? AND state='known' AND first=? AND second=?
          AND inviteStarted=1`,
        id,
        roomId,
        first.userId,
        second.userId,
      ),
    );
  }

  function beginRoomInvite(
    viewer: Viewer,
    id: string,
    roomId: string,
    first: Slot,
    second: Slot,
    t: number,
  ) {
    const item = onePair(viewer, id, t);
    if (
      item?.p.b !== viewer.id ||
      item.p.state !== "joining" ||
      item.p.roomId !== roomId ||
      item.other.generation !== first.generation ||
      item.other.userId !== first.userId ||
      item.own.generation !== second.generation ||
      item.own.userId !== second.userId
    )
      return false;
    return Boolean(
      db
        .prepare(
          `UPDATE private_dm.room_attempts SET inviteStarted=1
          WHERE id=? AND roomId=? AND state='known' AND first=? AND second=?
            AND inviteStarted=0`,
        )
        .run(id, roomId, first.userId, second.userId).changes,
    );
  }

  function cleanupRooms() {
    return rows<{ roomId: string; first: string; second: string }>(
      db,
      "SELECT * FROM private_dm.room_cleanup ORDER BY rowid LIMIT 4",
    );
  }

  function finishRoom(roomId: string) {
    db.prepare("DELETE FROM private_dm.room_cleanup WHERE roomId=?").run(
      roomId,
    );
  }

  function settleAccept(viewer: Viewer, id: string, roomId: string, t: number) {
    const item = onePair(viewer, id, t);
    if (
      item?.p.b !== viewer.id ||
      item.p.state !== "joining" ||
      item.p.roomId !== roomId
    )
      return false;
    const issue = row(
      db,
      `SELECT 1 FROM private_dm.room_attempts WHERE id=? AND state='known' AND roomId=? AND inviteStarted=1`,
      id,
      roomId,
    );
    if (!issue) return false;
    db.prepare("UPDATE private_dm.pairs SET state='active' WHERE id=?").run(id);
    db.prepare("DELETE FROM private_dm.room_attempts WHERE id=?").run(id);
    return true;
  }

  function cancelAccept(id: string) {
    // An absent create response is not proof there is no room. Preserve an
    // externally observable exact-pair hold through process/database restarts.
    const maybeUnknown = db
      .prepare(
        `UPDATE private_dm.room_attempts SET state='unknown'
      WHERE id=? AND state='creating'`,
      )
      .run(id).changes;
    db.prepare(
      `INSERT OR IGNORE INTO private_dm.room_cleanup(roomId,first,second)
      SELECT roomId,first,CASE inviteStarted WHEN 1 THEN second ELSE first END
      FROM private_dm.room_attempts WHERE id=? AND state='known'`,
    ).run(id);
    db.prepare(
      "DELETE FROM private_dm.room_attempts WHERE id=? AND state='known'",
    ).run(id);
    db.prepare(
      "DELETE FROM private_dm.pairs WHERE id=? AND state='joining'",
    ).run(id);
    return !!maybeUnknown;
  }

  function withdraw(viewer: Viewer, id: string, t: number) {
    const item = onePair(viewer, id, t);
    if (!item) return false;
    db.prepare("DELETE FROM private_dm.pairs WHERE id=?").run(id);
    return true;
  }

  function queue(
    item: NonNullable<ReturnType<typeof onePair>>,
    retry: string,
    event: MailEvent,
    t: number,
    life: number,
  ) {
    if (!t || item.p.state !== "active" || !item.p.roomId) return;
    const payload = JSON.stringify(event);
    if (Buffer.byteLength(payload) > 19_000) return;
    const digest = createHash("sha256").update(payload).digest("hex");
    const previous = row<Receipt>(
      db,
      `SELECT id,expiresAt,digest FROM private_dm.queue
      WHERE pairId=? AND source=? AND retry=?`,
      item.p.id,
      item.own.generation,
      retry,
    );
    if (previous)
      return previous.expiresAt > t && previous.digest === digest
        ? previous
        : undefined;
    const counts = row<{ n: number; live: number }>(
      db,
      `SELECT count(*) AS n,count(payload) AS live FROM private_dm.queue WHERE target=?`,
      item.other.generation,
    )!;
    if (
      counts.n >= maxReceipts ||
      counts.live >= maxMailbox ||
      row<{ n: number }>(db, "SELECT count(*) AS n FROM private_dm.queue")!.n >=
        maxGlobalReceipts
    )
      return;
    const id = randomUUID(),
      expiresAt = Math.min(item.p.expiresAt, t + life);
    db.prepare(
      `INSERT INTO private_dm.queue(id,pairId,source,target,retry,digest,payload,expiresAt)
      VALUES (?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      item.p.id,
      item.own.generation,
      item.other.generation,
      retry,
      digest,
      payload,
      expiresAt,
    );
    return { id, expiresAt, digest };
  }

  function send(
    viewer: Viewer,
    id: string,
    retry: string,
    input: unknown,
    t: number,
  ) {
    const item = onePair(viewer, id, t);
    if (!item) return;
    const from = device(item.own),
      to = device(item.other);
    if (!from || !to) return;
    const envelope = approvedOlmEnvelope(input, from, to);
    if (!envelope) return;
    return queue(
      item,
      "message:" + retry,
      {
        sender: from.userId,
        type: envelope.eventType,
        content: envelope.batch[0]!.payload,
      },
      t,
      payloadLifetime,
    );
  }

  function sendControl(
    item: NonNullable<ReturnType<typeof onePair>>,
    id: string,
    type: string,
    content: object,
    t: number,
  ) {
    return queue(
      item,
      "control:" + id,
      { sender: item.own.userId, type, content },
      t,
      controlLifetime,
    );
  }

  function mailbox(viewer: Viewer, t: number) {
    const own = mine(viewer, t);
    if (!own) return [];
    const usable = new Set(
      readPairs(viewer, t)
        .filter((i) => i.p.state === "active")
        .map((i) => i.p.id),
    );
    const pending = rows<{
      id: string;
      pairId: string;
      payload: string;
      retry: string;
    }>(
      db,
      `
      SELECT id,pairId,payload,retry FROM private_dm.queue WHERE target=? AND expiresAt>? AND payload IS NOT NULL
      ORDER BY rowid LIMIT 96`,
      own.generation,
      t,
    );
    return pending
      .filter((x) => usable.has(x.pairId))
      .slice(0, 8)
      .map((x) => ({
        id: x.id,
        conversationId: x.pairId,
        ...(x.retry.startsWith("message:")
          ? { messageId: x.retry.slice(8) }
          : {}),
        event: JSON.parse(x.payload) as MailEvent,
      }));
  }

  function acknowledge(viewer: Viewer, ids: string[], t: number) {
    const own = mine(viewer, t);
    if (!own) return;
    const usable = new Set(
      readPairs(viewer, t)
        .filter((i) => i.p.state === "active")
        .map((i) => i.p.id),
    );
    for (const id of ids) {
      const queued = row<{ pairId: string }>(
        db,
        "SELECT pairId FROM private_dm.queue WHERE id=? AND target=? AND expiresAt>?",
        id,
        own.generation,
        t,
      );
      if (queued && usable.has(queued.pairId))
        db.prepare("UPDATE private_dm.queue SET payload=NULL WHERE id=?").run(
          id,
        );
    }
  }

  function sweep(t: number) {
    // A backward or invalid clock fails closed, even on restart.
    if (!t) return [];
    db.prepare("DELETE FROM private_dm.queue WHERE expiresAt<=?").run(t);
    const pairs = rows<Pair>(db, "SELECT * FROM private_dm.pairs");
    for (const p of pairs)
      if (!resolved(p, t))
        db.prepare("DELETE FROM private_dm.pairs WHERE id=?").run(p.id);
    for (const s of rows<Slot>(
      db,
      "SELECT * FROM private_dm.slots WHERE state IN ('proof','active')",
    )) {
      if (!activeSession(s, t)) revoke(s);
    }
    return rows<Slot>(
      db,
      "SELECT * FROM private_dm.slots WHERE state='revoking' ORDER BY rowid LIMIT 4",
    );
  }

  return {
    current,
    slot,
    mine,
    exact,
    reserve,
    didRegister,
    settleIssue,
    lostIssue,
    reservePins,
    confirm,
    invalidatePair,
    revoke,
    finishDelete,
    readPairs,
    onePair,
    request,
    reconciliation,
    admitAccept,
    noteRoom,
    beginRoomInvite,
    canJoinRoom,
    cleanupRooms,
    finishRoom,
    settleAccept,
    cancelAccept,
    withdraw,
    send,
    sendControl,
    mailbox,
    acknowledge,
    sweep,
    activeSession,
  };
}
