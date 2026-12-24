// Valve's text data format, KeyValues3, as the exporter prints it.
const TOKEN = /\s*(?:<!--[\s\S]*?-->\s*)?(?:#\[([^\]]*)\]|([[\]{},=:])|"((?:[^"\\]|\\.)*)"|([^\s[\]{},=:"]+))/y;
const NAMED = { true: true, false: false, null: null };

export function parse(text, at = 0) {
  TOKEN.lastIndex = at;
  const next = () => {
    const [found, bytes, mark, string, word] = TOKEN.exec(text) ?? [];
    if (!found) throw new Error(`cannot read the data at ${at}`);
    return { bytes, mark, string, word };
  };
  const value = ({ bytes, mark, string, word }) => {
    if (bytes !== undefined) return Buffer.from(bytes.replace(/\s/g, ""), "hex");
    if (string !== undefined) return string;
    if (mark === "{") {
      const object = {};
      for (let key = next(); key.mark !== "}"; key = next()) {
        if (key.mark === ",") continue;
        next();
        object[key.string ?? key.word] = value(next());
      }
      return object;
    }
    if (mark === "[") {
      const list = [];
      for (let item = next(); item.mark !== "]"; item = next()) if (item.mark !== ",") list.push(value(item));
      return list;
    }
    if (word in NAMED) return NAMED[word];
    if (!Number.isNaN(Number(word))) return Number(word);
    // A path with its kind in front, such as resource:"models/a.vmdl".
    next();
    return value(next());
  };
  return value(next());
}

const FILE = /^\[\d+\/\d+\] (.+)_c$/gm;
const block = (name) => `--- Data for block "${name}" ---`;
const DATA = block("DATA");

/** The data in the print of one file, or that of another of its blocks. */
export const data = (text, name = "DATA") => parse(text, text.indexOf(block(name)) + block(name).length);

/** The data of every file in one print, by path. */
export function* files(text) {
  for (const [path, print] of prints(text)) if (print.includes(DATA)) yield [path, data(print)];
}

/** What was printed of every file, by path. */
export function* prints(text) {
  const starts = [...text.matchAll(FILE)];
  for (const [index, { 1: path, index: from }] of starts.entries()) yield [path.trim(), text.slice(from, starts[index + 1]?.index)];
}
