import type { LogEntry, ScheduleCompletionEntry, ScheduleTask } from '../types';
import { addDays, parseIsoDate, toIsoDate } from './date';

// Editing a tracked reminder's completion history after the fact. History
// used to be write-only: resolveScheduleTask appended an entry per Complete
// or Fail click and nothing could ever change or take one back, so a
// mis-click (or a series whose end date was set too far out and then got
// filled in by accident) was permanent. These are the three edits the
// Schedule page's pencil offers, kept as one pure function so the rules
// can be exercised without the UI.
//
// The shape of the rules, and why:
//
//   - Only the NEWEST entry can be removed. Removing is a real undo — it
//     puts the reminder back to being due on that entry's date, because
//     resolving it is what rolled dueDate forward in the first place — and
//     an undo is only well-defined for the most recent click. Anything
//     older would have to leave the newer entries describing a due date
//     that no longer lines up with them. Getting further back is a matter
//     of removing newest-first, which is short in practice: the realistic
//     case is a series whose end date overshot and got filled in by
//     accident.
//
//   - Flipping an entry's outcome (completed <-> failed) changes only that
//     entry, with ONE exception: the newest entry of a 'staysDue' task.
//     There the outcome decided what happened to dueDate (a Fail starts or
//     continues the daily run, a Complete ends it), so flipping the newest
//     entry replays it with the other outcome. Older entries never need
//     this: later entries have already played out on top of them.
//
//   - A reminder that doesn't track history has no entries to step
//     through, only the one lastCompletedDate mark; the only edit for that
//     is clearing it, and its due date stays where it is (the date it was
//     on before the completion rolled it forward was never kept).
//
// `lastCompletedDate` is the day the Complete was CLICKED, not the
// occurrence's own date (those are almost always the same day, but not
// when a backlog is being resolved). History entries only keep the
// occurrence date, so when a removal or flip has to fall back to an
// earlier completion, the entry's date is the best the data can say.

// --- Resolving a tracked occurrence ---
//
// 'moveOn' rolls one cycle forward whatever the outcome. 'staysDue' does the
// same for the regular pattern, but a Fail also starts a daily run: the
// reminder comes back the next day, and the next, until it's completed or the
// next regular occurrence arrives. While a run is active `nextRegularDate`
// holds that regular date and dueDate walks towards it a day at a time.
//
// An end date stops new occurrences, not a missed last one: with no regular
// occurrence left to take over, its run carries on past the end date, and only
// a Complete finishes the series. nextRegularDate then falls after endDate,
// which is what marks the run as the last one's.

function daysBetween(from: string, to: string): number {
  return Math.round((parseIsoDate(to).getTime() - parseIsoDate(from).getTime()) / 86_400_000);
}

// The regular date a run at `day` leads up to; for a day that isn't in a run,
// simply the next one in the pattern.
function regularAfter(task: ScheduleTask, day: string): string {
  return task.nextRegularDate && task.nextRegularDate > day
    ? task.nextRegularDate
    : addDays(day, task.recurrenceDays!);
}

function moveTo(task: ScheduleTask, dueDate: string, nextRegularDate?: string): ScheduleTask {
  if (task.endDate && dueDate > task.endDate) return { ...task, done: true, nextRegularDate: undefined };
  return { ...task, dueDate, done: undefined, nextRegularDate };
}

export function isLastOccurrenceRun(task: ScheduleTask): boolean {
  return !!task.endDate && !!task.nextRegularDate && task.nextRegularDate > task.endDate;
}

function afterStaysDueFail(task: ScheduleTask, today: string): ScheduleTask {
  let regular = regularAfter(task, task.dueDate);
  const nextDay = addDays(task.dueDate, 1);
  if (task.endDate && regular > task.endDate) {
    // The last occurrence. After more than a cycle away, ask about today
    // rather than every day since, like the skip below.
    const dueDate = addDays(nextDay, task.recurrenceDays!) <= today ? today : nextDay;
    // Kept ahead of dueDate so the pattern still lines up if the end date is
    // extended later.
    while (regular <= dueDate) regular = addDays(regular, task.recurrenceDays!);
    return { ...task, dueDate, done: undefined, nextRegularDate: regular };
  }
  // A daily reminder has no days between occurrences to run through. And when
  // someone has been away so long that a whole further cycle has gone by too,
  // the old run is over: go to the regular date instead of asking about every
  // single day since. Nothing is marked for the days passed over.
  if (nextDay >= regular || addDays(regular, task.recurrenceDays!) <= today) return moveTo(task, regular);
  return moveTo(task, nextDay, regular);
}

