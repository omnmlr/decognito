import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  admittedProxyClient,
  proxyClientHeader,
  proxyTokenHeader,
  readSingleProxyToken,
  singleProxyToken,
} from "../server/trusted-proxy.ts";

const encoded = Buffer.alloc(32, 12).toString("base64url");
const expected = singleProxyToken(encoded);
const input = (address: string, token = encoded) =>
  new Headers({ [proxyTokenHeader]: token, [proxyClientHeader]: address });

describe("co-located proxy boundary", () => {
  it("accepts a canonical client from the authenticated IPv4 loopback hop", () => {
    expect(admittedProxyClient(input("192.0.2.7"), "127.0.0.1", expected)).toBe(
      "192.0.2.7",
    );
    expect(
      admittedProxyClient(input("2001:0db8::0007"), "127.0.0.1", expected),
    ).toBe("2001:db8::7");
    expect(
      admittedProxyClient(input("::ffff:192.0.2.7"), "127.0.0.1", expected),
    ).toBe("192.0.2.7");
  });

  it("does not accept untrusted peers, missing credentials or ambiguous client headers", () => {
    expect(
      admittedProxyClient(input("192.0.2.7"), "192.0.2.1", expected),
    ).toBeNull();
    expect(
      admittedProxyClient(new Headers(), "127.0.0.1", expected),
    ).toBeNull();
    expect(
      admittedProxyClient(
        input("192.0.2.7", encoded + ", " + encoded),
        "127.0.0.1",
        expected,
      ),
    ).toBeNull();
    expect(
      admittedProxyClient(input("192.0.2.7, 192.0.2.1"), "127.0.0.1", expected),
    ).toBeNull();
    expect(
      admittedProxyClient(input("fe80::1%lo"), "127.0.0.1", expected),
    ).toBeNull();
  });

  it.skipIf(process.platform === "win32")(
    "accepts a private regular credential file only",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "decognito-proxy-test-"));
      try {
        const token = join(dir, "token");
        const insecure = join(dir, "open");
        const alias = join(dir, "alias");
        writeFileSync(token, encoded, { mode: 0o400 });
        writeFileSync(insecure, encoded, { mode: 0o644 });
        symlinkSync(token, alias);
        expect(readSingleProxyToken(token)).toEqual(expected);
        expect(() => readSingleProxyToken(insecure)).toThrow(
          "private regular file",
        );
        expect(() => readSingleProxyToken(alias)).toThrow();
      } finally {
        rmSync(dir, { force: true, recursive: true });
      }
    },
  );
});
