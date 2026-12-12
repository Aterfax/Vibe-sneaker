import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Compass, X } from 'lucide-react';
import { placeTourCard, TourRect } from '../utils/tour';

export type TourStepId =
  | 'welcome'
  | 'feed'
  | 'clocks'
  | 'scope'
  | 'tools'
  | 'drawing'
  | 'contacts'
  | 'layers'
  | 'ground-visibility'
  | 'operator-profiles'
  | 'inspector'
  | 'roster'
  | 'threats'
  | 'explorer'
  | 'actions'
  | 'palette'
  | 'import'
  | 'finish';

interface TourStep {
  id: TourStepId;
  title: string;
  body: string;
  tip?: string;
  /** Value of the target element's data-tour attribute, if any. */
  target?: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: 'welcome',
    title: 'Welcome to Linesman GCI',
    body: 'This is a ground-controlled intercept scope for DCS World: live Tacview feeds, a built-in simulation and imported recordings, with BRAA vectoring, picture calls and threat monitoring. This short tour walks the main controls.',
    tip: 'Use Next and Back (or the arrow keys) to move through the tour, and Escape to leave at any time.',
  },
  {
    id: 'feed',
    title: 'Choose your feed',
    body: 'Pick a server here — by default Hoggit Georgia At War and Training, Victor Romeo Sierra, or the built-in Local Simulation. The Servers button shows the full roster and the relay policy; endpoints and passwords are never sent to your browser.',
    target: 'feed',
  },
  {
    id: 'clocks',
    title: 'Clocks and timers',
    body: 'Three clocks run side by side: ZULU is real UTC, LOCAL is your browser timezone, and MISSION is the feed, simulation or recording clock. Hack timers for TOTs and vul windows live here too, along with pause and speed controls for simulation and playback.',
    target: 'clocks',
  },
  {
    id: 'scope',
    title: 'The radar scope',
    body: 'Drag to pan, scroll or pinch to zoom to the cursor, and click a track to select it. Ctrl/Cmd/Shift-click builds a multi-selection. Bullseye radials, range rings, airbases and trails are drawn here, and the readout at the bottom shows the cursor position.',
    tip: 'Right-drag anywhere for an instant BRAA vector.',
    target: 'scope',
  },
  {
    id: 'tools',
    title: 'Scope tools',
    body: 'Select / Pan is the default tool. BRAA Vector pins a vector between two tracks with bearing, range, aspect, closure and intercept geometry. Watch Bubble places a circle or rectangle zone that alerts when a track of the chosen coalition breaches it.',
    target: 'scope-tools',
  },
  {
    id: 'drawing',
    title: 'Drawing tools and routes',
    body: 'Markpoint, Circle Zone, Polygon Zone and Route tools draw operator annotations on the scope and in Map Explorer: named markpoints, inert annotation zones (dashed violet, no breach alerts — unlike watch bubbles), and plotted courses with live leg bearing, distance and cumulative total. Drag points to edit, rename or delete from the Layers tab list, and export a selection or the whole theatre as GeoJSON, KML or CSV — or import annotations back. They persist per theatre in your browser and render in the 3D layer too.',
    tip: 'Double-click or press Enter to finish a polygon or route; Escape cancels.',
    target: 'scope-tools',
  },
  {
    id: 'contacts',
    title: 'Contacts',
    body: 'Search by callsign, type or pilot — or by tag with an @tag query — and filter by coalition and domain. Tick boxes (or modifier-click) to multi-select, then bulk-tag or watch the selection from the inspector. The eye icon watches a track: it rings it on the scope and sorts it to the top here.',
    target: 'left-panel',
  },
  {
    id: 'layers',
    title: 'Layers, zones and tag profiles',
    body: 'This tab controls the picture: basemap (including a 3D terrain layer with tracks at altitude) and overlays, track icons and labels, trail length, data-block density and coordinate format (DDM, DMS or MGRS). It also holds your watch bubbles and tag profiles, which turn tags into default warning and threat rings.',
    target: 'left-panel',
  },
  {
    id: 'ground-visibility',
    title: 'Ground unit visibility',
    body: 'Choose which ground units to show: All, Friendly, Enemy or None. This is enforced by the server, not just hidden in your browser — a server operator can deny a side entirely (for example enemy SAM and EWR positions on a PvP feed), and options beyond that policy are greyed out. Your choice is remembered per server.',
    target: 'ground-visibility',
  },
  {
    id: 'operator-profiles',
    title: 'Operator profiles',
    body: 'Save the whole console setup as a named operator profile: settings, feed, scope and Map Explorer viewports, watch zones, annotations, tags, rings and ground visibility, all stored in this browser. Load one here or from the command palette, mark one as the default to load on startup, or opt a profile into auto-loading when you switch to a particular server. Profiles export and import as JSON; the scratch pad and watched tracks are deliberately not included. A dot in the header marks unsaved changes to the active profile.',
    tip: 'Not to be confused with tag profiles below, which only turn tags into warning/threat rings.',
    target: 'operator-profiles',
  },
  {
    id: 'inspector',
    title: 'Inspector',
    body: 'The selected track in detail: telemetry, bullseye and coordinates in all three formats, Bogey Dope and Tanker vectors, tags and type tags, and manual warning/threat rings that override profile rings. Pinned BRAA vectors, the vertical airspace stack and the tactical event log sit below.',
    target: 'inspector',
  },
  {
    id: 'roster',
    title: 'Airspace Roster',
    body: 'Every contact as a sortable board. Filter by coalition, domain, type, tagged state or watched-only, multi-select with checkboxes and shift-click ranges, then bulk-tag, tag by type, watch or unwatch. The roster exports to CSV.',
    target: 'roster',
  },
  {
    id: 'threats',
    title: 'Threat Matrix',
    body: 'Each hostile with its nearest friendly unit, BRAA bearing and range, aspect and closure — plus active warning/threat-ring alerts and watch-bubble status, so you can see what needs a call first.',
    target: 'threats',
  },
  {
    id: 'explorer',
    title: 'Map Explorer',
    body: 'Browse any of the fourteen DCS theatres as static map data — airbases, bullseye and watch zones with no live objects. Switch theatre independently of your feed, search or click an airbase for its elevation, runway heading, coordinates and bullseye BRAA. The All theatres option fuses every theatre into one zoomed-out view; its Extents button (top right, left of Recenter) toggles each theatre\'s bounding-extent outline. Exploring never disturbs the operational picture.',
    target: 'explorer',
  },
  {
    id: 'actions',
    title: 'Picture Call and Scratch Pad',
    body: 'Picture Call groups the hostile picture and writes flight-specific bogey-dope calls you can read out or copy as a full radio brief. The Scratch Pad is a persistent notepad for frequencies and timings, stored only in your browser.',
    target: 'header-actions',
  },
  {
    id: 'palette',
    title: 'Command palette',
    body: 'Press Ctrl+K (or the Jump to… button) for a keyboard-first palette: jump straight to a track by callsign, type or @tag, open any theatre in the Map Explorer, switch view or feed, change map layer — including the 3D terrain layer — toggle overlays, load a saved operator profile, or run actions like Picture Call. Arrow keys and Enter drive it; ? lists every keyboard shortcut.',
    tip: 'Theatre results open in Map Explorer, so browsing never disturbs your live picture.',
    target: 'command-palette',
  },
  {
    id: 'import',
    title: 'Recordings and feeds',
    body: 'ACMI & Feed imports Tacview recordings — zipped .acmi or .txt.acmi up to 256 MB, parsed locally in your browser — for timeline playback and debrief. A sample sortie is included if you just want to try it.',
    target: 'import',
  },
  {
    id: 'finish',
    title: 'You are set',
    body: 'Your settings, tags, tag profiles, operator profiles, watch zones and notes persist in this browser between visits and server switches. Reopen this tour any time from the Tour button at the top right.',
    target: 'tour-button',
  },
];

