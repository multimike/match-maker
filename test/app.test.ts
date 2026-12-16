import { expect, test } from 'vitest';
import { seededRandom } from '../src/engine/random.ts';
import { recordRound } from '../src/engine/engine.ts';
import { RATING, rateRound } from '../src/engine/rating.ts';
import { capacity, emptyState, freeCourts, hidesRating, isExpected, latestRound, openSession, ranking, tonightsCapacity, tonightsPlayers, type AppState } from '../src/app/model.ts';
import { isUpset, pickWinner, resultFromScore, winnerFromScore } from '../src/app/results.ts';
import { reduce, type Action, type MemberInput } from '../src/app/state.ts';
import { addTime, finishTimer, newTimer, pauseTimer, remaining, resumeTimer, startTimer, timerPhase } from '../src/app/timer.ts';

// A reducer with a fake clock, seeded randomness and predictable ids.
function organiser(start = new Date(2026, 9, 15, 18, 0).getTime()) {
  let state: AppState = emptyState();
  let now = start;
  let next = 0;
  const random = seededRandom(7);
  const env = () => ({ now, random, id: () => `id${++next}` });
  return {
    get state() {
      return state;
    },
    do(...actions: Action[]) {
      for (const action of actions) state = reduce(state, action, env());
      return state;
    },
    wait(ms: number) {
      now += ms;
    },
  };
}

const member = (name: string, group: number, extra: Partial<MemberInput> = {}): Action => ({
  type: 'member/add',
  member: { name, group, pref: 'either', partnerId: null, partnerShare: 0.5, noSingles: false, ...extra },
});

const idOf = (state: AppState, name: string) => state.members.find((m) => m.name === name)!.id;
const session = (state: AppState) => openSession(state)!;
const round = (state: AppState) => latestRound(openSession(state))!;

test('a whole evening: check-in, rounds, results, ratings and history', () => {
  const o = organiser();
  const names = ['Anna', 'Bo', 'Cleo', 'Dan', 'Ebba', 'Filip', 'Greta', 'Hugo', 'Iris', 'Jon'];
  o.do(...names.map((name, i) => member(name, i < 5 ? 1 : 2)));
  expect(o.state.members.map((m) => m.rating)).toEqual([...Array(5).fill(RATING.start[1]), ...Array(5).fill(RATING.start[2])]);

  o.do({ type: 'session/open', courts: 2, roundMinutes: 12 });
  for (const name of names.slice(0, 9)) o.do({ type: 'checkIn', memberId: idOf(o.state, name) });
  const anna = idOf(o.state, 'Anna');
  o.do({ type: 'checkIn/update', memberId: anna, skip: true });

  // Round 1: 9 here, Anna skips, 8 play on 2 courts.
  o.do({ type: 'round/plan' });
  let r = round(o.state);
  expect(r.number).toBe(1);
  expect(r.status).toBe('planned');
  expect(r.resting).toEqual([anna]);
  expect(r.courts.flatMap((c) => c.sides.flat())).toHaveLength(8);

  o.do({ type: 'round/start' });
  expect(round(o.state).status).toBe('playing');
  expect(session(o.state).checkIns[anna].skip).toBe(false); // used up by this round

  // Side A wins on every court.
  r = round(o.state);
  for (let court = 0; court < r.courts.length; court++) {
    o.do({ type: 'result/set', roundId: r.id, court, result: { winner: 0 } });
  }
  const before = o.state.members;
  o.do({ type: 'round/save' });
  r = round(o.state);
  expect(r.status).toBe('done');
  const rating = (id: string) => o.state.members.find((m) => m.id === id)!.rating;
  const was = (id: string) => before.find((m) => m.id === id)!.rating;
  for (const court of r.courts) {
    for (const id of court.sides[0]) expect(rating(id)).toBeGreaterThan(was(id));
    for (const id of court.sides[1]) expect(rating(id)).toBeLessThan(was(id));
  }
  expect(rating(anna)).toBe(was(anna));
  expect(o.state.members.find((m) => m.id === anna)!.matches).toBe(0);
  expect(session(o.state).evening.round).toBe(1);
  expect(Object.keys(o.state.history.met).length).toBeGreaterThan(0);

  // A late arrival, and Bo leaves. Round 2 has everyone here and nobody who left.
  const jon = idOf(o.state, 'Jon');
  const bo = idOf(o.state, 'Bo');
  o.do({ type: 'checkIn', memberId: jon }, { type: 'checkOut', memberId: bo }, { type: 'round/plan' });
  r = round(o.state);
  expect(r.number).toBe(2);
  const placed = [...r.courts.flatMap((c) => c.sides.flat()), ...r.resting];
  expect(placed).toContain(jon);
  expect(placed).not.toContain(bo);
  expect(placed).toHaveLength(9);
  // Anna rested last round, so she plays now.
  expect(r.resting).not.toContain(anna);

  // Rounds keep coming until the evening ends.
  for (let n = 2; n <= 4; n++) {
    o.do({ type: 'round/start' });
    o.wait(12 * 60_000);
    const playing = round(o.state);
    playing.courts.forEach((_, court) =>
      o.do({ type: 'result/set', roundId: playing.id, court, result: resultFromScore([21, 17 + court]) }));
    o.do({ type: 'round/save' }, { type: 'round/plan' });
  }
  expect(round(o.state).number).toBe(5);
  expect(session(o.state).rounds.map((x) => x.status)).toEqual(['done', 'done', 'done', 'done', 'planned']);

  o.do({ type: 'session/close' });
  expect(openSession(o.state)).toBeUndefined();
  const closed = o.state.sessions[0];
  expect(closed.rounds).toHaveLength(4); // the planned round 5 never happened
  expect(closed.rounds.every((x) => x.players.length === 0 && x.ratingsBefore === undefined)).toBe(true);
});

test('regenerating replaces the planned round; a round without results can be discarded', () => {
  const o = organiser();
  o.do(...['A', 'B', 'C', 'D', 'E', 'F'].map((name) => member(name, 1)));
  o.do({ type: 'session/open', courts: 2, roundMinutes: 15 });
  for (const m of o.state.members) o.do({ type: 'checkIn', memberId: m.id });
  o.do({ type: 'round/plan' }, { type: 'round/plan' });
  expect(session(o.state).rounds).toHaveLength(1);
  expect(round(o.state).timer.durationMs).toBe(15 * 60_000);
  // An extra court after the round was made: the round remembers how many there were.
  o.do({ type: 'session/update', courts: 3 });
  expect(round(o.state).courtsAvailable).toBe(2);
  o.do({ type: 'round/plan' });
  expect(round(o.state).courtsAvailable).toBe(3);
  o.do({ type: 'round/start' }, { type: 'round/plan' });
  expect(session(o.state).rounds).toHaveLength(1); // can't plan while a round is playing
  o.do({ type: 'round/discard' });
  expect(session(o.state).rounds).toHaveLength(0);
});

