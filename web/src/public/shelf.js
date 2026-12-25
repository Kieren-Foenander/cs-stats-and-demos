// What the visitor's browser keeps between visits: every match as it was read,
// the demos themselves, movies, and where CS2 is.
const NAME = "omarcs";
/** Goes up whenever there is another store. */
const VERSION = 2;
const STORES = ["matches", "kept", "movies"];

const settled = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

let opened = null;
function open() {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    request.onupgradeneeded = () => STORES.filter((store) => !request.result.objectStoreNames.contains(store)).forEach((store) => request.result.createObjectStore(store));
    request.onsuccess = () => {
      // A newer CS Stats & Demos in another tab should not have to wait for this one.
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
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

/** `{id, file, facts, name, size, playedAt, players, player, report, headline, insights}` */
export const matches = {
  all: () => on("matches", "readonly", (store) => store.getAll()),
  get: (id) => on("matches", "readonly", (store) => store.get(id)),
  set: (match) => on("matches", "readwrite", (store) => store.put(match, match.id)),
  delete: (id) => on("matches", "readwrite", (store) => store.delete(id)),
};

/** The scripts of movies as the engine writes them: `[when, text]` by path. */
export const scripts = {
  async all() {
    const store = (await open()).transaction("movies", "readonly").objectStore("movies");
    const [names, files] = await Promise.all([settled(store.getAllKeys()), settled(store.getAll())]);
    return Object.fromEntries(names.map((name, index) => [name, files[index]]));
  },
  /** Keeps what changed; nothing in the place of a file takes it away. */
  async change(files) {
    const work = (await open()).transaction("movies", "readwrite");
    const store = work.objectStore("movies");
    for (const [name, file] of Object.entries(files)) file ? store.put(file, name) : store.delete(name);
    await new Promise((resolve, reject) => Object.assign(work, { oncomplete: resolve, onabort: () => reject(work.error) }));
  },
};

/** Asks the browser not to clean up here by itself when the disk is full. */
export const persist = () => navigator.storage.persist?.().catch(() => false);

async function folder(...path) {
  let at = await navigator.storage.getDirectory();
  for (const name of path) at = await at.getDirectoryHandle(name, { create: true });
  return at;
}

export const demos = {
  /**
   * Passes the pieces of a demo on while keeping them under `name`. `state.kept`
   * tells whether there was room for all of it.
   */
  async *keep(name, pieces, state) {
    let file = null;
    try {
      file = await (await (await folder("demos")).getFileHandle(name, { create: true })).createSyncAccessHandle();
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
  get: async (name) => (await (await folder("demos")).getFileHandle(name)).getFile(),
  delete: async (name) => (await folder("demos")).removeEntry(name).catch(() => {}),
};

/** What was found in each demo, which is a quarter of its size and opens at once. */
export const facts = {
  /** Gives how many bytes they are, or null if there was no room. */
  async keep(id, pieces) {
    try {
      const file = await (await (await folder("facts")).getFileHandle(id, { create: true })).createSyncAccessHandle();
      try {
        file.truncate(0);
        for (const piece of pieces) if (file.write(piece) < piece.length) throw new Error("no room left");
        return file.getSize();
      } finally {
        file.close();
      }
    } catch {
      await facts.delete(id);
      return null;
    }
  },
  get: async (id) => (await (await folder("facts")).getFileHandle(id)).getFile(),
  delete: async (id) => (await folder("facts")).removeEntry(id).catch(() => {}),
};

/** Songs the visitor added, by their id. */
export const audio = {
  get: async (id) => (await (await folder("songs")).getFileHandle(id)).getFile(),
  async set(id, contents) {
    const file = await (await (await folder("songs")).getFileHandle(id, { create: true })).createWritable();
    await file.write(contents);
    await file.close();
  },
  delete: async (id) => (await folder("songs")).removeEntry(id).catch(() => {}),
};

/** The videos of movies, and what they are made from: files by the id of a movie and their name. */
export const films = {
  get: (id, name) => folder("films", id).then((at) => at.getFileHandle(name)).then((handle) => handle.getFile()).catch(() => null),
  /** Somewhere to write a file to, which takes the place of the one before once it is closed. */
  writable: async (id, name) => (await (await folder("films", id)).getFileHandle(name, { create: true })).createWritable(),
  async set(id, name, contents) {
    const file = await films.writable(id, name);
    await file.write(contents);
    await file.close();
  },
  /** Takes one file away, or everything of a movie. */
  delete: async (id, name = null) => (name === null ? (await folder("films")).removeEntry(id, { recursive: true }) : (await folder("films", id)).removeEntry(name)).catch(() => {}),
};
