// The round: make it, start it, run the timer, and enter who won. Players can be swapped by
// hand: straight away while the round is planned, behind "Change players" while it's on. After
// saving, the round's results stay up (with rating changes) until the next round is made, and
// can be corrected. Courts the round leaves free are shown too, with why, and on a planned round
// a way to use them for the rest of the evening.

import { useEffect, useRef, useState } from 'react';
import { Avatar } from '../components/Avatar.tsx';
import { CourtCard, FreeCourtCard } from '../components/CourtCard.tsx';
import type { Tag } from '../components/CourtView.tsx';
import { Confetti } from '../components/Shuttle.tsx';
import { useConfirm } from '../components/ui.tsx';
import { capacityLines, joinNames, signed } from '../format.ts';
import { go, openTvWindow, useNow } from '../hooks.ts';
import { freeCourts, isHere, latestRound, openSession, tonightsCapacity, tonightsChoice, tonightsPlayers, type AppState, type FreeCourts, type Round, type Session } from '../model.ts';
import { isUpset } from '../results.ts';
import { lineupChange, placeOf, type LineupAction, type LineupChange } from '../state.ts';
import { useAppState, useDispatch } from '../store.ts';
import { useStrings, type Strings } from '../strings.ts';
import { clock, remaining, timerPhase } from '../timer.ts';

export function RoundScreen() {
  const t = useStrings();
  const state = useAppState();
  const session = openSession(state);
  if (!session) {
    return (
      <div className="page">
        <div className="empty">
          <p className="empty-title">{t.rounds.none}</p>
          <button type="button" className="button button--primary" onClick={() => go('tonight')}>
            {t.rounds.toTonight}
          </button>
        </div>
      </div>
    );
  }
  const round = latestRound(session);
  // Keyed by status too, so starting the round drops a half-made swap.
  return round && round.status !== 'done'
    ? <ActiveRound key={`${round.id}:${round.status}`} session={session} round={round} />
    : <NextRound session={session} last={round} />;
}

/** Name tags for a court's two sides. */
function useSides(state: AppState) {
  const t = useStrings();
  const names = new Map(state.members.map((m) => [m.id, m.name]));
  return (sides: [string[], string[]], note: (id: string) => string | undefined): [Tag[], Tag[]] =>
    sides.map((side) => side.map((id) => ({ id, name: names.get(id) ?? t.removed, note: note(id) }))) as [Tag[], Tag[]];
}

function NextRound({ session, last }: { session: Session; last?: Round }) {
  const t = useStrings();
  const state = useAppState();
  const dispatch = useDispatch();
  const cap = tonightsCapacity(state, session);
  const next = (last?.number ?? 0) + 1;
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1 className="page-title">{t.round(next)}</h1>
          <ul className="capacity capacity--inline">
            {capacityLines(t, cap, session.courts, session.softLimit).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
        <div className="page-actions">
          <button type="button" className="button button--primary button--big" disabled={cap.playing < 2} onClick={() => dispatch({ type: 'round/plan' })}>
            {t.rounds.make(next)}
          </button>
        </div>
      </header>
      {last && <RoundSummary session={session} round={last} />}
    </div>
  );
}

