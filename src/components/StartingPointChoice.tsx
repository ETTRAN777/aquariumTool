export type StartingPath = 'plan' | 'build' | 'log';

// The first click in New Tank. It decides where someone starts and nothing
// else: every page stays reachable from the menu afterwards, so none of these
// is a mode or a permanent classification. The titles describe where the person
// is, not which page they lead to: the app has pages called Plan and Log, and
// cards named after them contradicted the menu (a card called "Plan" opened the
// questions, while the one called "Build" opened the page the menu calls Plan).
// Each card still says plainly where it leads in its footer.
const OPTIONS: {
  path: StartingPath;
  title: string;
  lead: string;
  body: string;
  opens: string;
}[] = [
  {
    path: 'plan',
    title: 'Just an idea',
    lead: "I haven't decided what's going in it yet.",
    body: 'Answer a few questions and Tidemark suggests what fits, with a plan to match. Or start with a blank tank and fill it in yourself.',
    opens: 'tank types, or Blank',
  },
  {
    path: 'build',
    title: 'Setting up',
    lead: "I know what's going in it, and I'm getting it ready.",
    body: "Tick off what's done and keep track of what's left, one step at a time. Already have a plan written out? Import it below.",
    opens: 'your Plan checklist',
  },
  {
    path: 'log',
    title: 'Already running',
    lead: 'I just want to start keeping notes.',
    body: 'Skip the setup and log what happens, week by week.',
    opens: 'your Log',
  },
];

function Arrow() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
      className="ml-auto shrink-0 text-amber transition-transform group-hover:translate-x-0.5"
    >
      <path
        d="M3 8h10M9 4l4 4-4 4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// `lighter` is for the first run, where nothing sits behind the page: the cards
// normally use the page's own dark base color and rely on the lighter backdrop
// of the menu layout to read as raised, so on a bare page they take that lighter
// color themselves instead. With a tank the page is already on the lighter
// backdrop, and a lighter card there would disappear into it, so they stay as is.
export default function StartingPointChoice({
  onPick,
  lighter = false,
}: {
  onPick: (path: StartingPath) => void;
  lighter?: boolean;
}) {
  return (
    // The cards share their rows (title, lead, body, footer) through a subgrid, so
    // the lead lines and the footers line up across the three however many lines
    // each title or description wraps to at a given width.
    <div className="grid md:grid-cols-3 gap-x-5 gap-y-5 items-stretch">
      {OPTIONS.map((o) => (
        <button
          key={o.path}
          type="button"
          onClick={() => onPick(o.path)}
          className={`group card text-left p-7 grid row-span-4 grid-rows-subgrid gap-y-4 transition-colors hover:border-amber/70 ${
            lighter ? 'bg-deepwater-2' : ''
          }`}
        >
          <h2 className="font-display text-3xl font-semibold leading-tight">{o.title}</h2>
          <p className="text-[17px] leading-snug text-foam">{o.lead}</p>
          <p className="text-sm leading-relaxed text-foam-dim">{o.body}</p>
          <div className="flex items-center gap-2 border-t border-moss/35 pt-4 font-mono text-xs text-foam-dim">
            <span>Opens</span>
            <span className="text-amber">{o.opens}</span>
            <Arrow />
          </div>
        </button>
      ))}
    </div>
  );
}