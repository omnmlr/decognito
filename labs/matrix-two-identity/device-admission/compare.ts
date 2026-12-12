import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import {
  CollectStrategy,
  DecryptionErrorCode,
  DecryptionSettings,
  DeviceId,
  DeviceLists,
  EncryptionAlgorithm,
  EncryptionSettings,
  HistoryVisibility,
  KeysUploadRequest,
  LocalTrust,
  MegolmDecryptionError,
  OlmMachine,
  OtherUserIdentity,
  RoomId,
  TrustRequirement,
  UserId,
  initAsync,
  type SignatureUploadRequest,
} from "@matrix-org/matrix-sdk-crypto-wasm";

// Synthetic, in-process Matrix API responses only. No service or persistent store.
const a = "@a:fixture.invalid",
  b = "@b:fixture.invalid";
const users = () => [new UserId(a), new UserId(b)];
const room = () => new RoomId("!fixture:fixture.invalid");

type Signed = {
  user_id: string;
  keys: Record<string, string>;
  signatures: Record<string, Record<string, string>>;
};
type Publication = {
  device_keys: Signed;
  one_time_keys: Record<string, unknown>;
};

async function publish(
  machine: OlmMachine,
  request: unknown,
): Promise<Publication> {
  assert(request instanceof KeysUploadRequest);
  const body: Publication = JSON.parse(request.body);
  await machine.markRequestAsSent(
    request.id,
    request.type,
    JSON.stringify({
      one_time_key_counts: {
        signed_curve25519: Object.keys(body.one_time_keys).length,
      },
    }),
  );
  return body;
}

// Preserve existing device signatures, just as a successful signature upload does.
function attach(
  target: Signed,
  request: SignatureUploadRequest,
  owner: string,
) {
  const signed: Signed[] = Object.values(JSON.parse(request.body)[owner]);
  const [entry] = signed;
  assert(entry && signed.length === 1);
  assert(entry.user_id === owner && target.user_id === owner);
  assert(isDeepStrictEqual(entry.keys, target.keys));
  for (const [user, signatures] of Object.entries(entry.signatures)) {
    Object.assign((target.signatures[user] ??= {}), signatures);
  }
}

async function bootstrap(machine: OlmMachine, owner: string) {
  const requests = await machine.bootstrapCrossSigning(false);
  const publication = await publish(machine, requests.uploadKeysRequest);
  const keys: {
    master_key: Signed;
    self_signing_key: Signed;
    user_signing_key: Signed;
  } = JSON.parse(requests.uploadSigningKeysRequest.body);
  attach(publication.device_keys, requests.uploadSignaturesRequest, owner);
  return { ...publication, ...keys };
}

type Probe = {
  id: "NEW" | "OTHER";
  ownerSigns: boolean;
  peer: "untouched" | "local trust" | "block";
  expected: "recovered" | "m.unverified" | "m.blacklisted";
};
type Recipient = {
  id: string;
  machine: OlmMachine;
  publication: Publication;
  expected: Probe["expected"];
};

async function claimSessions(sender: OlmMachine, recipients: Recipient[]) {
  const claim = await sender.getMissingSessions(users());
  assert(claim);
  const requested = JSON.parse(claim.body).one_time_keys[b];
  const issued: Record<string, unknown> = {};
  for (const { id, publication } of recipients) {
    assert.equal(requested[id], "signed_curve25519");
    const key = Object.entries(publication.one_time_keys).find(([name]) =>
      name.startsWith("signed_curve25519:"),
    );
    assert(key);
    issued[id] = Object.fromEntries([key]);
  }
  await sender.markRequestAsSent(
    claim.id,
    claim.type,
    JSON.stringify({ one_time_keys: { [b]: issued }, failures: {} }),
  );
}

