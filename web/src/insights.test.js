import { expect, test } from "bun:test";
import { alone, habit, lineups, practiceConfig, recent, setpos } from "./insights.js";

const fight = (won, signs = [], more = {}) => ({ won, moved: won ? 0.2 : -0.2, cost: won ? 0 : 0.2, decided: false, me: { signs, mates: 3, nearestMate: 300, ...more.me }, foe: {}, ...more });
const times = (count, make) => Array.from({ length: count }, make);

test("a habit costs the fights it lost beyond the usual", () => {
  const fights = [...times(60, () => fight(true)), ...times(40, () => fight(false)), ...times(10, () => fight(true, ["hurt"])), ...times(40, () => fight(false, ["hurt"]))];
  const { usual, winRate, rounds, share } = habit("hurt", { fights, others: [{ fights: 200, signs: { hurt: [20, 5] } }], side: null });
  expect(usual).toBeCloseTo(0.6);
  expect(winRate).toBeCloseTo(0.2);
  expect(share).toBeCloseTo(1 / 3);
  // 30 expected wins, 10 real ones, and each fight swings a round by 0.4.
  expect(rounds).toBeCloseTo(8);
});

test("shooting on the move is only compared to long shots that could have been still", () => {
  const long = { distance: 900, me: { signs: [], steadyGun: true, shots: 3 } };
  const fights = [...times(10, () => fight(true, [], long)), ...times(50, () => fight(false))];
  expect(habit("moving", { fights, others: [], side: null }).usual).toBe(1);
});

test("being alone costs the trades it rules out", () => {
  const near = [...times(5, () => fight(false, [], { traded: {}, back: 0.2 })), ...times(5, () => fight(false, [], { back: 0 }))];
  const far = times(10, () => fight(false, [], { back: 0, me: { signs: [], mates: 2, nearestMate: 1500 } }));
  const last = times(4, () => fight(false, [], { back: 0, me: { signs: [], mates: 0, nearestMate: null } }));
  const result = alone({ deaths: [...near, ...far, ...last], others: [] });
  expect(result.items.length).toBe(10);
  expect(result.rounds).toBeCloseTo(10 * 0.5 * 0.2);
});

test("a trend needs matches on both sides of it and more than chance", () => {
  const share = (matches) => [matches.reduce((a, b) => a + b, 0), matches.length * 10];
  expect(recent(times(12, () => 1), share)).toBeNull();
  expect(recent([...times(10, () => 1), ...times(10, () => 5)], share)).toEqual({ before: 0.1, now: 0.5, newest: 10, change: 1 });
  expect(recent([...times(10, () => 3), ...times(10, () => 4)], share).change).toBe(0);
});

const thrown = (from, land, more = {}) => ({ match: { map: "de_mirage" }, kind: "smoke", stance: "standing", popped: 5, from, land, angles: [-20.5, 90], ...more });

test("throws are one lineup when they start, land and are made alike", () => {
  const found = lineups([
    thrown([0, 0, 0], [1000, 0, 0]), thrown([10, 0, 0], [1040, 0, 0]), thrown([0, 10, 0], [1020, 0, 0]),
    thrown([0, 0, 0], [1000, 0, 0], { stance: "jumping" }),
    thrown([0, 0, 0], [1000, 0, 0], { kind: "flash" }),
    thrown([900, 0, 0], [1000, 0, 0]),
    thrown([0, 0, 0], [1000, 0, 0], { popped: null }),
  ]);
  expect(found.length).toBe(1);
  expect(found[0].items.length).toBe(3);
  expect(found[0].best.land[0]).toBe(1020);
});

test("names cannot break out of a practice config", () => {
  const line = { best: thrown([1, 2.5, -3], [0, 0, 0]) };
  expect(setpos(line.best)).toBe("setpos 1.00 2.50 -3.00; setang -20.50 90.00 0");
  const config = practiceConfig("de_mirage", [line], () => 'A"; quit; //');
  expect(config).toContain("echo 1 of 1 - A quit");
  expect(config.match(/"/g).length).toBe(4);
});
