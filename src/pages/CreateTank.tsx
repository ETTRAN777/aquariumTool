import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useData } from '../lib/DataContext';
import { TANK_TEMPLATES, buildTankFromTemplate, type TankTemplate } from '../data/templates';
import { importData, parseBackupJson, tankContentKey, computeImportDiff, topImportDiffs, restoreMissingPhotos, wouldRestorePhotos } from '../lib/storage';
import { downloadBackup } from '../lib/googleDrive';
import TankQuestionnaire from '../components/TankQuestionnaire';
import StartingPointChoice, { type StartingPath } from '../components/StartingPointChoice';
import QuickTankForm, { type QuickTankDetails } from '../components/QuickTankForm';
import PathBreadcrumb from '../components/PathBreadcrumb';
import SizeQuestion from '../components/SizeQuestion';
import NameStep from '../components/NameStep';
import type { Tank, RecommendedRosterItem } from '../types';
import { closestStandardDimensions } from '../lib/constants';

// Blank is the one template with nothing pre-filled, so the picker gives it its
// own quiet row instead of a card of equal weight with the six that carry fields,
// a blurb and a questionnaire. Matched by id so a rename never breaks the layout.
const BLANK_TEMPLATE_ID = 'blank';

export default function CreateTank({ onDone }: { onDone?: () => void }) {
  const { data, createTank, updateTank } = useData();
  const navigate = useNavigate();
  // Which starting point was picked on the first screen; null means that first
  // screen is showing. Only the Plan path uses the template picker below.
  const [path, setPath] = useState<StartingPath | null>(null);
  const [selected, setSelected] = useState<TankTemplate | null>(null);
  // True while the questionnaire is on its results screen; drives the breadcrumb.
  const [atResults, setAtResults] = useState(false);
  const [name, setName] = useState('');
  const [sizeGallons, setSizeGallons] = useState('');
  const [dimensions, setDimensions] = useState('');
  const [style, setStyle] = useState('');
  // Only used on the Blank route, which has no template to say what kind of water it is for.
  const [waterType, setWaterType] = useState<'freshwater' | 'saltwater'>('freshwater');
  // Where the Plan path is: choosing a type, answering the questions (size first),
  // or the last step, naming the tank.
  const [planStage, setPlanStage] = useState<'type' | 'questions' | 'name'>('type');
  // The size answered on the first question, and the items the questions produced.
  // The items were scaled to that size, which is why it is kept alongside them.
  const [size, setSize] = useState<number | null>(null);
  const [items, setItems] = useState<RecommendedRosterItem[]>([]);
  const [sizeError, setSizeError] = useState<string | null>(null);

  const [importedTanks, setImportedTanks] = useState<Tank[] | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [driveDownloadStatus, setDriveDownloadStatus] = useState<'idle' | 'loading'>('idle');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [chosenFileName, setChosenFileName] = useState<string | null>(null);

  // Drops everything half-chosen on the Plan path so the next try starts clean.
  function resetPlan() {
    setSelected(null);
    setPlanStage('type');
    setSize(null);
    setItems([]);
    setAtResults(false);
    setName('');
    setSizeGallons('');
    setDimensions('');
    setStyle('');
    setWaterType('freshwater');
    setSizeError(null);
  }

  // Choosing a type moves straight on: to its questions, which start with size, or
  // for a template with no questions (Blank) to the last step.
  function pickTemplate(t: TankTemplate) {
    resetPlan();
    setSelected(t);
    setPlanStage(t.questionnaire ? 'questions' : 'name');
  }

  function pickSize(gallons: number) {
    setSize(gallons);
    setSizeGallons(String(gallons));
    setSizeError(null);
  }

  // Questions finished, or skipped (with no items), on to naming the tank.
  function toName(chosen: RecommendedRosterItem[]) {
    setItems(chosen);
    setSizeError(null);
    setPlanStage('name');
  }

  // Back from the last step goes to wherever it was reached from: the questions
  // (still where they were left, since the questionnaire stays mounted) or, for a
  // template with none, the picker. It never leaves the New Tank flow.
  function backFromName() {
    setSizeError(null);
    if (selected?.questionnaire) setPlanStage('questions');
    else resetPlan();
  }

  // Changing the size means answering the questions again, since the items they
  // produced were scaled to the old one.
  function changeSize() {
    setSize(null);
    setItems([]);
    setAtResults(false);
    setPlanStage('questions');
  }

  // Back to the first screen from any path.
  function changeStartingPoint() {
    setPath(null);
    resetPlan();
  }

  // The Build and Log paths skip templates, so the tank is built from Blank with
  // the few things the short form asked for layered on top, and it lands on the
  // page that path promised (the Plan page or the Log) instead of the Dashboard.
  function createQuick(kind: 'build' | 'log', d: QuickTankDetails) {
    const blank = TANK_TEMPLATES.find((t) => t.id === BLANK_TEMPLATE_ID);
    if (!blank) return;
    const tank = buildTankFromTemplate(blank, {
      name: d.name,
      sizeGallons: d.sizeGallons,
      dimensions: closestStandardDimensions(d.sizeGallons),
      style: 'Your Tank',
    });
    createTank({
      ...tank,
      waterType: d.waterType,
      startDate: d.startDate ?? '',
      startedAs: kind === 'build' ? 'setup' : 'running',
    });
    navigate(kind === 'build' ? '/checklist' : '/log');
  }

  function submitName(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !selected) return;

    // The `required` attribute on the input blocks a fully-empty submit at
    // the browser level, but that's not airtight on its own — a value like
    // "-3" or "0" passes `required` (it's non-empty) while still being
    // meaningless as a tank size. This check is the real gate: it demands
    // an actual positive number rather than falling back to a default like
    // `Number(sizeGallons) || 10` would. That fallback pattern is the
    // trap — `Number('')` is `0`, which is falsy, so leaving the field
    // untouched (relying on the placeholder as if it were the value)
    // silently produced a real "10" tank behind the scenes. Blank was
    // never actually 10; it just looked like it because the placeholder
    // text is visually identical to real input. Rejecting it explicitly
    // here closes that gap.
    const parsedGallons = Number(sizeGallons);
    if (sizeGallons.trim() === '' || !Number.isFinite(parsedGallons) || parsedGallons <= 0) {
      setSizeError('Enter a tank size — this field can\'t be left blank.');
      return;
    }

    // Reached with a size already answered, the question enforced this minimum;
    // this catches the paths that ask for size here instead.
    if (parsedGallons < selected.minGallons) {
      setSizeError(
        `${selected.name} needs at least ${selected.minGallons} gallons to work at all — this size won't support it. Try a bigger tank, or a different tank type.`
      );
      return;
    }
    setSizeError(null);

    // An empty description defaults to the template name — "Your Tank"
    // specifically for Blank, since it has no template name worth reusing.
    const defaultDescription = selected.id === 'blank' ? 'Your Tank' : selected.name;

    const tank = buildTankFromTemplate(
      selected,
      {
        name: name.trim(),
        sizeGallons: parsedGallons,
        dimensions: dimensions.trim() || closestStandardDimensions(parsedGallons),
        style: style.trim() || defaultDescription,
      },
      items
    );
    // Blank is the one template with no water type of its own to keep, so it uses the choice made on this step.
    // Everything made on the Plan path started as "just an idea", Blank included.
    createTank({ ...(selected.id === BLANK_TEMPLATE_ID ? { ...tank, waterType } : tank), startedAs: 'idea' });
    onDone?.();
  }

  function applyImportResult(parsed: { data: { tanks: Tank[] }; warnings: string[] }) {
    if (parsed.data.tanks.length === 0) {
      setImportError('That file has no tanks in it.');
      setImportedTanks(null);
    } else {
      setImportedTanks(parsed.data.tanks);
      setImportWarnings(parsed.warnings);
    }
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setChosenFileName(file.name);
    setImportError(null);
    setImportWarnings([]);
    try {
      applyImportResult(await importData(file));
    } catch {
      setImportError('Could not read that file — is it a tank tracker backup?');
      setImportedTanks(null);
    }
    e.target.value = '';
  }

  // Reuses parseBackupJson — the exact same validation/normalization
  // importData() runs on a file-picker upload — so a Drive download lands
  // in this same dedup UI, same truncation warnings, same everything.
  // Nothing downstream of this function needs to know or care that the
  // JSON came from Drive instead of a local file.
  async function handleDriveDownload() {
    setImportError(null);
    setImportWarnings([]);
    setDriveDownloadStatus('loading');
    try {
      const jsonText = await downloadBackup();
      if (jsonText === null) {
        setImportError("No backup found in your Google Drive yet — try 'Google Drive → Upload' from another device first.");
        setImportedTanks(null);
      } else {
        applyImportResult(parseBackupJson(jsonText));
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Could not download from Google Drive.');
      setImportedTanks(null);
    } finally {
      setDriveDownloadStatus('idle');
    }
  }

  // Arriving here via the navbar's Google Drive picker → Download already
  // declared intent — skip making the user press the button again and go
  // straight to the fetch, landing directly on the diff/dedup screen.
  // Nothing commits here on its own; walking away without picking
  // Replace/Keep-both is a safe, do-nothing abort.
  const location = useLocation();
  useEffect(() => {
    if ((location.state as { autoDownloadDrive?: boolean } | null)?.autoDownloadDrive) {
      handleDriveDownload();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fresh id — this is landing alongside whatever tanks already exist,
  // never overwriting them by default.
  function importAsNew(tank: Tank) {
    createTank({ ...tank, id: crypto.randomUUID() });
    onDone?.();
  }

  // Bulk version of importAsNew — only touches tanks with no name match in
  // the existing collection, so anything that needs a replace/keep-both
  // decision is left alone for the per-tank controls below. Fires onDone
  // once at the end instead of after every tank, which was the actual bug:
  // importAsNew closed the import view after the very first click, so a
  // backup with several brand-new tanks required reopening "New tank" once
  // per tank just to import the rest.
  function importAllNew() {
    if (!importedTanks) return;
    const newOnes = importedTanks.filter(
      (t) =>
        !data.tanks.find(
          (existing) => existing.name.trim().toLowerCase() === t.name.trim().toLowerCase()
        )
    );
    for (const t of newOnes) {
      createTank({ ...t, id: crypto.randomUUID() });
    }
    onDone?.();
  }

  function replaceExisting(imported: Tank, existing: Tank) {
    updateTank({ ...restoreMissingPhotos(imported, existing), id: existing.id });
    onDone?.();
  }

  // The Plan path's steps: the questions (size first) and the review of their items
  // come before the name. A template with no questions (Blank) goes straight from
  // choosing a type to naming the tank, so its path is two steps.
  const planSteps =
    selected && !selected.questionnaire
      ? ['Tank type', 'Name your tank']
      : ['Tank type', 'Questions', 'Your items', 'Name your tank'];

  // On a first run this page is the whole window, so it sits in the middle of it
  // rather than hugging the top, which left a short form floating above a tall
  // empty screen. When the content is taller than the window it simply flows from
  // the top and scrolls. With a tank the page renders inside Layout, under the
  // menu bar, and stays top-aligned like every other page.
  const centered = (content: React.ReactNode) =>
    onDone ? content : <div className="min-h-screen flex flex-col justify-center">{content}</div>;

  return centered(
    // Wider than the page used to be, to match the other pages (most use max-w-5xl)
    // and give the cards and the corner links room. On a first run there is no
    // Layout around this page to supply side padding, so it supplies its own. The
    // w-full is needed because auto side margins stop a flex child from stretching.
    <div className={`max-w-5xl mx-auto w-full py-10 space-y-8 ${onDone ? '' : 'px-6 md:px-10'}`}>
      {path === null && (
        <>
          <div className="text-center space-y-3">
            <p className="font-mono text-xs tracking-widest text-amber uppercase">
              {onDone ? 'New tank' : 'Welcome'}
            </p>
            <h1 className="font-display text-5xl font-semibold leading-tight">
              What phase is your tank in?
            </h1>
            <p className="text-foam-dim max-w-xl mx-auto">
              Pick a starting point. Everything stays available once your tank is set up, so this
              only decides where you land first.
            </p>
          </div>

          <StartingPointChoice onPick={setPath} lighter={!onDone} />

          <div className="card border-amber/40 p-5 space-y-3">
            <div className="space-y-1.5">
              <p className="field-label">Already have something?</p>
              <p className="text-xs text-foam-dim max-w-3xl">
                Bring in a backup from another device, or hand your own build plan to an AI
                assistant and import what it generates — either way you skip the questions. New
                tanks land alongside whatever you already have, and if one matches a tank you've
                already got, you'll be offered a choice instead of ending up with a duplicate.
              </p>
              <Link to="/docs" className="inline-block text-xs text-amber hover:underline">
                Import an AI-made plan: view the docs →
              </Link>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json"
                onChange={handleImportFile}
                className="hidden"
              />
              <button
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-1.5 rounded-md text-xs font-medium border border-moss/30 text-foam-dim hover:text-foam hover:border-moss/60 transition-colors"
              >
                Choose File
              </button>
              <span className="text-xs text-foam-dim/60 truncate max-w-[220px]">
                {chosenFileName ?? 'No file chosen'}
              </span>
              <span className="text-foam-dim/50 text-xs">or</span>
              <button
                onClick={handleDriveDownload}
                disabled={driveDownloadStatus === 'loading'}
                className="px-3 py-1.5 rounded-md text-xs font-medium border border-moss/30 text-foam-dim hover:text-foam hover:border-moss/60 transition-colors disabled:opacity-60"
              >
                {driveDownloadStatus === 'loading' ? 'Checking Drive…' : 'Download from Google Drive'}
              </button>
            </div>
            {importError && <p className="text-xs text-coral">{importError}</p>}
            {importWarnings.length > 0 && (
              <div className="bg-amber/10 border border-amber/30 rounded-md px-3 py-2 space-y-1">
                <p className="text-xs text-amber font-medium">
                  ⚠ Some fields were shortened to fit — the rest of the import went through fine.
                </p>
                {importWarnings.map((w, i) => (
                  <p key={i} className="text-xs text-foam-dim">
                    {w}
                  </p>
                ))}
              </div>
            )}
            {importedTanks && (() => {
              const newOnes = importedTanks.filter(
                (t) =>
                  !data.tanks.find(
                    (existing) => existing.name.trim().toLowerCase() === t.name.trim().toLowerCase()
                  )
              );
              return newOnes.length > 1 ? (
                <div className="flex items-center justify-between gap-3 bg-deepwater-2 rounded-md px-3 py-2">
                  <p className="text-xs text-foam-dim">
                    {newOnes.length} tanks in this file are brand new — bring them all in at once,
                    or handle each one individually below.
                  </p>
                  <button onClick={importAllNew} className="btn btn-primary shrink-0 text-xs">
                    Import all {newOnes.length} new tanks
                  </button>
                </div>
              ) : null;
            })()}
            {importedTanks && (
              <div className="space-y-2 pt-2 border-t border-moss/15">
                {importedTanks.map((t) => {
                  const existingByName = data.tanks.find(
                    (existing) => existing.name.trim().toLowerCase() === t.name.trim().toLowerCase()
                  );
                  const isExactDuplicate =
                    existingByName && tankContentKey(existingByName) === tankContentKey(t);

                  return (
                    <div key={t.id} className="bg-deepwater-2 rounded-md px-3 py-2 space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm text-foam font-medium">{t.name}</p>
                          <p className="text-xs text-foam-dim">
                            {t.sizeGallons} gal · {t.roster.length} roster items ·{' '}
                            {t.checklist.length} checklist steps · {t.logs.length} log entries
                          </p>
                        </div>

                        {!existingByName && (
                          <button
                            onClick={() => importAsNew(t)}
                            className="btn btn-secondary shrink-0"
                          >
                            Import this tank
                          </button>
                        )}

                        {isExactDuplicate && (
                          <button
                            onClick={() => importAsNew(t)}
                            className="btn btn-ghost shrink-0 text-xs"
                            title="You already have an identical copy of this tank"
                          >
                            Import anyway (duplicate)
                          </button>
                        )}
                      </div>

                      {isExactDuplicate && (
                        <p className="text-xs text-foam-dim/70 pl-0.5">
                          ✓ Already have this exact tank — nothing new to bring in.
                        </p>
                      )}

                      {existingByName && !isExactDuplicate && (
                        <div className="space-y-1.5">
                          <p className="text-xs text-sand pl-0.5">
                            You already have a tank named "{existingByName.name}" with different
                            data — replace it, or keep both?
                          </p>
                          {(() => {
                            const { shown, overflow } = topImportDiffs(computeImportDiff(existingByName, t));
                            return shown.length > 0 ? (
                              <ul className="text-xs text-foam-dim pl-0.5 space-y-1">
                                {shown.map((d, i) => (
                                  <li key={i}>
                                    • {d.label}
                                    {d.detail && (
                                      <ul className="pl-4 text-foam-dim/70">
                                        <li>- Old: {d.detail.old}</li>
                                        <li>- New: {d.detail.new}</li>
                                      </ul>
                                    )}
                                  </li>
                                ))}
                                {overflow > 0 && <li className="text-foam-dim/60">and {overflow} more…</li>}
                              </ul>
                            ) : null;
                          })()}
                          {wouldRestorePhotos(t, existingByName) && (
                            <p className="text-xs text-amber pl-0.5">
                              📷 This import has no log photos — Replace will keep the photos already on
                              your current logs rather than clearing them.
                            </p>
                          )}
                          <div className="flex gap-2">
                            <button
                              onClick={() => replaceExisting(t, existingByName)}
                              className="btn btn-secondary text-xs"
                            >
                              Replace existing
                            </button>
                            <button
                              onClick={() => importAsNew(t)}
                              className="btn btn-ghost text-xs"
                            >
                              Keep both
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {path === 'plan' && (
        <>
          {planStage === 'type' && (
            <>
              <div className="space-y-4">
                <button
                  type="button"
                  onClick={changeStartingPoint}
                  className="text-xs text-foam-dim hover:text-foam transition-colors"
                >
                  ← Change starting point
                </button>
                <PathBreadcrumb steps={planSteps} current={0} />
                <div className="text-center space-y-3">
                  <p className="font-mono text-xs tracking-widest text-amber uppercase">Just an idea</p>
                  <h1 className="font-display text-4xl font-semibold">What kind of tank are you planning?</h1>
                  <p className="text-foam-dim max-w-xl mx-auto">
                    Each type comes with its own questions, its own tracking fields and a starter plan.
                    Pick the closest one.
                  </p>
                </div>
              </div>

              <div className="space-y-5">
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5 items-stretch">
                  {TANK_TEMPLATES.filter((t) => t.id !== BLANK_TEMPLATE_ID).map((t) => (
                    <TemplateCard key={t.id} template={t} onPick={() => pickTemplate(t)} />
                  ))}
                </div>
                {TANK_TEMPLATES.filter((t) => t.id === BLANK_TEMPLATE_ID).map((t) => (
                  <BlankTemplateRow key={t.id} template={t} onPick={() => pickTemplate(t)} />
                ))}
              </div>
            </>
          )}

          {/* The first question: size. Everything after it scales to this answer. */}
          {planStage === 'questions' && selected?.questionnaire && size === null && (
            <div className="max-w-4xl mx-auto w-full space-y-6">
              <PathBreadcrumb steps={planSteps} current={1} />
              <SizeQuestion
                template={selected}
                onPick={pickSize}
                onSkip={() => toName([])}
                onChangeType={resetPlan}
              />
            </div>
          )}

          {/* The type's own questions. Once size is known this stays mounted, hidden
              while the last step shows, so Back from that step returns to exactly
              where the questions were left, answers and ticked items included. */}
          {selected?.questionnaire && size !== null && (
            <div hidden={planStage !== 'questions'} className="max-w-2xl mx-auto w-full space-y-6">
              {planStage === 'questions' && <PathBreadcrumb steps={planSteps} current={atResults ? 2 : 1} />}
              <div className="text-center">
                <p className="font-mono text-xs tracking-widest text-amber uppercase mb-2">
                  {selected.name} — a few quick questions
                </p>
                <h1 className="font-display text-3xl font-semibold">
                  Let's find the right starting roster
                </h1>
              </div>
              <TankQuestionnaire
                key={`${selected.id}-${size}`}
                root={selected.questionnaire}
                sizeGallons={size}
                onComplete={toName}
                onSkip={() => toName([])}
                onStage={setAtResults}
                onExit={() => setSize(null)}
                exitLabel="← Change size"
              />
            </div>
          )}

          {planStage === 'name' && selected && (
            <div className="max-w-2xl mx-auto w-full space-y-6">
              <PathBreadcrumb steps={planSteps} current={planSteps.length - 1} />
              <NameStep
                template={selected}
                itemCount={items.length}
                lockedSize={selected.questionnaire ? size : null}
                showWaterType={selected.id === BLANK_TEMPLATE_ID}
                waterType={waterType}
                onWaterType={setWaterType}
                name={name}
                onName={setName}
                sizeGallons={sizeGallons}
                onSize={setSizeGallons}
                dimensions={dimensions}
                onDimensions={setDimensions}
                style={style}
                onStyle={setStyle}
                error={sizeError}
                onChangeSize={changeSize}
                onSubmit={submitName}
                onBack={backFromName}
              />
            </div>
          )}
        </>
      )}

      {(path === 'build' || path === 'log') && (
        <QuickTankForm
          key={path}
          kind={path}
          onCreate={(d) => createQuick(path, d)}
          onChangeStart={changeStartingPoint}
          links={
            path === 'build'
              ? [
                  { label: 'Not sure what to keep? Take the questionnaire', onClick: () => setPath('plan') },
                  { label: 'Already running? Go straight to the Log', onClick: () => setPath('log') },
                ]
              : [
                  { label: 'Still setting up? Start with a checklist', onClick: () => setPath('build') },
                  { label: 'Not sure what to keep? Take the questionnaire', onClick: () => setPath('plan') },
                ]
          }
        />
      )}

    </div>
  );
}

function PickerArrow() {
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

// One template as a card: which kind of water it is for, a large name, the
// blurb, and the tracking fields it pre-fills as tags under a "Tracks" label.
// Choosing one moves straight on to its questions, so the card has no selected
// state of its own.
function TemplateCard({ template, onPick }: { template: TankTemplate; onPick: () => void }) {
  return (
    <button
      type="button"
      onClick={onPick}
      data-template={template.id}
      className="group card text-left p-7 flex flex-col gap-4 transition-colors hover:border-amber/70"
    >
      <span className="font-mono text-[11px] uppercase tracking-widest text-amber">
        {template.waterType === 'saltwater' ? 'Saltwater' : 'Freshwater'}
      </span>
      <h3 className="font-display text-3xl font-semibold leading-tight">{template.name}</h3>
      <p className="text-[15px] leading-relaxed text-foam-dim">{template.description}</p>
      {template.customFields.length > 0 && (
        <div className="flex flex-col gap-2">
          <span className="font-mono text-[10px] uppercase tracking-widest text-foam-dim/60">
            Tracks
          </span>
          <div className="flex flex-wrap gap-1.5">
            {template.customFields.map((f) => (
              <span
                key={f.label}
                className="rounded-lg border border-sand/35 bg-sand/10 px-2.5 py-1.5 text-xs font-medium leading-tight text-sand"
              >
                {f.label}
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="mt-auto flex items-center gap-2 border-t border-moss/35 pt-4 font-mono text-xs text-foam-dim">
        <span>Starts with</span>
        <span className="text-amber">{template.questionnaire ? 'its questions' : 'the basics'}</span>
        <PickerArrow />
      </div>
    </button>
  );
}

// Blank, as a quiet dashed row under the cards: no fields, no blurb beyond one
// line, no questions.
function BlankTemplateRow({ template, onPick }: { template: TankTemplate; onPick: () => void }) {
  return (
    <button
      type="button"
      onClick={onPick}
      data-template={template.id}
      className="group w-full text-left rounded-2xl border border-dashed border-foam-dim/40 hover:border-amber/70 px-7 py-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 transition-colors"
    >
      <div className="max-w-xl">
        <h3 className="font-display text-2xl font-semibold leading-tight">{template.name}</h3>
        <p className="mt-1.5 text-[15px] leading-relaxed text-foam-dim">{template.description}</p>
      </div>
      <div className="flex items-center gap-2 font-mono text-xs text-foam-dim">
        <span>No questions, just</span>
        <span className="text-amber">the basics</span>
        <PickerArrow />
      </div>
    </button>
  );
}