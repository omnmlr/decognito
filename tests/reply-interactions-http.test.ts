import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import { createPost } from "../server/social.ts";

const origin = "https://localhost";
const time = Date.UTC(2026, 10, 1);
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let post: string;
let reply: string;
let path: string;
const cookies = new Map<string, string>();

beforeEach(() => {
  db = openDatabase(":memory:");
  app = createApp(db, origin, () => time);
  const auth = sessions(db, true, () => time);
  for (const name of ["pinereed", "silverlake", "owlsong", "greyfinch"]) {
    const id = randomUUID();
    db.prepare(
      "INSERT INTO identities(id, username, created_at) VALUES (?, ?, ?)",
    ).run(id, name, time);
    cookies.set(name, "__Host-decognito=" + auth.create(id));
  }
  const idOf = (handle: string) =>
    String(
      db.prepare("SELECT id FROM identities WHERE username=?").get(handle)!.id,
    );
  post = createPost(
    db,
    idOf("pinereed"),
    {
      title: "A public discussion",
      body: "What should we read?",
      context: "",
      channels: ["life"],
      type: "Question",
    },
    time,
  );
  reply = randomUUID();
  db.prepare(
    "INSERT INTO replies(id,post,author,body,created_at) VALUES (?,?,?,?,?)",
  ).run(reply, post, idOf("silverlake"), "Library notes", time);
  path = `/posts/${post}/replies/${reply}`;
});
afterEach(() => {
  cookies.clear();
  db.close();
});

function call(
  url: string,
  method = "GET",
  identity?: string,
  input?: unknown,
  override: Record<string, string> = {},
) {
  const headers = {
    Origin: origin,
    ...(identity ? { Cookie: cookies.get(identity)! } : {}),
    ...(input === undefined ? {} : { "Content-Type": "application/json" }),
    ...override,
  };
  return app.request(origin + "/api/v1" + url, {
    method,
    headers,
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
  });
}
async function page(identity?: string, url = `/posts/${post}/replies`) {
  const res = await call(url, "GET", identity);
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  return res.json() as Promise<{
    replies: {
      id: string;
      author: string | null;
      interactions?: {
        score: number;
        vote: number;
        reactions: { emoji: string; count: number; active: boolean }[];
      };
    }[];
    next: boolean;
  }>;
}

it("sets and reverses reply votes/reactions without exposing another viewer's choices or changing profile score", async () => {
  const before = await (await call("/people/silverlake")).json();
  for (let i = 0; i < 2; i++) {
    expect(
      (await call(path + "/vote", "PUT", "owlsong", { value: 1 })).status,
    ).toBe(200);
    expect(
      (
        await call(path + "/reaction", "PUT", "owlsong", {
          emoji: "🎉",
          active: true,
        })
      ).status,
    ).toBe(200);
  }
  for (const [viewer, mine] of [
    ["owlsong", true],
    ["silverlake", false],
    ["greyfinch", false],
    [undefined, false],
  ] as const) {
    expect((await page(viewer)).replies[0]?.interactions).toEqual({
      score: 1,
      vote: mine ? 1 : 0,
      reactions: [{ emoji: "🎉", count: 1, active: mine }],
    });
  }
  expect(await (await call("/people/silverlake")).json()).toEqual(before);
  expect(
    (await call(path + "/vote", "PUT", "owlsong", { value: -1 })).status,
  ).toBe(200);
  expect((await page()).replies[0]?.interactions?.score).toBe(-1);
  expect(
    (await call(path + "/vote", "PUT", "owlsong", { value: 0 })).status,
  ).toBe(200);
  expect(
    (
      await call(path + "/reaction", "PUT", "owlsong", {
        emoji: "🎉",
        active: false,
      })
    ).status,
  ).toBe(200);
  expect((await page("owlsong")).replies[0]?.interactions).toEqual({
    score: 0,
    vote: 0,
    reactions: [],
  });
});

