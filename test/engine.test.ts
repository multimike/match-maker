import { expect, test } from 'vitest';
import {
  courtUse,
  newEvening,
  newHistory,
  planRound,
  playingCount,
  recordHistory,
  recordRound,
  type Evening,
  type Plan,
  type Player,
} from '../src/engine/engine.ts';
import { seededRandom } from '../src/engine/random.ts';

// Players 25 rating points apart, strongest first: p01, p02, …
function makePlayers(count: number, overrides: (i: number) => Partial<Player> = () => ({})): Player[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `p${String(i + 1).padStart(2, '0')}`,
    rating: 1800 - 25 * i,
    matches: 20,
    pref: 'either',
    energy: 'normal',
    ...overrides(i),
  }));
}

const onCourt = (plan: Plan) => plan.courts.flatMap((c) => c.sides.flat());
const count = (plan: Plan, type: 'singles' | 'doubles') => plan.courts.filter((c) => c.type === type).length;
const inSingles = (plan: Plan) => plan.courts.filter((c) => c.type === 'singles').flatMap((c) => c.sides.flat());

// Plays a whole evening; arrivals[r] join from round r on.
function playEvening(players: Player[], courts: number, rounds: number, arrivals: Record<number, Player[]> = {}) {
  const random = seededRandom(1);
  let evening: Evening = newEvening();
  let history = newHistory();
  const plans: Plan[] = [];
  for (let r = 0; r < rounds; r++) {
    players = players.concat(arrivals[r] ?? []);
    const plan = planRound({ players, courts, evening, history, random });
    plans.push(plan);
    evening = recordRound(evening, plan, players);
    history = recordHistory(history, plan, 0);
  }
  return { plans, evening };
}

test('every player is either on a court or resting, exactly once', () => {
  for (const [players, courts] of [[28, 8], [27, 8], [36, 8], [10, 6], [18, 6], [3, 2], [1, 4], [0, 4], [6, 0]]) {
    const list = makePlayers(players);
    const plan = planRound({ players: list, courts, random: seededRandom(1) });
    expect([...onCourt(plan), ...plan.resting].sort()).toEqual(list.map((p) => p.id).sort());
    expect(plan.courts.length).toBeLessThanOrEqual(courts);
    for (const court of plan.courts) {
      const size = court.type === 'singles' ? 1 : 2;
      expect(court.sides.map((side) => side.length)).toEqual([size, size]);
    }
  }
});

test('only as many players rest as the courts require', () => {
  const resting = (players: number, courts: number) =>
    planRound({ players: makePlayers(players), courts, random: seededRandom(1) }).resting.length;
  expect(resting(28, 8)).toBe(0);
  expect(resting(32, 8)).toBe(0);
  expect(resting(27, 8)).toBe(1); // odd number: one rests
  expect(resting(36, 8)).toBe(4);
  expect(resting(40, 8)).toBe(8);
});

test('rests rotate: nobody twice in a row, everyone once before anyone twice', () => {
  const { plans, evening } = playEvening(makePlayers(36), 8, 9);
  for (let r = 1; r < plans.length; r++) {
    for (const id of plans[r].resting) expect(plans[r - 1].resting).not.toContain(id);
  }
  // 9 rounds × 4 resting = 36: exactly one rest each.
  expect(Object.values(evening.players).map((s) => s.rests)).toEqual(Array(36).fill(1));
});

test('"skip next round" rests without forcing anyone else out, and volunteers rest first', () => {
  const players = makePlayers(33, (i) => ({ skip: i === 0, restOk: i === 20 }));
  expect(planRound({ players, courts: 8, random: seededRandom(1) }).resting).toEqual(['p01']);

  const crowded = makePlayers(33, (i) => ({ restOk: i === 20 }));
  expect(planRound({ players: crowded, courts: 8, random: seededRandom(1) }).resting).toEqual(['p21']);
});

test('a late arrival plays in their first round', () => {
  const late = makePlayers(37)[36];
  const { plans } = playEvening(makePlayers(36), 8, 6, { 3: [late] });
  expect(plans[3].resting).toHaveLength(5);
  expect(plans[3].resting).not.toContain(late.id);
});

