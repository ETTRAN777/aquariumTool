import type { LogEntry, Milestone, RosterItem, Tank, WaterParams } from '../types';
import { LOG_PHASE_LABELS, MOOD_LABELS } from './constants';
import { parseIsoDate, toIsoDate, todayIso } from './date';
import { aggregateWaterParamTarget } from './targets';

// The Parameters page's two copy buttons: a tank's readings as text for the
// user to paste into whatever AI they use. Same hand-off as buildResearchPrompt
// in targets.ts. Everything here is copied from what the user recorded; the app
// draws no conclusions of its own, it only asks the questions at the end.

const PARAMS: { key: keyof WaterParams; label: string }[] = [
  { key: 'temperature', label: 'Temp (°F)' },
  { key: 'ph', label: 'pH' },
  { key: 'gh', label: 'GH (dGH)' },
  { key: 'kh', label: 'KH (dKH)' },
  { key: 'tds', label: 'TDS (ppm)' },
  { key: 'salinity', label: 'Salinity (SG)' },
  { key: 'ammonia', label: 'Ammonia (ppm)' },
  { key: 'nitrite', label: 'Nitrite (ppm)' },
  { key: 'nitrate', label: 'Nitrate (ppm)' },
];

// Matches "water change" and wording like "changed about 30% of the water". A
// stray match only adds one more note to the prompt.
const WATER_CHANGE = /water[\s-]*chang|chang\w*\b[^.\n]{0,40}\bwater\b/i;

function hasReading(log: LogEntry): boolean {
  return PARAMS.some(({ key }) => log.params?.[key] !== undefined);
}

export function hasAnyReading(tank: Tank): boolean {
  return tank.logs.some(hasReading);
}