test('shuffling again gives a different singles pair', () => {
  const o = organiser();
  o.do(...['A', 'B', 'C', 'D', 'E', 'F'].map((name) => member(name, 1)));
  o.do({ type: 'session/open', courts: 2, roundMinutes: 12 });
  for (const m of o.state.members) o.do({ type: 'checkIn', memberId: m.id });
  const singles = () => round(o.state).courts.filter((c) => c.type === 'singles').flatMap((c) => c.sides.flat()).sort();
  o.do({ type: 'round/plan' });
  for (let shuffle = 0; shuffle < 3; shuffle++) {
    const before = singles();
    expect(before).toHaveLength(2);
    o.do({ type: 'round/plan' });
    for (const id of singles()) expect(before).not.toContain(id);
  }
});

// Ten here on two courts: eight play and two rest, so there is someone to swap in.
function lineupEvening() {
  const o = organiser();
  const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'];
  o.do(...names.map((name, i) => member(name, i < 6 ? 1 : 2)));
  o.do({ type: 'session/open', courts: 2, roundMinutes: 12 });
  for (const m of o.state.members.slice(0, 10)) o.do({ type: 'checkIn', memberId: m.id });
  o.do({ type: 'round/plan' });
  return o;
}
const onCourts = (r: ReturnType<typeof round>) => r.courts.flatMap((c) => c.sides.flat());
// round.players is always exactly those on a court or resting (recordRound needs it).
const expectWhole = (r: ReturnType<typeof round>) =>
  expect(r.players.map((p) => p.id).sort()).toEqual([...onCourts(r), ...r.resting].sort());

test('swapping players in a planned round keeps the round whole, and a newcomer can be swapped in', () => {
  const o = lineupEvening();
  const planned = round(o.state);
  expect(planned.resting).toHaveLength(2);
  const [a, b] = planned.courts[0].sides[0];
  const c = planned.courts[1].sides[1][0];
  const resting = planned.resting[0];

  // Across courts: each takes the other's place, and court order and types stay.
  o.do({ type: 'round/swap', roundId: planned.id, a, b: c });
  let r = round(o.state);
  expect(r.id).toBe(planned.id);
  expect(r.edited).toBe(true);
  expect(r.courts[0].sides[0]).toEqual([c, b]);
  expect(r.courts[1].sides[1][0]).toBe(a);
  expect(r.courts.map((x) => x.type)).toEqual(planned.courts.map((x) => x.type));
  expectWhole(r);

  // A court player and a resting one trade places.
  o.do({ type: 'round/swap', roundId: r.id, a: resting, b });
  r = round(o.state);
  expect(r.courts[0].sides[0]).toEqual([c, resting]);
  expect(r.resting).toContain(b);
  expectWhole(r);

  // K checks in after the round was made and takes C's place; C is out of the round.
  const k = idOf(o.state, 'K');
  o.do({ type: 'checkIn', memberId: k }, { type: 'round/swap', roundId: r.id, a: k, b: c });
  r = round(o.state);
  expect(r.courts[0].sides[0]).toEqual([k, resting]);
  expect(r.players.map((p) => p.id)).toContain(k);
  expect(r.players.map((p) => p.id)).not.toContain(c);
  expect(r.players.find((p) => p.id === k)).toEqual(tonightsPlayers(o.state, session(o.state)).find((p) => p.id === k));
  expectWhole(r);

  // C rests after all, then is taken out again.
  o.do({ type: 'round/move', roundId: r.id, id: c, to: 'rest' });
  expect(round(o.state).resting).toContain(c);
  expectWhole(round(o.state));
  o.do({ type: 'round/move', roundId: r.id, id: c, to: 'out' });
  expect(round(o.state).resting).not.toContain(c);
  expectWhole(round(o.state));

  // Shuffling again starts afresh.
  o.do({ type: 'round/plan' });
  expect(round(o.state).edited).toBeUndefined();
  expectWhole(round(o.state));
});

test('swaps that make no sense, or bring in someone who isn’t here, are refused', () => {
  const o = lineupEvening();
  const r = round(o.state);
  const doubles = r.courts.find((c) => c.type === 'doubles')!;
  const [p1, p2] = doubles.sides[0];
  const [rest1, rest2] = r.resting;
  const k = idOf(o.state, 'K');
  const l = idOf(o.state, 'L');
  o.do({ type: 'checkIn', memberId: k }, { type: 'checkIn', memberId: l });
  const bothHere = o.state;
  expect(o.do({ type: 'round/swap', roundId: r.id, a: k, b: l })).toBe(bothHere); // both out of the round
  o.do({ type: 'checkOut', memberId: l });
  const before = o.state;
  const refused: Action[] = [
    { type: 'round/swap', roundId: r.id, a: p1, b: p1 },
    { type: 'round/swap', roundId: r.id, a: p1, b: p2 }, // partners
    { type: 'round/swap', roundId: r.id, a: rest1, b: rest2 },
    { type: 'round/swap', roundId: r.id, a: l, b: p1 }, // L went home
    { type: 'round/swap', roundId: r.id, a: l, b: rest1 },
    { type: 'round/swap', roundId: r.id, a: 'nobody', b: p1 },
    { type: 'round/swap', roundId: 'old', a: k, b: p1 },
    { type: 'round/move', roundId: r.id, id: p1, to: 'rest' }, // a court needs all its players
    { type: 'round/move', roundId: r.id, id: p1, to: 'out' },
    { type: 'round/move', roundId: r.id, id: rest1, to: 'rest' },
    { type: 'round/move', roundId: r.id, id: k, to: 'out' },
    { type: 'round/move', roundId: r.id, id: l, to: 'rest' },
  ];
  for (const action of refused) expect(o.do(action)).toBe(before);

  // Someone who went home can be swapped off a court, but not onto one.
  o.do({ type: 'checkOut', memberId: p1 });
  const away = o.state;
  expect(o.do({ type: 'round/swap', roundId: r.id, a: p1, b: doubles.sides[1][0] })).toBe(away);
  o.do({ type: 'round/swap', roundId: r.id, a: p1, b: k });
  expect(placeOfIn(round(o.state), p1)).toBe('out');
  expectWhole(round(o.state));

  // A saved round stays as it is.
  o.do({ type: 'round/start' }, { type: 'round/save' });
  const saved = o.state;
  expect(o.do({ type: 'round/swap', roundId: r.id, a: rest1, b: p2 })).toBe(saved);
});