test('the singles/doubles split follows what players want', () => {
  const split = (players: number, courts: number, pref: Player['pref']) => {
    const plan = planRound({ players: makePlayers(players, () => ({ pref })), courts, random: seededRandom(1) });
    return [count(plan, 'singles'), count(plan, 'doubles')];
  };
  expect(split(10, 6, 'singles')).toEqual([5, 0]);
  expect(split(10, 6, 'doubles')).toEqual([1, 2]); // 10 players need one singles court
  expect(split(28, 8, 'doubles')).toEqual([0, 7]);
  expect(split(24, 8, 'singles')).toEqual([4, 4]); // as much singles as 8 courts allow
});

test('singles places go to the players who want singles', () => {
  // Every third player prefers singles, the rest doubles: 6 want singles, 3 singles courts.
  const players = makePlayers(18, (i) => ({ pref: i % 3 === 0 ? 'singles' : 'doubles' }));
  const plan = planRound({ players, courts: 6, random: seededRandom(3) });
  const pref = new Map(players.map((p) => [p.id, p.pref]));
  expect(count(plan, 'singles')).toBe(3);
  for (const court of plan.courts.filter((c) => c.type === 'singles')) {
    expect(court.sides.flat().map((id) => pref.get(id))).toEqual(['singles', 'singles']);
  }
});

test('players meet others close to their own level', () => {
  const players = makePlayers(16, () => ({ pref: 'doubles' })); // 1800 down to 1425
  const plan = planRound({ players, courts: 4, random: seededRandom(4) });
  const rating = new Map(players.map((p) => [p.id, p.rating]));
  const level = (ids: string[]) => ids.map((id) => rating.get(id) ?? 0);
  for (const court of plan.courts) {
    const levels = level(court.sides.flat());
    expect(Math.max(...levels) - Math.min(...levels)).toBeLessThanOrEqual(100);
    const [a, b] = court.sides.map((side) => level(side).reduce((x, y) => x + y) / side.length);
    expect(Math.abs(a - b)).toBeLessThanOrEqual(50);
  }
});

test('fixed pairs play together about as often as asked', () => {
  const together = (share: number) => {
    const players = makePlayers(20, (i) => ({
      pref: 'doubles',
      partnerId: i === 6 ? 'p08' : i === 7 ? 'p07' : undefined,
      partnerShare: share,
    }));
    return playEvening(players, 5, 8).evening.fixed['p07|p08'].together;
  };
  expect(together(1)).toBeGreaterThanOrEqual(7);
  expect(together(0.5)).toBeGreaterThanOrEqual(3);
  expect(together(0.5)).toBeLessThanOrEqual(5);
});

test('players who have not met for a long time are preferred', () => {
  // Four equal singles players. Two of the three possible pairings met last week.
  const players = makePlayers(4, () => ({ rating: 1500, pref: 'singles' }));
  const lastWeek: Pick<Plan, 'courts'> = {
    courts: [
      { type: 'singles', sides: [['p01'], ['p02']] },
      { type: 'singles', sides: [['p03'], ['p04']] },
      { type: 'singles', sides: [['p01'], ['p03']] },
      { type: 'singles', sides: [['p02'], ['p04']] },
    ],
  };
  const history = recordHistory(newHistory(), lastWeek, 0);
  const plan = planRound({ players, courts: 2, history, today: 7, random: seededRandom(1) });
  const pairs = plan.courts.map((c) => c.sides.flat().sort().join('-')).sort();
  expect(pairs).toEqual(['p01-p04', 'p02-p03']);
});

test('the same seed gives the same plan', () => {
  const prefs = ['singles', 'either', 'doubles'] as const;
  const players = makePlayers(26, (i) => ({ pref: prefs[i % 3] }));
  const a = planRound({ players, courts: 8, random: seededRandom(9) });
  const b = planRound({ players, courts: 8, random: seededRandom(9) });
  expect(a).toEqual(b);
});

// 14 players where the strongest is clearly ahead: singles against the next best suits his
// level best every time, so he used to get the singles court nearly every other round.
const clearTop = [1750, 1640, 1610, 1580, 1560, 1530, 1510, 1480, 1450, 1430, 1400, 1370, 1340, 1300];

