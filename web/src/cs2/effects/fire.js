// The points a fire hands to its particle system. The game works them out from its burning spots; Demos only have the
// spots, so this lays out the rest the way the game's own example snapshots do: discs of fire, points on the outline
// of all discs together, and points that fill them.
import { FIELD } from "./fields.js";
import { Random } from "./inputs.js";

/** Game units: how far one spot reaches, and how close the points on and in it are. */
export const DISC = 60;
const EDGE = 6, FILLER = 11, MOST_FILLER = 500, CORE = 150;
/** Fields of the snapshots. */
const { position, radius, alpha, normal, scratch } = FIELD;

/** Points are told from the middle of the fire, which starts where its first spot is. */
const list = () => ({ count: 0, columns: { [position]: [], [radius]: [], [alpha]: [], [normal]: [], [scratch]: [] } });
function add(points, at, facing, values = {}) {
  points.count++;
  points.columns[position].push(...at);
  points.columns[normal].push(...facing);
  points.columns[radius].push(values.radius ?? 1);
  points.columns[alpha].push(values.alpha ?? 1);
  points.columns[scratch].push(values.extra ?? 1);
}

export class Fire {
  /** `flames` are `{at, from, to}`; `ground(x, y, near)` is how high the floor is there, or null without one. */
  constructor(flames, ground, seed) {
    this.flames = [...flames].sort((a, b) => a.from - b.from);
    this.ground = ground;
    this.seed = seed;
    this.made = new Map();
  }

  /** The points while the first `count` spots burn. */
  points(count) {
    if (!this.made.has(count)) this.made.set(count, this.lay(this.flames.slice(0, count)));
    return this.made.get(count);
  }

  lay(flames) {
    const [first] = flames, random = new Random(this.seed);
    const within = (x, y, others) => others.some(({ at }) => Math.hypot(x - at[0], y - at[1]) < DISC - 0.01);
    const facing = flames.map(({ at }) => {
      const way = [at[0] - first.at[0], at[1] - first.at[1]], far = Math.hypot(...way);
      return far ? [way[0] / far, way[1] / far, 0] : [1, 0, 0];
    });
    const [core, edge, filler] = [list(), list(), list()];
    flames.forEach(({ at }, index) => {
      add(core, at, facing[index], { radius: CORE, extra: 0.2 + index / 3 });
      const others = flames.filter((_, other) => other !== index), around = Math.round((2 * Math.PI * DISC) / EDGE);
      for (let step = 0; step < around; step++) {
        const turn = (step / around) * 2 * Math.PI, out = [Math.cos(turn), Math.sin(turn), 0], [x, y] = [at[0] + out[0] * DISC, at[1] + out[1] * DISC];
        const height = within(x, y, others) ? null : this.ground(x, y, at[2]);
        if (height !== null) add(edge, [x, y, height], out);
      }
      // Later spots only fill what earlier ones have not, so points keep their place as the fire grows.
      const reach = Math.ceil(DISC / FILLER);
      for (let row = -reach; row <= reach; row++) {
        for (let column = -reach; column <= reach; column++) {
          const [x, y] = [at[0] + (column + random.next() - 0.5) * FILLER, at[1] + (row + random.next() - 0.5) * FILLER];
          if (filler.count >= MOST_FILLER || Math.hypot(x - at[0], y - at[1]) > DISC || within(x, y, flames.slice(0, index))) continue;
          const height = this.ground(x, y, at[2]);
          if (height === null) continue;
          const deep = Math.max(...flames.map((flame) => 1 - Math.hypot(x - flame.at[0], y - flame.at[1]) / DISC));
          add(filler, [x, y, height], facing[index], { radius: DISC, alpha: deep, extra: Math.max(10, 30 * deep) });
        }
      }
    });
    for (const { columns } of [core, edge, filler]) columns[position] = columns[position].map((value, k) => value - first.at[k % 3]);
    return { core, edge, filler };
  }
}
