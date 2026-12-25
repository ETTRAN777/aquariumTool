import { useState } from 'react';
import type { ScheduleCompletionEntry, ScheduleTask } from '../types';
import { addDays, parseIsoDate, todayIso } from '../lib/date';
import { seriesOccurrences, seriesSummary, type SeriesOccurrence } from '../lib/scheduleHistory';

// The reminders aside's Completed section: finished reminders only, tracked
// ones with their results underneath. One without a history (a one-off, or a
// series that wasn't tracked) gets a plain row, since this is the only place it
// can still be seen or deleted. A series still running stays out until it's
// finished; its results so far are on the calendar.

// Latest lines or dates shown before "Show all": about a season of a weekly reminder,
// and enough to keep a daily one from filling the page.
const SHOWN = 12;

function shortDay(date: string): string {
  const d = parseIsoDate(date);
  const sameYear = d.getFullYear() === parseIsoDate(todayIso()).getFullYear();
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

const RESULT: Record<SeriesOccurrence['result'] | 'completed', { label: string; className: string }> = {
  onTime: { label: 'on time', className: 'text-foam-dim' },
  completed: { label: 'completed', className: 'text-foam-dim' },
  late: { label: 'late', className: 'text-amber' },
  missed: { label: 'missed', className: 'text-coral' },
};

interface Mark {
  from: string;
  to: string;
  tone: 'failed' | 'done';
}

const TONE: Record<Mark['tone'], { icon: string; label: string; className: string }> = {
  failed: { icon: '✕', label: 'Failed', className: 'bg-coral/15 text-coral hover:bg-coral/25' },
  done: { icon: '✓', label: 'Completed', className: 'bg-moss/15 text-foam-dim hover:bg-moss/30' },
};

// Days in a row with the same result become one mark ("✕ Dec 9 – 21"); every
// single day is still on the calendar.
function toMarks(entries: ScheduleCompletionEntry[]): Mark[] {
  const marks: Mark[] = [];
  for (const { date, outcome } of entries) {
    const tone = outcome === 'failed' ? 'failed' : 'done';
    const last = marks[marks.length - 1];
    if (last && last.tone === tone && addDays(last.to, 1) === date) last.to = date;
    else marks.push({ from: date, to: date, tone });
  }
  return marks;
}

function markLabel({ from, to }: Mark): string {
  if (from === to) return shortDay(from);
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  return `${shortDay(from)} – ${sameMonth ? parseIsoDate(to).getDate() : shortDay(to)}`;
}

function Marks({ marks, onJump }: { marks: Mark[]; onJump: (date: string) => void }) {
  return (
    <span className="flex flex-wrap gap-1">
      {marks.map((mark) => (
        <button
          key={mark.from}
          type="button"
          onClick={() => onJump(mark.from)}
          aria-label={`${TONE[mark.tone].label} ${markLabel(mark)}, show on calendar`}
          className={`pill text-[11px] py-0.5 px-1.5 transition-colors ${TONE[mark.tone].className}`}
        >
          {TONE[mark.tone].icon} {markLabel(mark)}
        </button>
      ))}
    </span>
  );
}

function hasHistory(task: ScheduleTask): boolean {
  return !!task.trackCompletionHistory && !!task.recurrenceDays && !!task.completionHistory?.length;
}

function lastActivity(task: ScheduleTask): string {
  const history = hasHistory(task) ? task.completionHistory! : [];
  return history[history.length - 1]?.date ?? task.lastCompletedDate ?? task.dueDate;
}

export default function CompletedReminders({
  schedule,
  linkedId,
  pendingDeleteId,
  onJump,
  onDelete,
}: {
  schedule: ScheduleTask[];
  linkedId: string | null;
  pendingDeleteId: string | null;
  onJump: (date: string) => void;
  onDelete: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // Which reminders have their history open, and which of those show all of it.
  const [expanded, setExpanded] = useState<string[]>([]);
  const [showAll, setShowAll] = useState<string[]>([]);
  const toggle = (id: string) => (ids: string[]) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);

  const rows = schedule
    .filter((t) => t.done)
    .sort((a, b) => lastActivity(b).localeCompare(lastActivity(a)));
  if (rows.length === 0) return null;

  // A finished one-off has no day card to carry this note, so it shows here
  // whether or not the section is open.
  const linked = rows.find((t) => t.id === linkedId && !t.recurrenceDays);

  return (
    <div className="pt-3 border-t border-moss/15 space-y-2">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="w-full flex items-center justify-between text-left"
      >
        <span className="field-label mb-0">Completed</span>
        <span aria-hidden="true" className={`text-xs text-foam-dim transition-transform ${open ? 'rotate-90' : ''}`}>
          ›
        </span>
      </button>
      {linked && <p className="text-[11px] text-moss-light">🔗 {linked.label} linked to today's log</p>}

      {open && (
        <ul className="divide-y divide-moss/15">
          {rows.map((task) => {
            const history = hasHistory(task) ? task.completionHistory! : [];
            // Oldest first. Sorted because the stored order is the order they were
            // answered in, which differs if a due date was moved back.
            const occurrences = seriesOccurrences(task).sort((a, b) =>
              a.entries[0].date.localeCompare(b.entries[0].date)
            );
            // One line per scheduled date where late or missed days need telling
            // apart. Otherwise a missed day is never made up, so what matters is
            // which were completed and which were missed.
            const byLine = task.onMissedCycle === 'staysDue' || occurrences.some((o) => o.entries.length > 1);
            const entries = occurrences.flatMap((o) => o.entries);
            const lines: { result: keyof typeof RESULT; marks: Mark[] }[] = byLine
              ? occurrences.map((o) => ({ result: o.result, marks: toMarks(o.entries) }))
              : [
                  { result: 'completed' as const, marks: toMarks(entries.filter((e) => e.outcome === 'completed')) },
                  { result: 'missed' as const, marks: toMarks(entries.filter((e) => e.outcome === 'failed')) },
                ].filter((line) => line.marks.length > 0);
            const hasMore = byLine ? lines.length > SHOWN : lines.some((line) => line.marks.length > SHOWN);
            const isOpen = expanded.includes(task.id);
            const all = showAll.includes(task.id);
            const latest = <T,>(items: T[]) => (all ? items : items.slice(-SHOWN));
            const summary = history.length > 0 ? seriesSummary(task) : null;
            const deleting = pendingDeleteId === task.id;

            return (
              <li key={task.id} className="space-y-2.5 py-3 first:pt-1 last:pb-0">
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    disabled={history.length === 0}
                    onClick={() => setExpanded(toggle(task.id))}
                    aria-expanded={history.length > 0 ? isOpen : undefined}
                    className="flex-1 min-w-0 flex items-start gap-2 text-left"
                  >
                    <span
                      aria-hidden="true"
                      className={`text-xs leading-4 text-foam-dim transition-transform ${isOpen ? 'rotate-90' : ''} ${
                        history.length === 0 ? 'invisible' : ''
                      }`}
                    >
                      ›
                    </span>
                    <span className="min-w-0">
                      <span className="block text-xs break-words text-foam-dim">{task.label}</span>
                      <span className="block text-[11px] text-foam-dim/70">
                        {task.recurrenceDays ? 'Series finished' : 'Done'}
                        {summary
                          ? `: ${summary}`
                          : task.lastCompletedDate
                            ? ` ${shortDay(task.lastCompletedDate)}`
                            : ''}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDelete(task.id)}
                    className={`btn-icon danger shrink-0 ${deleting ? 'text-coral' : ''}`}
                    aria-label={deleting ? `Confirm delete ${task.label}` : `Delete ${task.label}`}
                  >
                    {deleting ? 'Confirm?' : '✕'}
                  </button>
                </div>
                {isOpen && (
                  <ul className="space-y-1">
                    {(byLine ? latest(lines) : lines).map(({ result, marks }) => (
                      <li key={marks[0].from} className="flex items-start gap-2">
                        <Marks marks={byLine ? marks : latest(marks)} onJump={onJump} />
                        <span className={`ml-auto shrink-0 py-0.5 text-[11px] ${RESULT[result].className}`}>
                          {RESULT[result].label}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {isOpen && hasMore && (
                  <button
                    type="button"
                    onClick={() => setShowAll(toggle(task.id))}
                    className="text-[11px] text-amber hover:underline"
                  >
                    {all ? 'Show fewer' : 'Show all'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
