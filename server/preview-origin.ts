/** Classify the configured application origin, never a request or forwarding header. */
export function isLocalPreviewOrigin(origin: URL): boolean {
  return (
    (origin.protocol === "http:" || origin.protocol === "https:") &&
    ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
  );
}
