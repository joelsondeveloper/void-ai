// The owner's voiceprint on this device only (voice plan, Phase 4): IndexedDB of this origin, encrypted with AES-GCM
// under a WebCrypto key that cannot be exported. The numbers cannot be read outside VOID's page; whoever already
// controls this browser could still use the page. No audio and no text are kept. Nothing leaves from here; only the
// opt-in sync (owner-sync.ts) sends the mean voiceprint, sealed with the group key, which is kept here the same way.

/** The model the voiceprint was made with: a voiceprint of another model means nothing, so it is erased. */
export const ownerModelId = "campplus-zh-en-advanced";

export interface OwnerRecord {
  model: string;
  /** When the person agreed and enrolled (ms since 1970). */
  created: number;
  /** The unit mean of the enrolment voiceprints, and each of them (none when it came from another device). */
  centroid: number[];
  prints: number[][];
}

export interface OwnerStore {
  load(): Promise<OwnerRecord | undefined>;
  save(record: OwnerRecord): Promise<void>;
  /** Deletes the voiceprint, the key of the devices and the key that protects them. */
  erase(): Promise<void>;
  /** The key shared by the person's devices (owner-sync.ts); `undefined` forgets it. */
  loadGroupKey(): Promise<Uint8Array | undefined>;
  saveGroupKey(key: Uint8Array | undefined): Promise<void>;
}

const dbName = "void-voice-owner";
const storeName = "vault";

/** Only writing creates the database: reading after "Apagar minha voz" must not leave an empty one behind. */
function open(create: true): Promise<IDBDatabase>;
function open(create: boolean): Promise<IDBDatabase | undefined>;
function open(create: boolean): Promise<IDBDatabase | undefined> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    let missing = false;
    request.onupgradeneeded = () => {
      if (create) request.result.createObjectStore(storeName);
      else { missing = true; request.transaction!.abort(); }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { if (missing) resolve(undefined); else reject(request.error ?? new Error("IndexedDB")); };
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

/** What is kept under `name`, opened; undefined when there is nothing. */
async function read(name: "print" | "group"): Promise<Uint8Array | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  const db = await open(false);
  if (!db) return undefined;
  try {
    const sealed = await call<{ iv: Uint8Array; data: ArrayBuffer } | undefined>(db, "readonly",
      (store) => store.get(name) as IDBRequest<{ iv: Uint8Array; data: ArrayBuffer } | undefined>);
    const secret = sealed && await key(db, false);
    if (!sealed || !secret) return undefined;
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv as BufferSource }, secret, sealed.data));
  } finally { db.close(); }
}

async function write(name: "print" | "group", plain: Uint8Array | undefined): Promise<void> {
  if (!plain) {
    const kept = await open(false);
    try { if (kept) await call(kept, "readwrite", (store) => store.delete(name)); } finally { kept?.close(); }
    return;
  }
  const db = await open(true);
  try {
    const secret = (await key(db, true))!;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, secret, plain as BufferSource);
    await call(db, "readwrite", (store) => store.put({ iv, data }, name));
  } finally { db.close(); }
}

export const browserOwnerStore: OwnerStore = {
  async load() {
    const plain = await read("print");
    return plain && JSON.parse(new TextDecoder().decode(plain)) as OwnerRecord;
  },
  save: (record) => write("print", new TextEncoder().encode(JSON.stringify(record))),
  loadGroupKey: () => read("group"),
  saveGroupKey: (group) => write("group", group),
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