const placeOfIn = (r: ReturnType<typeof round>, id: string) =>
  onCourts(r).includes(id) ? 'court' : r.resting.includes(id) ? 'rest' : 'out';

test('a swap during the round clears only the results of the courts it touches', () => {
  const o = lineupEvening();
  o.do({ type: 'round/start' });
  let r = round(o.state);
  r.courts.forEach((_, court) => o.do({ type: 'result/set', roundId: r.id, court, result: { winner: 0, score: [21, 15] } }));

  // Across the net on court 1: only court 1 loses its result.
  o.do({ type: 'round/swap', roundId: r.id, a: r.courts[0].sides[0][0], b: r.courts[0].sides[1][0] });
  r = round(o.state);
  expect(r.results[0]).toEqual({ winner: null });
  expect(r.results[1]).toEqual({ winner: 0, score: [21, 15] });

  // An injury on court 2: a resting player takes over, court 1 keeps what's been entered since.
  o.do({ type: 'result/set', roundId: r.id, court: 0, result: { winner: 1 } });
  const injured = r.courts[1].sides[1][0];
  o.do({ type: 'round/swap', roundId: r.id, a: injured, b: r.resting[0] });
  r = round(o.state);
  expect(r.status).toBe('playing');
  expect(r.results).toEqual([{ winner: 1 }, { winner: null }]);
  expect(r.resting).toContain(injured);
  expectWhole(r);
});

test('saving an edited round rates and records the line-up that played', () => {
  const o = lineupEvening();
  const planned = round(o.state);
  const k = idOf(o.state, 'K');
  o.do({ type: 'checkIn', memberId: k });
  // K comes in for a player on court 1, who rests instead of a resting one going out.
  const replaced = planned.courts[0].sides[1][0];
  o.do(
    { type: 'round/swap', roundId: planned.id, a: k, b: planned.resting[0] },
    { type: 'round/swap', roundId: planned.id, a: k, b: replaced },
    { type: 'round/start' },
  );
  const playing = round(o.state);
  expect(playing.courts[0].sides[1]).toContain(k);
  expect(playing.resting).toContain(replaced);
  playing.courts.forEach((_, court) => o.do({ type: 'result/set', roundId: playing.id, court, result: { winner: 0 } }));
  const start = Object.fromEntries(o.state.members.map((m) => [m.id, { rating: m.rating, matches: m.matches }]));
  const eveningBefore = session(o.state).evening;
  o.do({ type: 'round/save' });

  const expected = rateRound(start, playing, playing.courts.map(() => 0 as const));
  for (const m of o.state.members) expect(m.rating).toBeCloseTo(expected[m.id].rating, 9);
  expect(o.state.members.find((m) => m.id === k)!.matches).toBe(1);
  expect(o.state.members.find((m) => m.id === replaced)!.matches).toBe(0);
  expect(session(o.state).evening).toEqual(recordRound(eveningBefore, playing, playing.players));
  expect(session(o.state).evening.players[replaced]).toMatchObject({ rests: 1, restedLast: true });
  expect(session(o.state).evening.players[planned.resting[0]]).toBeUndefined(); // out of the round
});

test('“skip next round” is used up only when a round starts with the player off a court', () => {
  const o = lineupEvening();
  const r = round(o.state);
  const skipper = r.resting[0];
  const checkIn = (id: string) => session(o.state).checkIns[id];
  o.do({ type: 'checkIn/update', memberId: skipper, skip: true }, { type: 'round/plan' });
  let planned = round(o.state);
  expect(planned.resting).toContain(skipper);
  // Taken out of the planned round: the skip still stands, so shuffling again rests them.
  o.do({ type: 'round/move', roundId: planned.id, id: skipper, to: 'out' });
  expect(checkIn(skipper).skip).toBe(true);
  o.do({ type: 'round/plan' });
  planned = round(o.state);
  expect(onCourts(planned)).not.toContain(skipper);
  // A skip asked for after planning and honoured by a swap is used up when the round starts.
  const late = planned.courts[0].sides[0][0];
  o.do({ type: 'checkIn/update', memberId: late, skip: true });
  o.do({ type: 'round/swap', roundId: planned.id, a: late, b: planned.resting[0] === skipper ? planned.resting[1] : planned.resting[0] });
  o.do({ type: 'round/start' });
  expect(checkIn(skipper).skip).toBe(false);
  expect(checkIn(late).skip).toBe(false);

  // Asked for while a round is on: it's for the next round, even when listed as resting in this one.
  const k = idOf(o.state, 'K');
  o.do({ type: 'checkIn', memberId: k }, { type: 'checkIn/update', memberId: k, skip: true });
  o.do({ type: 'round/move', roundId: planned.id, id: k, to: 'rest' });
  expect(checkIn(k).skip).toBe(true);
  expectWhole(round(o.state));
  o.do({ type: 'round/save' }, { type: 'round/plan' });
  expect(onCourts(round(o.state))).not.toContain(k);
  expect(round(o.state).resting).toContain(k);
});

test('a swap takes the moved players’ choice for tonight along; someone gone home leaves the round', () => {
  const o = organiser();
  o.do(...['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'].map((name, i) => member(name, i < 5 ? 1 : 2)));
  o.do({ type: 'session/open', courts: 3, roundMinutes: 12 });
  for (const m of o.state.members.slice(0, 10)) o.do({ type: 'checkIn', memberId: m.id });
  o.do({ type: 'round/plan' });
  const planned = round(o.state);
  const singles = planned.courts.find((c) => c.type === 'singles')!;
  const doubles = planned.courts.find((c) => c.type === 'doubles')!;
  const [x] = singles.sides[0];
  const y = doubles.sides[0][0];
  // X may not play singles after all; the organiser swaps X into doubles.
  o.do({ type: 'checkIn/update', memberId: x, noSingles: true });
  o.do({ type: 'round/swap', roundId: planned.id, a: x, b: y });
  const r = round(o.state);
  expect(r.players.find((p) => p.id === x)).toMatchObject({ noSingles: true });
  o.do({ type: 'round/start' });
  round(o.state).courts.forEach((_, court) => o.do({ type: 'result/set', roundId: r.id, court, result: { winner: 0 } }));
  o.do({ type: 'round/save' });
  expect(session(o.state).evening.players[x]).toMatchObject({ singles: 0, singlesDue: 0 });

  // A player who went home and is swapped off a court for a resting one is out, not resting.
  o.do({ type: 'checkIn', memberId: idOf(o.state, 'K') }, { type: 'round/plan' });
  const next = round(o.state);
  const away = next.courts[0].sides[0][0];
  o.do({ type: 'checkOut', memberId: away });
  o.do({ type: 'round/swap', roundId: next.id, a: away, b: next.resting[0] });
  expect(placeOfIn(round(o.state), away)).toBe('out');
  expectWhole(round(o.state));
});

