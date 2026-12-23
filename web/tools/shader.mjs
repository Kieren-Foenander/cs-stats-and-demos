// Rewrites CS2's own shaders for WebGL 2, so that what the game paints with
// them comes out the same here. The exporter turns the compiled shader into
// GLSL or HLSL text; the values that go in come from the shader's description.
import { data } from "./kv3.mjs";

/** Where a value comes from, when not from the material. */
const [COMPUTED, REMADE, VIEWPORT] = [6, 7, 8];
const TYPES = { float2: "vec2", float3: "vec3", float4: "vec4", int2: "ivec2", int3: "ivec3", int4: "ivec4", uint2: "uvec2", uint3: "uvec3", uint4: "uvec4", bool2: "bvec2", bool3: "bvec3", bool4: "bvec4", float2x2: "mat2", float3x3: "mat3", float4x4: "mat4" };
const WORDS = { lerp: "mix", frac: "fract", ddx: "dFdx", ddy: "dFdy", ddx_fine: "dFdx", ddy_fine: "dFdy", dFdxFine: "dFdx", dFdyFine: "dFdy", rsqrt: "inversesqrt", ...TYPES };

/** Every value is a vec4 while it is worked out, like in the game. */
const FUNCTIONS = `sin cos tan frac floor ceil saturate clamp:3 lerp:3 dot4:2 dot3:2 dot2:2 log log2 log10 exp exp2 sqrt rsqrt sign abs pow:2 step:2 smoothstep:3
  float4:4 float3:3 float2:2 time:0 min:2 max:2 SrgbLinearToGamma SrgbGammaToLinear random:2 normalize length sqr rotation2d rotate2d:2 sincos TextureSize
  TextureAverageColor MatrixIdentity:0 MatrixScale MatrixTranslate MatrixAxisAngle MatrixAxisToAxis:2 MatrixMultiply:2 MatrixColorCorrect MatrixColorCorrect2:2
  MatrixColorTint normalize_safe Remap01ScaleOffset radians degrees
  MatrixColorTint2:2 MatrixColorTint3:3 RemapVal:5 RemapValClamped:5`.split(/\s+/).map((entry) => entry.split(":")).map(([name, count = 1]) => [name, Number(count)]);