async function send(
  sender: OlmMachine,
  recipients: Recipient[],
  byIdentity: boolean,
) {
  const settings = new EncryptionSettings();
  settings.algorithm = EncryptionAlgorithm.MegolmV1AesSha2;
  settings.historyVisibility = HistoryVisibility.Joined;
  const strategy = CollectStrategy.deviceBasedStrategy(true, false);
  assert(strategy.eq(CollectStrategy.onlyTrustedDevices()));
  settings.sharingStrategy = byIdentity
    ? CollectStrategy.identityBasedStrategy()
    : strategy;
  const shares = await sender.shareRoomKey(room(), users(), settings);
  for (const request of shares) {
    const destinations = JSON.parse(request.body).messages[b];
    for (const { id, machine } of recipients) {
      const content = destinations?.[id];
      if (!content) continue;
      await machine.receiveSyncChanges(
        JSON.stringify([{ type: request.event_type, sender: a, content }]),
        new DeviceLists(),
        new Map(),
      );
    }
    await sender.markRequestAsSent(request.id, request.type, "{}");
  }
  const marker = crypto.randomUUID();
  const content = JSON.parse(
    await sender.encryptRoomEvent(
      room(),
      "m.room.message",
      JSON.stringify({ msgtype: "m.text", body: marker }),
    ),
  );
  const event = JSON.stringify({
    type: "m.room.encrypted",
    sender: a,
    event_id: "$probe",
    origin_server_ts: Date.now(),
    content,
  });
  async function recover(m: OlmMachine) {
    const result = await m.decryptRoomEvent(
      event,
      room(),
      new DecryptionSettings(TrustRequirement.CrossSigned),
    );
    assert(JSON.parse(result.event).content.body === marker);
  }
  for (const { machine, expected } of recipients) {
    if (expected === "recovered") await recover(machine);
    else
      await assert.rejects(
        recover(machine),
        (e: unknown) =>
          e instanceof MegolmDecryptionError &&
          e.code === DecryptionErrorCode.MissingRoomKey &&
          e.withheldCode === expected,
      );
  }
}

async function checkKeyCustody(recipients: Recipient[]) {
  for (const { id, machine } of recipients) {
    const status = await machine.crossSigningStatus();
    try {
      if (id === "B") {
        assert(
          status.hasMaster && status.hasSelfSigning && status.hasUserSigning,
        );
      } else {
        assert(
          !status.hasMaster && !status.hasSelfSigning && !status.hasUserSigning,
        );
      }
    } finally {
      status.free();
    }
  }
}