test('the latest saved round can be corrected, and only that one', () => {
  const o = organiser();
  o.do(...['A', 'B', 'C', 'D'].map((name, i) => member(name, i < 2 ? 1 : 2, { pref: 'singles' })));
  o.do({ type: 'session/open', courts: 2, roundMinutes: 12 });
  for (const m of o.state.members) o.do({ type: 'checkIn', memberId: m.id });
  o.do({ type: 'round/plan' }, { type: 'round/start' });
  const first = round(o.state);
  first.courts.forEach((_, court) => o.do({ type: 'result/set', roundId: first.id, court, result: { winner: 0 } }));
  const start = Object.fromEntries(o.state.members.map((m) => [m.id, { rating: m.rating, matches: m.matches }]));
  o.do({ type: 'round/save' });

  // Court 1 was entered the wrong way round.
  o.do({ type: 'result/set', roundId: first.id, court: 0, result: { winner: 1 } });
  const expected = rateRound(start, first, [1, ...first.courts.slice(1).map(() => 0 as const)]);
  for (const m of o.state.members) {
    expect(m.rating).toBeCloseTo(expected[m.id].rating, 9);
    expect(m.matches).toBe(expected[m.id].matches);
  }

  // Once the next round is saved, the first is history.
  o.do({ type: 'round/plan' }, { type: 'round/start' }, { type: 'round/save' });
  const frozen = o.state;
  o.do({ type: 'result/set', roundId: first.id, court: 0, result: { winner: 0 } });
  expect(o.state).toBe(frozen);
});

test('competition partners are linked both ways, and deleting a member cleans up after them', () => {
  const o = organiser();
  o.do(member('Ada', 1), member('Ben', 1), member('Cy', 2));
  const [ada, ben, cy] = ['Ada', 'Ben', 'Cy'].map((n) => idOf(o.state, n));
  o.do({ type: 'member/update', id: ada, member: { name: 'Ada', group: 1, pref: 'doubles', partnerId: ben, partnerShare: 0.75, noSingles: false } });
  const get = (id: string) => o.state.members.find((m) => m.id === id);
  expect(get(ben)).toMatchObject({ partnerId: ada, partnerShare: 0.75 });

  // Ben pairs up with Cy instead: Ada is let go.
  o.do({ type: 'member/update', id: ben, member: { name: 'Ben', group: 1, pref: 'either', partnerId: cy, partnerShare: 0.5, noSingles: false } });
  expect(get(ada)?.partnerId).toBeUndefined();
  expect(get(cy)).toMatchObject({ partnerId: ben, partnerShare: 0.5 });

  // A group change before any rated match moves the starting rating; a nudge sets it.
  o.do({ type: 'member/update', id: cy, member: { name: 'Cy', group: 1, pref: 'either', partnerId: ben, partnerShare: 0.5, noSingles: false } });
  expect(get(cy)?.rating).toBe(RATING.start[1]);
  o.do({ type: 'member/update', id: cy, member: { name: 'Cy', group: 1, pref: 'either', partnerId: ben, partnerShare: 0.5, noSingles: false }, rating: 1650 });
  expect(get(cy)?.rating).toBe(1650);

  o.do({ type: 'session/open', courts: 1, roundMinutes: 12 }, { type: 'checkIn', memberId: ben }, { type: 'checkIn', memberId: cy });
  o.do({ type: 'round/plan' }, { type: 'round/start' }, { type: 'round/save' });
  expect(Object.keys(o.state.history.met)).not.toHaveLength(0);
  o.do({ type: 'member/delete', id: ben });
  expect(get(ben)).toBeUndefined();
  expect(get(cy)?.partnerId).toBeUndefined();
  expect(session(o.state).checkIns[ben]).toBeUndefined();
  expect(Object.keys(o.state.history.met).filter((key) => key.includes(ben))).toEqual([]);
});

test('tonight’s singles/doubles choice is kept only where it differs from the usual one', () => {
  const o = organiser();
  o.do(member('Anna', 1), member('Bo', 1, { pref: 'doubles', noSingles: true }));
  const [anna, bo] = ['Anna', 'Bo'].map((n) => idOf(o.state, n));
  expect(o.state.members.find((m) => m.id === bo)).toMatchObject({ pref: 'doubles', noSingles: true });
  expect(o.state.members.find((m) => m.id === anna)).not.toHaveProperty('noSingles');
  o.do({ type: 'session/open', courts: 2, roundMinutes: 12 }, { type: 'checkIn', memberId: anna }, { type: 'checkIn', memberId: bo });
  const checkIn = (id: string) => session(o.state).checkIns[id];

  o.do({ type: 'checkIn/update', memberId: anna, pref: 'doubles', noSingles: true });
  expect(checkIn(anna)).toMatchObject({ pref: 'doubles', noSingles: true });
  // Back to the usual values: nothing of tonight's is left.
  o.do({ type: 'checkIn/update', memberId: anna, pref: 'either' }, { type: 'checkIn/update', memberId: anna, noSingles: false });
  expect(checkIn(anna)).not.toHaveProperty('pref');
  expect(checkIn(anna)).not.toHaveProperty('noSingles');
  // Someone who usually doesn't play singles can tonight; other changes leave the choice alone.
  o.do({ type: 'checkIn/update', memberId: bo, noSingles: false }, { type: 'checkIn/update', memberId: bo, energy: 'easy', restOk: true });
  expect(checkIn(bo)).toMatchObject({ noSingles: false, energy: 'easy', restOk: true });
  expect(checkIn(bo)).not.toHaveProperty('pref');

  // The engine gets tonight's values, and the flag only when it's set.
  o.do({ type: 'checkIn/update', memberId: anna, pref: 'singles', noSingles: true });
  const players = new Map(tonightsPlayers(o.state, session(o.state)).map((p) => [p.id, p]));
  expect(players.get(anna)).toMatchObject({ pref: 'singles', noSingles: true });
  expect(players.get(bo)).toMatchObject({ pref: 'doubles' });
  expect(players.get(bo)).not.toHaveProperty('noSingles');
  // The round keeps them as they were when it was made.
  o.do(member('Cy', 1), member('Dan', 1));
  o.do({ type: 'checkIn', memberId: idOf(o.state, 'Cy') }, { type: 'checkIn', memberId: idOf(o.state, 'Dan') }, { type: 'round/plan' });
  expect(round(o.state).players.find((p) => p.id === anna)).toMatchObject({ pref: 'singles', noSingles: true });

  // Checking out and in again, once they've played, keeps tonight's choice.
  o.do({ type: 'round/start' }, { type: 'checkOut', memberId: anna }, { type: 'checkIn', memberId: anna });
  expect(checkIn(anna)).toMatchObject({ pref: 'singles', noSingles: true });
});

