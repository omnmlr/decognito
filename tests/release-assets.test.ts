import {
  cpSync,
  mkdirSync,
  mkdtempDisposableSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { compareReleaseAssets } from "../scripts/verify-release-assets.ts";

it("checks ordinary nested package bytes, missing lazy chunks, stale files and partial copies", () => {
  using temp = mkdtempDisposableSync(
    join(tmpdir(), "decognito-asset-fixture-"),
  );
  const src = join(temp.path, "trusted"),
    dst = join(temp.path, "staged");
  mkdirSync(join(src, "assets"), { recursive: true });
  writeFileSync(join(src, "index.html"), "<html></html>");
  const name = "assets/Thread-abc.js",
    original = Buffer.alloc(100_000, 88);
  writeFileSync(join(src, name), original);
  cpSync(src, dst, { recursive: true });
  const expected = { files: 2, bytes: 100_013 };
  expect(compareReleaseAssets(src, dst)).toEqual(expected);
  unlinkSync(join(dst, name));
  expect(() => compareReleaseAssets(src, dst)).toThrow(
    "Missing release entry: " + name,
  );
  writeFileSync(join(dst, name), original.subarray(0, 90_000));
  expect(() => compareReleaseAssets(src, dst)).toThrow(
    "Release file differs: " + name,
  );
  const changed = Buffer.from(original);
  changed[80_000] = 89;
  writeFileSync(join(dst, name), changed);
  expect(() => compareReleaseAssets(src, dst)).toThrow(
    "Release file differs: " + name,
  );
  writeFileSync(join(dst, name), original);
  mkdirSync(join(dst, "extra"));
  expect(() => compareReleaseAssets(src, dst)).toThrow("Unexpected entry");
  renameSync(join(dst, "extra"), join(temp.path, "aside"));
  expect(compareReleaseAssets(src, dst)).toEqual(expected);
});