const OPERATORS = { 0x0a: "||", 0x0b: "&&", 0x0d: "==", 0x0e: "!=", 0x0f: ">", 0x10: ">=", 0x11: "<", 0x12: "<=", 0x13: "+", 0x14: "-", 0x15: "*", 0x16: "/" };
/** The browser reads at most 32 textures at once. When there are more, these come stacked, four to one. */
const UNITS = 32;
const STACKED = ["g_tDamage", "g_tGrime"];
const LIBRARY = /* glsl */ `
float saturate(float a) { return clamp(a, 0.0, 1.0); }
vec2 saturate(vec2 a) { return clamp(a, 0.0, 1.0); }
vec3 saturate(vec3 a) { return clamp(a, 0.0, 1.0); }
vec4 saturate(vec4 a) { return clamp(a, 0.0, 1.0); }
vec4 SrgbGammaToLinear(vec4 a) { return mix(a / 12.92, pow((a + 0.055) / 1.055, vec4(2.4)), step(vec4(0.04045), a)); }
vec4 SrgbLinearToGamma(vec4 a) { return mix(a * 12.92, 1.055 * pow(a, vec4(1.0 / 2.4)) - 0.055, step(vec4(0.0031308), a)); }
${[2, 3, 4].flatMap((size) => ["float", "vec2", "vec3", "vec4"].map((type) => `vec${size} spread${size}(${type} a) { return vec${size}(a${type === "float" ? "" : ".x"}); }`)).join("\n")}
/* Matrices are kept by row, the way the shaders multiply with them. */
mat4 MatrixMultiply(mat4 a, mat4 b) { return b * a; }
const vec3 LUMA = vec3(0.2125, 0.7154, 0.0721);
/* These two are not in the compiled shaders: they run before them. Their sums were found by holding gloves against the game's own pictures of them. */
/* A tint gives its hue to the brightness that was there. */
mat4 MatrixColorTint2(vec4 tint, vec4 amount) {
  if (tint.r == tint.g && tint.g == tint.b) return mat4(1.0);
  vec3 hue = tint.rgb / dot(tint.rgb, LUMA);
  mat4 tinted = mat4(vec4(LUMA * hue.r, 0.0), vec4(LUMA * hue.g, 0.0), vec4(LUMA * hue.b, 0.0), vec4(0.0, 0.0, 0.0, 1.0));
  return tinted * amount.x + mat4(1.0) * (1.0 - amount.x);
}
/* Contrast around the average, brightness, which may be a little below nothing, then saturation. */
mat4 MatrixColorCorrect2(vec4 change, vec4 average) {
  vec3 grey = LUMA * (1.0 - change.y);
  mat3 rows = mat3(grey, grey, grey) + mat3(change.y);
  float brightness = max(0.0, (change.z + 0.4) / 1.4);
  vec3 lift = average.rgb * (1.0 - change.x) * brightness;
  float scale = change.x * brightness;
  return mat4(vec4(rows[0] * scale, dot(rows[0], lift)), vec4(rows[1] * scale, dot(rows[1], lift)), vec4(rows[2] * scale, dot(rows[2], lift)), vec4(0.0, 0.0, 0.0, 1.0));
}
#define TextureAverageColor(image) textureLod(image, vec2(0.5), 99.0)
vec4 addressU, addressV;
/* The samplers repeat, so what is kept inside stays half a texel from the edges to not mix with the other side. */
vec2 address(sampler2D image, vec2 uv) {
  vec2 edge = 0.5 / vec2(textureSize(image, 0)), mirrored = clamp(1.0 - abs(mod(uv, 2.0) - 1.0), edge, 1.0 - edge), kept = clamp(uv, edge, 1.0 - edge);
  return vec2(addressU.x == 0.0 ? uv.x : addressU.x == 1.0 ? mirrored.x : kept.x, addressV.x == 0.0 ? uv.y : addressV.x == 1.0 ? mirrored.y : kept.y);
}
vec4 addressed(sampler2D image, vec2 uv) { return texture(image, address(image, uv)); }
vec4 addressedGrad(sampler2D image, vec2 uv, vec2 dx, vec2 dy) { return textureGrad(image, address(image, uv), dx, dy); }
vec4 stackedGrad(float layer, sampler2DArray image, vec2 uv, vec2 dx, vec2 dy) { return textureGrad(image, vec3(uv, layer), dx, dy); }
`;

export class Shader {
  /** `print` gives a program's description, `decompile` one variant's text. */
  static async read(name, { print, decompile }) {
    const [features, vs, ps] = await Promise.all(["features", "vs", "ps"].map(async (stage) => data(await print(name, stage))));
    return new Shader(name, { features, vs, ps }, decompile);
  }

  constructor(name, stages, decompile) {
    Object.assign(this, { name, stages, decompile });
    this.features = stages.features.m_programData.m_staticComboArray.map(({ m_szName }) => m_szName);
    this.names = new Map();
    for (const { m_variableDescriptionArray } of [stages.vs, stages.ps]) for (const { m_szName } of m_variableDescriptionArray) this.names.set(hash(m_szName), m_szName);
  }

  /** The switches that tell a program's compiled variants apart. */
  switches(stage) {
    const { m_staticComboArray, m_staticComboIDs: compiled } = this.stages[stage];
    return { compiled, switches: m_staticComboArray.map(({ m_iFeatureIndex, m_nMax: most, m_nComboIndexValue: weight }) => ({ feature: this.features[m_iFeatureIndex], most, weight })) };
  }

