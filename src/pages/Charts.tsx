import { useEffect, useRef, useState } from 'react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts';
import { useData } from '../lib/DataContext';
import { MOOD_LABELS, MOOD_ORDER, moodToScore } from '../lib/constants';
import { waterParamFullLabel } from '../lib/waterParams';
import { buildParamPrompt, buildParamStats, hasAnyReading } from '../lib/paramPrompt';

const COLORS = {
  ph: '#E8A23D',
  ammonia: '#B85C4A',
  nitrite: '#5C8A6C',
  nitrate: '#C9A876',
  tds: '#EDF3EE',
  gh: '#5C8A6C',
  kh: '#C9A876',
  salinity: '#7FB3D5',
  temperature: '#E8A23D',
};

// The order the nitrogen cycle runs in. Recharts sorts a legend and a tooltip
// alphabetically by name unless told otherwise, which used to give the right order
// by luck (NH₃, NO₂, NO₃) and with the full names would put nitrate before nitrite.
const NITROGEN_ORDER = ['ammonia', 'nitrite', 'nitrate'];

// Cycled through for however many numeric custom fields a tank defines.
const CUSTOM_FIELD_COLORS = ['#E8A23D', '#5C8A6C', '#C9A876', '#B85C4A', '#3F6B4F', '#EDF3EE'];

// Can't zoom in past this many entries — a single point with nothing
// around it to compare against isn't a useful "zoomed in" view.
const MIN_VISIBLE_ENTRIES = 7;

