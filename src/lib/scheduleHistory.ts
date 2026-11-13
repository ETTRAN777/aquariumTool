import type { LogEntry, ScheduleTask } from '../types';
import { addDays, toIsoDate } from './date';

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
//     There the outcome decided what happened to dueDate (a stays-due Fail
//     leaves it put, a Complete rolls it forward), so flipping the newest
//     entry has to carry the due date with it or the reminder would read
//     as resolved and still due on the same day. Older entries never need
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
  edit: ScheduleHistoryEdit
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
    const next: ScheduleTask = { ...task, completionHistory: history.slice(0, -1) };
    let nextLogs = logs;

    // A stays-due Fail never moved dueDate, so there is nothing to put
    // back. Every other resolution rolled it forward from entry.date, and
    // a series that retired on this entry (done) comes back to life.
    if (!(entry.outcome === 'failed' && staysDue)) {
      next.dueDate = entry.date;
      next.done = undefined;
    }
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
  const next: ScheduleTask = { ...task, completionHistory: nextHistory };
  let nextLogs = logs;

  if (edit.index === last && staysDue) {
    if (edit.outcome === 'completed') {
      // Was a Fail that left the reminder due; a Complete rolls it on one
      // cycle, retiring the series if that would pass its end date —
      // exactly what resolveScheduleTask does for a tracked Complete.
      const rolled = addDays(entry.date, task.recurrenceDays);
      if (task.endDate && rolled > task.endDate) next.done = true;
      else next.dueDate = rolled;
    } else {
      // Was a Complete that rolled the reminder on; a stays-due Fail puts
      // it back to being due on the occurrence it was for.
      next.dueDate = entry.date;
      next.done = undefined;
    }
  }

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