function RoundSummary({ session, round }: { session: Session; round: Round }) {
  const t = useStrings();
  const state = useAppState();
  const dispatch = useDispatch();
  const sides = useSides(state);
  const [correcting, setCorrecting] = useState(false);
  const before = round.ratingsBefore ?? {};
  const rating = new Map(state.members.map((m) => [m.id, m.rating]));
  const delta = (id: string) => {
    const now = rating.get(id);
    return now === undefined || !before[id] ? undefined : signed(now - before[id].rating);
  };
  const justSaved = round.finishedAt !== undefined && Date.now() - round.finishedAt < 4000;
  return (
    <section className="summary" aria-label={t.rounds.roundDone(round.number)}>
      {justSaved && <Confetti key={round.id} />}
      <div className="summary-head">
        <h2 className="section-title">{t.rounds.roundDone(round.number)}</h2>
        <button type="button" className={`button ${correcting ? 'button--primary' : 'button--quiet'}`} onClick={() => setCorrecting(!correcting)} aria-pressed={correcting}>
          {correcting ? t.done : t.rounds.correct}
        </button>
      </div>
      {correcting && <p className="field-hint">{t.rounds.correctHint}</p>}
      <div className="court-grid">
        {round.courts.map((court, i) => (
          <CourtCard
            key={i}
            number={i + 1}
            court={court}
            sides={sides(court.sides, delta)}
            result={round.results[i]}
            upset={isUpset(court, before, round.results[i].winner)}
            onResult={correcting ? (result) => dispatch({ type: 'result/set', roundId: round.id, court: i, result }) : undefined}
          />
        ))}
        <FreeCourtCards free={freeCourts(state, session, round)} />
      </div>
      <Resting ids={round.resting} state={state} />
    </section>
  );
}

/** What to say after "use every court" or "leave courts free" remade the round being planned. */
let afterFill: string | null = null;