async function compare(probes: Probe[], byIdentity = false) {
  await initAsync();
  const machines: OlmMachine[] = [];
  async function open(owner: string, id: string) {
    const m = await OlmMachine.initialize(new UserId(owner), new DeviceId(id));
    machines.push(m);
    return m;
  }
  try {
    const sender = await open(a, "A"),
      owner = await open(b, "B");
    const first = await bootstrap(sender, a),
      second = await bootstrap(owner, b);
    const devices: Record<string, Signed> = { B: second.device_keys };
    // A query returns the caller's user-signing key and the caller's own
    // signatures on the peer's identity. Keep those signatures separate.
    const peerA = structuredClone(first.master_key);
    const peerB = structuredClone(second.master_key);
    async function refresh(m: OlmMachine) {
      const user = m.userId.toString();
      const own = user === a ? first : second;
      const query = m.queryKeysForUsers(users());
      await m.markRequestAsSent(
        query.id,
        query.type,
        JSON.stringify({
          device_keys: { [a]: { A: first.device_keys }, [b]: devices },
          master_keys: {
            [a]: user === a ? first.master_key : peerA,
            [b]: user === b ? second.master_key : peerB,
          },
          self_signing_keys: {
            [a]: first.self_signing_key,
            [b]: second.self_signing_key,
          },
          user_signing_keys: { [user]: own.user_signing_key },
          failures: {},
        }),
      );
    }
    // Seed prior identity trust before the new device exists. No SAS or people here.
    await refresh(sender);
    await refresh(owner);
    const peer = await sender.getIdentity(new UserId(b));
    const other = await owner.getIdentity(new UserId(a));
    assert(
      peer instanceof OtherUserIdentity && other instanceof OtherUserIdentity,
    );
    attach(peerB, await peer.verify(), b);
    attach(peerA, await other.verify(), a);
    await refresh(sender);
    await refresh(owner);
    assert((await sender.getIdentity(new UserId(b)))?.isVerified());
    assert((await owner.getIdentity(new UserId(a)))?.isVerified());

    const recipients: Recipient[] = [
      { id: "B", machine: owner, publication: second, expected: "recovered" },
    ];
    for (const { id, expected } of probes) {
      const machine = await open(b, id);
      const upload = (await machine.outgoingRequests()).find(
        (r) => r instanceof KeysUploadRequest,
      );
      const publication = await publish(machine, upload);
      devices[id] = publication.device_keys;
      recipients.push({ id, machine, publication, expected });
    }
    await refresh(owner);
    for (const { id, ownerSigns } of probes) {
      if (!ownerSigns) continue;
      const target = await owner.getDevice(new UserId(b), new DeviceId(id));
      const published = devices[id];
      assert(target && published);
      attach(published, await target.verify(), b);
    }
    await refresh(sender);
    for (const { machine } of recipients) await refresh(machine);

    for (const algorithm of ["ed25519", "curve25519"] as const) {
      const keys = new Set(
        machines.map((m) => m.identityKeys[algorithm].toBase64()),
      );
      assert(keys.size === machines.length);
    }
    for (const { id, ownerSigns, peer } of probes) {
      const seen = await sender.getDevice(new UserId(b), new DeviceId(id));
      const endpoint = recipients.find((r) => r.id === id);
      assert(endpoint && seen && !seen.isLocallyTrusted());
      assert(
        seen.ed25519Key?.toBase64() ===
          endpoint.machine.identityKeys.ed25519.toBase64(),
      );
      assert(
        seen.curve25519Key?.toBase64() ===
          endpoint.machine.identityKeys.curve25519.toBase64(),
      );
      assert.equal(seen.isCrossSignedByOwner(), ownerSigns);
      assert.equal(seen.isVerified(), ownerSigns);
      if (peer === "local trust") await seen.setLocalTrust(LocalTrust.Verified);
      if (peer === "block") await seen.setLocalTrust(LocalTrust.BlackListed);
      const current = await sender.getDevice(new UserId(b), new DeviceId(id));
      assert(current);
      assert.equal(current.isLocallyTrusted(), peer === "local trust");
      assert.equal(current.isBlacklisted(), peer === "block");
    }
    await checkKeyCustody(recipients);
    await claimSessions(sender, recipients);
    await send(sender, recipients, byIdentity);
    await checkKeyCustody(recipients);
  } finally {
    for (const machine of machines) machine.close();
  }
}

const ownerOnly: Probe = {
  id: "NEW",
  ownerSigns: true,
  peer: "untouched",
  expected: "recovered",
};

test("unsigned device is withheld while original device recovers", () =>
  compare([{ ...ownerOnly, ownerSigns: false, expected: "m.unverified" }]));
test("owner signature alone lets a new device recover without peer approval", () =>
  compare([ownerOnly]));
test("identity-based sharing also admits the owner-signed device", () =>
  compare([ownerOnly], true));
test("local trust and owner signature for different devices allow both to recover", () =>
  compare([
    ownerOnly,
    {
      id: "OTHER",
      ownerSigns: false,
      peer: "local trust",
      expected: "recovered",
    },
  ]));
test("a prior local block withholds only that specific device", () =>
  compare([
    { ...ownerOnly, peer: "block", expected: "m.blacklisted" },
    { ...ownerOnly, id: "OTHER" },
  ]));
test("owner signature and local trust for the same device permit recovery", () =>
  compare([{ ...ownerOnly, peer: "local trust" }]));
