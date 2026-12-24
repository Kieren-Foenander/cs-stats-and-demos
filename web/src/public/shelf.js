// What the visitor's browser keeps between visits: every match as it was read,
// the demos themselves, and where CS2 is.
const NAME = "omarcs";
const STORES = ["matches", "kept"];

const settled = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

let opened = null;
function open() {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => STORES.forEach((store) => request.result.createObjectStore(store));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opened;
}

async function on(store, mode, act) {
  const work = (await open()).transaction(store, mode);
  return settled(act(work.objectStore(store)));
}

export const kept = {
  get: (key) => on("kept", "readonly", (store) => store.get(key)),
  set: (key, value) => on("kept", "readwrite", (store) => store.put(value, key)),
  delete: (key) => on("kept", "readwrite", (store) => store.delete(key)),
};

/** `{id, file, name, size, playedAt, players, player, report, headline, insights}` */
export const matches = {
  all: () => on("matches", "readonly", (store) => store.getAll()),
  get: (id) => on("matches", "readonly", (store) => store.get(id)),
  set: (match) => on("matches", "readwrite", (store) => store.put(match, match.id)),
  delete: (id) => on("matches", "readwrite", (store) => store.delete(id)),
};

const folder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("demos", { create: true });

export const demos = {
  /**
   * Passes the pieces of a demo on while keeping them under `name`. `state.kept`
   * tells whether there was room for all of it.
   */
  async *keep(name, pieces, state) {
    let file = null;
    try {
      file = await (await (await folder()).getFileHandle(name, { create: true })).createSyncAccessHandle();
    } catch {
      // Private windows may keep nothing at all; the match can still be read once.
    }
    try {
      for await (const piece of pieces) {
        if (file) {
          try {
            if (file.write(piece) < piece.length) throw new Error("no room left");
          } catch {
            file.close();
            file = null;
          }
        }
        yield piece;
      }
      state.kept = Boolean(file);
    } finally {
      file?.close();
      if (!state.kept) await demos.delete(name);
    }
  },
  get: async (name) => (await (await folder()).getFileHandle(name)).getFile(),
  delete: async (name) => (await folder()).removeEntry(name).catch(() => {}),
};
