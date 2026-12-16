// The organiser app's data, following "Data model" in docs/design.md: members, evenings
// (sessions) with their check-ins and rounds, and the engine's history across evenings. It is
// one plain object, saved as a whole by storage.ts. No React or browser access here, so the
// tests can run a whole evening through state.ts.

import { courtUse, playingCount, type Court, type Energy, type Evening, type History, type Player, type Pref } from '../engine/engine.ts';
import { RATING, type Rated, type Winner } from '../engine/rating.ts';

/** A training group's id. Groups 1 and 2 are the ones every club starts with. */
export type Group = number;

/** A training group: where a new player's rating starts, and whether its players see ratings. */
export interface TrainingGroup {
  id: Group;
  /** Empty for the two groups every club starts with: "Group 1" and "Group 2" in each language. */
  name: string;
  /** Starting rating for players who join the group. */
  start: number;
  /** Kids' groups: players see no rating, rank or rating change. Organisers still do. */
  hideRating?: boolean;
}

export const DEFAULT_GROUPS: TrainingGroup[] = [
  { id: 1, name: '', start: RATING.start[1] },
  { id: 2, name: '', start: RATING.start[2] },
];
/** Starting ratings an organiser can choose for a group. */
export const GROUP_START = { min: 800, max: 2200, step: 50 } as const;

export interface Member {
  id: string;
  name: string;
  /** The training group: sets the starting rating, and whether the player sees ratings. */
  group: Group;
  rating: number;
  /** Rated matches; the rating is provisional while they're few. */
  matches: number;
  /** The usual singles/doubles wish. */
  pref: Pref;
  /** Never plays singles, for now (a long injury, or never does). Only the flag, never a reason. */
  noSingles?: true;
  /** Fixed competition partner and how often to pair them (0–1), kept on both partners. */
  partnerId?: string;
  partnerShare?: number;
  /** Players who sign up on their phone are 'new' until the organiser confirms them. */
  status: 'new' | 'confirmed';
  /** When the player agreed, on their phone, to their name, level and results being shown to the club. */
  consentAt?: number;
  createdAt: number;
}

export interface CheckIn {
  memberId: string;
  energy: Energy;
  /** Easy night only: happy to be first to rest. */
  restOk: boolean;
  /** Rests in the next round that starts. */
  skip: boolean;
  /**
   * Tonight only, instead of the member's usual `pref` and `noSingles`. Missing means the usual
   * value; the reducer keeps them only while they differ from it (see tonightsChoice).
   */
  pref?: Pref;
  noSingles?: boolean;
  arrivedAt: number;
  /** Set when the player leaves; cleared if they check in again. */
  leftAt?: number;
  /** Rating at the first check-in tonight, to show tonight's change. */
  startRating: number;
}

/** Wall-clock milliseconds, so the time left survives a reload and every window agrees. */
export interface Timer {
  durationMs: number;
  startedAt: number | null;
  pausedAt: number | null;
  /** Paused time before the current pause. */
  pausedMs: number;
}

export interface CourtResult {
  winner: Winner;
  /** Score [side A, side B] including any deciding point; optional. */
  score?: [number, number];
}

export type RoundStatus = 'planned' | 'playing' | 'done';

export interface Round {
  id: string;
  number: number;
  courts: Court[];
  resting: string[];
  /**
   * The players as planRound saw them; recordRound needs the same list. Always exactly those on
   * a court or resting: a change by hand adds the snapshot of whoever comes in.
   */
  players: Player[];
  /** Courts the evening had when the round was made (missing in rounds from before). */
  courtsAvailable?: number;
  status: RoundStatus;
  timer: Timer;
  /** One per court. */
  results: CourtResult[];
  /** Players were swapped or moved by hand (round/swap, round/move), so a shuffle asks first. */
  edited?: true;
  /** Ratings before this round's results, so the latest round's results can be corrected. */
  ratingsBefore?: Record<string, Rated>;
  plannedAt: number;
  finishedAt?: number;
}

export interface Session {
  id: string;
  /** Local date, YYYY-MM-DD. */
  date: string;
  /** Day number for the engine's history: days since 1970-01-01. */
  day: number;
  courts: number;
  roundMinutes: number;
  /** Warn when more players than this are checked in. */
  softLimit?: number;
  /** The training groups expected tonight, listed first for check-in; missing means everyone. */
  groups?: Group[];
  /** Hard cap, not used yet: see "Overbooking" in docs/design.md. */
  cap: null;
  /** Friendly evening: same matchmaking, but results don't change ratings or the history. */
  friendly?: boolean;
  /**
   * Use every court the players can fill tonight, even with more singles than they wish for
   * (planRound's fillCourts). Kept for the rest of the evening, also when the courts change.
   */
  fillCourts?: true;
  state: 'open' | 'closed';
  checkIns: Record<string, CheckIn>;
  rounds: Round[];
  /** The engine's bookkeeping for tonight. */
  evening: Evening;
  openedAt: number;
  closedAt?: number;
}

