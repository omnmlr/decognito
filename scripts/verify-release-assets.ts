// Opt-in build-machine check. Neither the server nor the default build calls this.
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdtempDisposableSync,
  openSync,
  opendirSync,
  readSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const fileLimit = 8 * 1024 * 1024;
const totalLimit = 32 * 1024 * 1024;
const entryLimit = 512;

// Compare private, quiescent release directories on a trusted build host; not
// an atomic snapshot of a mutable directory. Never traverse an unexpected entry.
export function compareReleaseAssets(reference: string, staged: string) {
  const counts = { files: 0, bytes: 0 };
  let entries = 0;
  const expectedBuffer = Buffer.alloc(64 * 1024);
  const stagedBuffer = Buffer.alloc(expectedBuffer.length);
  function compareFile(left: string, right: string, name: string) {
    const flags =
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const a = openSync(left, flags);
    try {
      const b = openSync(right, flags);
      try {
        const x = fstatSync(a),
          y = fstatSync(b);
        if (!x.isFile() || !y.isFile() || x.size !== y.size)
          throw Error("Release file differs: " + name);
        if (x.size > fileLimit || counts.bytes + x.size > totalLimit)
          throw Error("Release exceeds the reviewed byte limit.");
        for (let pos = 0; pos < x.size;) {
          const n = Math.min(expectedBuffer.length, x.size - pos);
          if (
            readSync(a, expectedBuffer, 0, n, pos) !== n ||
            readSync(b, stagedBuffer, 0, n, pos) !== n ||
            !expectedBuffer.subarray(0, n).equals(stagedBuffer.subarray(0, n))
          )
            throw Error("Release file differs: " + name);
          pos += n;
        }
        if (
          readSync(a, expectedBuffer, 0, 1, x.size) ||
          readSync(b, stagedBuffer, 0, 1, y.size)
        )
          throw Error("Release file changed while reading: " + name);
        counts.files++;
        counts.bytes += x.size;
      } finally {
        closeSync(b);
      }
    } finally {
      closeSync(a);
    }
  }
  function visit(parts: string[], depth: number) {
    if (depth > 8) throw Error("Release exceeds the reviewed directory depth.");
    const a = join(reference, ...parts),
      b = join(staged, ...parts);
    if (!lstatSync(a).isDirectory() || !lstatSync(b).isDirectory())
      throw Error("Expected an ordinary release directory.");
    const expected = new Map<string, "file" | "dir">();
    const left = opendirSync(a);
    try {
      for (let e; (e = left.readSync());) {
        if (++entries > entryLimit)
          throw Error("Release exceeds the reviewed entry count.");
        if (!e.isFile() && !e.isDirectory())
          throw Error("Unsupported build output.");
        expected.set(e.name, e.isFile() ? "file" : "dir");
      }
    } finally {
      left.closeSync();
    }
    if (depth === 0 && expected.get("index.html") !== "file")
      throw Error("Expected a built HTML entry point.");
    const actual = opendirSync(b);
    try {
      for (let e; (e = actual.readSync());) {
        const kind = expected.get(e.name);
        if (!kind) throw Error("Unexpected entry in staged release directory.");
        const next = [...parts, e.name],
          name = next.join("/");
        if (kind === "dir" && e.isDirectory()) visit(next, depth + 1);
        else if (kind === "file" && e.isFile())
          compareFile(join(a, e.name), join(b, e.name), name);
        else throw Error("Release entry type differs: " + name);
        expected.delete(e.name);
      }
    } finally {
      actual.closeSync();
    }
    if (expected.size)
      throw Error(
        "Missing release entry: " +
          [...parts, expected.keys().next().value].join("/"),
      );
  }
  visit([], 0);
  return counts;
}

if (import.meta.main) {
  try {
    if (process.argv.length > 3)
      throw Error("Usage: node scripts/verify-release-assets.ts [staged-dist]");
    const staged = resolve(process.argv[2] ?? join(root, "dist"));
    if (!lstatSync(staged).isDirectory())
      throw Error("Expected an ordinary staged directory.");
    using temp = mkdtempDisposableSync(
      join(tmpdir(), "decognito-release-check-"),
    );
    // Same locked CLI/config as npm run build; do not clear or write the staged copy.
    execFileSync(
      process.execPath,
      [
        join(root, "node_modules/vite/bin/vite.js"),
        "build",
        "--outDir",
        temp.path,
        "--logLevel",
        "error",
      ],
      {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 120_000,
        maxBuffer: 256 * 1024,
      },
    );
    const checked = compareReleaseAssets(temp.path, staged);
    console.log(
      `Staged release matches the local build: ${checked.files} files, ${checked.bytes} bytes.`,
    );
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : "Could not verify staged release.",
    );
    process.exitCode = 1;
  }
}
