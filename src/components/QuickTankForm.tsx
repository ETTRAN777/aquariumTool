import { useState } from 'react';
import { NAME_MAX_LENGTH } from '../lib/constants';
import { todayIso } from '../lib/date';
import WaterTypeToggle from './WaterTypeToggle';

export interface QuickTankDetails {
  name: string;
  sizeGallons: number;
  waterType: 'freshwater' | 'saltwater';
  // Only the Log form asks for one; undefined means "not given".
  startDate?: string;
}

// The Build and Log paths share one short form: they differ only in the copy,
// whether a start date is asked for, and which quiet links sit in the corner.
// Neither path uses a template, so what would otherwise come from one is
// asked for here instead where it matters. Water type is the one such
// choice: the plain tank defaults to freshwater, and a reef tank started
// through this form would otherwise have no way to change that afterwards.
// Everything else (dimensions, description) takes the same defaults the
// details form uses when its optional fields are left empty.
const COPY = {
  build: {
    eyebrow: 'Setting up',
    lead: "A couple of details and you're in. Your Plan page opens first, ready for you to add the steps you still have to do.",
    submit: 'Create tank and open Plan',
    opens: 'Opens: your Plan checklist',
  },
  log: {
    eyebrow: 'Already running',
    lead: 'Just the basics, then straight to your Log.',
    submit: 'Create tank and open Log',
    opens: 'Opens: your Log',
  },
} as const;

export default function QuickTankForm({
  kind,
  onCreate,
  onChangeStart,
  links,
}: {
  kind: 'build' | 'log';
  onCreate: (details: QuickTankDetails) => void;
  onChangeStart: () => void;
  // The Skip-style ways out: small amber text links in the header corner,
  // styled like the questionnaire's "I know what I'm doing — skip this".
  links: { label: string; onClick: () => void }[];
}) {
  const copy = COPY[kind];
  const [name, setName] = useState('');
  const [size, setSize] = useState('');
  const [waterType, setWaterType] = useState<'freshwater' | 'saltwater'>('freshwater');
  const [startDate, setStartDate] = useState('');
  const [error, setError] = useState<string | null>(null);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    // The same real gate the details form has: an actual positive number, never
    // a silent fallback to a default size.
    const gallons = Number(size);
    if (size.trim() === '' || !Number.isFinite(gallons) || gallons <= 0) {
      setError("Enter a tank size — this field can't be left blank.");
      return;
    }
    setError(null);
    onCreate({
      name: name.trim(),
      sizeGallons: gallons,
      waterType,
      startDate: kind === 'log' && startDate ? startDate : undefined,
    });
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* On a wide screen the way out sits on one row: the back link on the left
          and the quiet links on the right, set apart by dividers rather than by
          a gap, so they can't run together. On a narrow screen everything stacks,
          one link per line. */}
      <div className="flex flex-col gap-1 md:flex-row md:flex-wrap md:items-center md:justify-between">
        <button
          type="button"
          onClick={onChangeStart}
          className="inline-flex items-center py-2 text-xs text-foam-dim hover:text-foam transition-colors"
        >
          ← Change starting point
        </button>
        <ul className="flex flex-col md:flex-row md:items-center md:divide-x md:divide-moss/30">
          {links.map((l) => (
            // The padding and the first/last rules sit on the list item, not the
            // button: each button is the only child of its own item, so a
            // first: or last: rule on the button would match every one of them.
            <li key={l.label} className="md:px-4 md:first:pl-0 md:last:pr-0">
              <button
                type="button"
                onClick={l.onClick}
                className="inline-flex items-center py-2 text-left text-xs text-amber hover:underline"
              >
                {l.label}
              </button>
            </li>
          ))}
        </ul>
      </div>

      <form onSubmit={submit} className="card p-8 space-y-6">
        <div className="space-y-2">
          <p className="font-mono text-[11px] uppercase tracking-widest text-amber">{copy.eyebrow}</p>
          <h1 className="font-display text-4xl font-semibold leading-tight">Set up your tank</h1>
          <p className="text-[15px] leading-relaxed text-foam-dim">{copy.lead}</p>
        </div>

        <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
        <div>
          <label htmlFor="quick-name" className="field-label">
            Tank name
          </label>
          <input
            id="quick-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="field"
            placeholder="e.g. The Shrimp Tank, Guppy 20L"
            maxLength={NAME_MAX_LENGTH}
            required
          />
        </div>

        <div>
          <label htmlFor="quick-size" className="field-label">
            Size in gallons
          </label>
          <input
            id="quick-size"
            type="number"
            min="0.1"
            step="any"
            value={size}
            onChange={(e) => {
              setSize(e.target.value);
              setError(null);
            }}
            className="field"
            placeholder="e.g. 10"
          />
          {error && <p className="text-xs text-coral mt-1.5">{error}</p>}
        </div>

        <div>
          <p className="field-label">Water type</p>
          <WaterTypeToggle value={waterType} onChange={setWaterType} />
        </div>

        {kind === 'log' && (
          <div>
            <label htmlFor="quick-start" className="field-label">
              When did it start <span className="text-foam-dim/60">(optional)</span>
            </label>
            <input
              id="quick-start"
              type="date"
              value={startDate}
              max={todayIso()}
              onChange={(e) => setStartDate(e.target.value)}
              className="field"
            />
            <p className="text-xs text-foam-dim mt-1.5">
              Lets Tidemark show your tank's age from day one. Skip it and no age is shown until a
              start date is set.
            </p>
          </div>
        )}

        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button type="submit" className="btn btn-primary">
            {copy.submit}
          </button>
          <span className="font-mono text-xs text-foam-dim">{copy.opens}</span>
        </div>
      </form>
    </div>
  );
}