export interface AppState {
  version: 1;
  members: Member[];
  /** Training groups, in the order they're shown. */
  groups: TrainingGroup[];
  sessions: Session[];
  /** When each pair last met, across evenings (engine). */
  history: History;
}

/** Round length in minutes: 5 suits kids' training, 12–15 a club night. */
export const ROUND_MINUTES = { min: 5, max: 15, default: 12 } as const;
export const DEFAULT_COURTS = 8;
export const MAX_COURTS = 12;
/** "How often together" choices for competition pairs. */
export const PARTNER_SHARES = [0.25, 0.5, 0.75] as const;
/** Scores at the buzzer: a game is to 21, at most 30. */
export const MAX_SCORE = 30;
/** Longest name a player can give on their phone (the security rules say the same). */
export const MAX_NAME = 40;

export function emptyState(): AppState {
  return { version: 1, members: [], groups: DEFAULT_GROUPS, sessions: [], history: { met: {} } };
}

/** Where a player in the group starts. An unknown group starts in the middle. */
export function groupStart(groups: TrainingGroup[], id: Group): number {
  return groups.find((g) => g.id === id)?.start ?? RATING.fallback;
}

/** Players in a group with hidden ratings see no numbers, and aren't in the ranking. */
export function hidesRating(groups: TrainingGroup[], member: Pick<Member, 'group'>): boolean {
  return groups.find((g) => g.id === member.group)?.hideRating === true;
}

/** Whether the member's group is expected tonight. Anyone can still check in. */
export function isExpected(session: Pick<Session, 'groups'>, member: Pick<Member, 'group'>): boolean {
  return !session.groups || session.groups.includes(member.group);
}

/** The ranking players see: highest rating first, without players whose ratings are hidden. */
export function ranking(members: Member[], groups: TrainingGroup[]): Member[] {
  return members.filter((m) => !hidesRating(groups, m)).sort((a, b) => b.rating - a.rating);
}

