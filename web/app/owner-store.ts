// The owner's voiceprint on this device only (voice plan, Phase 4): IndexedDB of this origin, encrypted with AES-GCM
// under a WebCrypto key that cannot be exported. The numbers cannot be read outside VOID's page; whoever already
// controls this browser could still use the page. No audio and no text are kept. Nothing is ever sent.

/** The model the voiceprint was made with: a voiceprint of another model means nothing, so it is erased. */
export const ownerModelId = "campplus-zh-en-advanced";

export interface OwnerRecord {
  model: string;
  /** When the person agreed and enrolled (ms since 1970). */
  created: number;
  /** The unit mean of the enrolment voiceprints, and each of them. */
  centroid: number[];
  prints: number[][];
}

export interface OwnerStore {
  load(): Promise<OwnerRecord | undefined>;
  save(record: OwnerRecord): Promise<void>;
  /** Deletes the voiceprint and its key. */
  erase(): Promise<void>;
}

const dbName = "void-voice-owner";
const storeName = "vault";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(storeName); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB"));
  });
}

function call<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = run(db.transaction(storeName, mode).objectStore(storeName));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB"));
  });
}

async function key(db: IDBDatabase, create: boolean): Promise<CryptoKey | undefined> {
  const kept = await call<CryptoKey | undefined>(db, "readonly", (store) => store.get("key") as IDBRequest<CryptoKey | undefined>);
  if (kept || !create) return kept;
  const made = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await call(db, "readwrite", (store) => store.put(made, "key"));
  return made;
}

export const browserOwnerStore: OwnerStore = {
  async load() {
    if (typeof indexedDB === "undefined") return undefined;
    const db = await open();
    try {
      const sealed = await call<{ iv: Uint8Array; data: ArrayBuffer } | undefined>(db, "readonly",
        (store) => store.get("print") as IDBRequest<{ iv: Uint8Array; data: ArrayBuffer } | undefined>);
      const secret = sealed && await key(db, false);
      if (!sealed || !secret) return undefined;
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv as BufferSource }, secret, sealed.data);
      return JSON.parse(new TextDecoder().decode(plain)) as OwnerRecord;
    } finally { db.close(); }
  },
  async save(record) {
    const db = await open();
    try {
      const secret = (await key(db, true))!;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, secret, new TextEncoder().encode(JSON.stringify(record)));
      await call(db, "readwrite", (store) => store.put({ iv, data }, "print"));
    } finally { db.close(); }
  },
  erase() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") { resolve(); return; }
      const request = indexedDB.deleteDatabase(dbName);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error ?? new Error("IndexedDB"));
      // Another tab holds it open: it is deleted as soon as that tab closes it.
      request.onblocked = () => resolve();
    });
  },
};
