import { z } from "zod";

const message = z.object({
  id: z.string().uuid(),
  conversationId: z.string().uuid(),
  direction: z.enum(["incoming", "outgoing"]),
  text: z.string().min(1).max(3000),
  at: z.number().int().positive(),
});
export type PrivateMessage = z.infer<typeof message>;
const database = "decognito-local-chats-v1";
const store = "messages";
const limit = 300;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(store).createIndex("owner", "scope");
    };
    request.onerror = () => reject(Error("Local history is unavailable."));
    request.onsuccess = () => resolve(request.result);
  });
}

export async function loadPrivateHistory(
  scope: string,
): Promise<PrivateMessage[]> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readonly");
      const rows = tx
        .objectStore(store)
        .index("owner")
        .getAll(IDBKeyRange.only(scope), limit + 1);
      tx.onerror = () => reject(Error("Local history could not be read."));
      tx.onabort = tx.onerror;
      tx.oncomplete = () => {
        const valid = (rows.result as unknown[])
          .map((row) => message.safeParse(row))
          .flatMap((row) => (row.success ? [row.data] : []));
        resolve(valid.sort((a, b) => a.at - b.at).slice(-limit));
      };
    });
  } finally {
    db.close();
  }
}

// A single transaction deduplicates repeat deliveries and applies the local cap.
export async function savePrivateMessage(
  scope: string,
  value: PrivateMessage,
  live: () => boolean,
): Promise<void> {
  const row = message.parse(value);
  const db = await open();
  try {
    if (!live()) throw Error("Chat closed");
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      const items = tx.objectStore(store);
      const key = [scope, row.conversationId, row.id];
      const existing = items.getKey(key);
      existing.onsuccess = () => {
        if (!live()) return tx.abort();
        if (existing.result !== undefined) return;
        items.put({ scope, ...row }, key);
        const rows = items
          .index("owner")
          .getAll(IDBKeyRange.only(scope), limit + 1);
        rows.onsuccess = () => {
          const ordered = (rows.result as PrivateMessage[]).sort(
            (a, b) => a.at - b.at,
          );
          for (const expired of ordered.slice(
            0,
            Math.max(0, ordered.length - limit),
          ))
            items.delete([scope, expired.conversationId, expired.id]);
        };
      };
      tx.onerror = () => reject(Error("Local history could not be saved."));
      tx.onabort = tx.onerror;
      tx.oncomplete = () => resolve();
    });
  } finally {
    db.close();
  }
}

export async function deletePrivateConversation(
  scope: string,
  conversationId: string,
): Promise<void> {
  const id = z.string().uuid().parse(conversationId);
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      const rows = tx
        .objectStore(store)
        .openKeyCursor(
          IDBKeyRange.bound([scope, id, ""], [scope, id, "\uffff"]),
        );
      rows.onsuccess = () => {
        const row = rows.result;
        if (!row) return;
        tx.objectStore(store).delete(row.primaryKey);
        row.continue();
      };
      tx.onerror = () => reject(Error("Local history could not be removed."));
      tx.onabort = tx.onerror;
      tx.oncomplete = () => resolve();
    });
  } finally {
    db.close();
  }
}

export const privateHistoryClearEvent = "decognito-clear-local-chat-history";

export function hasPrivateHistory(): Promise<boolean> {
  return new Promise((resolve) => {
    if (!globalThis.indexedDB) return resolve(false);
    const probe = indexedDB.open(database);
    // Merely visiting Chats must not establish a fresh local history database.
    probe.onupgradeneeded = () => probe.transaction?.abort();
    probe.onerror = () => resolve(false);
    probe.onsuccess = () => {
      const db = probe.result;
      if (!db.objectStoreNames.contains(store)) {
        db.close();
        return resolve(false);
      }
      const tx = db.transaction(store, "readonly");
      const count = tx.objectStore(store).count();
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
      tx.oncomplete = () => {
        db.close();
        resolve(count.result > 0);
      };
    };
  });
}

export async function clearPrivateHistory(): Promise<void> {
  window.dispatchEvent(new Event(privateHistoryClearEvent));
  if ("BroadcastChannel" in window) {
    const channel = new BroadcastChannel(privateHistoryClearEvent);
    channel.postMessage("clear");
    channel.close();
  }
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.objectStore(store).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(Error("Local chat history could not be cleared."));
      tx.onabort = tx.onerror;
    });
  } finally {
    db.close();
  }
}
