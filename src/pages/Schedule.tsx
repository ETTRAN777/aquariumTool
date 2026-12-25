import { useMemo, useRef, useState } from 'react';
import { useData } from '../lib/DataContext';
import { useConfirmDelete } from '../lib/useConfirmDelete';
import { todayIso, toIsoDate, parseIsoDate, addDays } from '../lib/date';
import {
  daysUntil,
  formatDue,
  effectiveDueDate,
  scheduleAnchorDate,
  missedCycleCount,
  TONE_CLASSES,
} from '../lib/schedule';
import type { ScheduleTask, Tank } from '../types';
import CompletedReminders from '../components/CompletedReminders';
import Toast from '../components/Toast';
import { applyScheduleHistoryEdit, isBacklogResolution, isLastOccurrenceRun, restartChoice } from '../lib/scheduleHistory';

// Identifies the history entry whose pencil panel is open. A tracked entry is
// addressed by its position in completionHistory; an untracked reminder only
// ever has its one lastCompletedDate mark.
function historyKey(taskId: string, index: number | undefined): string {
  return `${taskId}:${index ?? 'mark'}`;
}

// Preset recurrence intervals cover the common cases (daily feeding, weekly
// water changes, biweekly dosing, monthly filter media swaps) without asking
// someone to know their cadence in days. "Custom" drops to a raw number
// input for anything else.
const RECURRENCE_PRESETS: { label: string; days: number | null }[] = [
  { label: 'One-off (no repeat)', days: null },
  { label: 'Daily', days: 1 },
  { label: 'Every 3 days', days: 3 },
  { label: 'Weekly', days: 7 },
  { label: 'Every 2 weeks', days: 14 },
  { label: 'Monthly', days: 30 },
  { label: 'Custom…', days: -1 },
];

const WEEKDAY_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

const DOT_CLASSES: Record<string, string> = {
  overdue: 'bg-coral',
  today: 'bg-amber',
  soon: 'bg-sand',
  later: 'bg-moss-light',
};

// 6 full weeks (42 cells) so the grid height never jumps between months —
// a small thing, but it's what makes a calendar feel native instead of
// like a list wearing a grid costume.
function buildMonthGrid(year: number, month: number): Date[] {
  const firstOfMonth = new Date(year, month, 1);
  const start = new Date(firstOfMonth);
  start.setDate(start.getDate() - start.getDay());
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return d;
  });
}

// A recurring task only has ONE real, actionable occurrence at any time —
// its stored dueDate. But a calendar that only ever shows a weekly task on
// a single date doesn't read as "weekly" at all. This projects every future
// occurrence a recurring task would land on within the visible range, so
// the grid actually looks like a recurring schedule. Only the true dueDate
// occurrence is "actual" (interactive); everything projected forward from it
// is a preview — there's no per-occurrence completion state to attach a
// complete/edit/delete action to, since completing the real occurrence is
// what rolls the whole task forward.
// 'actual' is the task's one real, currently-due occurrence; 'preview' is
// a future recurrence projected forward from it, with no state of its own
// (see the comment above occurrencesInRange). 'completed' is new: the
// specific day a recurring task was actually completed on, surfaced
// separately from 'actual' because completing a recurring task rolls its
// one real occurrence forward past today — without this, the day it was
// completed on would show nothing at all, which read as the completion
// having silently failed rather than having happened. 'failed' is v2.5:
// a tracked task's occurrence that was explicitly marked failed rather
// than completed — only tracked tasks can ever produce one (see
// occurrencesInRange).
interface CalendarOccurrence {
  task: ScheduleTask;
  date: string;
  kind: 'actual' | 'preview' | 'completed' | 'failed';
  // Position in task.completionHistory for a tracked task's completed/failed
  // mark, so the day card's pencil can edit exactly that entry. Absent for
  // the single lastCompletedDate mark of an untracked task, which has no
  // history to address.
  historyIndex?: number;
}

const shortDate = (dateStr: string) =>
  parseIsoDate(dateStr).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

function occurrencesInRange(
  schedule: ScheduleTask[],
  rangeStart: string,
  rangeEnd: string,
  anchorDate: string | undefined
): CalendarOccurrence[] {
  const occurrences: CalendarOccurrence[] = [];
  for (const t of schedule) {
    // A finished one-off has nothing left to plot. A finished recurring
    // series (completed or failed its last occurrence on/before its end
    // date) has no actual or upcoming occurrence either, but its history
    // marks still belong on the calendar — skipping the whole task made
    // every mark vanish the moment the final occurrence was resolved.
    if (t.done && !t.recurrenceDays) continue;
    // A one-off task with no honest corrected date (effectiveDueDate
    // returns null — see its own comment in schedule.ts) still gets
    // plotted at its own raw dueDate rather than hidden from the
    // calendar entirely. It's flagged separately in the aside as
    // needing a new date, but still has to be reachable through the
    // normal calendar/day-agenda flow — that's exactly how the aside
    // now navigates to it, rather than a second, separate edit surface.
    const effective = effectiveDueDate(t, anchorDate) ?? t.dueDate;
    const cap = t.endDate && t.endDate < rangeEnd ? t.endDate : rangeEnd;
    if (!t.done && effective >= rangeStart && effective <= rangeEnd && (!t.endDate || effective <= t.endDate || isLastOccurrenceRun(t))) {
      occurrences.push({ task: t, date: effective, kind: 'actual' });
    }
    if (t.recurrenceDays) {
      // During a stays-due daily run the regular pattern picks up again at
      // nextRegularDate, not one cycle on from the in-between day that's due.
      let d =
        t.nextRegularDate && t.nextRegularDate > effective ? t.nextRegularDate : addDays(effective, t.recurrenceDays);
      while (!t.done && d <= cap) {
        if (d >= rangeStart) occurrences.push({ task: t, date: d, kind: 'preview' });
        d = addDays(d, t.recurrenceDays);
      }
      // A tracked task's full completionHistory — every resolved
      // occurrence, not just the most recent — so a backlog that's been
      // resolved one cycle at a time (see resolveScheduleTask in
      // DataContext) actually shows up as several distinct marks on the
      // calendar rather than only ever the last one. An untracked task
      // has no completionHistory at all, so it falls back to the
      // original single-dot lastCompletedDate behavior unchanged.
      if (t.trackCompletionHistory && t.completionHistory) {
        for (let i = 0; i < t.completionHistory.length; i++) {
          const entry = t.completionHistory[i];
          if (!t.done && entry.date === effective) continue; // same guard as below
          if (entry.date >= rangeStart && entry.date <= rangeEnd) {
            occurrences.push({ task: t, date: entry.date, kind: entry.outcome, historyIndex: i });
          }
        }
      } else if (
        // The day this task was last completed doesn't otherwise appear
        // anywhere — completing it rolled dueDate/effective past today, so
        // without this the completed day would just show nothing, and
        // completing looked identical to the task silently vanishing.
        // Guarded against equaling `effective` for the (currently
        // unreachable in practice, since completion always rolls strictly
        // past today — see resolveScheduleTask's do/while) case of a
        // hand-edited dueDate landing back on the same day as the last
        // completion, which would otherwise double up as both an 'actual'
        // and a 'completed' entry for one occurrence.
        t.lastCompletedDate &&
        (t.done || t.lastCompletedDate !== effective) &&
        t.lastCompletedDate >= rangeStart &&
        t.lastCompletedDate <= rangeEnd
      ) {
        occurrences.push({ task: t, date: t.lastCompletedDate, kind: 'completed' });
      }
    }
  }
  return occurrences;
}

