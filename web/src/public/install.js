// Finds CS2 in a folder the visitor pointed at. They may pick any folder on the
// way to the game; browsers have three ways to hand one over.

/** From what someone may pick down to the folder that `csgo` is in. */
const STEPS = ["steamapps", "common", "Counter-Strike Global Offensive", "game"];
const TOLD = "That folder does not have CS2 in it. Pick the folder named “Counter-Strike Global Offensive”.";

/** Whether a file is read at all: the game's archives, and no others. */
const wanted = (path) => /^(csgo|core)\/[^/]+\.vpk$|^csgo\/maps\/.+\.vpk$/.test(path);

/** A folder from `showDirectoryPicker`. */
const fromHandle = (handle) => ({
  folder: (name) => handle.getDirectoryHandle(name).then(fromHandle, () => null),
  async list() {
    const [folders, files] = [[], []];
    for await (const [name, entry] of handle.entries()) entry.kind === "directory" ? folders.push([name, fromHandle(entry)]) : files.push([name, () => entry.getFile()]);
    return { folders, files };
  },
});

/** A folder that was dropped on the page. */
const fromEntry = (entry) => ({
  folder: (name) => new Promise((resolve) => entry.getDirectory(name, {}, (found) => resolve(fromEntry(found)), () => resolve(null))),
  async list() {
    const [folders, files, reader] = [[], [], entry.createReader()];
    for (;;) {
      const some = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!some.length) return { folders, files };
      for (const one of some) one.isDirectory ? folders.push([one.name, fromEntry(one)]) : files.push([one.name, () => new Promise((resolve, reject) => one.file(resolve, reject))]);
    }
  },
});

async function gather(folder, path, into) {
  const { folders, files } = await folder.list();
  await Promise.all(files.filter(([name]) => wanted(path + name)).map(async ([name, file]) => into.set(path + name, await file())));
  if (path.startsWith("csgo/maps/")) await Promise.all(folders.map(([name, inner]) => gather(inner, `${path}${name}/`, into)));
}

async function search(top) {
  for (let from = 0; from <= STEPS.length; from++) {
    let at = top;
    for (const step of STEPS.slice(from)) at = at && (await at.folder(step));
    const csgo = at && (await at.folder("csgo"));
    if (!csgo) continue;
    const [core, maps] = await Promise.all([at.folder("core"), csgo.folder("maps")]);
    const files = new Map();
    await Promise.all([gather(csgo, "csgo/", files), core && gather(core, "core/", files), maps && gather(maps, "csgo/maps/", files)]);
    if (files.has("csgo/pak01_dir.vpk")) return files;
  }
  throw new Error(TOLD);
}

export const searchHandle = (handle) => search(fromHandle(handle));
export const searchEntry = (entry) => search(fromEntry(entry));

/** Every file of a folder, from an `<input webkitdirectory>`. */
export function searchFiles(list) {
  const files = new Map();
  for (const file of list) {
    const path = file.webkitRelativePath.match(/(?:^|\/)((?:csgo|core)\/.+)$/)?.[1];
    if (path && wanted(path)) files.set(path, file);
  }
  if (!files.has("csgo/pak01_dir.vpk")) throw new Error(TOLD);
  return files;
}