// The choice offered when completing during a daily run, or null when there is
// nothing to choose: not in a run, or no regular occurrence left before the
// series ends.
export function restartChoice(
  task: ScheduleTask
): { keepNext: string; restartNext: string; shiftedDays: number; restartEnd?: string } | null {
  if (!task.trackCompletionHistory || !task.recurrenceDays || task.onMissedCycle !== 'staysDue') return null;
  const regular = task.nextRegularDate;
  if (!regular || regular <= task.dueDate || (task.endDate && regular > task.endDate)) return null;
  const restartNext = addDays(task.dueDate, task.recurrenceDays);
  const shiftedDays = daysBetween(regular, restartNext);
  if (shiftedDays <= 0) return null;
  return {
    keepNext: regular,
    restartNext,
    shiftedDays,
    restartEnd: task.endDate ? addDays(task.endDate, shiftedDays) : undefined,
  };
}

// Resolves the current occurrence of a tracked recurring task: records it, and
// moves the due date on. Exactly one occurrence per call, oldest first.
// Doesn't touch lastCompletedDate, which depends on when the click happened.
export function resolveTrackedOccurrence(
  task: ScheduleTask,
  outcome: 'completed' | 'failed',
  today: string,
  restart = false
): ScheduleTask {
  const day = task.dueDate;
  const inRun = !!task.nextRegularDate && task.nextRegularDate > day;
  const choice = outcome === 'completed' && restart ? restartChoice(task) : null;
  const entry: ScheduleCompletionEntry = {
    date: day,
    outcome,
    ...(inRun ? { nextRegularDate: task.nextRegularDate } : {}),
    ...(choice ? { shiftedDays: choice.shiftedDays } : {}),
  };
  const recorded: ScheduleTask = { ...task, completionHistory: oneResultPerDay([...(task.completionHistory ?? []), entry]) };
  if (outcome === 'failed' && task.onMissedCycle === 'staysDue') return afterStaysDueFail(recorded, today);
  if (choice) return moveTo({ ...recorded, endDate: choice.restartEnd }, choice.restartNext);
  return moveTo(recorded, regularAfter(task, day));
}

// A stays-due Fail used to leave the due date where it was, so a reminder saved
// back then can still be sitting on a day it already has a Fail for. Carries
// such a reminder on from that Fail.
export function releaseStuckStaysDue(task: ScheduleTask, today: string): ScheduleTask {
  if (!task.trackCompletionHistory || !task.recurrenceDays || task.onMissedCycle !== 'staysDue') return task;
  if (task.done || task.nextRegularDate) return task;
  const newest = task.completionHistory?.[task.completionHistory.length - 1];
  if (!newest || newest.outcome !== 'failed' || newest.date !== task.dueDate) return task;
  return afterStaysDueFail(task, today);
}

// A daily run ends with its first Complete. Editing an earlier day of a run to
// Completed, or removing the day after one, can leave the reminder still asking
// about an occurrence that's already done; this moves it on (or finishes it).
export function settleCompletedRun(task: ScheduleTask): ScheduleTask {
  if (!task.trackCompletionHistory || !task.recurrenceDays || task.onMissedCycle !== 'staysDue') return task;
  if (task.done || !task.nextRegularDate || task.nextRegularDate <= task.dueDate) return task;
  const history = task.completionHistory ?? [];
  // Back through the days of this run to the regular occurrence it started on.
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].outcome === 'completed') {
      return moveTo({ ...task, dueDate: history[history.length - 1].date }, task.nextRegularDate);
    }
    if (!history[i].nextRegularDate) break;
  }
  return task;
}