export default function Charts() {
  const { activeTank } = useData();
  // Null = full history (today's default behavior, unchanged). Desktop-only
  // by construction, not by a breakpoint check — Ctrl+scroll simply never
  // fires from a touch gesture, so this never activates on mobile without
  // needing to explicitly disable anything there.
  const [zoomRange, setZoomRange] = useState<[number, number] | null>(null);
  const [copied, setCopied] = useState<'stats' | 'detailed' | 'failed' | null>(null);

  if (!activeTank) return null;

  const tank = activeTank;
  function copyText(kind: 'stats' | 'detailed') {
    const show = (result: 'stats' | 'detailed' | 'failed') => {
      setCopied(result);
      setTimeout(() => setCopied((cur) => (cur === result ? null : cur)), 2000);
    };
    navigator.clipboard
      .writeText(kind === 'stats' ? buildParamStats(tank) : buildParamPrompt(tank))
      .then(() => show(kind))
      .catch(() => show('failed'));
  }

  const logs = [...activeTank.logs].reverse(); // chronological order
  const numericFields = activeTank.customFields.filter((f) => f.type === 'number');
  // Boolean fields chart the same way numeric ones do — translated to 0/1
  // on the way in, same as the Log page already translates them to "Yes"/
  // "No" for display. Only the Y axis and tooltip read back out as words
  // instead of digits.
  const booleanFields = activeTank.customFields.filter((f) => f.type === 'boolean');

  // `index` is the position key for every chart's X axis — guaranteed unique,
  // unlike the formatted date string. Two entries logged the same day both
  // show "Jul 8"; recharts' hover lookup matches the axis label back to a
  // data row, and with a duplicate label it always resolves to the *first*
  // matching row regardless of which point the cursor is actually over. The
  // cursor itself still renders in the right pixel position (that's plain
  // scale math), but the data behind it was wrong. Keying position on a
  // unique index sidesteps the collision entirely; `date` is kept purely
  // for display, via tickFormatter on the axis and read fresh from each
  // point's own row inside the tooltip.
  const chartData = logs.map((l, index) => {
    const row: Record<string, string | number | undefined> = {
      index,
      week: l.weekLabel,
      date: new Date(l.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      ph: l.params?.ph,
      gh: l.params?.gh,
      kh: l.params?.kh,
      ammonia: l.params?.ammonia,
      nitrite: l.params?.nitrite,
      nitrate: l.params?.nitrate,
      tds: l.params?.tds,
      salinity: l.params?.salinity,
      temperature: l.params?.temperature,
      mood: moodToScore(l.mood),
    };
    for (const f of numericFields) {
      const val = l.customValues?.[f.id];
      row[f.id] = typeof val === 'number' ? val : undefined;
    }
    for (const f of booleanFields) {
      const val = l.customValues?.[f.id];
      // Unset is the same as "No" for charting purposes — it's the baseline,
      // not a gap. There's no meaningful difference between "logged No" and
      // "never touched it, so it's still No" once the tank has established
      // that the field can be true at all.
      row[f.id] = val === true ? 1 : 0;
    }
    return row;
  });

  const formatIndexAsDate = (i: number) => (chartData[i]?.date as string) ?? '';
  const allIndices = chartData.map((_, i) => i);

  // Shared visible window — every chart reads from this same pair, so one
  // scroll gesture on any single chart zooms all of them together, never
  // independently. Clamped against the *current* chartData length each
  // render, not just at the moment a zoom was set, so a zoom range doesn't
  // end up stale/out-of-bounds if a log entry gets added or removed while
  // zoomed in.
  const fullEnd = Math.max(chartData.length - 1, 0);
  const [rawStart, rawEnd] = zoomRange ?? [0, fullEnd];
  const visStart = Math.max(0, Math.min(rawStart, fullEnd));
  const visEnd = Math.max(visStart, Math.min(rawEnd, fullEnd));
  const visIndices = allIndices.filter((i) => i >= visStart && i <= visEnd);
  const isZoomed = zoomRange !== null && (visStart > 0 || visEnd < fullEnd);

  // Ctrl+scroll to zoom (also what a Mac trackpad pinch gesture reports
  // natively) — deliberately NOT a plain wheel handler, which would hijack
  // ordinary page-scrolling the instant the cursor passes over any chart
  // while scrolling down the page. Plain scroll stays untouched.
  function handleWheel(e: WheelEvent) {
    if (!e.ctrlKey) return;
    e.preventDefault();

    // The grid background rect (tried previously) never renders unless a
    // `fill` prop is passed to <CartesianGrid> — confirmed by reading the
    // actual installed recharts source, not assumed. We don't pass fill,
    // so that element never existed in our DOM; the earlier fix was a
    // silent no-op. The XAxis's own axis line renders unconditionally and
    // spans exactly the true plot width, so it's a reliable anchor instead.
    const cardEl = e.currentTarget as HTMLDivElement;
    const axisLine = cardEl.querySelector('.recharts-xAxis .recharts-cartesian-axis-line');
    const rect = (axisLine ?? cardEl).getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const curWidth = visEnd - visStart;
    const cursorIndex = visStart + fraction * curWidth;

    // Scrolling up (deltaY < 0) zooms in; down zooms out.
    const zoomFactor = e.deltaY < 0 ? 0.85 : 1 / 0.85;
    const newWidth = Math.max(
      MIN_VISIBLE_ENTRIES - 1,
      Math.min(fullEnd, curWidth * zoomFactor)
    );

    let newStart = cursorIndex - fraction * newWidth;
    let newEnd = newStart + newWidth;
    if (newStart < 0) {
      newEnd -= newStart;
      newStart = 0;
    }
    if (newEnd > fullEnd) {
      newStart -= newEnd - fullEnd;
      newEnd = fullEnd;
    }
    newStart = Math.max(0, newStart);

    // Zoomed all the way back out — return to null rather than an
    // explicit [0, fullEnd], so a later log entry still extends the
    // default view instead of leaving it pinned to a now-stale end index.
    setZoomRange(newWidth >= fullEnd ? null : [Math.round(newStart), Math.round(newEnd)]);
  }

  // Each chart checks only the fields it actually plots, so logging just
  // temperature (say) doesn't leave the other cards rendering mostly empty: a
  // chart simply doesn't show until it has data of its own. That check is the
  // whole rule. The tank's water type is deliberately not part of it: the type only
  // decides which fields the Log form offers for NEW entries, so a tank switched
  // from saltwater to freshwater in Settings still draws the salinity it logged
  // while it was saltwater (and the reverse for TDS, GH and KH), as history.
  const has = (...keys: string[]) => chartData.some((d) => keys.some((k) => d[k] !== undefined));
  const hasNitrogenData = has('ammonia', 'nitrite', 'nitrate');
  const hasPhData = has('ph');
  const hasTdsData = has('tds');
  const hasSalinityData = has('salinity');
  const hasHardnessData = has('gh', 'kh');
  const hasTemperatureData = has('temperature');
  const hasMoodData = has('mood');
  // Colors are keyed to a field's position among ALL the tank's fields, so a
  // field's color doesn't change when another one gains its first reading.
  const chartedNumericFields = numericFields
    .map((f, i) => ({ f, color: CUSTOM_FIELD_COLORS[i % CUSTOM_FIELD_COLORS.length] }))
    .filter(({ f }) => has(f.id));
  const chartedBooleanFields = booleanFields
    .map((f, i) => ({ f, color: CUSTOM_FIELD_COLORS[i % CUSTOM_FIELD_COLORS.length] }))
    .filter(({ f }) => chartData.some((d) => d[f.id] === 1));

  if (
    !hasNitrogenData &&
    !hasPhData &&
    !hasTdsData &&
    !hasSalinityData &&
    !hasHardnessData &&
    !hasTemperatureData &&
    !hasMoodData &&
    chartedNumericFields.length === 0 &&
    chartedBooleanFields.length === 0
  ) {
    return (
      <div className="max-w-3xl mx-auto text-center py-16">
        <h2 className="font-display text-2xl font-semibold mb-2">Parameters</h2>
        <p className="text-foam-dim">
          Log water parameters (and any tracking fields this tank uses) in your weekly
          entries and they'll chart themselves here — this is where you'll actually see
          the nitrogen cycle happen.
        </p>
      </div>
    );
  }

  // The pieces every chart shares. These are plain elements, not components,
  // because recharts only recognizes its own element types as a chart's children.
  const grid = <CartesianGrid strokeDasharray="3 3" stroke="#3F6B4F33" />;
  const xAxis = (
    <XAxis
      dataKey="index"
      type="number"
      domain={[visStart, visEnd]}
      allowDataOverflow
      ticks={visIndices}
      tickFormatter={formatIndexAsDate}
      stroke="#C9D6CE"
      fontSize={11}
    />
  );
  const line = (
    dataKey: string,
    name: string,
    stroke: string,
    opts?: { type?: 'monotone' | 'stepAfter'; dot?: number }
  ) => (
    <Line
      key={dataKey}
      type={opts?.type ?? 'monotone'}
      dataKey={dataKey}
      name={name}
      stroke={stroke}
      strokeWidth={2}
      dot={{ r: opts?.dot ?? 3 }}
      connectNulls
      isAnimationActive={false}
    />
  );
  // Fit the Y axis to the data (plus a little room) instead of starting at zero.
  // A parameter that barely moves, pH at 7.0 to 7.4 say, is a flat line against a
  // zero-based axis, which is what sharing an axis with TDS was already doing to it.
  const fit = (pad: number): [string, string] => [`dataMin - ${pad}`, `dataMax + ${pad}`];

  return (
    <div className="max-w-4xl mx-auto space-y-10">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-2xl font-semibold">Parameters over time</h2>
          <p className="text-sm text-foam-dim">Tracking the cycle and stability, week by week.</p>
          {hasAnyReading(tank) && (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <button
                onClick={() => copyText('stats')}
                className="font-mono text-xs text-foam-dim/70 hover:text-amber transition-colors"
              >
                {copied === 'stats' ? '✓ Copied to clipboard' : '📋 Copy parameter stats'}
              </button>
              <span className="text-foam-dim/30 text-xs">·</span>
              <button
                onClick={() => copyText('detailed')}
                className="font-mono text-xs text-foam-dim/70 hover:text-amber transition-colors"
              >
                {copied === 'detailed' ? '✓ Copied to clipboard' : 'detailed prompt'}
              </button>
              {copied === 'failed' && <span className="text-xs text-coral">Couldn't copy</span>}
            </div>
          )}
        </div>
        <div className="hidden md:flex items-center gap-2 text-xs text-foam-dim font-mono">
          {isZoomed ? (
            <>
              <span>
                Zoomed to {visEnd - visStart + 1} entries — index {visStart}–{visEnd} (
                {formatIndexAsDate(visStart)} to {formatIndexAsDate(visEnd)})
              </span>
              <button onClick={() => setZoomRange(null)} className="text-amber hover:underline">
                Reset zoom
              </button>
            </>
          ) : (
            <span className="text-foam-dim/60">Ctrl+scroll on a chart to zoom</span>
          )}
        </div>
      </div>

      {hasNitrogenData && (
        <ChartCard title="Nitrogen cycle (ppm)" onWheel={handleWheel}>
          <LineChart data={chartData}>
            {grid}
            {xAxis}
            <YAxis stroke="#C9D6CE" fontSize={11} />
            <Tooltip
              content={DarkTooltip}
              isAnimationActive={false}
              itemSorter={(item) => NITROGEN_ORDER.indexOf(String(item.dataKey))}
            />
            <Legend wrapperStyle={{ fontSize: 12 }} itemSorter={null} />
            {line('ammonia', waterParamFullLabel('ammonia'), COLORS.ammonia)}
            {line('nitrite', waterParamFullLabel('nitrite'), COLORS.nitrite)}
            {line('nitrate', waterParamFullLabel('nitrate'), COLORS.nitrate)}
          </LineChart>
        </ChartCard>
      )}

      {hasPhData && (
        <ChartCard title="pH" onWheel={handleWheel}>
          <LineChart data={chartData}>
            {grid}
            {xAxis}
            <YAxis
              stroke="#C9D6CE"
              fontSize={11}
              domain={fit(0.2)}
              tickFormatter={(v: number) => Number(v).toFixed(1)}
            />
            <Tooltip content={DarkTooltip} isAnimationActive={false} />
            {line('ph', waterParamFullLabel('ph'), COLORS.ph)}
          </LineChart>
        </ChartCard>
      )}

      {hasTdsData && (
        <ChartCard title="TDS" onWheel={handleWheel}>
          <LineChart data={chartData}>
            {grid}
            {xAxis}
            <YAxis stroke="#C9D6CE" fontSize={11} domain={fit(10)} allowDecimals={false} />
            <Tooltip content={DarkTooltip} isAnimationActive={false} />
            {line('tds', waterParamFullLabel('tds'), COLORS.tds)}
          </LineChart>
        </ChartCard>
      )}

      {hasSalinityData && (
        <ChartCard title="Salinity (SG)" onWheel={handleWheel}>
          <LineChart data={chartData}>
            {grid}
            {xAxis}
            <YAxis
              stroke="#C9D6CE"
              fontSize={11}
              domain={fit(0.002)}
              tickFormatter={(v: number) => Number(v).toFixed(3)}
            />
            <Tooltip content={DarkTooltip} isAnimationActive={false} />
            {line('salinity', waterParamFullLabel('salinity'), COLORS.salinity)}
          </LineChart>
        </ChartCard>
      )}

      {/* GH and KH share a chart: they are read off the same results table on a
          physical test kit, and move on the same scale. */}
      {hasHardnessData && (
        <ChartCard title="GH & KH" onWheel={handleWheel}>
          <LineChart data={chartData}>
            {grid}
            {xAxis}
            <YAxis stroke="#C9D6CE" fontSize={11} domain={fit(1)} allowDecimals={false} />
            <Tooltip content={DarkTooltip} isAnimationActive={false} />
            <Legend wrapperStyle={{ fontSize: 12 }} itemSorter={null} />
            {line('gh', waterParamFullLabel('gh'), COLORS.gh)}
            {line('kh', waterParamFullLabel('kh'), COLORS.kh)}
          </LineChart>
        </ChartCard>
      )}

      {hasTemperatureData && (
        <ChartCard title="Temperature (°F)" onWheel={handleWheel}>
          <LineChart data={chartData}>
            {grid}
            {xAxis}
            <YAxis stroke="#C9D6CE" fontSize={11} domain={['dataMin - 2', 'dataMax + 2']} />
            <Tooltip content={DarkTooltip} isAnimationActive={false} />
            {line('temperature', waterParamFullLabel('temperature'), COLORS.temperature)}
          </LineChart>
        </ChartCard>
      )}

      {hasMoodData && (
        <ChartCard title="Tank status over time" onWheel={handleWheel}>
          <LineChart data={chartData}>
            {grid}
            {xAxis}
            <YAxis
              stroke="#C9D6CE"
              fontSize={11}
              domain={[1, 4]}
              ticks={[1, 2, 3, 4]}
              tickFormatter={(v: number) => MOOD_LABELS[MOOD_ORDER[v - 1]].split(' ')[0]}
              width={36}
            />
            <Tooltip content={MoodTooltip} isAnimationActive={false} />
            {line('mood', 'Status', COLORS.ph, { dot: 4 })}
          </LineChart>
        </ChartCard>
      )}

      {/* Every yes/no field gets its own chart, and a field still only charts once
          it has at least one Yes (an always-No line says nothing). */}
      {chartedBooleanFields.map(({ f, color }) => (
        <ChartCard key={f.id} title={f.label} onWheel={handleWheel}>
          <LineChart data={chartData}>
            {grid}
            {xAxis}
            <YAxis
              stroke="#C9D6CE"
              fontSize={11}
              domain={[0, 1]}
              ticks={[0, 1]}
              tickFormatter={(v: number) => (v === 1 ? 'Yes' : 'No')}
              width={36}
            />
            <Tooltip content={BooleanTooltip} isAnimationActive={false} />
            {line(f.id, f.label, color, { type: 'stepAfter' })}
          </LineChart>
        </ChartCard>
      ))}

      {/* Every tracked count gets its own chart too, so a shrimp census in the
          dozens isn't flattened by sitting beside a count of two. */}
      {chartedNumericFields.map(({ f, color }) => (
        <ChartCard key={f.id} title={f.label} onWheel={handleWheel}>
          <LineChart data={chartData}>
            {grid}
            {xAxis}
            <YAxis stroke="#C9D6CE" fontSize={11} allowDecimals={false} />
            <Tooltip content={DarkTooltip} isAnimationActive={false} />
            {line(f.id, f.label, color)}
          </LineChart>
        </ChartCard>
      ))}
    </div>
  );
}

function ChartCard({
  title,
  onWheel,
  children,
}: {
  title: string;
  onWheel: (e: WheelEvent) => void;
  children: React.ReactElement;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // React's onWheel prop attaches as a passive listener by default (a
    // browser-level default since Chrome 56, not a React choice) — inside
    // a passive listener, preventDefault() is silently ignored, so
    // Ctrl+scroll would still trigger the browser's native page-zoom
    // alongside our chart zoom. A manually-attached, explicitly
    // non-passive native listener is the only way to actually stop that.
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onWheel]);

  return (
    <div className="card p-5" ref={ref}>
      <h3 className="font-display text-lg font-semibold mb-4">{title}</h3>
      <ResponsiveContainer width="100%" height={260}>
        {children}
      </ResponsiveContainer>
    </div>
  );
}

// Both variants below share DarkTooltip's row-lookup logic (read the date
// off the hovered point's own data, not the axis label) but need to turn
// their numeric values back into words — mood scores back into status
// labels, 0/1 back into No/Yes — rather than showing the raw number.
function MoodTooltip({ active, payload }: any) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  const dateLabel = row?.date ?? '';
  const score = row?.mood;
  if (score === undefined || score === null) return null;
  const label = MOOD_LABELS[MOOD_ORDER[score - 1]];

  return (
    <div className="bg-deepwater-2 border border-moss/40 rounded-md px-3 py-2 text-xs font-mono">
      <p className="text-sand mb-1">{dateLabel}</p>
      <p style={{ color: COLORS.ph }}>{label}</p>
    </div>
  );
}

