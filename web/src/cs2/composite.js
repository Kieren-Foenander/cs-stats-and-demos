// How CS2 puts a finish together. Each one is a recipe of steps over named sets
// of values: roll the ones that depend on the pattern seed, copy, and paint a
// texture. This works the steps out; finish.js does the painting.

/** The game's own random numbers: the same seed has to give the same pattern. */
export function randomStream(seed) {
  const [MULTIPLIER, LIMIT, SHARE, REST] = [16807, 2147483647, 127773, 2836];
  let state = seed < 0 ? seed : -seed;
  let last = 0;
  const table = new Array(32).fill(0);
  const step = () => {
    const share = Math.trunc(state / SHARE);
    state = MULTIPLIER * (state - share * SHARE) - REST * share;
    if (state < 0) state += LIMIT;
  };
  const next = () => {
    if (state <= 0 || !last) {
      state = -state < 1 ? 1 : -state;
      for (let index = table.length + 7; index >= 0; index--) {
        step();
        if (index < table.length) table[index] = state;
      }
      last = table[0];
    }
    step();
    const index = Math.trunc(last / (1 + Math.trunc((LIMIT - 1) / table.length)));
    last = table[index];
    table[index] = state;
    return last;
  };
  return (low, high) => low + Math.min(next() / LIMIT, 1 - 1.2e-7) * (high - low);
}

/** Which compiled variant of a shader some values select. */
export function variantOf({ switches, compiled }, params) {
  const chosen = switches.map(({ feature, most }) => Math.min(most, Number(params[feature] ?? 0)));
  const id = () => chosen.reduce((sum, value, index) => sum + value * switches[index].weight, 0);
  // Some switches only exist together with others.
  for (let index = switches.length - 1; index >= 0 && !compiled.includes(id()); index--) chosen[index] = 0;
  return { id: id(), chosen };
}

const same = (a, b) => {
  const plain = (value) => (/^true$/i.test(value) ? 1 : /^(false|undefined|)$/i.test(value ?? "") ? 0 : Number.isNaN(Number(value)) ? value : Number(value));
  return plain(a) === plain(b);
};

/**
 * Follows a recipe for one item. `target` is the material being painted, whose
 * `attributes` can name more values; the answer lists the `textures` to paint,
 * each a shader with its values, and the plain `params` that change.
 */
export function compose({ recipes, materials }, name, target, { seed = 0, wear = 0 }) {
  const recipe = recipes[name];
  const base = recipes[recipe.base] ?? { inputs: {}, steps: [] };
  const sets = {};
  const bounds = {};
  for (const alias of Object.keys({ ...base.inputs, ...recipe.inputs })) {
    const [below = {}, own = below] = [base.inputs[alias], recipe.inputs[alias]];
    const given = own.target ? target.params : own.attribute ? { [own.attribute]: target.attributes[own.attribute] } : {};
    const material = materials[own.material ?? target.attributes[own.materialOf]];
    sets[alias] = { ...below.values, ...material?.params, ...given, ...own.values };
    bounds[alias] = { ...below.bounds, ...own.bounds };
  }
  sets.econ_instance = { ...sets.econ_instance, g_nRandomSeed: seed, g_nRandomSeedAlt: seed, g_flWearAmount: wear };

  const made = { textures: [], params: {} };
  const holds = (step) => (step.when ?? []).every(([alias, key, value, passes = true]) => {
    const held = sets[alias]?.[key];
    return (value === null ? held !== undefined : same(held, value)) === passes;
  });
  const follow = (steps, into) => {
    for (const step of steps) {
      if (!holds(step)) continue;
      if (step.all) Object.assign(into, sets[step.all]);
      else if (step.copy) {
        const value = sets[step.copy[0]]?.[step.copy[1]];
        if (value !== undefined) into[step.to] = value;
      } else if (step.set) into[step.set] = step.value;
      else if (step.steps && !step.paint) follow(step.steps, into);
      else if (step.roll) {
        const random = randomStream(Number(sets[step.roll[0]][step.roll[1]]));
        for (const [alias, key, axes] of step.values) {
          const limits = bounds[alias]?.[key];
          const rolled = [sets[alias]?.[key] ?? 0].flat();
          // Values a recipe leaves alone still use up their numbers.
          for (const axis of axes) {
            const place = "xyzw".indexOf(axis);
            rolled[place] = random(...(limits?.[place] ?? [0, 1]));
          }
          if (limits) sets[alias][key] = rolled;
        }
      } else if (step.paint) {
        const params = { ...sets[step.from] };
        follow(step.steps, params);
        made.textures.push({ name: step.paint, shader: materials[(recipe.inputs[step.from] ?? base.inputs[step.from]).material].shader, params });
      }
    }
  };
  follow([...base.steps, ...recipe.steps], made.params);
  return made;
}
