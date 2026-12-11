import { createClient } from "matrix-js-sdk";
import { initAsync, StoreHandle } from "@matrix-org/matrix-sdk-crypto-wasm";
import { VerificationPhase } from "matrix-js-sdk/lib/crypto-api/verification.js";
let c, baseURL, session, req, verifier, completion;
const incoming = new Map();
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
  // A laboratory negative control, before login/sync: no alternate unlock,
  // key backup, initialization of a new identity, or contact with the relay.
  async probeLockedStore({ device, wrongKey }) {
    const prefix = "private-lab-" + device;
    assert(
      (await indexedDB.databases()).some(
        (db) => db.name === prefix + "::matrix-sdk-crypto",
      ),
      "expected existing recipient crypto store before unlocking",
    );
    await initAsync();
    let handle;
    try {
      handle = await StoreHandle.openWithKey(prefix, Uint8Array.from(wrongKey));
    } catch (error) {
      // Distinguish an incorrect key from an unrelated IndexedDB failure.
      if (
        !/^(?:Error: )?An object failed to be decrypted while unpickling[.]?$/.test(
          String(error),
        )
      )
        throw Error("unrecognized SDK failure during incorrect-key control");
      return true;
    }
    handle.free();
    throw Error("incorrect key opened recipient crypto store");
  },
  async start({ base, user, password, device, labStorageKey, resume = false }) {
    assert(
      !resume || (device === "DEVICEB" && labStorageKey?.length === 32),
      "restart requires the recipient's explicit storage key",
    );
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
      verificationMethods: ["m.sas.v1"],
    });
    await c.initRustCrypto({
      useIndexedDB: true,
      cryptoDatabasePrefix: "private-lab-" + device,
      storageKey: labStorageKey
        ? Uint8Array.from(labStorageKey)
        : crypto.getRandomValues(new Uint8Array(32)),
    });
    c.getCrypto().globalBlacklistUnverifiedDevices = true;
    c.on("crypto.verificationRequestReceived", (r) => {
      if (!r.initiatedByMe && r.transactionId) incoming.set(r.transactionId, r);
    });
    if (device !== "BUNTRUSTED" && !resume)
      await c.getCrypto().bootstrapCrossSigning({
        authUploadDeviceSigningKeys: async (make) => {
          try {
            return await make(null);
          } catch (e) {
            if (e?.httpStatus !== 401 || !e.data?.session)
              throw Error("unexpected cross-signing UIA");
            return await make({
              type: "m.login.password",
              identifier: { type: "m.id.user", user },
              password,
              session: e.data.session,
            });
          }
        },
      });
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
  async whoamiForFixture(origin) {
    assert(origin === baseURL, "unexpected private fixture homeserver");
    const r = await fetch(baseURL + "/_matrix/client/v3/account/whoami", {
      headers: { Authorization: "Bearer " + session.access_token },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    });
    assert(r.ok, "private Matrix session unavailable");
    const { user_id, device_id, is_guest } = await r.json();
    return { origin, user_id, device_id, is_guest };
  },
  async endFixtureSession() {
    // These local legacy-login sessions never requested a refresh token.
    assert(
      !session.refresh_token,
      "unexpected refreshable Matrix fixture session",
    );
    c.stopClient();
    const headers = {
      Authorization: "Bearer " + session.access_token,
      "Content-Type": "application/json",
    };
    const loggedOut = await fetch(baseURL + "/_matrix/client/v3/logout", {
      method: "POST",
      headers,
      body: "{}",
      credentials: "omit",
      redirect: "error",
    });
    assert(loggedOut.ok, "Matrix logout not acknowledged");
    const old = await fetch(baseURL + "/_matrix/client/v3/account/whoami", {
      headers,
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    });
    const error = await old.json();
    assert(
      old.status === 401 && error.errcode === "M_UNKNOWN_TOKEN",
      "old Matrix credential not proven revoked",
    );
    return { httpStatus: old.status, errcode: error.errcode };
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
  async initiateSas({ peer, room }) {
    await until(async () => {
      const u = await c.getCrypto().getUserVerificationStatus(peer.user);
      return u?.known;
    }, "known cross-signing identity");
    req = await c.getCrypto().requestVerificationDM(peer.user, room);
    assert(
      !req.isSelfVerification && req.initiatedByMe,
      "unexpected SAS initiator",
    );
    return req.transactionId;
  },
  async acceptSas({ peer, room, id }) {
    req = await until(
      () => incoming.get(id),
      "matching SDK verification request",
    );
    assert(
      !req.isSelfVerification &&
        !req.initiatedByMe &&
        req.roomId === room &&
        req.otherUserId === peer.user,
      "wrong SAS peer",
    );
    await req.accept();
    return true;
  },
  async takeSas({ start }) {
    if (start) {
      await until(
        () => req.phase === VerificationPhase.Ready,
        "verification ready",
      );
      verifier = await req.startVerification("m.sas.v1");
    } else verifier = await until(() => req.verifier, "SAS verifier");
    completion = verifier.verify().then(
      () => true,
      () => false,
    );
    const prompt = await until(
      () => verifier.getShowSasCallbacks(),
      "display SAS",
    );
    return {
      decimal: prompt.sas.decimal,
      emoji: prompt.sas.emoji?.map((x) => x[0]),
    };
  },
  async rejectSas() {
    verifier.getShowSasCallbacks().mismatch();
    return true;
  },
  async cancelledSas({ peer }) {
    await until(
      () => req.phase === VerificationPhase.Cancelled,
      "peer cancellation",
    );
    assert(
      req.cancellationCode === "m.mismatched_sas",
      "wrong cancellation reason",
    );
    assert(
      (await window.lab.peer(peer))?.verified === false,
      "rejected ceremony trusted a device",
    );
    return true;
  },
  async confirmSas() {
    await verifier.getShowSasCallbacks().confirm();
    return true;
  },
  async doneSas({ peer }) {
    assert(
      await until(
        async () =>
          await Promise.race([
            completion,
            new Promise((r) => setTimeout(() => r(false), 120)),
          ]),
        "completed SAS",
      ),
      "SAS cancelled",
    );
    await until(
      () => req.phase === VerificationPhase.Done,
      "both parties done",
    );
    return (
      await until(async () => {
        const r = await window.lab.peer(peer);
        return r?.verified ? r : null;
      }, "verified intended device")
    ).verified;
  },
  async send({ room, peer, body }) {
    const d = await window.lab.peer(peer);
    if (!d?.verified) throw Error("unverified intended device");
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
  liveTimelineMatches({ room, id }) {
    const trackedRoom = c.getRoom(room);
    assert(trackedRoom, "missing test room");
    return trackedRoom
      .getLiveTimeline()
      .getEvents()
      .filter((event) => event.getId() === id).length;
  },
  retrySync() {
    c.retryImmediately();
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