function ActiveRound({ session, round }: { session: Session; round: Round }) {
  const t = useStrings();
  const state = useAppState();
  const dispatch = useDispatch();
  const confirm = useConfirm();
  const sides = useSides(state);
  const playing = round.status === 'playing';
  const [changing, setChanging] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  // The last change, said out loud for screen readers and shown in place of the hint.
  const [said, setSaid] = useState('');
  // Courts changed by hand here: only they get the soft "prefers doubles" note, since the
  // engine's own singles places are its intended rotation.
  const [touched, setTouched] = useState<number[]>([]);
  // After a swap the tapped tag's court remounts (it's keyed by its players), so focus would
  // fall back to the page: it goes to the player who has just moved there instead.
  const [focusId, setFocusId] = useState<string | null>(null);
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusId) return;
    page.current?.querySelector<HTMLElement>(`[data-tag="${CSS.escape(focusId)}"]`)?.focus();
    setFocusId(null);
  }, [focusId, round]);
  const editable = !playing || changing;
  const rating = new Map(state.members.map((m) => [m.id, Math.round(m.rating)]));
  const name = (id: string) => state.members.find((m) => m.id === id)?.name ?? t.removed;
  const gone = (id: string) => !isHere(session.checkIns[id]);
  const note = (id: string) => (gone(id) ? t.rounds.goneNote : rating.has(id) ? String(rating.get(id)) : undefined);

  const planned = new Set(round.players.map((p) => p.id));
  // Gone home but still in the round: on a court someone has to take over; resting they only
  // need taking out.
  const leftNames = round.players.filter((p) => gone(p.id) && placeOf(round, p.id).at === 'court').map((p) => name(p.id));
  const leftResting = round.resting.filter(gone).map(name);
  // Here tonight but in neither a court nor resting: came after the round was made, or taken out.
  const notInRound = tonightsPlayers(state, session).map((p) => p.id).filter((id) => placeOf(round, id).at === 'out');
  const newcomers = notInRound.filter((id) => !planned.has(id)).length;
  // A pick that has since gone home (and so left the not-in-round list) is dropped.
  const pick = picked && (placeOf(round, picked).at !== 'out' || notInRound.includes(picked)) ? picked : null;
  const pickedAt = pick ? placeOf(round, pick).at : null;
  // Only when it matters: more courts for a round that used all it had, or fewer than it needs.
  const courtChange = round.courtsAvailable === undefined
    ? 0
    : session.courts > round.courtsAvailable && round.courts.length >= round.courtsAvailable
      ? session.courts - round.courtsAvailable
      : session.courts < round.courts.length ? session.courts - round.courts.length : 0;
  const missing = round.results.filter((r) => r.winner === null).length;
  const { noSinglesNames, changedNames } = choiceChanges(state, session, round);

  const save = async () => {
    if (missing === 0 || (await confirm({ ...t.rounds.missingConfirm(missing), ok: t.rounds.saveAnyway, danger: false }))) {
      dispatch({ type: 'round/save' });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };
  const discard = async () => {
    if (await confirm({ ...t.rounds.discardConfirm(round.number), ok: t.rounds.discard })) dispatch({ type: 'round/discard' });
  };
  const shuffle = async () => {
    if (!round.edited || (await confirm({ ...t.rounds.shuffleConfirm, ok: t.rounds.shuffle }))) dispatch({ type: 'round/plan' });
  };
  const free = freeCourts(state, session, round);
  // "Use every court" or not, for the rest of the evening: the planned round is made again, and
  // this screen with it (it's keyed by the round). The new one says what changed and puts the focus
  // on Shuffle again, since the button pressed went with the old round.
  const shuffleButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!afterFill) return;
    setSaid(afterFill);
    afterFill = null;
    shuffleButton.current?.focus();
  }, []);
  const fillCourts = async (on: boolean) => {
    const ask = on ? { ...t.rounds.fillConfirm, ok: t.rounds.useCourts(free.fill) } : { ...t.rounds.leaveConfirm, ok: t.rounds.leaveFree };
    if (round.edited && !(await confirm(ask))) return;
    afterFill = on ? t.rounds.filledSaid : t.rounds.leftFreeSaid;
    dispatch({ type: 'session/fillCourts', on });
  };

  // Asks before a swap clears a result, or puts someone out of singles tonight on a singles court.
  const mayChange = async (change: LineupChange) => {
    const scored = playing ? change.courts.filter((i) => round.results[i].winner !== null || round.results[i].score) : [];
    if (scored.length > 0 && !(await confirm({ ...t.rounds.clearResultConfirm(scored.map((i) => i + 1)), ok: t.rounds.swapAnyway }))) return false;
    const intoSingles = singlesIds(change.round).filter((id) => !singlesIds(round).includes(id));
    for (const id of intoSingles) {
      const member = state.members.find((m) => m.id === id);
      if (member && tonightsChoice(member, session.checkIns[id]).noSingles) {
        if (!(await confirm({ ...t.rounds.noSinglesConfirm(member.name), ok: t.rounds.swapAnyway, danger: false }))) return false;
      }
    }
    return true;
  };
  const tap = async (id: string) => {
    setSaid('');
    if (!pick || pick === id) {
      setPicked(pick === id ? null : id);
      return;
    }
    const action: LineupAction = { type: 'round/swap', roundId: round.id, a: pick, b: id };
    const change = lineupChange(state, action);
    // Partners, or two resting: nothing to swap, so the new tap is the pick instead.
    if (!change) {
      setPicked(id);
      return;
    }
    if (!(await mayChange(change))) return;
    dispatch(action);
    setPicked(null);
    setTouched((courts) => [...new Set([...courts, ...change.courts])]);
    setFocusId(pick);
    setSaid(t.rounds.swapped(name(pick), name(id)));
  };
  const move = (to: 'rest' | 'out') => {
    if (!pick) return;
    dispatch({ type: 'round/move', roundId: round.id, id: pick, to });
    setPicked(null);
    setFocusId(pick);
    setSaid(to === 'rest' ? t.rounds.rested(name(pick)) : t.rounds.tookOut(name(pick)));
  };
  // While changing players, a singles court changed by hand says who on it would rather play doubles.
  const courtNote = (court: Round['courts'][number], i: number) => {
    if (!editable || court.type !== 'singles' || !touched.includes(i)) return undefined;
    const doubles = court.sides.flat().filter((id) => {
      const member = state.members.find((m) => m.id === id);
      const choice = member && tonightsChoice(member, session.checkIns[id]);
      return choice && !choice.noSingles && choice.pref === 'doubles';
    });
    return doubles.length > 0 ? doubles.map((id) => t.rounds.prefersDoubles(name(id))).join(' ') : undefined;
  };
  const tagProps = editable ? { onTag: (id: string) => void tap(id), selected: pick ?? undefined } : {};

  return (
    <div className="page" ref={page}>
      <header className="page-head">
        <div>
          <h1 className="page-title">{t.round(round.number)}</h1>
          {!playing && <p className="page-lead">{t.rounds.planned}</p>}
        </div>
        <div className="page-actions">
          <button type="button" className="button button--quiet" onClick={openTvWindow}>
            {t.rounds.showTv}
          </button>
          {!playing && (
            <>
              <button type="button" className="button button--quiet" ref={shuffleButton} onClick={shuffle}>
                {t.rounds.shuffle}
              </button>
              <button type="button" className="button button--primary button--big" onClick={() => dispatch({ type: 'round/start' })}>
                {t.rounds.start(Math.round(round.timer.durationMs / 60_000))}
              </button>
            </>
          )}
        </div>
      </header>

      {!playing && (leftNames.length > 0 || leftResting.length > 0 || newcomers > 0 || courtChange !== 0 || noSinglesNames.length > 0 || changedNames.length > 0) && (
        <div className="notice">
          {noSinglesNames.length > 0 && <span>{t.rounds.noSinglesSince(joinNames(noSinglesNames, t.and), noSinglesNames.length)}</span>}
          {courtChange !== 0 && <span>{t.rounds.courtsSince(courtChange)}</span>}
          {leftNames.length > 0 && <span>{t.rounds.leftSince(joinNames(leftNames, t.and), leftNames.length)}</span>}
          {leftResting.length > 0 && <span>{t.rounds.leftResting(joinNames(leftResting, t.and), leftResting.length)}</span>}
          {newcomers > 0 && <span>{t.rounds.newSince(newcomers)}</span>}
          {changedNames.length > 0 && <span>{t.rounds.prefSince(joinNames(changedNames, t.and))}</span>}
        </div>
      )}

      {playing && leftNames.length > 0 && (
        <div className="notice">
          <span>{t.rounds.leftDuring(joinNames(leftNames, t.and))}</span>
        </div>
      )}

      {playing && <TimerPanel round={round} />}

      {playing ? (
        <div className="results-head">
          <h2 className="section-title">{changing ? t.rounds.changePlayers : t.rounds.whoWon}</h2>
          <p className="field-hint" aria-live="polite">{changing ? said || t.rounds.changeHint : t.rounds.whoWonHint}</p>
          <button
            type="button"
            className={`button ${changing ? 'button--primary' : 'button--quiet'} results-head-toggle`}
            aria-pressed={changing}
            onClick={() => {
              setChanging(!changing);
              setPicked(null);
              setSaid('');
            }}
          >
            {changing ? t.done : t.rounds.changePlayers}
          </button>
        </div>
      ) : (
        <p className="field-hint change-hint" aria-live="polite">{said || t.rounds.changeHint}</p>
      )}

      {!playing && session.fillCourts && (
        <p className="fill-note">
          <span>{t.rounds.fillOn(free.numbers.length === 0)}</span>
          <button type="button" className="link-button" onClick={() => void fillCourts(false)}>
            {t.rounds.leaveFree}
          </button>
        </p>
      )}

      <div className="court-grid">
        {round.courts.map((court, i) => (
          <CourtCard
            // By its players, so a swap starts the score entry afresh.
            key={`${i}:${court.sides.map((side) => side.join(',')).join('|')}`}
            number={i + 1}
            court={court}
            sides={sides(court.sides, note)}
            result={round.results[i]}
            onResult={playing && !changing ? (result) => dispatch({ type: 'result/set', roundId: round.id, court: i, result }) : undefined}
            note={courtNote(court, i)}
            {...tagProps}
          />
        ))}
        <FreeCourtCards free={free} onFill={playing ? undefined : () => void fillCourts(true)} />
      </div>

      <Resting ids={round.resting} state={state} note={(id) => (gone(id) ? t.rounds.goneNote : undefined)} {...tagProps} />
      {notInRound.length > 0 && <NameList title={t.rounds.notInRound} ids={notInRound} state={state} {...tagProps} />}

      {pick && (
        <div className="swap-bar">
          <span className="swap-bar-text">{t.rounds.picked(name(pick))}</span>
          <span className="swap-bar-actions">
            {pickedAt === 'out' && (
              <button type="button" className="button button--quiet" onClick={() => move('rest')}>
                {t.rounds.toRest}
              </button>
            )}
            {pickedAt === 'rest' && (
              <button type="button" className="button button--quiet" onClick={() => move('out')}>
                {t.rounds.takeOut}
              </button>
            )}
            <button type="button" className="button button--quiet" onClick={() => setPicked(null)}>
              {t.cancel}
            </button>
          </span>
        </div>
      )}

      <footer className="round-foot">
        <button type="button" className="button button--danger-quiet" onClick={discard}>
          {t.rounds.discard}
        </button>
        {playing && (
          <div className="round-foot-save">
            {missing > 0 && <span className="field-hint">{t.rounds.missing(missing)}</span>}
            <button type="button" className="button button--primary button--big" onClick={save}>
              {t.rounds.saveResults}
            </button>
          </div>
        )}
      </footer>
    </div>
  );
}