test('a new usual value from the member form or a phone replaces tonight’s for that field', () => {
  const o = organiser();
  o.do(member('Anna', 1));
  const anna = idOf(o.state, 'Anna');
  const edit = (extra: Partial<MemberInput>): Action =>
    ({ type: 'member/update', id: anna, member: { name: 'Anna', group: 1, pref: 'either', partnerId: null, partnerShare: 0.5, noSingles: false, ...extra } });
  o.do({ type: 'session/open', courts: 2, roundMinutes: 12 }, { type: 'checkIn', memberId: anna });
  o.do({ type: 'checkIn/update', memberId: anna, pref: 'doubles', noSingles: true });
  const checkIn = () => session(o.state).checkIns[anna];

  // Saving the form unchanged keeps tonight's choice.
  o.do(edit({}));
  expect(checkIn()).toMatchObject({ pref: 'doubles', noSingles: true });
  // A new usual preference: tonight's goes, "no singles tonight" stays.
  o.do(edit({ pref: 'singles' }));
  expect(o.state.members[0].pref).toBe('singles');
  expect(checkIn()).not.toHaveProperty('pref');
  expect(checkIn()).toMatchObject({ noSingles: true });
  // Usually no singles now: tonight's flag goes, and so does the member's when it's unticked.
  o.do(edit({ pref: 'singles', noSingles: true }));
  expect(o.state.members[0].noSingles).toBe(true);
  expect(checkIn()).not.toHaveProperty('noSingles');
  o.do({ type: 'checkIn/update', memberId: anna, noSingles: false });
  expect(checkIn()).toMatchObject({ noSingles: false });
  o.do(edit({ pref: 'singles', noSingles: false }));
  expect(o.state.members[0]).not.toHaveProperty('noSingles');
  expect(checkIn()).not.toHaveProperty('noSingles');

  // A phone setting the usual preference ("That's me") does the same.
  o.do({ type: 'checkIn/update', memberId: anna, pref: 'doubles' });
  o.do({ type: 'member/pref', id: anna, pref: 'either' });
  expect(checkIn()).not.toHaveProperty('pref');
});

test('players out of singles tonight never play singles, and too few for a singles court means two more rest', () => {
  const o = organiser();
  const names = Array.from({ length: 14 }, (_, i) => `P${i + 1}`);
  o.do(...names.map((name) => member(name, 1)));
  o.do({ type: 'session/open', courts: 4, roundMinutes: 12 });
  for (const m of o.state.members) o.do({ type: 'checkIn', memberId: m.id });
  const flagged = new Set(o.state.members.slice(0, 4).map((m) => m.id));
  for (const id of flagged) o.do({ type: 'checkIn/update', memberId: id, noSingles: true });
  for (let r = 0; r < 4; r++) {
    o.do({ type: 'round/plan' }, { type: 'round/start' }, { type: 'round/save' });
    const singles = round(o.state).courts.filter((c) => c.type === 'singles').flatMap((c) => c.sides.flat());
    expect(singles).toHaveLength(2);
    for (const id of singles) expect(flagged.has(id)).toBe(false);
  }
  expect(tonightsCapacity(o.state, session(o.state))).toMatchObject({ playing: 14, resting: 0, noSingles: 4, extraRests: 0 });

  // 13 of 14 out of singles: three doubles courts, and the Tonight panel can say why two rest.
  for (const m of o.state.members.slice(0, 13)) o.do({ type: 'checkIn/update', memberId: m.id, noSingles: true });
  expect(tonightsCapacity(o.state, session(o.state))).toMatchObject({ playing: 12, resting: 2, maxSingles: 0, noSingles: 13, extraRests: 2 });
  o.do({ type: 'round/plan' });
  expect(round(o.state).courts.map((c) => c.type)).toEqual(['doubles', 'doubles', 'doubles']);
  expect(round(o.state).resting).toHaveLength(2);
});

test('the buzzer decides: side ahead wins, a level score needs a deciding point', () => {
  expect(winnerFromScore([15, 12])).toBe(0);
  expect(winnerFromScore([9, 11])).toBe(1);
  expect(resultFromScore([14, 14])).toEqual({ winner: null, score: [14, 14] });
  expect(resultFromScore([14, 14], 1)).toEqual({ winner: 1, score: [14, 15] });
  expect(resultFromScore([21, 18], 1)).toEqual({ winner: 0, score: [21, 18] });

  // Tapping a side.
  expect(pickWinner({ winner: null }, 1)).toEqual({ winner: 1 });
  expect(pickWinner({ winner: 1 }, 1)).toEqual({ winner: null });
  expect(pickWinner({ winner: null, score: [9, 9] }, 0)).toEqual({ winner: 0, score: [10, 9] });
  expect(pickWinner({ winner: 0, score: [21, 18] }, 1)).toEqual({ winner: 1 });

  const court = { type: 'singles' as const, sides: [['a'], ['b']] as [string[], string[]] };
  const ratings = { a: { rating: 1400, matches: 20 }, b: { rating: 1500, matches: 20 } };
  expect(isUpset(court, ratings, 0)).toBe(true);
  expect(isUpset(court, ratings, 1)).toBe(false);
});

