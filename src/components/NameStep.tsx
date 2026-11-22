import { NAME_MAX_LENGTH, STYLE_MAX_LENGTH, closestStandardDimensions } from '../lib/constants';
import type { TankTemplate } from '../data/templates';
import WaterTypeToggle from './WaterTypeToggle';

// The last step of the Plan path. The name used to be asked first, before the
// questions that help someone work out what the tank even is; now it comes once
// that is known. This replaces the old details form, with the same fields and
// the same limits.
//
// Size is only a field here when it hasn't been answered yet: the questionnaire
// asks it first, and the recommended items it produced were scaled to that
// answer, so changing it here would quietly leave them sized for a different
// tank. In that case it is shown as a chip, with a link back to the question to
// change it. Blank has no questions, and skipping the questions can happen
// before the size question, so both of those ask for it here.
export default function NameStep({
  template,
  itemCount,
  lockedSize,
  showWaterType,
  waterType,
  onWaterType,
  name,
  onName,
  sizeGallons,
  onSize,
  dimensions,
  onDimensions,
  style,
  onStyle,
  error,
  onChangeSize,
  onSubmit,
  onBack,
}: {
  template: TankTemplate;
  itemCount: number;
  lockedSize: number | null;
  // Only the Blank route asks: every other template says what kind of water it is for.
  showWaterType: boolean;
  waterType: 'freshwater' | 'saltwater';
  onWaterType: (v: 'freshwater' | 'saltwater') => void;
  name: string;
  onName: (v: string) => void;
  sizeGallons: string;
  onSize: (v: string) => void;
  dimensions: string;
  onDimensions: (v: string) => void;
  style: string;
  onStyle: (v: string) => void;
  error: string | null;
  onChangeSize: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onBack: () => void;
}) {
  return (
    <form onSubmit={onSubmit} className="card p-8 space-y-6">
      <div className="space-y-2">
        <p className="font-mono text-[11px] uppercase tracking-widest text-foam-dim">Last step</p>
        <h1 className="font-display text-4xl font-semibold leading-tight">Name your tank</h1>
        <p className="text-[15px] leading-relaxed text-foam-dim">
          {template.questionnaire
            ? "You know roughly what's going in it now, so this is the easy part."
            : 'A name and a size, and you are set.'}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-sand/10 px-3 py-1.5 text-xs font-medium text-sand">{template.name}</span>
        {lockedSize !== null && (
          <span className="inline-flex items-center gap-2 rounded-full bg-sand/10 px-3 py-1.5 text-xs font-medium text-sand">
            {lockedSize} gallons
            <button type="button" onClick={onChangeSize} className="text-amber hover:underline">
              Change
            </button>
          </span>
        )}
        {itemCount > 0 && (
          <span className="rounded-full bg-sand/10 px-3 py-1.5 text-xs font-medium text-sand">
            {itemCount} recommended item{itemCount === 1 ? '' : 's'} ready
          </span>
        )}
      </div>

      <div className="space-y-4">
        <div>
          <label htmlFor="name-step-name" className="field-label">
            Tank name
          </label>
          <input
            id="name-step-name"
            placeholder="e.g. The Shrimp Tank, Guppy 20L"
            value={name}
            onChange={(e) => onName(e.target.value)}
            className="field font-medium"
            required
            autoFocus
            maxLength={NAME_MAX_LENGTH}
          />
          {name.length === NAME_MAX_LENGTH && (
            <p className="text-[11px] text-coral font-medium mt-1">
              ⚠ Tank names can't exceed {NAME_MAX_LENGTH} characters.
            </p>
          )}
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          {lockedSize === null && (
            <div>
              <label htmlFor="name-step-size" className="field-label">
                Size (gallons)
              </label>
              <input
                id="name-step-size"
                type="number"
                value={sizeGallons}
                onChange={(e) => onSize(e.target.value)}
                placeholder="10"
                required
                min="0.1"
                step="any"
                className="field"
              />
              {template.minGallons > 0.5 && (
                <p className="text-[11px] text-foam-dim/60 mt-1">
                  {template.name} needs at least {template.minGallons}gal
                </p>
              )}
            </div>
          )}
          <div>
            <label htmlFor="name-step-dims" className="field-label">
              Dimensions (optional)
            </label>
            <input
              id="name-step-dims"
              value={dimensions}
              onChange={(e) => onDimensions(e.target.value)}
              placeholder={closestStandardDimensions(Number(lockedSize ?? sizeGallons) || 10)}
              className="field"
            />
            <p className="text-[11px] text-foam-dim/60 mt-1">
              Left blank, this fills in from the closest standard size for the gallons you gave.
            </p>
          </div>
          <div className={lockedSize === null ? 'sm:col-span-2' : ''}>
            <label htmlFor="name-step-style" className="field-label">
              Short description (optional)
            </label>
            <input
              id="name-step-style"
              value={style}
              onChange={(e) => onStyle(e.target.value)}
              placeholder="e.g. Low-tech planted, biotope, minimalist hardscape, blackwater"
              className="field"
              maxLength={STYLE_MAX_LENGTH}
            />
            {style.length === STYLE_MAX_LENGTH && (
              <p className="text-[11px] text-coral font-medium mt-1">
                ⚠ Short descriptions can't exceed {STYLE_MAX_LENGTH} characters.
              </p>
            )}
          </div>
        </div>
      </div>

      {showWaterType && (
        <div>
          <p className="field-label">Water type</p>
          <WaterTypeToggle value={waterType} onChange={onWaterType} />
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-coral/40 bg-coral/10 px-3 py-2">
          <span className="text-coral text-sm font-semibold">⚠</span>
          <p className="text-xs text-coral/90">{error}</p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary">
          Create tank
        </button>
        <button type="button" onClick={onBack} className="btn btn-ghost">
          Back
        </button>
      </div>
    </form>
  );
}