test('forced singles places rotate among players who prefer doubles', () => {
  // 14 players on 4 courts need one singles court every round.
  const players = makePlayers(14, (i) => ({ pref: 'doubles', rating: clearTop[i] }));
  const { plans } = playEvening(players, 4, 8);
  const singles = new Map<string, number>();
  for (const plan of plans) {
    expect(count(plan, 'singles')).toBe(1);
    for (const id of inSingles(plan)) singles.set(id, (singles.get(id) ?? 0) + 1);
  }
  // 16 places for 14 players: almost everyone gets one. (Before, the strongest got 5 and only
  // 9 players ever played singles.)
  expect(singles.size).toBeGreaterThanOrEqual(12);
  expect(Math.max(...singles.values())).toBeLessThanOrEqual(3);

  // With "either" players around, the strongest doubles player gets at most one.
  const mixed = makePlayers(14, (i) => ({ pref: i % 2 ? 'either' : 'doubles', rating: clearTop[i] }));
  const top = playEvening(mixed, 4, 8).plans.filter((plan) => inSingles(plan).includes('p01'));
  expect(top.length).toBeLessThanOrEqual(1);
});

test('a player with no singles tonight is never put in singles', () => {
  // The strongest prefers singles but may not play it tonight; the others prefer doubles.
  const players = makePlayers(14, (i) => (i === 0 ? { pref: 'singles', noSingles: true } : { pref: 'doubles' }));
  const { plans } = playEvening(players, 4, 8);
  for (const plan of plans) {
    expect(count(plan, 'singles')).toBe(1);
    expect(plan.resting).toEqual([]);
    expect(inSingles(plan)).not.toContain('p01');
  }
});

test('no singles is a rule, even for a player far above everyone whose debt keeps growing', () => {
  // In doubles the star plays down every round, and with challenge energy that costs more and
  // more; a price on singles would sooner or later be worth paying. Six on two courts: one singles.
  for (let seed = 1; seed <= 10; seed++) {
    const random = seededRandom(seed);
    const players: Player[] = [
      { id: 'star', rating: 2100, matches: 50, pref: 'either', energy: 'challenge', noSingles: true },
      ...makePlayers(5, (i) => ({ rating: 1600 - 50 * i })),
    ];
    let evening = newEvening();
    for (let r = 0; r < 8; r++) {
      const plan = planRound({ players, courts: 2, evening, random });
      expect(count(plan, 'singles')).toBe(1);
      expect(inSingles(plan)).not.toContain('star');
      evening = recordRound(evening, plan, players);
    }
  }
});

test('too few who may play singles: two more rest instead', () => {
  // 14 on 4 courts needs a singles court, but only p14 may play singles.
  const players = makePlayers(14, (i) => ({ noSingles: i < 13 }));
  const { plans } = playEvening(players, 4, 7);
  for (const plan of plans) {
    expect(count(plan, 'singles')).toBe(0);
    expect(count(plan, 'doubles')).toBe(3);
    expect(plan.resting).toHaveLength(2);
  }
  expect(playingCount(14, 4, 1)).toBe(12);
  expect(playingCount(14, 4, 2)).toBe(14);
  expect(playingCount(16, 4, 0)).toBe(16);
  expect(playingCount(2, 4, 0)).toBe(0);

  // 15 players, only two may play singles: the one who rests is never one of them.
  const fifteen = makePlayers(15, (i) => ({ noSingles: i < 13 }));
  for (const plan of playEvening(fifteen, 4, 8).plans) {
    expect(plan.resting).toHaveLength(1);
    expect(plan.resting).not.toContain('p14');
    expect(plan.resting).not.toContain('p15');
    expect(inSingles(plan).sort()).toEqual(['p14', 'p15']);
  }
});

test('shuffling again gives a different singles pair', () => {
  const players = makePlayers(14, (i) => ({ pref: 'doubles', rating: clearTop[i] }));
  const random = seededRandom(2);
  let plan = planRound({ players, courts: 4, random });
  // Without `avoid` the same best line-up comes back.
  expect(inSingles(planRound({ players, courts: 4, random }))).toEqual(inSingles(plan));
  for (let shuffle = 0; shuffle < 4; shuffle++) {
    const next = planRound({ players, courts: 4, random, avoid: plan.courts });
    for (const id of inSingles(next)) expect(inSingles(plan)).not.toContain(id);
    plan = next;
  }
});