test('capacity matches the table in the design notes', () => {
  const splits = (here: number, courts: number) => {
    const c = capacity(here, 0, courts);
    return [c.playing, c.resting, c.maxSingles];
  };
  expect(splits(28, 8)).toEqual([28, 0, 2]); // 6 doubles + 2 singles
  expect(splits(24, 8)).toEqual([24, 0, 4]);
  expect(splits(18, 6)).toEqual([18, 0, 3]);
  expect(splits(10, 6)).toEqual([10, 0, 5]);
  expect(splits(27, 8)).toEqual([26, 1, 3]);
  expect(splits(36, 8)).toEqual([32, 4, 0]);
  expect(splits(40, 8)).toEqual([32, 8, 0]);
  expect(capacity(30, 2, 8, 29)).toMatchObject({ playing: 28, resting: 0, overLimit: true });
  // 14 on 4 courts need a singles court: with only one who may play singles, two more rest.
  expect(capacity(14, 0, 4, undefined, 1)).toMatchObject({ playing: 12, resting: 2, maxSingles: 0 });
  expect(capacity(14, 0, 4, undefined, 2)).toMatchObject({ playing: 14, resting: 0, maxSingles: 1 });
  expect(capacity(10, 0, 6, undefined, 6)).toMatchObject({ playing: 10, resting: 0, maxSingles: 3 });
  // Singles courts come in steps of two when everyone plays (12 − 2·1 isn't a multiple of four).
  expect(capacity(12, 0, 4, undefined, 3)).toMatchObject({ playing: 12, maxSingles: 0 });
  expect(capacity(12, 0, 7, undefined, 7)).toMatchObject({ playing: 12, maxSingles: 2 });
  expect(capacity(14, 0, 5, undefined, 5)).toMatchObject({ playing: 14, maxSingles: 1 });
});

test('the round timer: pause, extra time, warning and buzzer', () => {
  let t = newTimer(12);
  expect(timerPhase(t, 0)).toBe('ready');
  t = startTimer(t, 1000);
  expect(remaining(t, 1000 + 60_000)).toBe(11 * 60_000);
  t = pauseTimer(t, 1000 + 60_000);
  expect(timerPhase(t, 1000 + 5 * 60_000)).toBe('paused');
  t = resumeTimer(t, 1000 + 5 * 60_000); // paused for 4 minutes
  expect(remaining(t, 1000 + 5 * 60_000)).toBe(11 * 60_000);
  expect(timerPhase(t, 1000 + 15 * 60_000 - 1)).toBe('running'); // just over a minute left
  expect(timerPhase(t, 1000 + 15 * 60_000)).toBe('warning'); // 1 minute left
  expect(timerPhase(t, 1000 + 16 * 60_000)).toBe('over');
  t = addTime(t, 60_000, 1000 + 20 * 60_000); // after the buzzer: a minute from now
  expect(remaining(t, 1000 + 20 * 60_000)).toBe(60_000);
  t = finishTimer(t, 1000 + 20 * 60_000 + 10_000);
  expect(timerPhase(t, 1000 + 20 * 60_000 + 10_000)).toBe('over');
});

test('a friendly evening keeps ratings and history as they were, but still corrects results', () => {
  const o = organiser();
  o.do(...['A', 'B', 'C', 'D'].map((name, i) => member(name, i < 2 ? 1 : 2, { pref: 'singles' })));
  o.do({ type: 'session/open', courts: 2, roundMinutes: 12, friendly: true });
  expect(session(o.state).friendly).toBe(true);
  for (const m of o.state.members) o.do({ type: 'checkIn', memberId: m.id });
  const before = o.state.members;
  o.do({ type: 'round/plan' }, { type: 'round/start' });
  const first = round(o.state);
  first.courts.forEach((_, court) => o.do({ type: 'result/set', roundId: first.id, court, result: { winner: 0 } }));
  o.do({ type: 'round/save' });

  expect(o.state.members).toEqual(before); // ratings and match counts untouched
  expect(o.state.history.met).toEqual({});
  expect(round(o.state).status).toBe('done');
  expect(round(o.state).ratingsBefore).toBeUndefined();
  expect(session(o.state).evening.round).toBe(1); // rests and singles stay fair tonight

  o.do({ type: 'result/set', roundId: first.id, court: 0, result: { winner: 1 } });
  expect(round(o.state).results[0]).toEqual({ winner: 1 });
  expect(o.state.members).toEqual(before);
});

test('a friendly evening left open makes way for the next day; a club night doesn’t', () => {
  const day = 24 * 60 * 60_000;
  const o = organiser();
  o.do(member('A', 1), member('B', 1));
  o.do({ type: 'session/open', courts: 1, roundMinutes: 12, friendly: true });
  const friendly = session(o.state).id;
  o.wait(day);
  o.do({ type: 'session/open', courts: 2, roundMinutes: 15 });
  expect(session(o.state).id).not.toBe(friendly);
  expect(o.state.sessions.find((s) => s.id === friendly)?.state).toBe('closed');

  const clubNight = session(o.state).id;
  o.wait(day);
  o.do({ type: 'session/open', courts: 2, roundMinutes: 15, friendly: true });
  expect(session(o.state).id).toBe(clubNight); // still open: the organiser decides
});

