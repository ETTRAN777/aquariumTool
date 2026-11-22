import { useState } from 'react';
import { STANDARD_TANK_DIMENSIONS } from '../lib/constants';
import type { TankTemplate } from '../data/templates';

// Size as the first question of the Plan path. It used to be a field on a form
// that came before the questionnaire, which asked someone to name a tank they
// were still working out; now the questions come first and size is simply the
// first of them. The template's questions scale their quantities and warn about
// fit from this number, which is why it has to be known before they start.
//
// The template's minimum size is enforced here, on the answer itself: a size
// below it can't be picked, and a typed one is refused with the same message the
// old form gave. Anything between the standard sizes is typed into the field at
// the bottom, so no size that was possible before has been lost.
export default function SizeQuestion({
  template,
  onPick,
  onSkip,
  onChangeType,
}: {
  template: TankTemplate;
  onPick: (gallons: number) => void;
  onSkip: () => void;
  onChangeType: () => void;
}) {
  const [custom, setCustom] = useState('');
  const [error, setError] = useState<string | null>(null);
  const min = template.minGallons;

  function submitCustom(e: React.FormEvent) {
    e.preventDefault();
    const gallons = Number(custom);
    // The same real gate the old details form had: an actual positive number,
    // never a silent fallback to a default size.
    if (custom.trim() === '' || !Number.isFinite(gallons) || gallons <= 0) {
      setError("Enter a tank size — this field can't be left blank.");
      return;
    }
    if (gallons < min) {
      setError(
        `${template.name} needs at least ${min} gallons to work at all — this size won't support it. Try a bigger tank, or a different tank type.`
      );
      return;
    }
    setError(null);
    onPick(gallons);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-x-6">
        <button
          type="button"
          onClick={onChangeType}
          className="inline-flex items-center py-2 text-xs text-foam-dim hover:text-foam transition-colors"
        >
          ← Change tank type
        </button>
        <button type="button" onClick={onSkip} className="inline-flex items-center py-2 text-xs text-amber hover:underline">
          I know what I'm doing — skip this
        </button>
      </div>

      <div className="card p-8 space-y-6">
        <div className="space-y-2 max-w-2xl">
          <p className="font-mono text-[11px] uppercase tracking-widest text-foam-dim">
            {template.name} · Question 1 · Size
          </p>
          <h1 className="font-display text-4xl font-semibold leading-tight">
            How big is the tank you're working with?
          </h1>
          <p className="text-[15px] leading-relaxed text-foam-dim">
            Tidemark uses this to check what fits and how many of it.
          </p>
        </div>

        <div className="space-y-3">
          <p className="font-mono text-[11px] uppercase tracking-widest text-foam-dim">Standard sizes</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
            {STANDARD_TANK_DIMENSIONS.map((s) => {
              const tooSmall = s.gallons < min;
              return (
                <button
                  key={s.gallons}
                  type="button"
                  disabled={tooSmall}
                  onClick={() => onPick(s.gallons)}
                  className="text-left p-4 rounded-lg border border-moss/45 bg-deepwater-2 transition-colors hover:border-amber disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-moss/45"
                >
                  <span className="font-display text-2xl font-semibold">
                    {s.gallons}{' '}
                    <span className="font-mono text-[11px] font-normal text-foam-dim">gal</span>
                  </span>
                  <span className="block font-mono text-[11px] text-foam-dim mt-1.5">{s.dimensions}</span>
                </button>
              );
            })}
          </div>
          {min > 0.5 && (
            <p className="text-xs text-foam-dim">
              {template.name} needs at least {min} gallons, so smaller sizes are unavailable.
            </p>
          )}
        </div>

        <form onSubmit={submitCustom} className="space-y-2">
          <label htmlFor="size-custom" className="field-label">
            A different size, in gallons
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <input
              id="size-custom"
              type="number"
              min="0.1"
              step="any"
              value={custom}
              onChange={(e) => {
                setCustom(e.target.value);
                setError(null);
              }}
              placeholder="e.g. 12"
              className="field w-40"
            />
            <button type="submit" className="btn btn-secondary">
              Use this size
            </button>
          </div>
          {error && (
            <div className="flex items-center gap-2 rounded-lg border border-coral/40 bg-coral/10 px-3 py-2">
              <span className="text-coral text-sm font-semibold">⚠</span>
              <p className="text-xs text-coral/90">{error}</p>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