  /** What the browser needs to run a variant, with every input's own default. */
  async convert(stage, { id, chosen }) {
    const { m_staticComboArray: switches, m_variableDescriptionArray: variables, m_staticComboIDs, m_staticComboData, m_textureChannelProcessorArray: channels } = this.stages[stage];
    const used = m_staticComboData[m_staticComboIDs.indexOf(id)].m_allVars.m_indexAndRegisterOffsetArray.map((entry) => variables[(entry >>> 16) & 0xfff]);
    const described = new Map(used.map((variable) => [variable.m_szName, variable]));
    const { body, globals, textures, varyings } = read(await this.decompile(this.name, stage, switches.map(({ m_szName }, index) => `${m_szName}=${chosen[index]}`).join(",")), stage);
    const inputs = {};
    const functions = [];
    const setup = [];
    const input = (name) => {
      const variable = described.get(name) ?? variables.find(({ m_szName }) => m_szName === name) ?? this.other(stage, name);
      // Only asked about, not a number: see TextureAverageColor.
      if (/^g_t[A-Z]/.test(name)) return name;
      inputs[name] ??= variable?.m_flDefault ?? variable?.m_intDefault ?? [0, 0, 0, 0];
      return `p_${name}`;
    };
    const compute = (name, bytes, type = "vec4") => functions.push(`${type} make_${name}() { ${this.expression(bytes, input)} }`) && `make_${name}()`;
    const source = (name, type) => {
      const variable = described.get(name);
      if ([COMPUTED, REMADE].includes(variable?.m_sourceType) && variable.m_pCompiledExpression?.length) return compute(name, variable.m_pCompiledExpression, /^mat/.exec(type) ? type : "vec4");
      return input(name);
    };
    for (const [type, name] of globals) {
      const value = described.get(name)?.m_sourceType === VIEWPORT ? "vec4(0.0, 0.0, 1.0, 1.0)" : source(name, type);
      setup.push(`${name} = ${type === "bool" ? `${value}.x != 0.0` : `${type}(${value}${{ float: ".x", int: ".x", uint: ".x", vec2: ".xy", vec3: ".xyz", ivec2: ".xy", ivec3: ".xyz" }[type] ?? ""})`};`);
    }
    if (body.includes("addressed")) {
      const how = (name) => {
        const variable = used.find(({ m_szName, m_sourceType }) => m_szName === name && m_sourceType === COMPUTED);
        return variable ? compute(name, variable.m_pCompiledExpression) : "vec4(0.0)";
      };
      setup.push(`addressU = ${how("AddressU")};`, `addressV = ${how("AddressV")};`);
    }
    // Textures for values keep what the game stores: its shaders undo the gamma its textures add.
    const ending = stage === "ps" ? "  if (stored) output_0.rgb = SrgbLinearToGamma(output_0).rgb;\n}\n" : "}\n";
    const stacks = textures.length > UNITS ? STACKED : [];
    const stackOf = (name) => stacks.find((stack) => name.startsWith(stack));
    const single = textures.filter((name) => !stackOf(name));
    const text = [
      "precision highp float;", "precision highp int;", "precision highp sampler2D;", "precision highp sampler2DArray;",
      ...single.map((name) => `uniform sampler2D ${name};`), ...stacks.map((name) => `uniform sampler2DArray ${name};`),
      ...Object.keys(inputs).map((name) => `uniform vec4 p_${name};`),
      ...varyings, ...globals.map(([type, name]) => `${type} ${name};`), stage === "ps" ? "uniform bool stored;" : "",
      LIBRARY, ...functions, stacks.reduce((text, name) => text.replace(new RegExp(`textureGrad\\(${name}(\\d)`, "g"), (_, number) => `stackedGrad(${number - 1}.0, ${name}`), body).replace("void main()\n{", `void main()\n{\n${setup.join("\n")}`).replace(/}\s*$/, ending),
    ].join("\n");
    return {
      text, inputs,
      textures: Object.fromEntries([...single, ...stacks].map((stack) => {
        const layers = stacks.includes(stack) ? textures.filter((name) => stackOf(name) === stack) : undefined;
        const name = layers?.[0] ?? stack;
        const { m_nTypeSpecificBits = 0, m_nChannelInfoIndex = [-1] } = described.get(name) ?? {};
        const [plain] = channels[m_nChannelInfoIndex[0]]?.m_nInputTextures ?? [];
        return [stack, { layers, color: Boolean(m_nTypeSpecificBits & 1), plain: variables[plain]?.m_flDefault ?? [1, 1, 1, 1] }];
      })),
    };
  }

  other(stage, name) {
    return this.stages[stage === "vs" ? "ps" : "vs"].m_variableDescriptionArray.find(({ m_szName }) => m_szName === name);
  }

  /** Values can be sums over other values, stored as code for a stack machine. */
  expression(bytes, input) {
    const stack = [];
    const lines = [];
    const joins = [];
    const orders = [];
    const name = (at) => {
      const token = bytes.readUInt32LE(at);
      if (!this.names.has(token)) throw new Error(`${this.name}: unknown value ${token.toString(16)}`);
      return this.names.get(token);
    };
    for (let at = 0; at < bytes.length;) {
      while (joins.at(-1) === at) {
        joins.pop();
        const [second, first, test] = [stack.pop(), stack.pop(), stack.pop()];
        stack.push(`(${test}.x != 0.0 ? ${orders.pop() ? `${first} : ${second}` : `${second} : ${first}`})`);
      }
      const code = bytes[at++];
      if (code === 0x00) {
        lines.push(`return ${stack.pop()};`);
        break;
      } else if (code === 0x02) {
        // The first choice ends by jumping over the second.
        joins.push(bytes.readUInt16LE(at));
        at += 2;
      } else if (code === 0x04) {
        // Where to go on when the test holds: either choice can come first.
        orders.push(bytes.readUInt16LE(at) === at + 4);
        at += 4;
      } else if (code === 0x06) {
        const [called, count] = FUNCTIONS[bytes[at]];
        at += 2;
        const given = stack.splice(stack.length - count);
        stack.push(/^float\d/.test(called) ? `vec4(${[...given.map((value) => `${value}.x`), "0.0", "0.0"].slice(0, 4).join(", ")})` : `${WORDS[called] ?? called}(${given.join(", ")})`);
      } else if (code === 0x07) {
        stack.push(`vec4(${real(bytes.readFloatLE(at))})`);
        at += 4;
      } else if (code === 0x08) {
        lines.push(`vec4 v${bytes[at++]} = ${stack.pop()};`);
      } else if (code === 0x09) {
        stack.push(`v${bytes[at++]}`);
      } else if (code === 0x0c) {
        stack.push(`vec4(equal(${stack.pop()}, vec4(0.0)))`);
      } else if (code === 0x18) {
        stack.push(`(-${stack.pop()})`);
      } else if (code === 0x1a || code === 0x1b || code === 0x1c) {
        stack.push(input(this.features[bytes[at++]]));
      } else if (code === 0x1d) {
        stack.push(input(name(at)));
        at += 4;
      } else if (code === 0x1e) {
        const order = bytes[at++];
        stack.push(`${stack.pop()}.${[0, 2, 4, 6].map((shift) => "xyzw"[(order >> shift) & 3]).join("")}`);
      } else if (OPERATORS[code]) {
        const [right, left] = [stack.pop(), stack.pop()];
        stack.push(code >= 0x13 ? `(${left} ${OPERATORS[code]} ${right})` : `vec4(${test(left, OPERATORS[code], right)})`);
      } else throw new Error(`${this.name}: unknown step ${code.toString(16)}`);
    }
    return lines.join(" ");
  }
}