test('training groups: starting ratings, hidden ratings, moving players and deleting a group', () => {
  const o = organiser();
  o.do({ type: 'group/add', group: { name: ' Barn ', start: 1100, hideRating: true } });
  o.do({ type: 'group/add', group: { name: '  ', start: 1000 } }); // a new group needs a name
  expect(o.state.groups.map((g) => g.id)).toEqual([1, 2, 3]);
  expect(o.state.groups[2]).toEqual({ id: 3, name: 'Barn', start: 1100, hideRating: true });

  o.do(member('Ada', 1), member('Kim', 3), member('Lo', 3));
  const get = (name: string) => o.state.members.find((m) => m.name === name)!;
  expect(get('Kim').rating).toBe(1100);
  // Players in a group with hidden ratings aren't in the ranking.
  expect(hidesRating(o.state.groups, get('Kim'))).toBe(true);
  expect(ranking(o.state.members, o.state.groups).map((m) => m.name)).toEqual(['Ada']);

  // A new starting rating applies to the group's players who haven't played yet; it stays in range.
  o.do({ type: 'group/update', id: 3, group: { name: 'Barn', start: 1200, hideRating: true } });
  expect([get('Kim').rating, get('Ada').rating]).toEqual([1200, RATING.start[1]]);
  o.do({ type: 'group/update', id: 3, group: { name: 'Barn', start: 5000 } });
  expect(o.state.groups[2]).toEqual({ id: 3, name: 'Barn', start: 2200 });
  o.do({ type: 'group/update', id: 3, group: { name: '', start: 1200, hideRating: true } }); // can't lose its name
  o.do({ type: 'group/update', id: 1, group: { name: '', start: 1650 } }); // the starting groups can stay unnamed
  expect(o.state.groups.map((g) => [g.name, g.start])).toEqual([['', 1650], ['', RATING.start[2]], ['Barn', 2200]]);
  o.do({ type: 'group/update', id: 3, group: { name: 'Barn', start: 1200, hideRating: true } });

  // Moving a player: a rating that has moved with results goes with them; one that hasn't starts over.
  const played = o.state.members.map((m) => (m.name === 'Kim' ? { ...m, matches: 4, rating: 1290 } : m));
  o.do({ type: 'state/replace', state: { ...o.state, members: played } });
  const moveTo = (name: string, group: number) => ({ type: 'member/update' as const, id: get(name).id, member: { name, group, pref: 'either' as const, partnerId: null, partnerShare: 0.5, noSingles: false } });
  o.do(moveTo('Kim', 2), moveTo('Lo', 2));
  expect([get('Kim').rating, get('Lo').rating]).toEqual([1290, RATING.start[2]]);
  o.do(moveTo('Kim', 3), moveTo('Lo', 3));

  // Deleting a group moves its players to the chosen group first.
  o.do({ type: 'group/delete', id: 3, moveTo: 3 }, { type: 'group/delete', id: 3, moveTo: 9 });
  expect(o.state.groups).toHaveLength(3);
  o.do({ type: 'group/delete', id: 3, moveTo: 2 });
  expect(o.state.groups.map((g) => g.id)).toEqual([1, 2]);
  expect([get('Kim').group, get('Kim').rating, get('Lo').group, get('Lo').rating]).toEqual([2, 1290, 2, RATING.start[2]]);
});

test('an evening lists the groups expected tonight; all of them means everyone', () => {
  const o = organiser();
  o.do({ type: 'group/add', group: { name: 'Barn', start: 1100, hideRating: true } });
  o.do({ type: 'session/open', courts: 2, roundMinutes: 8, groups: [3, 9] }); // 9 doesn't exist
  expect(session(o.state).groups).toEqual([3]);
  expect(isExpected(session(o.state), { group: 3 })).toBe(true);
  expect(isExpected(session(o.state), { group: 1 })).toBe(false);

  o.do({ type: 'session/update', groups: [1, 2, 3] });
  expect(session(o.state).groups).toBeUndefined();
  expect(isExpected(session(o.state), { group: 1 })).toBe(true);
  o.do({ type: 'session/update', groups: [2, 3] }, { type: 'session/update', courts: 3 });
  expect(session(o.state).groups).toEqual([2, 3]);
  o.do({ type: 'session/update', groups: null });
  expect(session(o.state).groups).toBeUndefined();
});

test('checking out before the first round that starts undoes the check-in', () => {
  const o = organiser();
  o.do(member('Anna', 1), member('Bo', 1), member('Cy', 2), member('Dan', 2), member('Eva', 2));
  const [anna, bo, cy, dan, eva] = ['Anna', 'Bo', 'Cy', 'Dan', 'Eva'].map((n) => idOf(o.state, n));
  o.do({ type: 'session/open', courts: 1, roundMinutes: 12 });
  for (const id of [anna, bo, cy, dan, eva]) o.do({ type: 'checkIn', memberId: id });

  // A tap by mistake: gone without a trace, even from a planned round's point of view.
  o.do({ type: 'checkOut', memberId: eva });
  expect(session(o.state).checkIns[eva]).toBeUndefined();
  o.do({ type: 'checkIn', memberId: eva }, { type: 'round/plan' });
  const resting = round(o.state).resting[0];
  o.do({ type: 'checkOut', memberId: resting });
  expect(session(o.state).checkIns[resting]).toBeUndefined();
  // ...and out of the planned round, so it never counts them.
  expect(round(o.state).players.some((p) => p.id === resting)).toBe(false);
  expect(round(o.state).resting).not.toContain(resting);
  // On a court of the planned round: a court can't go short, so they stay as gone home, with
  // their check-in kept for when they come back.
  const planned = round(o.state).courts[0].sides[1][0];
  o.do({ type: 'checkOut', memberId: planned });
  expect(session(o.state).checkIns[planned].leftAt).toBeTypeOf('number');
  o.do({ type: 'checkIn', memberId: planned });

  // Once a round has started with them in it, on a court or resting, checking out keeps them as gone home.
  o.do({ type: 'checkIn', memberId: resting }, { type: 'round/plan' }, { type: 'round/start' });
  const onCourt = round(o.state).courts[0].sides[0][0];
  const rested = round(o.state).resting[0];
  o.do({ type: 'checkOut', memberId: onCourt }, { type: 'checkOut', memberId: rested });
  expect(session(o.state).checkIns[onCourt].leftAt).toBeTypeOf('number');
  expect(session(o.state).checkIns[rested].leftAt).toBeTypeOf('number');
});

test('swapping an injured player for a late arrival mid-round keeps them in the round, resting', () => {
  const o = organiser();
  o.do(member('Anna', 1), member('Bo', 1), member('Cy', 2), member('Dan', 2), member('Eva', 2));
  const [anna, bo, cy, dan, eva] = ['Anna', 'Bo', 'Cy', 'Dan', 'Eva'].map((n) => idOf(o.state, n));
  o.do({ type: 'session/open', courts: 1, roundMinutes: 12 });
  for (const id of [anna, bo, cy, dan]) o.do({ type: 'checkIn', memberId: id });
  o.do({ type: 'round/plan' }, { type: 'round/start' }, { type: 'checkIn', memberId: eva });
  const injured = round(o.state).courts[0].sides[0][0];
  o.do({ type: 'round/swap', roundId: round(o.state).id, a: injured, b: eva });
  expect(round(o.state).courts[0].sides.flat()).toContain(eva);
  expect(round(o.state).resting).toContain(injured);
  expect(round(o.state).players.some((p) => p.id === injured)).toBe(true);
  // They were in a round that started, so checking out keeps them as gone home.
  o.do({ type: 'checkOut', memberId: injured });
  expect(session(o.state).checkIns[injured].leftAt).toBeTypeOf('number');
  o.do({ type: 'round/save' });
  expect(o.state.members.find((m) => m.id === eva)!.matches).toBe(0); // no result entered for the court
});