test('filling the courts uses every court the players can fill; without it the wish decides', () => {
  // 14 who would rather play doubles on 5 courts: 3 doubles + 1 singles leaves court 5 free,
  // 2 doubles + 3 singles fills all five.
  const players = makePlayers(14, () => ({ pref: 'doubles' }));
  for (let seed = 1; seed <= 5; seed++) {
    const plain = planRound({ players, courts: 5, random: seededRandom(seed) });
    expect([count(plain, 'doubles'), count(plain, 'singles')]).toEqual([3, 1]);
    const filled = planRound({ players, courts: 5, random: seededRandom(seed), fillCourts: true });
    expect([count(filled, 'doubles'), count(filled, 'singles')]).toEqual([2, 3]);
    expect(filled.resting).toEqual([]);
  }
  expect(courtUse(14, 5)).toEqual({ playing: 14, most: 5, singles: 3, mostAnySingles: 5 });

  // The same players over a whole evening: every round fills the courts, and nobody rests.
  let evening = newEvening();
  const random = seededRandom(3);
  for (let r = 0; r < 6; r++) {
    const plan = planRound({ players, courts: 5, evening, random, fillCourts: true });
    expect(plan.courts).toHaveLength(5);
    evening = recordRound(evening, plan, players);
  }
});

test('filling the courts never puts more in singles than may play singles, and never adds players', () => {
  // Only four of 14 may play singles: two singles courts at most, and two would leave ten for
  // doubles, which don't make whole fours. So 3 doubles + 1 singles is the most it can do.
  const four = makePlayers(14, (i) => ({ pref: 'doubles', noSingles: i >= 4 }));
  const plan = planRound({ players: four, courts: 5, random: seededRandom(1), fillCourts: true });
  expect(plan.courts).toHaveLength(4);
  expect(courtUse(14, 5, 4)).toEqual({ playing: 14, most: 4, singles: 1, mostAnySingles: 5 });
  // Six who may: three singles courts, all of them for those six.
  const six = makePlayers(14, (i) => ({ pref: 'doubles', noSingles: i >= 6 }));
  const filled = planRound({ players: six, courts: 5, random: seededRandom(1), fillCourts: true });
  expect(count(filled, 'singles')).toBe(3);
  for (const id of inSingles(filled)) expect(six.find((p) => p.id === id)!.noSingles).toBeFalsy();

  // 15 players: one still rests, and it's never one of the six the singles courts need.
  const fifteen = makePlayers(15, (i) => ({ pref: 'doubles', noSingles: i >= 6 }));
  for (let seed = 1; seed <= 8; seed++) {
    const p = planRound({ players: fifteen, courts: 5, random: seededRandom(seed), fillCourts: true });
    expect(p.resting).toHaveLength(1);
    expect(count(p, 'singles')).toBe(3);
  }

  // Too few players for every court: 7 on 5 courts can't fill more than three (all singles).
  expect(courtUse(7, 5)).toEqual({ playing: 6, most: 3, singles: 3, mostAnySingles: 3 });
  expect(courtUse(20, 5)).toEqual({ playing: 20, most: 5, singles: 0, mostAnySingles: 5 });
  expect(courtUse(0, 5)).toEqual({ playing: 0, most: 0, singles: 0, mostAnySingles: 0 });
  // Nobody may play singles: 14 on 5 courts is 12 on three doubles courts.
  expect(courtUse(14, 5, 0)).toEqual({ playing: 12, most: 3, singles: 0, mostAnySingles: 5 });
});

test('filling the courts keeps the rest order: one who may not play singles still rests in turn', () => {
  // Seven on three courts, one of them injured: one rests each round. Resting the injured one
  // would give three singles courts, but nobody rests twice in a row or out of turn for it.
  for (const [n, courts] of [[7, 3], [9, 4], [11, 5], [13, 6]]) {
    const players = makePlayers(n, (i) => ({ noSingles: i === 0 }));
    let evening = newEvening();
    const random = seededRandom(n);
    const rested: string[] = [];
    for (let r = 0; r < n; r++) {
      const plan = planRound({ players, courts, evening, random, fillCourts: true });
      expect(plan.resting).toHaveLength(1);
      for (const id of inSingles(plan)) expect(id).not.toBe(players[0].id);
      rested.push(...plan.resting);
      evening = recordRound(evening, plan, players);
    }
    // Everyone rests once in n rounds, the injured one first: their turn is the tie-break.
    expect(new Set(rested).size).toBe(n);
    expect(rested[0]).toBe(players[0].id);
  }
});

test('without fillCourts the split is the one closest to the wish, as before', () => {
  // Fourteen happy with either: half want singles, and 3 singles + 2 doubles is closest.
  const either = planRound({ players: makePlayers(14), courts: 5, random: seededRandom(1) });
  expect(count(either, 'singles')).toBe(3);
  const fill = planRound({ players: makePlayers(14), courts: 5, random: seededRandom(1), fillCourts: true });
  expect(fill.courts.map((c) => c.type)).toEqual(either.courts.map((c) => c.type));
});
