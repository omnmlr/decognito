import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { chromium } from "playwright";

// One Chromium *process*, not a refreshed tab. No simultaneous store owner.
// Store unlock material lives only in this temporary test controller; no
// application credential, shared recovery service or production vault is used.
export function privateRestartFixture(profilePath, launchOptions) {
  const storageKey = randomBytes(32);
  let context = null;
  let oldPid = null;
  async function processId(cx) {
    const session = await cx.browser().newBrowserCDPSession();
    try {
      const { processInfo } = await session.send("SystemInfo.getProcessInfo");
      const pid = processInfo.find((p) => p.type === "browser")?.id;
      assert(
        Number.isSafeInteger(pid) && pid > 1,
        "missing Chromium process evidence",
      );
      return pid;
    } finally {
      await session.detach();
    }
  }
  return {
    async open() {
      assert(!context, "cannot open two owners of the recipient profile");
      context = await chromium.launchPersistentContext(profilePath, {
        ...launchOptions,
        serviceWorkers: "block",
      });
      const pid = await processId(context);
      if (oldPid !== null)
        assert.notEqual(pid, oldPid, "recipient Chromium was not replaced");
      return context;
    },
    keyForFixture() {
      return Array.from(storageKey);
    },
    wrongKeyForFixture() {
      // A different syntactically valid key, not malformed-input handling.
      const other = randomBytes(32);
      assert(!other.equals(storageKey));
      return Array.from(other);
    },
    async closeForRestart(drain) {
      assert(context, "missing first recipient process");
      const proc = context.browser();
      oldPid = await processId(context);
      await drain(context);
      await context.close();
      context = null;
      assert(!proc.isConnected(), "old Chromium transport remained live");
      for (let i = 0; i < 100; i++) {
        try {
          process.kill(oldPid, 0);
        } catch (error) {
          if (error.code === "ESRCH") return;
          throw error;
        }
        await pause(50);
      }
      throw Error("old Chromium process did not exit");
    },
    async destroy() {
      storageKey.fill(0);
      if (context) await context.close();
      context = null;
    },
  };
}