it("uses ordinary session, input, origin and parent-visibility contracts for both interaction routes", async () => {
  for (const [kind, valid, invalid] of [
    ["vote", { value: 1 }, { value: 2 }],
    ["reaction", { emoji: "❤️", active: true }, { emoji: "?", active: 1 }],
  ] as const) {
    const endpoint = path + "/" + kind;
    expect((await call(endpoint, "PUT", undefined, valid)).status).toBe(401);
    expect(
      (
        await call(endpoint, "PUT", "owlsong", valid, {
          Origin: "https://other.test",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(endpoint, "PUT", "owlsong", valid, {
          "Content-Type": "text/plain",
        })
      ).status,
    ).toBe(415);
    expect((await call(endpoint, "PUT", "owlsong", invalid)).status).toBe(400);
    expect(
      (await call(endpoint.replace(reply, "invalid"), "PUT", "owlsong", valid))
        .status,
    ).toBe(400);
    expect(
      (
        await call(
          endpoint.replace(post, randomUUID()),
          "PUT",
          "owlsong",
          valid,
        )
      ).status,
    ).toBe(404);
  }
  expect(
    (await call(path + "/vote", "PUT", "silverlake", { value: 1 })).status,
  ).toBe(422);
  expect(
    (
      await call(path + "/reaction", "PUT", "silverlake", {
        emoji: "👍",
        active: true,
      })
    ).status,
  ).toBe(200);
  expect(
    (await call("/people/owlsong/block", "PUT", "silverlake", { active: true }))
      .status,
  ).toBe(200);
  expect((await page("owlsong")).replies).toEqual([]);
  expect(
    (await call(path + "/vote", "PUT", "owlsong", { value: 1 })).status,
  ).toBe(404);
  expect(
    (
      await call(path + "/reaction", "PUT", "owlsong", {
        emoji: "❤️",
        active: true,
      })
    ).status,
  ).toBe(404);
  expect(
    (await call("/people/pinereed/block", "PUT", "greyfinch", { active: true }))
      .status,
  ).toBe(200);
  expect(
    (await call(`/posts/${post}/replies`, "GET", "greyfinch")).status,
  ).toBe(404);
  expect(
    (await call(path + "/vote", "PUT", "greyfinch", { value: -1 })).status,
  ).toBe(404);
  expect((await call(path, "DELETE", "silverlake")).status).toBe(200);
  expect((await page()).replies[0]).not.toHaveProperty("interactions");
  expect(
    (
      await call(path + "/reaction", "PUT", "pinereed", {
        emoji: "🎉",
        active: true,
      })
    ).status,
  ).toBe(404);
});

it.each(["vote", "reaction"])(
  "a sign-out during parsing cannot commit a stale %s",
  async (kind) => {
    const data = new TextEncoder().encode(
      JSON.stringify(
        kind === "vote" ? { value: 1 } : { emoji: "👀", active: true },
      ),
    );
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    // A byte stream with no eager pull. It becomes requested only when the
    // authenticated handler reads JSON. The other request is an ordinary sign-out.
    const stream = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          entered.resolve();
          await release.promise;
          controller.enqueue(data);
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const headers = {
      Origin: origin,
      Cookie: cookies.get("owlsong")!,
      "Content-Type": "application/json",
      "Content-Length": String(data.length),
    };
    const pending = app.request(
      new Request(origin + "/api/v1" + path + "/" + kind, {
        method: "PUT",
        headers,
        body: stream,
        duplex: "half",
      } as RequestInit),
    );
    // If this route was never reached, fail rather than hanging on a silent 404.
    try {
      await Promise.race([
        entered.promise,
        Promise.resolve(pending).then(() => {
          throw new Error("Mutation finished without reading the body");
        }),
      ]);
      expect((await call("/auth/logout", "POST", "owlsong")).status).toBe(200);
    } finally {
      release.resolve();
    }
    expect((await pending).status).toBe(401);
    expect((await page()).replies[0]?.interactions).toEqual({
      score: 0,
      vote: 0,
      reactions: [],
    });
  },
);

it("keeps anon authors private and attributes self-votes and blocks to the stored actor, not @nobody", async () => {
  app = createApp(db, origin, () => time, undefined, {
    anonymousPublishing: true,
  });
  const p = await call("/anonymous/posts", "POST", "pinereed", {
    requestId: randomUUID(),
    title: "A public question",
    body: "What to read next?",
    channels: ["life"],
    type: "Question",
  });
  expect(p.status).toBe(201);
  const anonPost = ((await p.json()) as { id: string }).id;
  const listing = `/posts/${anonPost}/replies`;
  const ids: string[] = [];
  for (const who of ["silverlake", "owlsong"]) {
    const r = await call(`/anonymous/posts/${anonPost}/replies`, "POST", who, {
      requestId: randomUUID(),
      body: "Another idea",
    });
    expect(r.status).toBe(201);
    ids.push(((await r.json()) as { id: string }).id);
  }
  const picked = ids[0]!;
  const endpoint = `${listing}/${picked}`;
  expect(
    (await call(endpoint + "/vote", "PUT", "silverlake", { value: 1 })).status,
  ).toBe(422);
  // Both replies share a byline, score and emoji. Only the actual IDs and
  // requesting session distinguish ownership and personal choices.
  for (const [target, voter] of [
    [picked, "owlsong"],
    [ids[1]!, "silverlake"],
  ] as const) {
    const targetPath = `${listing}/${target}`;
    for (const [kind, input] of [
      ["vote", { value: -1 }],
      ["reaction", { emoji: "🎉", active: true }],
    ] as const) {
      const result = await call(`${targetPath}/${kind}`, "PUT", voter, input);
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ ok: true });
    }
  }
  for (const viewer of ["silverlake", "owlsong", "greyfinch", undefined]) {
    const listingView = await page(viewer, listing);
    expect(listingView.replies).toHaveLength(2);
    for (const [id, author, voter] of [
      [picked, "silverlake", "owlsong"],
      [ids[1]!, "owlsong", "silverlake"],
    ] as const) {
      const item = listingView.replies.find((r) => r.id === id);
      expect(item).toMatchObject({
        author: "nobody",
        authorKind: "anonymous",
        canManage: viewer === author,
      });
      expect(item?.interactions).toEqual({
        score: -1,
        vote: viewer === voter ? -1 : 0,
        reactions: [{ emoji: "🎉", count: 1, active: viewer === voter }],
      });
    }
    expect(JSON.stringify(listingView)).not.toMatch(
      /silverlake|owlsong|pinereed|greyfinch/,
    );
  }
  expect(
    (
      await call("/people/greyfinch/block", "PUT", "silverlake", {
        active: true,
      })
    ).status,
  ).toBe(200);
  expect((await page("greyfinch", listing)).replies.map((r) => r.id)).toEqual([
    ids[1],
  ]);
  expect(
    (
      await call(endpoint + "/reaction", "PUT", "greyfinch", {
        emoji: "👀",
        active: true,
      })
    ).status,
  ).toBe(404);
  expect(
    (await call("/people/greyfinch/block", "PUT", "pinereed", { active: true }))
      .status,
  ).toBe(200);
  expect((await call(listing, "GET", "greyfinch")).status).toBe(404);
});