function formatDay(isoDay: string): string {
  return parseIsoDate(isoDay).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function logDay(log: LogEntry): string {
  return toIsoDate(new Date(log.date));
}

// Milestones entered by hand are saved as UTC midnight, so their calendar day is
// the one written in the string, not the local day of that instant.
function milestoneDay(m: Milestone): string {
  return /^\d{4}-\d{2}-\d{2}(T00:00:00(\.000)?Z)?$/.test(m.date) ? m.date.slice(0, 10) : toIsoDate(new Date(m.date));
}

// Free text goes in on one line, so it can't break the layout around it.
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// Same for a longer note, keeping its paragraph breaks visible.
function noteText(text: string): string {
  return text.trim().split(/\s*\n\s*/).map(oneLine).join(' / ');
}

// Ideas, orders and things that arrived but were never put in don't affect the
// water, so only these two statuses count as being in the tank.
function isInTank(item: RosterItem): boolean {
  return item.status === 'acclimating' || item.status === 'established';
}

function itemName(item: RosterItem): string {
  return `${oneLine(item.name)}${item.quantity && item.quantity > 1 ? ` ×${item.quantity}` : ''}`;
}

function rosterLine(label: string, items: RosterItem[]): string {
  return `- ${label}: ${items.length > 0 ? items.map(itemName).join(', ') : 'none recorded as in the tank'}`;
}

function tankSection(tank: Tank, inTank: RosterItem[]): string {
  const size = tank.dimensions ?? (tank.lengthIn && tank.widthIn ? `${tank.lengthIn}" × ${tank.widthIn}"` : undefined);
  return [
    '## Tank',
    `- Size: ${tank.sizeGallons} gallons${size ? ` (${oneLine(size)})` : ''}`,
    `- Water type: ${tank.waterType === 'saltwater' ? 'Saltwater' : 'Freshwater'}`,
    ...(tank.style ? [`- Style: ${oneLine(tank.style)}`] : []),
    ...(tank.startDate ? [`- Project started: ${formatDay(tank.startDate.slice(0, 10))}`] : []),
    rosterLine('Livestock', inTank.filter((r) => r.category === 'livestock')),
    rosterLine('Plants', inTank.filter((r) => r.category === 'plant')),
    ...(inTank.some((r) => r.quantity) ? ['Quantities are what was added, and may not reflect losses since.'] : []),
  ].join('\n');
}

function readingsSection(logs: LogEntry[]): string {
  const rows = logs.filter(hasReading);
  const columns = PARAMS.filter(({ key }) => rows.some((l) => l.params?.[key] !== undefined));
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  return [
    '## Readings, oldest first',
    line(['Date', ...columns.map((c) => c.label)]),
    line(['---', ...columns.map(() => '---')]),
    ...rows.map((l) => line([formatDay(logDay(l)), ...columns.map(({ key }) => String(l.params?.[key] ?? '-'))])),
    'A dash means it was not tested that day, not that it was zero.',
  ].join('\n');
}

function range(min: number | undefined, max: number | undefined): string {
  if (min === undefined) return `up to ${max}`;
  if (max === undefined) return `${min} or higher`;
  return `${min} to ${max}`;
}

function targetsSection(inTank: RosterItem[]): string {
  const living = inTank.filter((r) => r.category === 'livestock' || r.category === 'plant');
  const perItem = living.flatMap((item) => {
    const parts = PARAMS.flatMap(({ key, label }) => {
      const t = item.waterParamTargets?.[key];
      return t && (t.min !== undefined || t.max !== undefined) ? [`${label} ${range(t.min, t.max)}`] : [];
    });
    return parts.length > 0 ? [`- ${oneLine(item.name)}: ${parts.join(', ')}`] : [];
  });
  if (perItem.length === 0) return '## Targets\nNo targets recorded for anything in the tank.';

  const combined = PARAMS.flatMap(({ key, label }) => {
    const t = aggregateWaterParamTarget(living, key);
    if (!t || (t.min === undefined && t.max === undefined)) return [];
    return [
      t.conflict
        ? `${label} no shared range (${oneLine(t.minContributor!)} needs at least ${t.min}, ${oneLine(t.maxContributor!)} at most ${t.max})`
        : `${label} ${range(t.min, t.max)}`,
    ];
  });
  const missing = living.filter((item) => !PARAMS.some(({ key }) => item.waterParamTargets?.[key]));
  return [
    '## Targets',
    ...perItem,
    `- Range that suits all of the above: ${combined.join(', ')}`,
    ...(missing.length > 0 ? [`- No targets recorded for: ${missing.map((r) => oneLine(r.name)).join(', ')}`] : []),
  ].join('\n');
}

function setupSection(inTank: RosterItem[]): string | null {
  const names = (category: RosterItem['category'], withDetail: boolean) =>
    inTank
      .filter((r) => r.category === category)
      .map((r) => `${itemName(r)}${withDetail && r.detail ? ` (${oneLine(r.detail)})` : ''}`);
  // What substrate and hardscape are made of can move hardness and pH, so their
  // details go in; for equipment the name says enough.
  const lines = [
    { label: 'Substrate', items: names('substrate', true) },
    { label: 'Hardscape', items: names('hardscape', true) },
    { label: 'Equipment', items: names('equipment', false) },
  ].filter(({ items }) => items.length > 0);
  if (lines.length === 0) return null;
  return ['## Setup', ...lines.map(({ label, items }) => `- ${label}: ${items.join('; ')}`)].join('\n');
}

function trackingSection(tank: Tank, logs: LogEntry[]): string | null {
  const lines = tank.customFields.flatMap((field) => {
    const values = logs.flatMap((l) => {
      const v = l.customValues?.[field.id];
      if (v === undefined || v === '') return [];
      return [`${formatDay(logDay(l))}: ${v === true ? 'yes' : v === false ? 'no' : oneLine(String(v))}`];
    });
    return values.length > 0 ? [`- ${oneLine(field.label)}: ${values.join('; ')}`] : [];
  });
  return lines.length > 0 ? ['## Other things tracked', ...lines].join('\n') : null;
}

// Completed dates of any reminder that's about changing water, across
// reminders, because a change is often ticked off without a log entry.
function waterChangeDays(tank: Tank): string[] {
  const days = tank.schedule
    .filter((t) => WATER_CHANGE.test(`${t.label} ${t.detail ?? ''}`))
    .flatMap((t) => {
      const done = (t.completionHistory ?? []).filter((e) => e.outcome === 'completed').map((e) => e.date);
      return done.length > 0 ? done : t.lastCompletedDate ? [t.lastCompletedDate] : [];
    });
  return [...new Set(days)].sort();
}

function historySection(tank: Tank, logs: LogEntry[]): string | null {
  const rosterById = new Map(tank.roster.map((r) => [r.id, r]));
  const taskById = new Map(tank.schedule.map((t) => [t.id, t]));

  const entries = logs.flatMap((log) => {
    const added = (log.additions ?? []).flatMap((link) => {
      const item = rosterById.get(link.rosterItemId);
      return item && (link.requiredStatus === 'acclimating' || link.requiredStatus === 'established')
        ? [oneLine(item.name)]
        : [];
    });
    const done = [...new Set(log.completedScheduleTaskIds ?? [])].flatMap((id) => {
      const task = taskById.get(id);
      return task ? [oneLine(task.label)] : [];
    });
    const tracked = Object.values(log.customValues ?? {}).some((v) => typeof v === 'number' || v === true);
    const changedWater = WATER_CHANGE.test([log.title, log.body, ...done].join('\n'));
    if (!hasReading(log) && added.length === 0 && !tracked && !changedWater) return [];

    const tags = [
      ...(log.phase ? [`phase: ${LOG_PHASE_LABELS[log.phase]}`] : []),
      // The label without its emoji.
      ...(log.mood ? [`status: ${MOOD_LABELS[log.mood].replace(/^\S+\s/, '')}`] : []),
    ];
    return [
      {
        day: logDay(log),
        text: [
          `### ${formatDay(logDay(log))}: ${oneLine(log.title) || 'Log entry'}${tags.length > 0 ? ` (${tags.join(', ')})` : ''}`,
          ...(added.length > 0 ? [`Added or set up: ${added.join(', ')}`] : []),
          ...(done.length > 0 ? [`Maintenance done: ${done.join(', ')}`] : []),
          ...(log.body.trim() ? [noteText(log.body)] : []),
        ].join('\n'),
      },
    ];
  });

  const events = tank.milestones
    .filter((m) => m.type === 'health-event')
    .map((m) => ({
      day: milestoneDay(m),
      text: [
        `### ${formatDay(milestoneDay(m))}: Health event: ${oneLine(m.title)}`,
        ...(m.description?.trim() ? [noteText(m.description)] : []),
      ].join('\n'),
    }));

  const changes = waterChangeDays(tank);
  const all = [...entries, ...events].sort((a, b) => a.day.localeCompare(b.day));
  if (all.length === 0 && changes.length === 0) return null;
  return [
    '## What happened, oldest first',
    ...(changes.length > 0
      ? [`Water change reminders marked done, by the date each was for: ${changes.map(formatDay).join('; ')}`]
      : []),
    ...all.map((e) => e.text),
  ].join('\n\n');
}

function parts(tank: Tank) {
  // Logs are kept newest first; reversing first keeps same-day entries in the
  // order they were written.
  const logs = [...tank.logs].reverse().sort((a, b) => logDay(a).localeCompare(logDay(b)));
  return { logs, inTank: tank.roster.filter(isInTank) };
}

export function buildParamStats(tank: Tank): string {
  const { logs, inTank } = parts(tank);
  return [
    `# Aquarium water readings: ${oneLine(tank.name)}`,
    tankSection(tank, inTank),
    readingsSection(logs),
  ].join('\n\n');
}

export function buildParamPrompt(tank: Tank): string {
  const { logs, inTank } = parts(tank);
  return [
    `I keep a record of my aquarium "${oneLine(tank.name)}" and would like help reading its water parameters. Everything below is what I recorded, as of ${formatDay(todayIso())}.`,
    tankSection(tank, inTank),
    setupSection(inTank),
    targetsSection(inTank),
    readingsSection(logs),
    trackingSection(tank, logs),
    historySection(tank, logs),
    `## What I'd like from you
1. Describe the trends in the readings, and what else changed around the same time.
2. Point out any reading outside the targets above. If a target looks wrong for the species, say so.
3. Keep what the data shows separate from what you're guessing, and don't treat timing alone as proof of a cause.
4. Say which missing or outdated readings would help the most.
5. Then suggest what to check or do next, most important first, and how sure you are of each.

If something important is missing, ask me instead of assuming.`,
  ]
    .filter((s): s is string => s !== null)
    .join('\n\n');
}