/**
 * The courts the round leaves free. On a planned round that still fits tonight the first of each
 * kind says why: using them means more singles than the players wish for (with a button to use
 * them anyway), too few may play singles, or there are too few players. Otherwise they're only
 * shown as free: a round that's on or done, or one the notice above says to shuffle.
 */
function FreeCourtCards({ free, onFill }: { free: FreeCourts; onFill?: () => void }) {
  const t = useStrings();
  const { numbers, explained, fill, singles, needSingles, allPlay } = free;
  const why = (i: number) => {
    if (!explained) return {};
    if (i < fill) {
      if (i > 0) return {};
      return { reason: t.rounds.freeFill(fill, singles), action: onFill && { label: t.rounds.useCourts(fill), onClick: onFill } };
    }
    if (i < fill + needSingles) return i === fill ? { reason: t.rounds.freeSingles } : {};
    return i === fill + needSingles ? { reason: allPlay ? t.rounds.freeAllPlay : t.rounds.freePlayers } : {};
  };
  return numbers.map((number, i) => <FreeCourtCard key={`free:${number}`} number={number} {...why(i)} />);
}

/**
 * Players whose singles/doubles choice for tonight has changed since the round was made:
 * those now out of singles but on a singles court, and everyone else who changed and whose
 * place in the round doesn't already fit the new choice (a swap may have seen to it). The round
 * stays as it is until the organiser swaps or shuffles.
 */
