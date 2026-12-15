// What players' phones see of tonight: a small projection of the open evening that the
// organiser's device writes next to the full data. Every phone follows it live, so it stays
// small: names and ratings come from the members document, and none of the engine's
// bookkeeping is in here.

import type { Court, Energy, Pref } from '../engine/engine.ts';
import { isHere, latestRound, openSession, tonightsChoice, type AppState, type CourtResult, type Group, type RoundStatus, type Timer } from './model.ts';

export interface LiveCheckIn {
  energy: Energy;
  restOk: boolean;
  skip: boolean;
  /**
   * Tonight's singles/doubles choice: the check-in's, or else the member's usual one. Always
   * there, so a phone can tell when its change has arrived, also a change back to the usual.
   */
  pref: Pref;
  noSingles: boolean;
  /** Checked in and not gone home. */
  here: boolean;
  /** Rating at the first check-in tonight, for tonight's change. */
  startRating: number;
}

export interface LiveRound {
  id: string;
  number: number;
  status: RoundStatus;
  courts: Court[];
  resting: string[];
  timer: Timer;
  results: CourtResult[];
  /** When the round was saved: the TV celebrates for a moment. */
  finishedAt?: number;
  /** After the round is saved: each player's rating change from it. */
  changes?: Record<string, number>;
}

export interface LiveSession {
  id: string;
  date: string;
  courts: number;
  roundMinutes: number;
  /** Results don't change ratings tonight. */
  friendly?: boolean;
  /** The training groups expected tonight, listed first on phones; missing means everyone. */
  groups?: Group[];
  checkIns: Record<string, LiveCheckIn>;
  round?: LiveRound;
}

export interface LiveView {
  session: LiveSession | null;
}

export function liveView(state: AppState): LiveView {
  const session = openSession(state);
  if (!session) return { session: null };
  const ratings = new Map(state.members.map((m) => [m.id, m.rating]));
  const members = new Map(state.members.map((m) => [m.id, m]));
  const round = latestRound(session);
  return {
    session: {
      id: session.id,
      date: session.date,
      courts: session.courts,
      roundMinutes: session.roundMinutes,
      ...(session.friendly ? { friendly: true } : {}),
      ...(session.groups ? { groups: session.groups } : {}),
      checkIns: Object.fromEntries(Object.entries(session.checkIns).map(([id, c]) => [id, {
        energy: c.energy,
        restOk: c.restOk,
        skip: c.skip,
        // Deleting a member removes their check-in too, so the fallback is never used.
        ...tonightsChoice(members.get(id) ?? { pref: 'either' }, c),
        here: isHere(c),
        startRating: c.startRating,
      }])),
      round: round && {
        id: round.id,
        number: round.number,
        status: round.status,
        courts: round.courts,
        resting: round.resting,
        timer: round.timer,
        results: round.results,
        finishedAt: round.finishedAt,
        changes: round.status === 'done' && round.ratingsBefore
          ? Object.fromEntries(Object.entries(round.ratingsBefore).map(([id, before]) => [id, (ratings.get(id) ?? before.rating) - before.rating]))
          : undefined,
      },
    },
  };
}
