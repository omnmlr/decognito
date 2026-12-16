import { timingSafeEqual } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { isIP, SocketAddress } from "node:net";

export const proxyTokenHeader = "X-Decognito-Proxy-Token";
export const proxyClientHeader = "X-Decognito-Client-IP";

function tokenBytes(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === 32 && bytes.toString("base64url") === value
    ? bytes
    : null;
}

export function singleProxyToken(value: string): Buffer {
  const bytes = tokenBytes(value.replace(/\n$/, ""));
  if (!bytes) throw new Error("Expected a canonical 32-byte proxy credential.");
  return bytes;
}

export function readSingleProxyToken(path: string): Buffer {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 44)
      throw new Error("Use a private regular file for the proxy credential.");
    return singleProxyToken(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

/** The operator's co-located proxy replaces both headers for every request.
 * The dedicated loopback HTTPS rehearsal admits only the exact local host
 * and loopback client. Never use with a public upstream socket or CDN chain.
 */
export function admittedProxyClient(
  headers: Headers,
  immediatePeer: string | undefined,
  expected: Buffer,
): string | null {
  if (immediatePeer !== "127.0.0.1") return null;
  const candidate = tokenBytes(headers.get(proxyTokenHeader) ?? "");
  if (!candidate || !timingSafeEqual(candidate, expected)) return null;
  const address = headers.get(proxyClientHeader) ?? "";
  if (address.length > 45 || address.includes("%")) return null;
  const version = isIP(address);
  if (version === 0) return null;
  const canonical = new SocketAddress({
    family: version === 4 ? "ipv4" : "ipv6",
    address,
  }).address;
  // Canonicalize native IPv6 and IPv4-mapped IPv6 to consistent local keys.
  return canonical.startsWith("::ffff:") && isIP(canonical.slice(7)) === 4
    ? canonical.slice(7)
    : canonical;
}