function choiceChanges(state: AppState, session: Session, round: Round): { noSinglesNames: string[]; changedNames: string[] } {
  const members = new Map(state.members.map((m) => [m.id, m]));
  const inSingles = new Set(round.courts.filter((c) => c.type === 'singles').flatMap((c) => c.sides.flat()));
  const noSinglesNames: string[] = [];
  const changedNames: string[] = [];
  for (const p of round.players) {
    const member = members.get(p.id);
    const checkIn = session.checkIns[p.id];
    if (!member || !isHere(checkIn)) continue;
    const now = tonightsChoice(member, checkIn);
    if (now.noSingles && inSingles.has(p.id)) {
      noSinglesNames.push(member.name);
      continue;
    }
    // The wish doesn't count while singles is off altogether.
    const changed = now.noSingles !== (p.noSingles === true) || (!now.noSingles && now.pref !== (p.pref ?? member.pref));
    const onCourt = round.courts.some((c) => c.sides.flat().includes(p.id));
    const fits = !onCourt || now.noSingles || now.pref === 'either' || (now.pref === 'singles') === inSingles.has(p.id);
    if (changed && !fits) changedNames.push(member.name);
  }
  return { noSinglesNames, changedNames };
}

function singlesIds(round: Pick<Round, 'courts'>): string[] {
  return round.courts.filter((c) => c.type === 'singles').flatMap((c) => c.sides.flat());
}