// A day has one result: the latest answer for it. A stays-due Fail used to add
// another ✕ for the same day on every click, and a due date moved back by hand
// can land on a day that's already answered.
export function oneResultPerDay(history: ScheduleCompletionEntry[]): ScheduleCompletionEntry[] {
  const latest = new Map(history.map((entry, i) => [entry.date, i]));
  return history.filter((entry, i) => latest.get(entry.date) === i);
}

export interface SeriesOccurrence {
  entries: ScheduleCompletionEntry[];
  result: 'onTime' | 'late' | 'missed';
}

// A finished reminder's history as scheduled occurrences, oldest first. The days of a
// daily run (nextRegularDate) belong to the occurrence they follow, and it was
// late when its ✓ came after a ✕. Restarts need nothing extra here, since each
// entry already sits on the date it was due after the shift.
export function seriesOccurrences(task: ScheduleTask): SeriesOccurrence[] {
  const groups: ScheduleCompletionEntry[][] = [];
  (task.completionHistory ?? []).forEach((entry, i) => {
    if (i > 0 && entry.nextRegularDate) groups[groups.length - 1].push(entry);
    else groups.push([entry]);
  });
  return groups.map((entries) => {
    const completed = entries.findIndex((e) => e.outcome === 'completed');
    return { entries, result: completed < 0 ? 'missed' : completed === 0 ? 'onTime' : 'late' };
  });
}

// "1 of 5 on time, 2 late, 2 missed", so the parts add up to the total. On a
// move-on reminder lateness doesn't matter by design, so it just says done.
export function seriesSummary(task: ScheduleTask): string {
  const results = seriesOccurrences(task).map((o) => o.result);
  const count = (result: SeriesOccurrence['result']) => results.filter((r) => r === result).length;
  const late = count('late');
  const missed = count('missed');
  return [
    `${count('onTime')} of ${results.length} ${task.onMissedCycle === 'staysDue' || late ? 'on time' : 'done'}`,
    ...(late ? [`${late} late`] : []),
    ...(missed ? [`${missed} missed`] : []),
  ].join(', ');
}

// The task as it was just before its newest entry was recorded.
function beforeNewestEntry(task: ScheduleTask): ScheduleTask {
  const history = task.completionHistory ?? [];
  const entry = history[history.length - 1];
  return {
    ...task,
    completionHistory: history.slice(0, -1),
    dueDate: entry.date,
    done: undefined,
    nextRegularDate: entry.nextRegularDate,
    endDate: task.endDate && entry.shiftedDays ? addDays(task.endDate, -entry.shiftedDays) : task.endDate,
  };
}

// Whether a Complete on a TRACKED reminder is resolving an occurrence older
// than the day it was clicked on — a backlog completion. A tracked reminder
// that's fallen behind resolves one overdue cycle per click, oldest first,
// so completing "the 31st" on the 6th is a click on the 6th about an
// occurrence on the 31st. The app can't know whether that was physically
// done back then and recorded late, or done today to catch up, and the 🔗
// link asserts "done on this day" — so a backlog completion doesn't link to
// anything rather than guess. Untracked reminders and one-offs don't have
// this problem (a missed cycle is skipped, not resolved late), so they
// never count as backlog and link exactly as before.
export function isBacklogResolution(task: ScheduleTask, occurrenceDate: string, clickDay: string): boolean {
  return !!task.trackCompletionHistory && !!task.recurrenceDays && occurrenceDate < clickDay;
}

// The same question asked after the fact, for the path that links a log
// written AFTER the completion (addLogEntry): was the most recent completion
// of this tracked reminder a backlog one? Its newest 'completed' history
// entry holds the occurrence date, lastCompletedDate holds the click day.
export function lastCompletionWasBacklog(task: ScheduleTask): boolean {
  if (!task.trackCompletionHistory || !task.recurrenceDays || !task.lastCompletedDate) return false;
  const history = task.completionHistory ?? [];
  const i = lastCompletedIndex(history);
  return i >= 0 && history[i].date < task.lastCompletedDate;
}