const test = (left, operator, right) => (/&|\|/.test(operator) ? `${left}.x != 0.0 ${operator} ${right}.x != 0.0` : `${left}.x ${operator} ${right}.x`);
const real = (value) => (Number.isInteger(value) ? value.toFixed(1) : String(value));

/** Takes apart what the exporter wrote, in either language. */
function read(text, stage) {
  const globals = [];
  const textures = [];
  const varyings = [];
  const uniforms = /(?:struct _\d+|cbuffer _Globals_[^{]*)\s*\{([^}]*)\}/.exec(text)?.[1] ?? "";
  for (const [, type, name] of uniforms.matchAll(/^\s*(\w+) (?:_Globals_\w*?_(?=g_|[a-z]))?(\w+)/gm)) if (!/^_m\d/.test(name)) globals.push([TYPES[type] ?? type, name]);
  for (const [, name] of text.matchAll(/(?:uniform texture2D|Texture2D<\w+>) (\w+)/g)) textures.push(name);
  const main = Math.max(text.indexOf("void main()"), text.indexOf("void MainPs_inner()"), text.indexOf("void MainVs_inner()"));
  // Numbers that go between the two programs, by their place.
  for (const [, , way, type, name] of text.matchAll(/layout\(location = (\d+)\) (in|out) (\w+) (\w+);/g)) varyings.push([way, type, name]);
  for (const [, type, name] of text.matchAll(/^static (\w+) ((?:in|out)put_\d+);/gm)) varyings.push([name.startsWith("in") ? "in" : "out", TYPES[type] ?? type, name]);
  for (const [, type, name] of (/struct VS_INPUT\s*\{([^}]*)\}/.exec(text)?.[1] ?? "").matchAll(/(\w+) (\w+) :/g)) varyings.push(["in", TYPES[type] ?? type, name]);
  // Left without a value by the compiler, because nothing reads it.
  const loose = [...text.slice(0, main).matchAll(/^(?:static )?(\w+) (_\d+);/gm)].map(([, type, name]) => `${TYPES[type] ?? type} ${name} = ${TYPES[type] ?? type}(0.0);`);
  const lists = [...text.slice(0, main).matchAll(/^(?:static )?const (\w+) (\w+\[\d+\]) = (?:\{|\w+\[\]\()(.*)[})];/gm)].map(([, type, name, list]) => `const ${type} ${name} = ${type}[](${list});\n`);
  const body = (lists.join("") + text.slice(main, text.indexOf("\n}", main) + 2))
    .replace(/void Main\w+\(\)/, "void main()")
    .replace(/_Globals_(?:\.|\w*?_(?=g_|b[A-Z]|n[A-Z]))/g, "")
    .replace(/SPIRV_CROSS_\w+|\[(?:branch|flatten|unroll|loop)\]/g, "")
    .replace(/sampler2D\((\w+), (\w+)\)/g, "$1<$2>")
    .replace(/(\w+)\.Sample(Grad|Level|)\((\w+), /g, (_, name, kind, sampler) => `texture${{ Grad: "Grad", Level: "Lod" }[kind] ?? ""}(${name}<${sampler}>, `)
    // Materials choose for themselves whether a pattern repeats.
    .replace(/texture(\w*)\((\w+)<\w*dynamic\w*>/g, "addressed$1($2")
    .replace(/<\w+>/g, "")
    .replace(/(\d\.\d*(?:e[+-]?\d+)?)f/g, "$1")
    .replace(/\b[a-z]\w*\b/gi, (word) => (Object.hasOwn(WORDS, word) ? WORDS[word] : word));
  const passed = (name) => name.replace(stage === "vs" ? /\boutput_/g : /\binput_/g, "passed_");
  return {
    body: passed(`${loose.join("\n")}\n${flat(text.includes("cbuffer") ? spread(body) : body)}`), globals, textures,
    varyings: varyings.map(([way, type, name]) => `${stage === "ps" && way === "out" ? `layout(location = ${name.split("_")[1]}) ` : ""}${way} ${type} ${passed(name)};`),
  };
}

/** WebGL has no lists of lists. */
function flat(body) {
  for (const [, name, outer, inner] of body.matchAll(/^\s*\w+ (\w+)\[(\d+)\]\[(\d+)\];/gm)) {
    body = body.replace(`${name}[${outer}][${inner}];`, `${name}[${outer * inner}];`).replace(new RegExp(`\\b${name}\\[(\\w+)\\]\\[(\\w+)\\]`, "g"), `${name}[$1 * ${inner} + $2]`);
  }
  return body;
}

/** HLSL can spread one number over a vector, `a.xxx`; GLSL needs a function. */
function spread(body) {
  for (let found; (found = /\.(x{2,4})\b/.exec(body)); ) {
    let start = found.index;
    for (let depth = 0; start > 0; start--) {
      const before = body[start - 1];
      if (before === ")") depth++;
      else if (before === "(" && depth-- === 0) break;
      else if (depth === 0 && !/[\w.]/.test(before) && before !== "(") break;
    }
    const end = found.index + found[0].length;
    body = `${body.slice(0, start)}spread${found[1].length}(${body.slice(start, found.index)})${body.slice(end)}`;
  }
  return body;
}

/** Names are stored as their MurmurHash2. */
export function hash(name, seed = 0x31415926) {
  const bytes = Buffer.from(name.toLowerCase());
  const mix = 0x5bd1e995;
  let value = seed ^ bytes.length;
  let at = 0;
  for (; at + 4 <= bytes.length; at += 4) {
    let part = Math.imul(bytes.readInt32LE(at), mix);
    part ^= part >>> 24;
    value = Math.imul(value, mix) ^ Math.imul(part, mix);
  }
  if (at < bytes.length) {
    for (let rest = bytes.length - 1; rest >= at; rest--) value ^= bytes[rest] << (8 * (rest - at));
    value = Math.imul(value, mix);
  }
  value = Math.imul(value ^ (value >>> 13), mix);
  return (value ^ (value >>> 15)) >>> 0;
}