function timerNote(t: Strings, phase: ReturnType<typeof timerPhase>): string {
  if (phase === 'warning') return t.rounds.lastMinute;
  if (phase === 'over') return `${t.rounds.timeUp} ${t.rounds.buzzerRule}`;
  if (phase === 'paused') return t.rounds.paused;
  return '';
}

// Only the timer ticks, so the courts below don't re-render four times a second.
function TimerPanel({ round }: { round: Round }) {
  const t = useStrings();
  const dispatch = useDispatch();
  const confirm = useConfirm();
  const now = useNow(true);
  const phase = timerPhase(round.timer, now);
  const left = remaining(round.timer, now);
  const done = 1 - left / round.timer.durationMs;
  return (
    <section className="timer" data-phase={phase} aria-label={t.round(round.number)}>
      <div className="timer-clock" role="timer">{clock(left)}</div>
      <p className="timer-note" aria-live="polite">{timerNote(t, phase)}</p>
      <div className="timer-track" aria-hidden="true">
        <span className="timer-fill" style={{ transform: `scaleX(${done})` }} />
      </div>
      <div className="timer-actions">
        {phase !== 'over' &&
          (phase === 'paused' ? (
            <button type="button" className="button button--primary" onClick={() => dispatch({ type: 'timer/resume' })}>
              {t.rounds.resume}
            </button>
          ) : (
            <button type="button" className="button button--quiet" onClick={() => dispatch({ type: 'timer/pause' })}>
              {t.rounds.pause}
            </button>
          ))}
        <button type="button" className="button button--quiet" onClick={() => dispatch({ type: 'timer/add', ms: 60_000 })}>
          {t.rounds.addMinute}
        </button>
        {phase !== 'over' && (
          <button
            type="button"
            className="button button--quiet"
            onClick={async () => {
              if (await confirm({ ...t.rounds.endNowConfirm, ok: t.rounds.endNow, danger: false })) dispatch({ type: 'timer/finish' });
            }}
          >
            {t.rounds.endNow}
          </button>
        )}
      </div>
    </section>
  );
}

interface NameListProps {
  ids: string[];
  state: AppState;
  /** Small text after a name, e.g. that the player has gone home. */
  note?: (id: string) => string | undefined;
  /** Changing players: the names are buttons. */
  onTag?: (id: string) => void;
  selected?: string;
}

export function Resting(props: NameListProps) {
  const t = useStrings();
  return <NameList {...props} title={`💤 ${props.ids.length ? t.resting : t.nobodyRests}`} />;
}

function NameList({ title, ids, state, note, onTag, selected }: NameListProps & { title: string }) {
  const t = useStrings();
  const names = new Map(state.members.map((m) => [m.id, m.name]));
  return (
    <section className="resting">
      <h2 className="resting-title">{title}</h2>
      {ids.length > 0 && (
        <ul className="resting-list">
          {ids.map((id) => {
            const content = (
              <>
                <Avatar id={id} name={names.get(id) ?? '?'} />
                {names.get(id) ?? t.removed}
                {note?.(id) && <span className="resting-note">{note(id)}</span>}
              </>
            );
            return (
              <li key={id} className={onTag ? undefined : 'resting-name'}>
                {onTag ? (
                  <button type="button" className="resting-name" aria-pressed={selected === id} data-tag={id} onClick={() => onTag(id)}>
                    {content}
                  </button>
                ) : (
                  content
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
