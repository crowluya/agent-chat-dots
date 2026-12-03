// Display-only records. The caller must confirm the account and workspace
// before opening a namespace; this database never supplies permissions/tokens.
export type ChatDisk = {
  load(): Promise<string | undefined>;
  save(value: string): Promise<void>;
  remove(): Promise<void>;
};
export const CHAT_DISK_TTL = 30 * 24 * 60 * 60_000;
export const CHAT_DISK_LIMIT = 16 * 1024 * 1024;
export function chatDiskOwner(context: {
  connectionId: string;
  principalId: string;
  scopeId: string;
}) {
  return JSON.stringify([
    context.connectionId,
    context.principalId,
    context.scopeId,
  ]);
}
export function createChatDisk(owner: string): ChatDisk | undefined {
  if (!owner || typeof indexedDB === "undefined") return;
  let opening: Promise<IDBDatabase> | undefined;
  const open = () =>
    (opening ||= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("acs-chat-history", 1);
      let expired = false;
      const timer = setTimeout(() => {
        expired = true;
        reject(Error("Chat database unavailable"));
      }, 700);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("previews", {
          keyPath: "owner",
        });
        store.createIndex("updated", "updated");
      };
      request.onerror = () => {
        clearTimeout(timer);
        reject(request.error);
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        const db = request.result;
        if (expired) {
          db.close();
          return;
        }
        db.onversionchange = () => db.close();
        resolve(db);
      };
    }));
  const transaction = async <T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore, result: (value: T) => void) => void,
  ): Promise<T> => {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction("previews", mode);
      let value: T;
      const timer = setTimeout(() => {
        try {
          tx.abort();
        } catch {}
        reject(Error("Chat database timeout"));
      }, 700);
      tx.oncomplete = () => {
        clearTimeout(timer);
        resolve(value);
      };
      tx.onabort = tx.onerror = () => {
        clearTimeout(timer);
        reject(tx.error || Error("Chat database failed"));
      };
      action(tx.objectStore("previews"), (next) => {
        value = next;
      });
    });
  };
  return {
    load: () =>
      transaction("readonly", (store, result) => {
        const request = store.get(owner);
        request.onsuccess = () => {
          const row = request.result;
          result(
            row &&
              Date.now() - row.updated < CHAT_DISK_TTL &&
              typeof row.value === "string" &&
              row.value.length <= CHAT_DISK_LIMIT
              ? row.value
              : undefined,
          );
        };
      }),
    save: (value) =>
      transaction<void>("readwrite", (store) => {
        if (value.length > CHAT_DISK_LIMIT) return;
        const now = Date.now();
        store.put({ owner, value, updated: now });
        // At most eight account/workspace namespaces, pruned without reading blobs.
        let count = 0;
        const cursor = store.index("updated").openKeyCursor(null, "prev");
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) return;
          if (++count > 8 || now - Number(row.key) >= CHAT_DISK_TTL)
            store.delete(row.primaryKey);
          row.continue();
        };
      }),
    remove: () =>
      transaction<void>("readwrite", (store) => {
        store.delete(owner);
      }),
  };
}
