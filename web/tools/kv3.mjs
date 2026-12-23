/** Reads Valve's KV3 text, as the exporter writes it, into plain objects. */
export function parseKv3(text) {
  let at = text.indexOf("-->") + 3;
  const skip = () => {
    for (;;) {
      while (/[\s,]/.test(text[at] ?? "")) at++;
      if (!text.startsWith("//", at)) return;
      at = text.indexOf("\n", at);
    }
  };
  const word = () => {
    const start = at;
    while (/[^\s,=[\]{}:"]/.test(text[at] ?? " ")) at++;
    if (at === start) throw new Error(`KV3 text makes no sense at ${at}: ${text.slice(at, at + 60)}`);
    return text.slice(start, at);
  };
  const quoted = () => {
    if (text.startsWith('"""', at)) {
      const end = text.indexOf('"""', at + 3), inside = text.slice(at + 3, end);
      at = end + 3;
      return inside;
    }
    let inside = "";
    for (at++; text[at] !== '"'; at++) inside += text[at] === "\\" ? text[++at] : text[at];
    at++;
    return inside;
  };
  const value = () => {
    skip();
    if (text[at] === "{") {
      const out = {};
      for (at++, skip(); text[at] !== "}"; skip()) {
        const key = text[at] === '"' ? quoted() : word();
        skip();
        at++;
        out[key] = value();
      }
      at++;
      return out;
    }
    if (text[at] === "[") {
      const out = [];
      for (at++, skip(); text[at] !== "]"; skip()) out.push(value());
      at++;
      return out;
    }
    if (text[at] === '"') return quoted();
    // Raw bytes, which nothing here needs.
    if (text[at] === "#") {
      at = text.indexOf("]", at) + 1;
      return null;
    }
    const plain = word();
    if (text[at] === ":") {
      at++;
      return value();
    }
    if (plain === "true" || plain === "false") return plain === "true";
    if (plain === "null") return null;
    return Number.isNaN(Number(plain)) ? plain : Number(plain);
  };
  return value();
}