export type ScheduleHistoryEdit =
  | { kind: 'set-outcome'; index: number; outcome: 'completed' | 'failed' }
  | { kind: 'remove-latest' }
  | { kind: 'clear-mark' };

// Which log entry carries the 🔗 link for this task: completeScheduleTask
// attaches the task id to the log written on the day of the click, and
// addLogEntry's link-forward matches on lastCompletedDate, so both land on
// the log whose local calendar day equals lastCompletedDate.
function unlinkFromLog(logs: LogEntry[], taskId: string, day: string | undefined): LogEntry[] {
  if (!day) return logs;
  const target = logs.find(
    (l) => toIsoDate(new Date(l.date)) === day && (l.completedScheduleTaskIds ?? []).includes(taskId)
  );
  if (!target) return logs;
  return logs.map((l) => {
    if (l.id !== target.id) return l;
    const ids = [...(l.completedScheduleTaskIds ?? [])];
    // One click linked one occurrence of the id; take back exactly one.
    ids.splice(ids.indexOf(taskId), 1);
    const { completedScheduleTaskIds: _old, ...rest } = l;
    return ids.length > 0 ? { ...rest, completedScheduleTaskIds: ids } : rest;
  });
}

function lastCompletedIndex(history: { outcome: 'completed' | 'failed' }[]): number {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].outcome === 'completed') return i;
  }
  return -1;
}

export function applyScheduleHistoryEdit(
  task: ScheduleTask,
  logs: LogEntry[],
  edit: ScheduleHistoryEdit,
  today: string
): { task: ScheduleTask; logs: LogEntry[] } | null {
  if (edit.kind === 'clear-mark') {
    if (!task.lastCompletedDate) return null;
    return {
      task: { ...task, lastCompletedDate: undefined },
      logs: unlinkFromLog(logs, task.id, task.lastCompletedDate),
    };
  }

  const history = task.completionHistory ?? [];
  if (!task.trackCompletionHistory || !task.recurrenceDays || history.length === 0) return null;
  const last = history.length - 1;
  const staysDue = task.onMissedCycle === 'staysDue';

  if (edit.kind === 'remove-latest') {
    const entry = history[last];
    // Puts the reminder back on entry.date, in the daily run it was in if
    // any, and a series that retired on this entry comes back to life, unless
    // an earlier day of that run was already completed.
    const next = settleCompletedRun(beforeNewestEntry(task));
    let nextLogs = logs;

    if (entry.outcome === 'completed') {
      nextLogs = unlinkFromLog(logs, task.id, task.lastCompletedDate);
      const prev = lastCompletedIndex(next.completionHistory ?? []);
      next.lastCompletedDate = prev >= 0 ? next.completionHistory![prev].date : undefined;
    }
    return { task: next, logs: nextLogs };
  }

  // set-outcome
  const entry = history[edit.index];
  if (!entry || entry.outcome === edit.outcome) return null;
  const nextHistory = history.map((e, i) => (i === edit.index ? { ...e, outcome: edit.outcome } : e));
  // A newly completed run keeps the schedule; restarting is only offered on
  // the Complete button itself.
  const next: ScheduleTask = settleCompletedRun(
    edit.index === last && staysDue
      ? resolveTrackedOccurrence(beforeNewestEntry(task), edit.outcome, today)
      : { ...task, completionHistory: nextHistory }
  );
  let nextLogs = logs;

  if (edit.outcome === 'completed') {
    // Gained a completion. Only move "Last done" forward, never back, and
    // never link it to a log: this is a correction after the fact, not a
    // click happening on that day.
    if (!task.lastCompletedDate || task.lastCompletedDate < entry.date) {
      next.lastCompletedDate = entry.date;
    }
  } else if (edit.index === lastCompletedIndex(history)) {
    // Lost the completion that "Last done" and the log link came from.
    nextLogs = unlinkFromLog(logs, task.id, task.lastCompletedDate);
    const prev = lastCompletedIndex(nextHistory);
    next.lastCompletedDate = prev >= 0 ? nextHistory[prev].date : undefined;
  }
  return { task: next, logs: nextLogs };
}