interface GuidedTourProps {
  open: boolean;
  onClose: () => void;
  /** Prepare the interface for a step (switch view, tab or drawer). */
  onPrepareStep: (stepId: TourStepId) => void;
}

export const GuidedTour: React.FC<GuidedTourProps> = ({ open, onClose, onPrepareStep }) => {
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<TourRect | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [cardSize, setCardSize] = useState({ width: 380, height: 280 });
  const cardRef = useRef<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);

  const step = TOUR_STEPS[stepIndex];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === TOUR_STEPS.length - 1;

  const measure = useCallback(() => {
    setViewport({ width: window.innerWidth, height: window.innerHeight });
    if (cardRef.current) {
      setCardSize({
        width: cardRef.current.offsetWidth,
        height: cardRef.current.offsetHeight,
      });
    }
    const target = step.target
      ? document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`)
      : null;
    if (!target) {
      setTargetRect(null);
      return;
    }
    const rect = target.getBoundingClientRect();
    const visible =
      rect.width > 0 &&
      rect.height > 0 &&
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < window.innerHeight &&
      rect.left < window.innerWidth;
    setTargetRect(
      visible
        ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
        : null
    );
  }, [step]);

  // Reset to the first step, focus Next, and return focus on close.
  useEffect(() => {
    if (!open) return;
    setStepIndex(0);
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => nextRef.current?.focus(), 50);
    return () => {
      window.clearTimeout(focusTimer);
      previouslyFocused?.focus();
    };
  }, [open]);

  // Prepare the interface for the step, then measure once it has settled.
  useEffect(() => {
    if (!open) return;
    onPrepareStep(step.id);
    const raf = requestAnimationFrame(measure);
    const timers = [80, 300].map((ms) => window.setTimeout(measure, ms));
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      cancelAnimationFrame(raf);
      timers.forEach((t) => window.clearTimeout(t));
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, step, measure, onPrepareStep]);

  const goNext = useCallback(() => {
    if (isLast) onClose();
    else setStepIndex((i) => Math.min(i + 1, TOUR_STEPS.length - 1));
  }, [isLast, onClose]);

  const goBack = useCallback(() => {
    setStepIndex((i) => Math.max(i - 1, 0));
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goBack();
      } else if (e.key === 'Tab' && cardRef.current) {
        const focusable = Array.from(
          cardRef.current.querySelectorAll<HTMLElement>('button:not([disabled])')
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose, goNext, goBack]);

  if (!open) return null;

  const position = placeTourCard(targetRect, viewport, cardSize);

  return (
    <>
      {/* Dim everything except the spotlighted element. */}
      <div className="fixed inset-0 z-[70]" aria-hidden="true">
        {targetRect ? (
          <div
            className="absolute rounded-lg border-2 border-cyan-400 pointer-events-none motion-safe:transition-all motion-safe:duration-300"
            style={{
              left: targetRect.left - 6,
              top: targetRect.top - 6,
              width: targetRect.width + 12,
              height: targetRect.height + 12,
              boxShadow: '0 0 0 9999px rgba(2, 6, 23, 0.72)',
            }}
          />
        ) : (
          <div className="absolute inset-0 bg-slate-950/70" />
        )}
      </div>

      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="guided-tour-title"
        aria-describedby="guided-tour-body"
        className="fixed z-[71] w-[min(380px,calc(100vw-32px))] max-h-[calc(100vh-32px)] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1018] shadow-2xl motion-safe:transition-all motion-safe:duration-300"
        style={{ left: position.left, top: position.top }}
      >
        <div className="p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2 text-cyan-600 dark:text-cyan-400">
              <Compass className="w-4 h-4" aria-hidden="true" />
              <span className="text-[11px] font-semibold uppercase tracking-wider">
                Interface tour
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close tour"
              className="p-1 -m-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div aria-live="polite">
            <h2
              id="guided-tour-title"
              className="mt-2 text-base font-bold text-slate-900 dark:text-slate-100"
            >
              {step.title}
            </h2>
            <p
              id="guided-tour-body"
              className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300"
            >
              {step.body}
            </p>
            {step.tip && (
              <p className="mt-2 text-sm leading-relaxed text-cyan-700 dark:text-cyan-300">
                {step.tip}
              </p>
            )}
          </div>

          <div
            className="mt-4 h-1 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden"
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={TOUR_STEPS.length}
            aria-valuenow={stepIndex + 1}
            aria-label={`Step ${stepIndex + 1} of ${TOUR_STEPS.length}`}
          >
            <div
              className="h-full bg-cyan-500 motion-safe:transition-all motion-safe:duration-300"
              style={{ width: `${((stepIndex + 1) / TOUR_STEPS.length) * 100}%` }}
            />
          </div>

          <div className="mt-4 flex items-center gap-2">
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {stepIndex + 1} / {TOUR_STEPS.length}
            </span>
            <div className="flex-1" />
            {!isLast && (
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 text-xs font-medium rounded-md text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 transition-colors"
              >
                Skip tour
              </button>
            )}
            <button
              type="button"
              onClick={goBack}
              disabled={isFirst}
              className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 enabled:hover:bg-slate-50 dark:enabled:hover:bg-slate-800 disabled:opacity-40 transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              Back
            </button>
            <button
              ref={nextRef}
              type="button"
              onClick={goNext}
              className="flex items-center gap-1 px-4 py-1.5 text-xs font-semibold rounded-md bg-cyan-500 hover:bg-cyan-400 text-slate-950 transition-colors"
            >
              {isLast ? (
                <>
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  Finish
                </>
              ) : (
                <>
                  Next
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </>
  );
};
