// Where someone is along the Plan path. It is only for a path with several steps
// whose order is fixed: the single short forms on the Build and Log paths have
// nothing to show, so they have no breadcrumb. The step list is passed in, so
// when the order of the Plan path changes only the list does.
export default function PathBreadcrumb({ steps, current }: { steps: string[]; current: number }) {
  return (
    <nav aria-label="Progress">
      <ol className="flex flex-wrap items-center justify-center gap-2 font-mono text-[11px] uppercase tracking-wider">
        {steps.map((label, i) => (
          <li key={label} className="flex items-center gap-2">
            {i > 0 && (
              <span aria-hidden="true" className="text-foam-dim/60">
                →
              </span>
            )}
            <span
              aria-current={i === current ? 'step' : undefined}
              className={`rounded-full px-3 py-1.5 ${
                i === current
                  ? 'bg-amber/15 text-amber'
                  : i < current
                  ? 'border border-moss/45 text-foam'
                  : 'border border-moss/45 text-foam-dim'
              }`}
            >
              {i + 1} · {label}
            </span>
          </li>
        ))}
      </ol>
    </nav>
  );
}