test('“use every court” fills the free court for the rest of the evening, also when the courts change', () => {
  // 14 who would rather play doubles on 5 courts: 3 doubles + 1 singles, court 5 free.
  const o = organiser();
  o.do(...Array.from({ length: 14 }, (_, i) => member(`P${i + 1}`, 1, { pref: 'doubles' })));
  o.do({ type: 'session/open', courts: 5, roundMinutes: 12 });
  for (const m of o.state.members) o.do({ type: 'checkIn', memberId: m.id });
  o.do({ type: 'round/plan' });
  const first = round(o.state);
  expect(first.courts).toHaveLength(4);
  expect(freeCourts(o.state, session(o.state), first)).toEqual({ numbers: [5], explained: true, fill: 1, singles: 3, needSingles: 0, allPlay: true });

  // Turned on: the planned round is made again, differently, with all five courts.
  o.do({ type: 'session/fillCourts', on: true });
  expect(session(o.state).fillCourts).toBe(true);
  expect(session(o.state).rounds).toHaveLength(1);
  expect(round(o.state).id).not.toBe(first.id);
  expect(round(o.state).courts).toHaveLength(5);
  expect(freeCourts(o.state, session(o.state), round(o.state)).numbers).toEqual([]);

  // Every round of the evening after that uses them too.
  for (let r = 0; r < 3; r++) {
    o.do({ type: 'round/start' }, { type: 'round/save' }, { type: 'round/plan' });
    expect(round(o.state).courts).toHaveLength(5);
  }

  // A round that's on stays as it is; the next one follows the choice.
  o.do({ type: 'round/start' });
  const playing = round(o.state);
  o.do({ type: 'session/fillCourts', on: false });
  expect(session(o.state).fillCourts).toBeUndefined();
  expect(round(o.state)).toBe(playing);
  o.do({ type: 'round/save' }, { type: 'round/plan' });
  expect(round(o.state).courts).toHaveLength(4);

  // Off again from a planned round: made again with a court free.
  o.do({ type: 'session/fillCourts', on: true });
  expect(round(o.state).courts).toHaveLength(5);
  o.do({ type: 'session/fillCourts', on: false });
  expect(round(o.state).courts).toHaveLength(4);

  // It's for the rest of the evening, also with another number of courts: the planned round
  // isn't explained until it's shuffled, and the shuffle fills the new courts too.
  o.do({ type: 'session/fillCourts', on: true });
  o.do({ type: 'session/update', courts: 5, roundMinutes: 10 });
  expect(session(o.state).fillCourts).toBe(true);
  o.do({ type: 'session/update', courts: 6 });
  expect(session(o.state).fillCourts).toBe(true);
  expect(freeCourts(o.state, session(o.state), round(o.state))).toMatchObject({ numbers: [6], explained: false, fill: 0 });
  o.do({ type: 'round/plan' });
  // 14 on six courts: 6 singles + 2 doubles would be 20 players, so 5 singles + 1 doubles.
  expect(round(o.state).courts).toHaveLength(6);
});

test('a free court is only explained while the planned round still fits tonight', () => {
  // 12 who'd rather play doubles on 5 courts: three doubles. Four more come: a shuffle alone
  // would use court 4 for doubles, so nothing offers singles for it until then.
  const o = organiser();
  o.do(...Array.from({ length: 16 }, (_, i) => member(`P${i + 1}`, 1, { pref: 'doubles' })));
  o.do({ type: 'session/open', courts: 5, roundMinutes: 12 });
  for (const m of o.state.members.slice(0, 12)) o.do({ type: 'checkIn', memberId: m.id });
  o.do({ type: 'round/plan' });
  expect(freeCourts(o.state, session(o.state), round(o.state))).toMatchObject({ numbers: [4, 5], explained: true, fill: 2, singles: 4 });
  for (const m of o.state.members.slice(12)) o.do({ type: 'checkIn', memberId: m.id });
  expect(freeCourts(o.state, session(o.state), round(o.state))).toEqual({
    numbers: [4, 5], explained: false, fill: 0, singles: 0, needSingles: 0, allPlay: true,
  });
  o.do({ type: 'round/plan' });
  expect(round(o.state).courts).toHaveLength(4);
  expect(freeCourts(o.state, session(o.state), round(o.state))).toMatchObject({ numbers: [5], explained: true, fill: 1, singles: 2 });

  // A new choice to skip, or not to play singles, also needs a shuffle first.
  o.do({ type: 'checkIn/update', memberId: idOf(o.state, 'P1'), noSingles: true });
  expect(freeCourts(o.state, session(o.state), round(o.state)).explained).toBe(false);
});

test('a free court says why: too few players, or too few who may play singles', () => {
  const o = organiser();
  o.do(...Array.from({ length: 14 }, (_, i) => member(`P${i + 1}`, 1, { pref: 'doubles', noSingles: i >= 4 })));
  o.do({ type: 'session/open', courts: 8, roundMinutes: 12 });
  for (const m of o.state.members) o.do({ type: 'checkIn', memberId: m.id });
  o.do({ type: 'round/plan' });
  // Four may play singles: 3 doubles + 1 singles is all there can be. If all 14 could, seven
  // singles courts would take them; the eighth would need more players as well.
  let r = round(o.state);
  expect(r.courts).toHaveLength(4);
  expect(freeCourts(o.state, session(o.state), r)).toEqual({ numbers: [5, 6, 7, 8], explained: true, fill: 0, singles: 1, needSingles: 3, allPlay: true });
  o.do({ type: 'session/fillCourts', on: true });
  expect(round(o.state).courts).toHaveLength(4);

  // Once it's on, a round that's on or done only shows the courts it had as free.
  o.do({ type: 'round/start' });
  r = round(o.state);
  expect(freeCourts(o.state, session(o.state), r)).toMatchObject({ numbers: [5, 6, 7, 8], explained: false, fill: 0, needSingles: 0 });

  // One who checks in and isn't in the round yet: an odd one out, so not everyone plays.
  o.do({ type: 'round/save' }, member('P15', 1, { pref: 'doubles', noSingles: true }));
  o.do({ type: 'checkIn', memberId: idOf(o.state, 'P15') }, { type: 'round/plan' });
  expect(freeCourts(o.state, session(o.state), round(o.state))).toMatchObject({ fill: 0, needSingles: 3, allPlay: false });
});