/** YYYY-MM-DD in local time. */
export function localDate(time: number): string {
  const d = new Date(time);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dayNumber(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

export function openSession(state: AppState): Session | undefined {
  return state.sessions.find((s) => s.state === 'open');
}

/** The round being planned or played, or the last finished one. */
export function latestRound(session: Session | undefined): Round | undefined {
  return session?.rounds[session.rounds.length - 1];
}

export function isHere(checkIn: CheckIn | undefined): checkIn is CheckIn {
  return checkIn !== undefined && checkIn.leftAt === undefined;
}

/** Whether the player has been in a round that started tonight, on a court or resting. */
export function hasPlayedTonight(session: Session, memberId: string): boolean {
  return session.rounds.some((r) => r.status !== 'planned' && r.players.some((p) => p.id === memberId));
}

/**
 * Whether checking out undoes the check-in instead: nothing tonight counted them yet, and the
 * round being planned doesn't have them on a court (a court can't go a player short).
 */
export function mayUndoCheckIn(session: Session, memberId: string): boolean {
  const planned = latestRound(session);
  const onCourt = planned?.status === 'planned' && planned.courts.some((c) => c.sides.flat().includes(memberId));
  return !hasPlayedTonight(session, memberId) && !onCourt;
}

/** Singles or doubles tonight: tonight's choice on the check-in, or else the member's usual one. */
export function tonightsChoice(member: Pick<Member, 'pref' | 'noSingles'>, checkIn?: Pick<CheckIn, 'pref' | 'noSingles'>): { pref: Pref; noSingles: boolean } {
  return { pref: checkIn?.pref ?? member.pref, noSingles: checkIn?.noSingles ?? member.noSingles === true };
}

/** Everyone checked in and still here, as the engine sees them, in order of arrival. */
export function tonightsPlayers(state: AppState, session: Session): Player[] {
  const members = new Map(state.members.map((m) => [m.id, m]));
  return Object.values(session.checkIns)
    .filter((c) => isHere(c) && members.has(c.memberId))
    .sort((a, b) => a.arrivedAt - b.arrivedAt)
    .map((c) => {
      const m = members.get(c.memberId)!;
      const { pref, noSingles } = tonightsChoice(m, c);
      return {
        id: m.id,
        rating: m.rating,
        matches: m.matches,
        pref,
        energy: c.energy,
        partnerId: m.partnerId,
        partnerShare: m.partnerShare,
        restOk: c.energy === 'easy' && c.restOk,
        skip: c.skip,
        // Only when set, so the rounds' snapshots of everyone else stay as they were.
        ...(noSingles ? { noSingles: true } : {}),
      };
    });
}

export interface Capacity {
  /** Checked in and still here. */
  here: number;
  /** Of those, skipping the next round. */
  skipping: number;
  /** Playing per round when everyone available plays as much as the courts allow. */
  playing: number;
  /** Resting per round, not counting those who skip. */
  resting: number;
  /** Most singles courts possible with everyone playing, and enough who may play singles. */
  maxSingles: number;
  /** Not skipping, and not playing singles tonight. */
  noSingles: number;
  /** Of those resting, the two more who rest because too few may play singles (0 or 2). */
  extraRests: number;
  overLimit: boolean;
}

/**
 * What tonight's numbers mean for the next round: the organiser's view of overbooking.
 * `singlesOk` counts the players not skipping who may play singles (missing: all of them). The
 * engine rests two more when too few may play singles for the number playing (playingCount).
 */
export function capacity(here: number, skipping: number, courts: number, softLimit?: number, singlesOk?: number): Capacity {
  const available = Math.max(0, here - skipping);
  const mayPlaySingles = Math.min(available, singlesOk ?? available);
  const playing = playingCount(available, courts, mayPlaySingles);
  // s singles and d doubles courts: 2s + 4d = playing and s + d <= courts, so s <= 2·courts − playing/2,
  // and playing/2 − s = 2d is even, so s has the parity of playing/2.
  let maxSingles = Math.min(2 * courts - playing / 2, playing / 2, Math.floor(mayPlaySingles / 2));
  if ((playing / 2 - maxSingles) % 2) maxSingles -= 1;
  return {
    here,
    skipping,
    playing,
    resting: available - playing,
    maxSingles: Math.max(0, maxSingles),
    noSingles: available - mayPlaySingles,
    extraRests: playingCount(available, courts) - playing,
    overLimit: softLimit !== undefined && here > softLimit,
  };
}

/** capacity() for the open evening's next round, counted the way round/plan will see it. */
export function tonightsCapacity(state: AppState, session: Session): Capacity {
  const players = tonightsPlayers(state, session);
  const available = players.filter((p) => !p.skip);
  const singlesOk = available.filter((p) => !p.noSingles).length;
  return capacity(players.length, players.length - available.length, session.courts, session.softLimit, singlesOk);
}

/**
 * The evening's courts a round leaves free, numbered after the ones it uses, and why they're
 * free. Only a planned round that still fits tonight (the same players, choices and courts) is
 * explained, from the players it put on court: filling the courts doesn't change who rests, so
 * they are the ones a round made again would have. Once something has changed, the round's
 * notice says to shuffle, and what a shuffle would leave free isn't known yet.
 */
export interface FreeCourts {
  numbers: number[];
  /** Whether the numbers below say anything: false for a round that's on, done, or out of date. */
  explained: boolean;
  /** The first `fill` of them "use every court" would use (none while it's on)... */
  fill: number;
  /** ...with this many singles courts in all. */
  singles: number;
  /** Of the rest, the first `needSingles` would need more players who may play singles; the others more players. */
  needSingles: number;
  /** Everyone not skipping already plays, so "more players" means more checking in. */
  allPlay: boolean;
}

export function freeCourts(state: AppState, session: Session, round: Round): FreeCourts {
  const planned = round.status === 'planned';
  const total = planned ? session.courts : round.courtsAvailable ?? round.courts.length;
  const used = round.courts.length;
  const numbers = Array.from({ length: Math.max(0, total - used) }, (_, i) => used + i + 1);
  const none = { numbers, explained: false, fill: 0, singles: 0, needSingles: 0, allPlay: true };
  const tonight = new Map(tonightsPlayers(state, session).map((p) => [p.id, p]));
  if (!planned || numbers.length === 0 || !stillFits(round, session, tonight)) return none;
  const onCourt = round.courts.flatMap((c) => c.sides.flat());
  const use = courtUse(onCourt.length, total, onCourt.filter((id) => !tonight.get(id)?.noSingles).length);
  return {
    numbers,
    explained: true,
    fill: session.fillCourts ? 0 : Math.max(0, use.most - used),
    singles: use.singles,
    needSingles: Math.max(0, use.mostAnySingles - Math.max(use.most, used)),
    allPlay: onCourt.length === [...tonight.values()].filter((p) => !p.skip).length,
  };
}

// The round was made for tonight as it is: the same courts, and the same players with the same
// skip and singles choices.
function stillFits(round: Round, session: Session, tonight: Map<string, Player>): boolean {
  if (round.courtsAvailable !== undefined && round.courtsAvailable !== session.courts) return false;
  if (round.players.length !== tonight.size) return false;
  return round.players.every((p) => {
    const now = tonight.get(p.id);
    return now !== undefined && !now.skip === !p.skip && !now.noSingles === !p.noSingles;
  });
}
