import { createClient } from "matrix-js-sdk";
let c, baseURL, session;
const until = async (fn, what, ms = 25000) => {
  const t = performance.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (performance.now() - t > ms) throw Error("timed out: " + what);
    await new Promise((r) => setTimeout(r, 180));
  }
};
const assert = (v, m) => {
  if (!v) throw Error(m);
};
const expr = (s) => ({ type: s.type, state_key: "", content: s.content });
window.lab = {
  async start({ base, user, password, device }) {
    baseURL = base;
    const login = await fetch(base + "/_matrix/client/v3/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "m.login.password",
        identifier: { type: "m.id.user", user },
        password,
        device_id: device,
      }),
    });
    assert(login.ok, "login failed " + login.status);
    session = await login.json();
    const who = await fetch(base + "/_matrix/client/v3/account/whoami", {
      headers: { Authorization: "Bearer " + session.access_token },
    }).then((r) => r.json());
    assert(
      who.user_id === session.user_id && who.device_id === session.device_id,
      "whoami mismatch",
    );
    c = createClient({
      baseUrl: base,
      accessToken: session.access_token,
      userId: who.user_id,
      deviceId: who.device_id,
      disableVoip: true,
    });
    await c.initRustCrypto({
      useIndexedDB: true,
      cryptoDatabasePrefix: "private-lab-" + device,
      storageKey: crypto.getRandomValues(new Uint8Array(32)),
    });
    c.getCrypto().globalBlacklistUnverifiedDevices = true;
    await c.startClient({ initialSyncLimit: 20, disablePresence: true });
    await until(
      () => ["PREPARED", "SYNCING"].includes(c.getSyncState()),
      "initial sync",
    );
    return {
      user: who.user_id,
      device: who.device_id,
      fingerprint: (await c.getCrypto().getOwnDeviceKeys()).ed25519,
      version: c.getCrypto().getVersion(),
      indexedDbStores: (await indexedDB.databases()).length,
    };
  },
  async room(other) {
    const { room_id } = await c.createRoom({
      preset: "private_chat",
      visibility: "private",
      invite: [other],
      creation_content: { "m.federate": false },
      initial_state: [
        expr({
          type: "m.room.history_visibility",
          content: { history_visibility: "joined" },
        }),
        expr({
          type: "m.room.encryption",
          content: { algorithm: "m.megolm.v1.aes-sha2" },
        }),
      ],
    });
    return room_id;
  },
  async join(room) {
    await until(
      () => c.getRoom(room)?.getMyMembership() === "invite",
      "invitation",
    );
    await c.joinRoom(room);
  },
  async ready({ room, user }) {
    await until(
      () =>
        c.getRoom(room)?.getMember(user)?.membership === "join" &&
        c
          .getRoom(room)
          ?.currentState.getStateEvents("m.room.encryption", "")
          ?.getContent().algorithm === "m.megolm.v1.aes-sha2",
      "room sync",
    );
    return true;
  },
  async peer(peer) {
    const ds = await c.getCrypto().getUserDeviceInfo([peer.user], true);
    const d = ds.get(peer.user)?.get(peer.device);
    if (!d || !d.getFingerprint()) return null;
    return {
      fingerprint: d.getFingerprint(),
      verified:
        (
          await c
            .getCrypto()
            .getDeviceVerificationStatus(peer.user, peer.device)
        )?.isVerified() === true,
    };
  },
  async verify(peer) {
    const d = await until(() => window.lab.peer(peer), "device download");
    assert(
      d.fingerprint === peer.fingerprint,
      "unmatched independently read device fingerprint",
    );
    assert(!d.verified, "unexpected initial trust");
    await c.getCrypto().setDeviceVerified(peer.user, peer.device, true);
    assert(
      (await window.lab.peer(peer)).verified,
      "verification not committed",
    );
    return true;
  },
  async send({ room, peer, body }) {
    const d = await window.lab.peer(peer);
    if (!d?.verified || d.fingerprint !== peer.fingerprint)
      throw Error("unverified intended device");
    const r = c.getRoom(room);
    assert(
      r?.currentState.getStateEvents("m.room.encryption", "")?.getContent()
        .algorithm === "m.megolm.v1.aes-sha2",
      "room not known encrypted",
    );
    assert(
      r.getHistoryVisibility() === "joined",
      "unexpected room history policy",
    );
    return (await c.sendTextMessage(room, body)).event_id;
  },
  async receive({ room, id, body, sender }) {
    const ev = await until(() => {
      const e = c.getRoom(room)?.findEventById(id);
      return e?.getType() === "m.room.message" &&
        e.getContent()?.body === body &&
        e.getSender() === sender &&
        e.getWireType() === "m.room.encrypted"
        ? e
        : null;
    }, "peer plaintext");
    return ev.getId() === id;
  },
  async withheld({ room, id }) {
    const e = await until(() => {
      const ev = c.getRoom(room)?.findEventById(id);
      return ev?.isDecryptionFailure() &&
        ev.decryptionFailureReason ===
          "MEGOLM_KEY_WITHHELD_FOR_UNVERIFIED_DEVICE"
        ? ev
        : null;
    }, "unverified device did not decrypt");
    return {
      encrypted: e.getWireType() === "m.room.encrypted",
      failure: e.decryptionFailureReason ?? null,
    };
  },
  async raw({ room, id, body }) {
    const path =
      "/_matrix/client/v3/rooms/" +
      encodeURIComponent(room) +
      "/event/" +
      encodeURIComponent(id);
    const res = await fetch(baseURL + path, {
      headers: { Authorization: "Bearer " + session.access_token },
    });
    assert(res.ok, "event read " + res.status);
    const ev = await res.json();
    assert(
      ev.type === "m.room.encrypted" &&
        typeof ev.content?.ciphertext === "string" &&
        !JSON.stringify(ev).includes(body),
      "unexpected homeserver event",
    );
    return {
      event: ev.type,
      algorithm: ev.content.algorithm,
      plaintextAbsent: true,
    };
  },
  stop() {
    c?.stopClient();
  },
};
