// Freshwater or saltwater, as two toggle buttons. Shared by the short forms and by
// the Blank route's last step, the two places a tank is made with no template, and
// so with no template to say which kind of water it is for.
export default function WaterTypeToggle({
  value,
  onChange,
}: {
  value: 'freshwater' | 'saltwater';
  onChange: (v: 'freshwater' | 'saltwater') => void;
}) {
  return (
    <div role="group" aria-label="Water type" className="flex flex-wrap gap-2">
      {(['freshwater', 'saltwater'] as const).map((w) => (
        <button
          key={w}
          type="button"
          aria-pressed={value === w}
          onClick={() => onChange(w)}
          className={`px-4 py-2.5 rounded-lg border text-sm transition-colors ${
            value === w
              ? 'border-amber bg-amber/10 text-foam'
              : 'border-moss/40 text-foam-dim hover:border-moss/70'
          }`}
        >
          {w === 'freshwater' ? 'Freshwater' : 'Saltwater'}
        </button>
      ))}
    </div>
  );
}