function BooleanTooltip({ active, payload }: any) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  const dateLabel = row?.date ?? '';

  const entries = payload.filter((p: any) => p.value !== undefined && p.value !== null);
  if (entries.length === 0) return null;

  return (
    <div className="bg-deepwater-2 border border-moss/40 rounded-md px-3 py-2 text-xs font-mono">
      <p className="text-sand mb-1">{dateLabel}</p>
      {entries.map((p: any, i: number) => (
        <p key={`${p.dataKey ?? p.name ?? 'entry'}-${i}`} style={{ color: p.color }}>
          {p.name}: {p.value === 1 ? 'Yes' : 'No'}
        </p>
      ))}
    </div>
  );
}

function DarkTooltip({ active, payload }: any) {
  if (!active || !payload || payload.length === 0) return null;

  // Pull the date from the hovered row's own underlying data object
  // (`payload[i].payload`) rather than trusting the axis `label` prop —
  // with an index-keyed axis, `label` is now the numeric index, and this
  // guarantees we're reading the exact row that's actually hovered rather
  // than anything derived from a value that could collide across rows.
  const row = payload[0]?.payload;
  const dateLabel = row?.date ?? '';

  const entries = payload
    .filter((p: any) => p.value !== undefined && p.value !== null)
    .map((p: any) => ({
      ...p,
      displayValue: Array.isArray(p.value) ? p.value[p.value.length - 1] : p.value,
    }));

  if (entries.length === 0) return null;

  return (
    <div className="bg-deepwater-2 border border-moss/40 rounded-md px-3 py-2 text-xs font-mono">
      <p className="text-sand mb-1">{dateLabel}</p>
      {entries.map((p: any, i: number) => (
        <p key={`${p.dataKey ?? p.name ?? 'entry'}-${i}`} style={{ color: p.color }}>
          {p.name}: {String(p.displayValue)}
        </p>
      ))}
    </div>
  );
}