// The no-active-tank guard lives here, in a wrapper, rather than as an
// early return partway through the component that holds the hooks. The
// old version returned null before two useMemo calls further down —
// a Rules of Hooks violation: the hook count differed between the
// render that hit the guard and the ones that didn't, which React treats
// as an error the first time activeTank flips between missing and
// present while this page is mounted. Splitting it means every hook in
// ScheduleView runs on every render, unconditionally, and activeTank is
// simply never null by the time it gets there (which also removes the
// need for the narrowing the early return used to provide).
export default function Schedule() {
  const { activeTank } = useData();
  if (!activeTank) return null;
  return <ScheduleView activeTank={activeTank} />;
}

function ScheduleView({ activeTank }: { activeTank: Tank }) {
  const {
    addScheduleTask,
    updateScheduleTask,
    deleteScheduleTask,
    completeScheduleTask,
    failScheduleTask,
    editScheduleHistory,
  } = useData();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [historyEdit, setHistoryEdit] = useState<string | null>(null);
  // The reminder whose Complete is waiting on the keep-or-restart choice.
  const [choosingId, setChoosingId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [justLinked, setJustLinked] = useState<string | null>(null);
  const { pendingId: pendingDeleteId, handleClick: handleDeleteClick } = useConfirmDelete();

  const now = new Date();
  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewMonth, setViewMonth] = useState(now.getMonth());
  const [selectedDate, setSelectedDate] = useState(todayIso());
  const dayHeading = useRef<HTMLHeadingElement>(null);

  const tank = activeTank;
  const { schedule } = tank;
  // Computed once, reused everywhere below — a "Built" milestone's date
  // when one exists, tank.startDate otherwise. See scheduleAnchorDate's
  // own comment in schedule.ts for why this isn't just tank.startDate
  // directly anymore.
  const anchorDate = scheduleAnchorDate(tank);

  function handleComplete(task: ScheduleTask, restart?: boolean) {
    if (restart === undefined && restartChoice(task)) {
      setChoosingId(task.id);
      return;
    }
    setChoosingId(null);
    const today = todayIso();
    // Mirrors completeScheduleTask: a backlog completion doesn't link, so
    // the "linked" note below mustn't claim a link that wasn't made.
    const willLink =
      tank.logs.some((l) => toIsoDate(new Date(l.date)) === today) &&
      !isBacklogResolution(task, task.dueDate, today);
    completeScheduleTask(task.id, { restart });
    if (willLink) {
      setJustLinked(task.id);
      setTimeout(() => setJustLinked((cur) => (cur === task.id ? null : cur)), 3500);
    }
  }

  // No justLinked handling here — failing a task didn't actually happen,
  // so there's nothing to attach to today's log.
  function handleFail(task: ScheduleTask) {
    setChoosingId(null);
    failScheduleTask(task.id);
  }

  // Whether a log entry currently carries this task's 🔗 link from its last
  // completion — only used to tell the person, before they confirm a
  // removal, that the link will come off too.
  function logLinkedFor(task: ScheduleTask): boolean {
    return (
      !!task.lastCompletedDate &&
      tank.logs.some(
        (l) =>
          toIsoDate(new Date(l.date)) === task.lastCompletedDate &&
          (l.completedScheduleTaskIds ?? []).includes(task.id)
      )
    );
  }

  // Removing the newest entry puts the reminder back on that date (see
  // lib/scheduleHistory.ts), which is the same day this card is on — so the
  // person lands on the live, completable occurrence right where they were.
  function removeNewestEntry(task: ScheduleTask) {
    setHistoryEdit(null);
    editScheduleHistory(task.id, { kind: 'remove-latest' });
  }

  const active = schedule.filter((t) => !t.done);

  // Every active task's corrected date, computed once here and reused by
  // the overdue banner, the calendar, and the aside below — never each
  // one computing its own copy that could quietly drift from the others.
  const activeWithEffective = active.map((t) => ({ task: t, effective: effectiveDueDate(t, anchorDate) }));
  // One-off tasks dated before the tank's own start, with no honest date
  // to compute — see effectiveDueDate's own comment for why these are
  // deliberately not auto-placed. Surfaced only in the aside.
  const needsNewDate = activeWithEffective.filter((x) => x.effective === null).map((x) => x.task);
  const overdue = activeWithEffective
    .filter((x): x is { task: ScheduleTask; effective: string } => x.effective !== null && daysUntil(x.effective) < 0)
    .sort((a, b) => a.effective.localeCompare(b.effective));

  const grid = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);
  const gridStart = toIsoDate(grid[0]);
  const gridEnd = toIsoDate(grid[41]);

  const occurrencesByDate = useMemo(() => {
    const map = new Map<string, CalendarOccurrence[]>();
    // The whole schedule, not just `active`: a finished recurring series
    // still has its history marks to show (see occurrencesInRange).
    for (const occ of occurrencesInRange(schedule, gridStart, gridEnd, anchorDate)) {
      const list = map.get(occ.date) ?? [];
      list.push(occ);
      map.set(occ.date, list);
    }
    return map;
  }, [schedule, gridStart, gridEnd, anchorDate]);

  const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });

  function changeMonth(delta: number) {
    const d = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
  }

  function jumpTo(dateStr: string) {
    const d = parseIsoDate(dateStr);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
    setSelectedDate(dateStr);
    setShowAdd(false);
    setEditingId(null);
    setHistoryEdit(null);
    setChoosingId(null);
    // On a phone the reminders panel sits below the day it changes, so without
    // this a tap there looks like it did nothing.
    requestAnimationFrame(() => {
      if (dayHeading.current && dayHeading.current.getBoundingClientRect().top < 0) dayHeading.current.scrollIntoView();
    });
  }

  const selectedOccurrences = (occurrencesByDate.get(selectedDate) ?? []).sort((a, b) =>
    a.task.label.localeCompare(b.task.label)
  );
  const selectedLabel = parseIsoDate(selectedDate).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div>
        <h2 className="font-display text-2xl font-semibold">Schedule</h2>
      </div>

      {overdue.length > 0 && (
        <div className="card border-coral/40 p-3 flex flex-wrap items-center gap-2">
          <span className="text-xs font-mono text-coral uppercase tracking-wide shrink-0">
            ⚠ Overdue
          </span>
          {overdue.map(({ task, effective }) => (
            <button
              key={task.id}
              onClick={() => jumpTo(effective)}
              className="pill text-[11px] py-1 px-2 bg-coral/15 text-coral hover:bg-coral/25 transition-colors"
            >
              {task.label} · {formatDue(effective).label}
            </button>
          ))}
        </div>
      )}

      {/* Calendar + day agenda stay the primary, familiar flow; the aside
          alongside is purely supplementary — every active task, regardless
          of what month the calendar happens to be showing, so nothing can
          go unnoticed just because it isn't in the visible range. Found
          necessary directly: a real task sat undiscovered for months
          because nothing outside the current month's grid ever surfaced it. */}
      <div className="grid lg:grid-cols-[1fr_320px] gap-6 items-start">
      <div className="space-y-6">
      {/* Calendar */}
      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-1">
            <button onClick={() => changeMonth(-1)} className="btn-icon" aria-label="Previous month">
              ‹
            </button>
            <p className="font-display text-lg font-semibold w-40 text-center">{monthLabel}</p>
            <button onClick={() => changeMonth(1)} className="btn-icon" aria-label="Next month">
              ›
            </button>
          </div>
          <button onClick={() => jumpTo(todayIso())} className="btn btn-ghost text-xs py-1.5 px-3">
            Today
          </button>
        </div>

        <div className="grid grid-cols-7 gap-1 mb-1">
          {WEEKDAY_LABELS.map((w, i) => (
            <p
              key={i}
              className="text-center text-[10px] font-mono uppercase tracking-wide text-foam-dim/60 py-1"
            >
              {w}
            </p>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1">
          {grid.map((d) => {
            const dateStr = toIsoDate(d);
            const inMonth = d.getMonth() === viewMonth;
            const isToday = dateStr === todayIso();
            const isSelected = dateStr === selectedDate;
            const isStartDate = !!tank.startDate && dateStr === tank.startDate;
            const dayOccurrences = occurrencesByDate.get(dateStr) ?? [];
            const shown = dayOccurrences.slice(0, 3);
            const overflow = dayOccurrences.length - shown.length;

            return (
              <button
                key={dateStr}
                onClick={() => {
                  setSelectedDate(dateStr);
                  setShowAdd(false);
                  setEditingId(null);
                  setHistoryEdit(null);
                  setChoosingId(null);
                }}
                className={`relative min-h-16 sm:min-h-20 rounded-md border p-1.5 text-left transition-colors flex flex-col gap-1 ${
                  isSelected
                    ? 'border-amber bg-amber/10'
                    : isToday
                    ? 'border-amber/50 bg-deepwater-2'
                    : 'border-moss/15 hover:border-moss/40 bg-deepwater-2/50'
                } ${!inMonth ? 'opacity-35' : ''}`}
              >
                {/* A corner overlay, not a third row in the cell's own
                    flex column — the cell is already tight at min-h-16 on
                    mobile with the day number and occurrence dots; a solid,
                    bolder pill riding outside the normal flow reads clearly
                    at a glance without competing for that limited space or
                    risking overflow. Solid fill rather than the subtle
                    translucent pill treatment used elsewhere on purpose —
                    this one specific day is meant to stand out, not blend
                    in the way an ordinary status pill would. */}
                {isStartDate && (
                  <span
                    title="Tank start date"
                    className="absolute -top-1.5 -right-1.5 pill text-[9px] leading-none py-0.5 px-1.5 bg-amber text-deepwater font-bold shadow-sm"
                  >
                    🌊 Start
                  </span>
                )}
                <span
                  className={`text-xs font-mono ${isToday ? 'text-amber font-bold' : 'text-foam-dim'}`}
                >
                  {d.getDate()}
                </span>
                <div className="flex flex-wrap gap-0.5">
                  {shown.map((occ, i) =>
                    occ.kind === 'completed' || occ.kind === 'failed' ? (
                      // Icon badge, not a plain dot — a resolved tracked
                      // occurrence gets an actual check or X, legible at
                      // a glance rather than just "something happened,
                      // check the tooltip." See the design exploration:
                      // this was the recommended option over a bigger
                      // dot, a corner flag, or a ring, specifically
                      // because every other shape on this calendar
                      // already means something else.
                      <span
                        key={`${occ.task.id}-${i}`}
                        title={`${occ.task.label} (${occ.kind === 'completed' ? 'completed' : 'failed'})`}
                        className={`w-3 h-3 rounded-full inline-flex items-center justify-center text-[7px] leading-none font-bold text-foam ${
                          occ.kind === 'completed' ? 'bg-moss' : 'bg-coral'
                        }`}
                      >
                        {occ.kind === 'completed' ? '✓' : '✕'}
                      </span>
                    ) : (
                      <span
                        key={`${occ.task.id}-${i}`}
                        className={
                          occ.kind === 'actual'
                            ? `w-1.5 h-1.5 rounded-full ${DOT_CLASSES[formatDue(occ.date).tone]}`
                            : 'w-1.5 h-1.5 rounded-full border border-moss-light bg-transparent'
                        }
                        title={occ.kind === 'actual' ? occ.task.label : `${occ.task.label} (upcoming)`}
                      />
                    )
                  )}
                  {overflow > 0 && (
                    <span className="text-[9px] text-foam-dim leading-none">+{overflow}</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        <p className="text-[11px] text-foam-dim/60 mt-3 flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-sand inline-block" /> due
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full border border-moss-light inline-block" /> upcoming
            recurrence (preview)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-3 h-3 rounded-full bg-moss inline-flex items-center justify-center text-[6px] text-foam font-bold">
              ✓
            </span>{' '}
            completed
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-3 h-3 rounded-full bg-coral inline-flex items-center justify-center text-[6px] text-foam font-bold">
              ✕
            </span>{' '}
            failed
          </span>
        </p>
      </div>

      {/* Selected day agenda */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 ref={dayHeading} className="font-display text-lg font-semibold scroll-mt-4">
            {selectedLabel}
          </h3>
          {!showAdd && (
            <button
              onClick={() => {
                setShowAdd(true);
                setEditingId(null);
              }}
              className="btn btn-secondary text-xs py-1.5 px-3"
            >
              + New reminder
            </button>
          )}
        </div>

        {showAdd && (
          <TaskForm
            defaultDueDate={selectedDate}
            onSave={(t) => {
              addScheduleTask(t);
              setShowAdd(false);
            }}
            onCancel={() => setShowAdd(false)}
          />
        )}

        {selectedOccurrences.length === 0 && !showAdd && (
          <div className="card border-dashed p-6 text-center">
            <p className="text-foam-dim text-sm">Nothing due this day.</p>
          </div>
        )}

        <ul className="space-y-2">
          {selectedOccurrences.map((occ) => {
            const task = occ.task;

            // A recurring task's own last completion, surfaced on the day
            // it actually happened — see occurrencesInRange's comment for
            // why this exists at all. Read-only, like the preview case
            // below: the real occurrence to act on is elsewhere now (its
            // dueDate already rolled forward), not this day.
            if (occ.kind === 'completed' || occ.kind === 'failed') {
              const isFail = occ.kind === 'failed';
              const next = effectiveDueDate(task, anchorDate);
              // Still behind: the next one to answer is already in the past,
              // so it gets a link there instead of "next due 3d overdue".
              const behind = !!task.trackCompletionHistory && !!next && daysUntil(next) < 0;
              const editKey = historyKey(task.id, occ.historyIndex);
              const editingThis = historyEdit === editKey;
              return (
                <li
                  key={`${task.id}-${occ.kind}-${occ.historyIndex ?? 'mark'}`}
                  className={`card p-3 ${editingThis ? '' : 'opacity-70'}`}
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={isFail ? 'text-coral text-sm' : 'text-moss text-sm'}>
                      {isFail ? '✕' : '✓'}
                    </span>
                    <p className={`text-sm text-foam-dim ${isFail ? '' : 'line-through'}`}>{task.label}</p>
                    <span
                      className={`pill text-[11px] py-0.5 px-2 ${
                        isFail ? 'bg-coral/15 text-coral' : 'bg-moss/15 text-foam-dim'
                      }`}
                    >
                      {isFail ? 'marked failed this day' : 'done this day'}
                    </span>
                    {/* Only reachable here now, not on the 'actual' card below —
                        a recurring task's occurrence has already rolled forward
                        by the time this note would render, so this was
                        previously dead code there (see handleComplete: the
                        state update and this note land in the same render,
                        but by then the occurrence for `today` isn't `actual`
                        anymore, it's this 'completed' entry). Never shown for
                        a fail — failing didn't actually happen. */}
                    {!isFail && justLinked === task.id && (
                      <span className="text-[11px] text-moss-light">🔗 linked to today's log</span>
                    )}
                    {/* History used to be permanent. The pencil opens an inline
                        panel to flip this result or take it back — see
                        lib/scheduleHistory.ts for exactly what each edit does. */}
                    <button
                      type="button"
                      onClick={() => setHistoryEdit(editingThis ? null : editKey)}
                      className="btn-icon ml-auto"
                      aria-label="Edit history entry"
                      aria-expanded={editingThis}
                    >
                      ✎
                    </button>
                  </div>
                  {task.done ? (
                    <p className="text-[11px] text-foam-dim/50 mt-1.5">
                      That was the last one — this series is finished.
                    </p>
                  ) : behind ? (
                    <button
                      type="button"
                      onClick={() => jumpTo(next)}
                      className="text-[11px] text-amber hover:underline mt-1.5"
                    >
                      Next to answer: {shortDate(next)} →
                    </button>
                  ) : (
                    next && (
                      <p className="text-[11px] text-foam-dim/50 mt-1.5">
                        Next due{' '}
                        {(() => {
                          const due = formatDue(next);
                          if (due.tone === 'today') return 'today';
                          return due.tone === 'later'
                            ? parseIsoDate(next).toLocaleDateString()
                            : due.label.toLowerCase();
                        })()}
                        .
                      </p>
                    )
                  )}
                  {editingThis &&
                    (occ.historyIndex !== undefined ? (
                      <HistoryEditPanel
                        task={task}
                        index={occ.historyIndex}
                        removing={pendingDeleteId === `hist:${editKey}`}
                        logLinked={logLinkedFor(task)}
                        onSetOutcome={(outcome) =>
                          editScheduleHistory(task.id, { kind: 'set-outcome', index: occ.historyIndex!, outcome })
                        }
                        onRemove={() => handleDeleteClick(`hist:${editKey}`, () => removeNewestEntry(task))}
                        onGoToNewest={() => {
                          const h = task.completionHistory ?? [];
                          jumpTo(h[h.length - 1].date);
                          // Open it too: it can be on this same day, where the
                          // jump alone would look like nothing happened.
                          setHistoryEdit(historyKey(task.id, h.length - 1));
                        }}
                      />
                    ) : (
                      <ClearMarkPanel
                        removing={pendingDeleteId === `hist:${editKey}`}
                        logLinked={logLinkedFor(task)}
                        onClear={() =>
                          handleDeleteClick(`hist:${editKey}`, () => {
                            setHistoryEdit(null);
                            editScheduleHistory(task.id, { kind: 'clear-mark' });
                          })
                        }
                      />
                    ))}
                </li>
              );
            }

            // Projected future occurrence, not the task's actual current
            // dueDate — nothing to complete/edit/delete against this
            // specific date, since only the real occurrence carries state.
            if (occ.kind === 'preview') {
              return (
                <li
                  key={`${task.id}-preview`}
                  className="card border-dashed border-moss/25 p-3 opacity-80"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-sand text-sm">↻</span>
                    <p className="text-sm text-foam-dim">{task.label}</p>
                    <span className="pill text-[11px] py-0.5 px-2 bg-moss/10 text-foam-dim/70">
                      upcoming · every {task.recurrenceDays}d
                    </span>
                  </div>
                  <p className="text-[11px] text-foam-dim/50 mt-1.5">
                    Preview only — becomes actionable once it's actually due, on{' '}
                    {(() => {
                      // The real, current occurrence's corrected date, not
                      // task.dueDate directly — this preview is a future
                      // instance beyond that one, and the caption is
                      // specifically about when the actionable one lands.
                      const actualDue = effectiveDueDate(task, anchorDate)!;
                      const due = formatDue(actualDue);
                      return due.tone === 'later' ? parseIsoDate(actualDue).toLocaleDateString() : due.label.toLowerCase();
                    })()}
                    {task.endDate ? ` (series ends ${parseIsoDate(task.endDate).toLocaleDateString()})` : ''}
                    .
                  </p>
                </li>
              );
            }

            if (editingId === task.id) {
              return (
                <li key={task.id}>
                  <TaskForm
                    initial={task}
                    onSave={(t) => {
                      updateScheduleTask(t);
                      setEditingId(null);
                    }}
                    onCancel={() => setEditingId(null)}
                  />
                </li>
              );
            }

            const due = formatDue(occ.date);
            const deleting = pendingDeleteId === task.id;
            const tracked = !!task.trackCompletionHistory && !!task.recurrenceDays;
            const missed = tracked ? missedCycleCount(task) : 0;
            // The newest entry can share this occurrence's date (a due date
            // edited back by hand). The calendar doesn't draw a second
            // mark for it, so its pencil is surfaced here instead.
            const newestIdx = (task.completionHistory?.length ?? 0) - 1;
            const hiddenNewest =
              tracked && newestIdx >= 0 && task.completionHistory![newestIdx].date === occ.date ? newestIdx : undefined;
            const hiddenKey = hiddenNewest !== undefined ? historyKey(task.id, hiddenNewest) : null;
            const choice = choosingId === task.id ? restartChoice(task) : null;
            const hiddenOpen = hiddenKey !== null && historyEdit === hiddenKey;

            return (
              <li key={task.id} className="card p-4">
                <div className="flex items-start gap-3">
                  {/* v2.5: a solid-moss rectangular button, not the
                      round amber-bordered circle used everywhere else on
                      this page — a deliberate new look for this update
                      rather than matching the older convention, so it
                      reads as one pair with the Fail button beside it. */}
                  <button
                    onClick={() => handleComplete(task)}
                    className="btn btn-secondary shrink-0 text-xs py-1.5 px-3"
                  >
                    ✓ Complete
                  </button>
                  {tracked && (
                    <button
                      onClick={() => handleFail(task)}
                      className="btn btn-outline-danger shrink-0 text-xs py-1.5 px-3"
                    >
                      ✕ Fail
                    </button>
                  )}

                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium text-foam">{task.label}</p>
                      <span className={`pill text-[11px] py-0.5 px-2 ${TONE_CLASSES[due.tone]}`}>
                        {due.label}
                      </span>
                      {task.recurrenceDays && (
                        <span className="pill text-[11px] py-0.5 px-2 bg-moss/15 text-foam-dim">
                          ↻ every {task.recurrenceDays}d
                        </span>
                      )}
                      {missed > 1 && (
                        <span
                          title="Each Complete or Fail only answers one — click answers the oldest first."
                          className="pill text-[11px] py-0.5 px-2 bg-amber/15 text-amber"
                        >
                          ⚠ {missed} {task.onMissedCycle === 'staysDue' ? 'to answer' : 'missed cycles'}
                        </span>
                      )}
                      {task.endDate && (
                        <span className="pill text-[11px] py-0.5 px-2 bg-moss/15 text-foam-dim">
                          {isLastOccurrenceRun(task)
                            ? "⏱ last one, open until it's done"
                            : `⏱ ends ${parseIsoDate(task.endDate).toLocaleDateString()}`}
                        </span>
                      )}
                      {/* justLinked's note used to be here, but this card is
                          the occurrence's *next* due date by the time a
                          completion has happened — see the 'completed'
                          branch above, where the note is actually reachable
                          for a recurring task. A completed one-off has no
                          occurrence card at all, so its note shows in the
                          aside's Completed section instead. */}
                    </div>
                    {task.detail && (
                      <p className="text-xs text-foam-dim mt-1.5 leading-relaxed">{task.detail}</p>
                    )}
                    {task.lastCompletedDate && (
                      <p className="text-[11px] text-foam-dim/60 mt-1">
                        Last done {parseIsoDate(task.lastCompletedDate).toLocaleDateString()}
                      </p>
                    )}
                    {hiddenKey !== null && hiddenNewest !== undefined && (
                      <p className="text-[11px] text-foam-dim/70 mt-1 flex items-center gap-1.5">
                        {task.completionHistory![hiddenNewest].outcome === 'failed' ? '✕ Marked failed' : '✓ Marked done'}{' '}
                        for this date.
                        <button
                          type="button"
                          onClick={() => setHistoryEdit(hiddenOpen ? null : hiddenKey)}
                          className="btn-icon"
                          aria-label="Edit history entry"
                          aria-expanded={hiddenOpen}
                        >
                          ✎
                        </button>
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button onClick={() => setEditingId(task.id)} className="btn-icon" aria-label="Edit">
                      ✎
                    </button>
                    <button
                      onClick={() => handleDeleteClick(task.id, () => deleteScheduleTask(task.id))}
                      className={`btn-icon danger ${deleting ? 'text-coral' : ''}`}
                      aria-label={deleting ? 'Confirm delete' : 'Delete'}
                    >
                      {deleting ? 'Confirm?' : '✕'}
                    </button>
                  </div>
                </div>
                {choice && (
                  <div className="mt-3 pt-3 border-t border-moss/15 space-y-2">
                    <p className="text-sm text-foam">Made up late. When should the next one be?</p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handleComplete(task, false)}
                        className="btn btn-secondary text-xs py-1.5 px-3"
                      >
                        Keep the schedule (next: {shortDate(choice.keepNext)})
                      </button>
                      <button
                        type="button"
                        onClick={() => handleComplete(task, true)}
                        className="btn btn-ghost text-xs py-1.5 px-3"
                      >
                        Restart from {occ.date === todayIso() ? 'today' : shortDate(occ.date)} (next:{' '}
                        {shortDate(choice.restartNext)}
                        {choice.restartEnd ? `, series now ends ${shortDate(choice.restartEnd)}` : ''})
                      </button>
                      <button
                        type="button"
                        onClick={() => setChoosingId(null)}
                        className="btn btn-ghost text-xs py-1.5 px-3"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {hiddenOpen && hiddenNewest !== undefined && hiddenKey !== null && (
                  <HistoryEditPanel
                    task={task}
                    index={hiddenNewest}
                    removing={pendingDeleteId === `hist:${hiddenKey}`}
                    logLinked={logLinkedFor(task)}
                    onSetOutcome={(outcome) =>
                      editScheduleHistory(task.id, { kind: 'set-outcome', index: hiddenNewest, outcome })
                    }
                    onRemove={() => handleDeleteClick(`hist:${hiddenKey}`, () => removeNewestEntry(task))}
                    onGoToNewest={() => undefined}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </div>
      </div>{/* close main column */}

      <aside className="card p-4 space-y-3">
        <p className="field-label">All reminders</p>
        {active.length === 0 && <p className="text-xs text-foam-dim/60">Nothing scheduled yet.</p>}
        <ul className="space-y-1.5">
          {activeWithEffective
            .filter((x): x is { task: ScheduleTask; effective: string } => x.effective !== null)
            .sort((a, b) => a.effective.localeCompare(b.effective))
            .map(({ task, effective }) => {
              const due = formatDue(effective);
              return (
                <li key={task.id}>
                  <button
                    onClick={() => jumpTo(effective)}
                    className="w-full text-left rounded-md border border-moss/15 hover:border-moss/40 bg-deepwater-2/50 p-2 transition-colors"
                  >
                    <p className="text-xs text-foam truncate">{task.label}</p>
                    <div className="flex items-center gap-1 mt-1 flex-wrap">
                      <span className={`pill text-[10px] py-0.5 px-1.5 ${TONE_CLASSES[due.tone]}`}>
                        {due.label}
                      </span>
                      {task.recurrenceDays && (
                        <span className="pill text-[10px] py-0.5 px-1.5 bg-moss/15 text-foam-dim">
                          ↻ every {task.recurrenceDays}d
                        </span>
                      )}
                    </div>
                  </button>
                </li>
              );
            })}
        </ul>

        {needsNewDate.length > 0 && (
          <div className="pt-3 border-t border-amber/20 space-y-2">
            <p className="text-[11px] font-mono uppercase tracking-wide text-amber">
              ⚠ Needs a new date
            </p>
            {needsNewDate.map((task) => (
              <button
                key={task.id}
                onClick={() => jumpTo(task.dueDate)}
                className="w-full text-left rounded-md border border-amber/30 bg-amber/5 p-2 hover:border-amber/50 transition-colors"
              >
                <p className="text-xs text-foam truncate">{task.label}</p>
                <p className="text-[10px] text-amber/80 mt-0.5">
                  Dated before the tank's own start — tap to jump there and pick a real date.
                </p>
              </button>
            ))}
          </div>
        )}

        <CompletedReminders
          schedule={schedule}
          linkedId={justLinked}
          pendingDeleteId={pendingDeleteId}
          onJump={jumpTo}
          onDelete={(id) => handleDeleteClick(id, () => deleteScheduleTask(id))}
        />
      </aside>
      </div>{/* close grid */}
    </div>
  );
}

// Inline panel under a tracked history entry on its day card. Flip the result
// either way; remove only when it's the newest entry (an undo is only
// well-defined for the latest click — the rules and the reasons are in
// lib/scheduleHistory.ts). For an older entry the remove control is replaced
// by a pointer to the newest one, since removing newest-first is how you get
// back to it.
function HistoryEditPanel({
  task,
  index,
  removing,
  logLinked,
  onSetOutcome,
  onRemove,
  onGoToNewest,
}: {
  task: ScheduleTask;
  index: number;
  removing: boolean;
  logLinked: boolean;
  onSetOutcome: (outcome: 'completed' | 'failed') => void;
  onRemove: () => void;
  onGoToNewest: () => void;
}) {
  const history = task.completionHistory ?? [];
  const entry = history[index];
  if (!entry) return null;
  const newest = history[history.length - 1];
  const isNewest = index === history.length - 1;
  const when = parseIsoDate(entry.date).toLocaleDateString();

  const without = isNewest ? applyScheduleHistoryEdit(task, [], { kind: 'remove-latest' }, todayIso())?.task : undefined;
  // Not when an earlier day of the same daily run is already completed.
  const reopens = !!without && !without.done && without.dueDate === entry.date;
  const effects = [reopens ? `puts the reminder back to being due on ${when}` : 'takes this result out of the history'];
  if (task.done && without && !without.done) effects.push('reopens the series');
  if (entry.shiftedDays) effects.push('undoes the restarted schedule');
  if (logLinked && entry.outcome === 'completed') effects.push("unlinks it from that day's log");
  const removeNote = `Removing this entry ${effects.join(', ').replace(/, ([^,]*)$/, ' and $1')}.`;

  return (
    <div className="mt-3 pt-3 border-t border-moss/15 space-y-3">
      <div>
        <p className="field-label">Result for {when}</p>
        <div className="flex gap-2">
          <button
            type="button"
            aria-pressed={entry.outcome === 'completed'}
            onClick={() => onSetOutcome('completed')}
            className={`btn text-xs py-1.5 px-3 ${entry.outcome === 'completed' ? 'btn-secondary' : 'btn-ghost'}`}
          >
            ✓ Completed
          </button>
          <button
            type="button"
            aria-pressed={entry.outcome === 'failed'}
            onClick={() => onSetOutcome('failed')}
            className={`btn text-xs py-1.5 px-3 ${entry.outcome === 'failed' ? 'btn-outline-danger' : 'btn-ghost'}`}
          >
            ✕ Failed
          </button>
        </div>
        {isNewest && task.onMissedCycle === 'staysDue' && (
          <p className="text-[11px] text-foam-dim/60 mt-1.5">
            This reminder asks again daily after a miss, so changing its newest result also moves its due date to match.
          </p>
        )}
      </div>
      <div>
        {isNewest ? (
          <>
            <button type="button" onClick={onRemove} className="btn btn-outline-danger text-xs py-1.5 px-3">
              {removing ? 'Confirm?' : 'Remove this entry'}
            </button>
            <p className="text-[11px] text-foam-dim/60 mt-1.5">{removeNote}</p>
          </>
        ) : (
          <>
            <p className="text-[11px] text-foam-dim/60">
              Only the newest entry can be removed — remove the newer ones first.
            </p>
            <button type="button" onClick={onGoToNewest} className="btn btn-ghost text-xs py-1 px-2 mt-1">
              Go to the newest entry ({parseIsoDate(newest.date).toLocaleDateString()})
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// A reminder that doesn't track history only ever has the one
// lastCompletedDate mark, so there's no result to flip and nothing to step
// back through — clearing the mark is the only edit, and the due date stays
// put (where it was before the completion rolled it forward was never kept).
function ClearMarkPanel({
  removing,
  logLinked,
  onClear,
}: {
  removing: boolean;
  logLinked: boolean;
  onClear: () => void;
}) {
  return (
    <div className="mt-3 pt-3 border-t border-moss/15 space-y-2">
      <p className="text-[11px] text-foam-dim/60">
        This reminder doesn't track completion history, so there's only this one mark. Turn on "Track completion
        history" in its edit form to keep a full history you can edit.
      </p>
      <button type="button" onClick={onClear} className="btn btn-outline-danger text-xs py-1.5 px-3">
        {removing ? 'Confirm?' : 'Clear this mark'}
      </button>
      <p className="text-[11px] text-foam-dim/60">
        The due date stays where it is{logLinked ? ", and the link to that day's log comes off" : ''}.
      </p>
    </div>
  );
}

function TaskForm({
  initial,
  defaultDueDate,
  onSave,
  onCancel,
}: {
  initial?: ScheduleTask;
  defaultDueDate?: string;
  onSave: (task: ScheduleTask) => void;
  onCancel: () => void;
}) {
  const isRecurring = initial?.recurrenceDays !== undefined;
  const matchingPreset = RECURRENCE_PRESETS.find((p) => p.days === (initial?.recurrenceDays ?? null));

  const [label, setLabel] = useState(initial?.label ?? '');
  const [detail, setDetail] = useState(initial?.detail ?? '');
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? defaultDueDate ?? todayIso());
  const [endDate, setEndDate] = useState(initial?.endDate ?? '');
  const [presetLabel, setPresetLabel] = useState(
    matchingPreset?.label ?? (isRecurring ? 'Custom…' : 'One-off (no repeat)')
  );
  const [customDays, setCustomDays] = useState(
    isRecurring && !matchingPreset ? String(initial?.recurrenceDays) : ''
  );
  const [trackCompletionHistory, setTrackCompletionHistory] = useState(
    initial?.trackCompletionHistory ?? false
  );
  const [onMissedCycle, setOnMissedCycle] = useState<'moveOn' | 'staysDue'>(
    initial?.onMissedCycle ?? 'moveOn'
  );
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const preset = RECURRENCE_PRESETS.find((p) => p.label === presetLabel)!;
  const recurrenceDays =
    preset.days === null ? undefined : preset.days === -1 ? Number(customDays) || undefined : preset.days;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!label.trim() || !dueDate) return;
    // A missed last occurrence is legitimately due past the end date.
    const inLastRun = !!initial && isLastOccurrenceRun(initial) && dueDate === initial.dueDate && endDate === initial.endDate;
    if (recurrenceDays && endDate && endDate < dueDate && !(inLastRun && trackCompletionHistory && onMissedCycle === 'staysDue')) {
      setToastMessage("End date can't be before the next due date.");
      return;
    }
    // A daily run in progress carries on only if nothing it depends on changed.
    // Leaving "stay due" partway through goes back to the regular date, so the
    // in-between day doesn't become the new pattern.
    const regular = initial?.nextRegularDate;
    const dateAndPatternKept = dueDate === initial?.dueDate && recurrenceDays === initial?.recurrenceDays;
    const stillStaysDue = trackCompletionHistory && onMissedCycle === 'staysDue';
    const leavesRun = !!regular && dateAndPatternKept && !stillStaysDue && !(endDate && regular > endDate);
    onSave({
      id: initial?.id ?? crypto.randomUUID(),
      label: label.trim(),
      detail: detail.trim() || undefined,
      dueDate: leavesRun ? regular : dueDate,
      nextRegularDate: dateAndPatternKept && stillStaysDue ? regular : undefined,
      recurrenceDays,
      // endDate only means anything for a recurring series — drop it if
      // the task isn't (or is no longer) recurring, so switching a task
      // back to one-off doesn't leave a dangling, meaningless end date.
      endDate: recurrenceDays && endDate ? endDate : undefined,
      done: initial?.done,
      lastCompletedDate: initial?.lastCompletedDate,
      // trackCompletionHistory/onMissedCycle only mean anything for a
      // recurring task — dropped alongside endDate above if the task
      // isn't (or is no longer) recurring, same reasoning. completionHistory
      // itself is never editable here; it's only ever written by
      // resolveScheduleTask, so it's simply carried forward untouched.
      trackCompletionHistory: recurrenceDays ? trackCompletionHistory : undefined,
      onMissedCycle: recurrenceDays && trackCompletionHistory ? onMissedCycle : undefined,
      completionHistory: initial?.completionHistory,
    });
  }

  return (
    <>
    <form onSubmit={submit} className="card border-amber/40 p-4 space-y-3">
      <div>
        <p className="field-label">Reminder</p>
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          className="field"
          placeholder="e.g. Water change, Dose Bacter AE, Feed"
          required
        />
      </div>
      <div>
        <p className="field-label">Detail (optional)</p>
        <input
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          className="field"
          placeholder="Amounts, notes, anything worth remembering"
        />
      </div>
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex-1">
          <p className="field-label">{recurrenceDays ? 'Next due' : 'Due date'}</p>
          <input
            type="date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            className="field"
            required
          />
        </div>
        <div className="flex-1">
          <p className="field-label">Repeats</p>
          <select value={presetLabel} onChange={(e) => setPresetLabel(e.target.value)} className="field">
            {RECURRENCE_PRESETS.map((p) => (
              <option key={p.label} value={p.label}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        {preset.days === -1 && (
          <div className="flex-1">
            <p className="field-label">Every N days</p>
            <input
              type="number"
              min={1}
              value={customDays}
              onChange={(e) => setCustomDays(e.target.value)}
              className="field"
              placeholder="e.g. 10"
              required
            />
          </div>
        )}
      </div>
      {recurrenceDays && (
        <div>
          <p className="field-label">Ends on (optional)</p>
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            min={initial && isLastOccurrenceRun(initial) ? undefined : dueDate}
            className="field sm:w-56"
          />
          <p className="text-[11px] text-foam-dim/60 mt-1">
            Leave blank to repeat indefinitely. Once set, the series retires itself the first
            time completing it would roll past this date.
          </p>
        </div>
      )}
      {recurrenceDays && (
        <div className="space-y-2 pt-1 border-t border-moss/15">
          <label className="flex items-center gap-2 pt-2">
            <input
              type="checkbox"
              checked={trackCompletionHistory}
              onChange={(e) => setTrackCompletionHistory(e.target.checked)}
              className="accent-amber"
            />
            <span className="text-sm text-foam">Track completion history</span>
          </label>
          <p className="text-[11px] text-foam-dim/60">
            Adds a Fail option alongside Complete, and marks each resolved occurrence with a
            check or an X on the calendar instead of just rolling the due date forward silently.
          </p>
          {trackCompletionHistory && (
            <div className="pt-1">
              <p className="field-label">When a cycle is missed</p>
              <select
                value={onMissedCycle}
                onChange={(e) => setOnMissedCycle(e.target.value as 'moveOn' | 'staysDue')}
                className="field sm:w-72"
              >
                <option value="moveOn">Move on — it can't be made up (e.g. daily misting)</option>
                <option value="staysDue">Stay due — remind me every day until I do it (e.g. water change)</option>
              </select>
              <p className="text-[11px] text-foam-dim/60 mt-1">
                Only changes what Fail does. Either way the regular schedule carries on. "Stay due"
                also asks again each day until you complete it or the next regular one arrives. If the
                last one is missed, it keeps asking past the end date until it's done.
              </p>
            </div>
          )}
        </div>
      )}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-secondary">
          {initial ? 'Save' : 'Add reminder'}
        </button>
        <button type="button" onClick={onCancel} className="btn btn-ghost">
          Cancel
        </button>
      </div>
    </form>
    <Toast message={toastMessage} onDismiss={() => setToastMessage(null)} />
    </>
  );
}