import React, { useEffect, useRef, useState } from 'react';
import {
  Circle,
  Crosshair,
  Download,
  MapPin,
  Pentagon,
  Route,
  Shapes,
  Trash2,
  Upload,
} from 'lucide-react';
import type { Annotation, AnnotationKind, GeoPoint, ScopeSettings } from '../types/gci';
import { formatCoordinates } from '../utils/coords';
import { computeBullseye, formatBearing, formatDistance } from '../utils/geo';
import {
  MAX_ANNOTATION_NAME,
  annotationCentroid,
  annotationsToCsv,
  annotationsToGeoJson,
  annotationsToKml,
  circleAreaNm2,
  parseAnnotationsFile,
  polygonAreaNm2,
  routeLegs,
} from '../utils/annotations';

export interface AnnotationPanelProps {
  annotations: Annotation[];
  selectedAnnotationId: string | null;
  theaterName: string;
  bullseye: { name: string; lat: number; lon: number };
  magneticVarDeg: number;
  settings: ScopeSettings;
  onSelectAnnotation: (id: string | null) => void;
  onRenameAnnotation: (id: string, name: string) => void;
  onDeleteAnnotation: (id: string) => void;
  onUpdateAnnotation: (id: string, patch: Partial<Annotation>) => void;
  onImportAnnotations: (annotations: Annotation[], mode: 'merge' | 'replace') => void;
  onFocusAnnotation?: (a: Annotation) => void;
}

type ExportFormat = 'geojson' | 'kml' | 'csv';
type ImportMode = 'merge' | 'replace';

const KM_PER_NM = 1.852;
/** Matches the radius clamp in utils/annotations sanitizeAnnotation. */
const MAX_RADIUS_NM = 500;
const MIN_RADIUS_NM = 0.5;

const KIND_META: Record<
  AnnotationKind,
  { label: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  MARKPOINT: { label: 'Markpoint', Icon: MapPin },
  CIRCLE_ZONE: { label: 'Circle zone', Icon: Circle },
  POLYGON_ZONE: { label: 'Polygon zone', Icon: Pentagon },
  ROUTE: { label: 'Route', Icon: Route },
};

const EXPORT_FORMATS: { format: ExportFormat; label: string; ext: string; mime: string }[] = [
  { format: 'geojson', label: 'GeoJSON', ext: 'geojson', mime: 'application/geo+json' },
  {
    format: 'kml',
    label: 'KML',
    ext: 'kml',
    mime: 'application/vnd.google-earth.kml+xml',
  },
  { format: 'csv', label: 'CSV', ext: 'csv', mime: 'text/csv;charset=utf-8' },
];

/**
 * Reference point for coordinates/BRAA: the mark or circle centre itself,
 * otherwise the polygon/route centroid. Null only for degenerate geometry
 * (annotationCentroid returns {0, 0} for empty points, which must not be
 * presented as a real position).
 */
function resolveReferencePoint(annotation: Annotation): GeoPoint | null {
  if (annotation.points.length === 0) return null;
  return annotationCentroid(annotation);
}

// --- Formatting helpers ------------------------------------------------------

function formatArea(areaNm2: number, units: ScopeSettings['units']): string {
  const value = units === 'METRIC' ? areaNm2 * KM_PER_NM * KM_PER_NM : areaNm2;
  const unit = units === 'METRIC' ? 'km²' : 'NM²';
  return `${value.toLocaleString(undefined, {
    maximumFractionDigits: value < 10 ? 2 : 1,
  })} ${unit}`;
}

function sanitiseSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'theater';
}

const smallButtonClass =
  'inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border ' +
  'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 ' +
  'hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500';

const inputClass =
  'w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 ' +
  'bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 ' +
  'focus:outline-none focus:border-cyan-500';

/**
 * Operator-drawn annotations (markpoints, circle/polygon zones, routes) for
 * the current theatre: select, rename, inspect geometry, edit circle radius
 * or route waypoints, and import/export GeoJSON, KML and CSV. Annotations
 * are inert (no breach alerts) and persist per theatre in the browser.
 */
export const AnnotationPanel: React.FC<AnnotationPanelProps> = ({
  annotations,
  selectedAnnotationId,
  theaterName,
  bullseye,
  magneticVarDeg,
  settings,
  onSelectAnnotation,
  onRenameAnnotation,
  onDeleteAnnotation,
  onUpdateAnnotation,
  onImportAnnotations,
  onFocusAnnotation,
}) => {
  const selected =
    annotations.find((a) => a.id === selectedAnnotationId) ?? null;

  const [renameDraft, setRenameDraft] = useState('');
  const renameCancelledRef = useRef(false);
  const [radiusDraft, setRadiusDraft] = useState('');
  const [importMode, setImportMode] = useState<ImportMode>('merge');
  const [importError, setImportError] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  const metric = settings.units === 'METRIC';
  const bearingRefLabel = settings.useMagnetic ? 'MAG' : 'TRUE';

  // Keep the inline editors in step with the selected annotation. Typing
  // does not change the props, so this never clobbers an in-progress edit;
  // it fires on selection change and after a committed rename/radius.
  useEffect(() => {
    setRenameDraft(selected?.name ?? '');
    renameCancelledRef.current = false;
  }, [selected?.id, selected?.name]);

  useEffect(() => {
    if (selected?.kind === 'CIRCLE_ZONE') {
      const radiusNm = selected.radiusNm ?? 0;
      setRadiusDraft((metric ? radiusNm * KM_PER_NM : radiusNm).toFixed(1));
    }
  }, [selected?.id, selected?.kind, selected?.radiusNm, metric]);

  const legsFor = (annotation: Annotation) =>
    routeLegs(annotation.points, magneticVarDeg);

  const summaryFor = (annotation: Annotation): string => {
    switch (annotation.kind) {
      case 'MARKPOINT': {
        const point = annotation.points[0];
        return point
          ? formatCoordinates(point.lat, point.lon, settings.coordinateFormat)
          : 'No position';
      }
      case 'CIRCLE_ZONE': {
        const radiusNm = annotation.radiusNm ?? 0;
        return `r ${formatDistance(radiusNm, settings.units)} · ${formatArea(
          circleAreaNm2(radiusNm),
          settings.units
        )}`;
      }
      case 'POLYGON_ZONE':
        return `${annotation.points.length} vertices · ${formatArea(
          polygonAreaNm2(annotation.points),
          settings.units
        )}`;
      case 'ROUTE': {
        const legs = legsFor(annotation);
        const total = legs.length > 0 ? legs[legs.length - 1].cumulativeNm : 0;
        return `${annotation.points.length} waypoints · ${legs.length} legs · ${formatDistance(
          total,
          settings.units
        )}`;
      }
    }
  };

  const commitRename = () => {
    if (!selected || renameCancelledRef.current) {
      renameCancelledRef.current = false;
      setRenameDraft(selected?.name ?? '');
      return;
    }
    const name = renameDraft.trim().slice(0, MAX_ANNOTATION_NAME);
    if (!name || name === selected.name) {
      setRenameDraft(selected.name);
      return;
    }
    onRenameAnnotation(selected.id, name);
  };

  const commitRadius = () => {
    if (!selected || selected.kind !== 'CIRCLE_ZONE') return;
    const parsed = parseFloat(radiusDraft);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      const radiusNm = selected.radiusNm ?? 0;
      setRadiusDraft((metric ? radiusNm * KM_PER_NM : radiusNm).toFixed(1));
      return;
    }
    const radiusNm = Math.min(
      MAX_RADIUS_NM,
      Math.max(MIN_RADIUS_NM, metric ? parsed / KM_PER_NM : parsed)
    );
    onUpdateAnnotation(selected.id, { radiusNm: Math.round(radiusNm * 100) / 100 });
  };

  const downloadExport = (list: Annotation[], format: ExportFormat) => {
    const meta = EXPORT_FORMATS.find((f) => f.format === format);
    if (!meta || list.length === 0) return;
    try {
      const raw =
        format === 'geojson'
          ? annotationsToGeoJson(list, theaterName)
          : format === 'kml'
            ? annotationsToKml(list, theaterName)
            : annotationsToCsv(list, {
                coordinateFormat: settings.coordinateFormat,
                magneticVarDeg,
              });
      const blob = new Blob([raw], { type: meta.mime });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `linesman-${sanitiseSlug(theaterName)}-annotations.${meta.ext}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setExportError(null);
    } catch (err) {
      setExportError(
        `Export failed: ${err instanceof Error ? err.message : 'unknown error'}`
      );
    }
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setImportError(null);
    setImportStatus(null);
    try {
      const text = await file.text();
      const imported = parseAnnotationsFile(text, file.name);
      if (imported.length === 0) {
        setImportError(`No annotations found in ${file.name}.`);
        return;
      }
      onImportAnnotations(imported, importMode);
      setImportStatus(
        `Imported ${imported.length} annotation${imported.length === 1 ? '' : 's'} ` +
          `(${importMode === 'merge' ? 'merged with existing' : 'replaced existing'}).`
      );
    } catch (err) {
      setImportError(
        `Could not import ${file.name}: ${
          err instanceof Error ? err.message : 'unrecognised file format'
        }`
      );
    } finally {
      // Allow re-importing the same file (e.g. after switching mode).
      input.value = '';
    }
  };

  // Arrow-key navigation between annotation rows (Tab still works as usual).
  const handleListKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const target = event.target as HTMLElement;
    if (target.dataset.annotationRow === undefined) return;
    const rows = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[data-annotation-row]') ?? []
    );
    const index = rows.indexOf(target as HTMLButtonElement);
    if (index < 0 || rows.length === 0) return;
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? rows.length - 1
          : event.key === 'ArrowDown'
            ? Math.min(rows.length - 1, index + 1)
            : Math.max(0, index - 1);
    rows[next]?.focus();
  };

  const exportButtons = (
    scope: 'all' | 'selected' | 'single',
    list: Annotation[],
    disabled: boolean
  ) => (
    <div className="flex flex-wrap gap-1.5">
      {EXPORT_FORMATS.map(({ format, label }) => (
        <button
          key={format}
          type="button"
          disabled={disabled}
          onClick={() => downloadExport(list, format)}
          data-testid={
            scope === 'all'
              ? `annotation-export-${format}`
              : `annotation-export-${scope}-${format}`
          }
          aria-label={`Export ${scope === 'all' ? 'all annotations' : 'selected annotation'} as ${label}`}
          className={smallButtonClass}
        >
          <Download className="w-3 h-3" />
          {label}
        </button>
      ))}
    </div>
  );

  const renderSelectedDetails = (annotation: Annotation) => {
    const referencePoint = resolveReferencePoint(annotation);
    const reference: { label: string; point: GeoPoint } | null = referencePoint
      ? {
          label:
            annotation.kind === 'MARKPOINT'
              ? 'Mark'
              : annotation.kind === 'CIRCLE_ZONE'
                ? 'Centre'
                : 'Centroid',
          point: referencePoint,
        }
      : null;
    const bullseyeBraa = reference
      ? computeBullseye(
          bullseye.lat,
          bullseye.lon,
          reference.point.lat,
          reference.point.lon,
          settings.useMagnetic ? magneticVarDeg : 0
        )
      : null;
    const legs = annotation.kind === 'ROUTE' ? legsFor(annotation) : [];
    const routeTotal = legs.length > 0 ? legs[legs.length - 1].cumulativeNm : 0;

    return (
      <div
        aria-label={`${annotation.name} details`}
        className="px-2.5 py-2 space-y-2.5 border-t border-cyan-200/70 dark:border-cyan-900/60"
      >
        {/* Rename */}
        <div>
          <label
            htmlFor={`annotation-rename-${annotation.id}`}
            className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-1"
          >
            Name
          </label>
          <input
            id={`annotation-rename-${annotation.id}`}
            data-testid="annotation-rename-input"
            value={renameDraft}
            maxLength={MAX_ANNOTATION_NAME}
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                renameCancelledRef.current = true;
                e.currentTarget.blur();
              }
            }}
            aria-label={`Rename annotation ${annotation.name}`}
            className={inputClass}
          />
        </div>

        {/* Reference coordinates + bullseye BRAA */}
        {reference && bullseyeBraa ? (
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            <div className="col-span-2 p-2 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] uppercase text-slate-500 dark:text-slate-400">
                {reference.label} · {settings.coordinateFormat}
              </div>
              <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5 select-text">
                {formatCoordinates(
                  reference.point.lat,
                  reference.point.lon,
                  settings.coordinateFormat
                )}
              </div>
            </div>
            <div className="col-span-2 p-2 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] uppercase text-slate-500 dark:text-slate-400">
                Bullseye {bullseye.name} BRAA ({bearingRefLabel})
              </div>
              <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                {formatBearing(bullseyeBraa.bearingDeg)}° {settings.useMagnetic ? 'M' : 'T'}{' '}
                / {formatDistance(bullseyeBraa.rangeNm, settings.units)}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            No geometry recorded for this annotation.
          </p>
        )}

        {/* Circle radius + area */}
        {annotation.kind === 'CIRCLE_ZONE' && (
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label
                htmlFor={`annotation-radius-${annotation.id}`}
                className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-1"
              >
                Radius ({metric ? 'km' : 'NM'})
              </label>
              <input
                id={`annotation-radius-${annotation.id}`}
                data-testid="annotation-radius-input"
                type="number"
                min={metric ? MIN_RADIUS_NM * KM_PER_NM : MIN_RADIUS_NM}
                max={metric ? MAX_RADIUS_NM * KM_PER_NM : MAX_RADIUS_NM}
                step={metric ? 1 : 0.5}
                value={radiusDraft}
                onChange={(e) => setRadiusDraft(e.target.value)}
                onBlur={commitRadius}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                aria-label={`Radius of ${annotation.name} in ${metric ? 'kilometres' : 'nautical miles'}`}
                className={`${inputClass} font-mono tabular-nums`}
              />
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-300 pb-1 whitespace-nowrap">
              Area{' '}
              <span className="font-mono tabular-nums">
                {formatArea(circleAreaNm2(annotation.radiusNm ?? 0), settings.units)}
              </span>
            </div>
          </div>
        )}

        {/* Polygon vertices + area */}
        {annotation.kind === 'POLYGON_ZONE' && (
          <div className="space-y-1.5">
            <div className="text-[11px] text-slate-600 dark:text-slate-300">
              {annotation.points.length} vertices · Area{' '}
              <span className="font-mono tabular-nums">
                {formatArea(polygonAreaNm2(annotation.points), settings.units)}
              </span>
            </div>
            <ol className="max-h-28 overflow-y-auto space-y-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {annotation.points.map((point, i) => (
                <li key={i} className="flex gap-2">
                  <span className="w-5 shrink-0 text-right">{i + 1}.</span>
                  <span className="select-text">
                    {formatCoordinates(point.lat, point.lon, settings.coordinateFormat)}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}

        {/* Route leg table */}
        {annotation.kind === 'ROUTE' && (
          <div className="space-y-1.5">
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                <caption className="sr-only">
                  Route waypoints and legs for {annotation.name}
                </caption>
                <thead>
                  <tr className="text-left text-[10px] uppercase text-slate-500 dark:text-slate-400">
                    <th scope="col" className="py-1 pr-2 font-semibold">
                      WP
                    </th>
                    <th scope="col" className="py-1 pr-2 font-semibold">
                      Coordinates
                    </th>
                    <th scope="col" className="py-1 pr-2 font-semibold whitespace-nowrap">
                      Brg {bearingRefLabel}
                    </th>
                    <th scope="col" className="py-1 pr-2 font-semibold">
                      Leg
                    </th>
                    <th scope="col" className="py-1 pr-2 font-semibold">
                      Cum.
                    </th>
                    <th scope="col" className="py-1 font-semibold">
                      <span className="sr-only">Delete waypoint</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {annotation.points.map((point, i) => {
                    const leg = i > 0 ? legs[i - 1] : undefined;
                    return (
                      <tr key={i}>
                        <td className="py-1 pr-2">{i + 1}</td>
                        <td className="py-1 pr-2 whitespace-nowrap select-text">
                          {formatCoordinates(
                            point.lat,
                            point.lon,
                            settings.coordinateFormat
                          )}
                        </td>
                        <td className="py-1 pr-2 whitespace-nowrap">
                          {leg
                            ? `${formatBearing(
                                settings.useMagnetic
                                  ? leg.bearingMagDeg
                                  : leg.bearingTrueDeg
                              )}° ${settings.useMagnetic ? 'M' : 'T'}`
                            : '—'}
                        </td>
                        <td className="py-1 pr-2 whitespace-nowrap">
                          {leg ? formatDistance(leg.distanceNm, settings.units) : '—'}
                        </td>
                        <td className="py-1 pr-2 whitespace-nowrap">
                          {i === 0
                            ? formatDistance(0, settings.units)
                            : leg
                              ? formatDistance(leg.cumulativeNm, settings.units)
                              : '—'}
                        </td>
                        <td className="py-1 text-right">
                          {annotation.points.length > 2 && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateAnnotation(annotation.id, {
                                  points: annotation.points.filter((_, j) => j !== i),
                                })
                              }
                              aria-label={`Delete waypoint ${i + 1} of ${annotation.name}`}
                              title={`Delete waypoint ${i + 1}`}
                              className="p-0.5 rounded text-slate-400 hover:text-rose-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-300">
              {legs.length} legs · Total{' '}
              <span className="font-mono tabular-nums">
                {formatDistance(routeTotal, settings.units)}
              </span>
            </div>
          </div>
        )}

        {/* Actions: focus / export single / delete */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {onFocusAnnotation && (
            <button
              type="button"
              data-testid="annotation-focus"
              onClick={() => onFocusAnnotation(annotation)}
              className={smallButtonClass}
            >
              <Crosshair className="w-3 h-3" />
              Focus
            </button>
          )}
          {exportButtons('single', [annotation], false)}
          <button
            type="button"
            data-testid="annotation-delete"
            onClick={() => onDeleteAnnotation(annotation.id)}
            aria-label={`Delete annotation ${annotation.name}`}
            className={`${smallButtonClass} ml-auto text-rose-600 dark:text-rose-400 border-rose-300 dark:border-rose-900 hover:bg-rose-50 dark:hover:bg-rose-950/40`}
          >
            <Trash2 className="w-3 h-3" />
            Delete
          </button>
        </div>
      </div>
    );
  };

  return (
    <section
      data-testid="annotation-panel"
      aria-label="Annotations"
      className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3"
    >
      <div>
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
          <Shapes className="w-3.5 h-3.5 text-cyan-500" />
          <span>Annotations ({annotations.length})</span>
        </h3>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
          Markpoints, zones and routes drawn on the scope for {theaterName}. Stored
          per theatre in this browser; zones here are inert (no breach alerts).
        </p>
      </div>

      {annotations.length === 0 ? (
        <p className="text-[11px] text-slate-500 dark:text-slate-400 px-2 py-3 rounded border border-dashed border-slate-300 dark:border-slate-700 text-center">
          No annotations yet. Use the drawing tools on the scope toolbar to add a
          markpoint, circle or polygon zone, or route — or import a GeoJSON/KML
          file below.
        </p>
      ) : (
        <ul
          ref={listRef}
          onKeyDown={handleListKeyDown}
          aria-label="Annotation list"
          className="space-y-1.5"
        >
          {annotations.map((annotation) => {
            const { label, Icon } = KIND_META[annotation.kind];
            const isSelected = annotation.id === selectedAnnotationId;
            return (
              <li
                key={annotation.id}
                data-testid="annotation-item"
                data-annotation-id={annotation.id}
                className={`rounded border transition-colors ${
                  isSelected
                    ? 'border-cyan-500 bg-cyan-50/70 dark:bg-cyan-950/30'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <button
                  type="button"
                  data-annotation-row=""
                  aria-pressed={isSelected}
                  aria-label={`Select annotation ${annotation.name} (${label})`}
                  onClick={() => onSelectAnnotation(annotation.id)}
                  className={`w-full text-left px-2.5 py-2 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
                    isSelected ? '' : 'hover:bg-slate-50 dark:hover:bg-slate-900/60'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon className="w-3.5 h-3.5 shrink-0 text-cyan-600 dark:text-cyan-400" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                        {annotation.name}
                      </span>
                      <span className="block text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                        {label} · {summaryFor(annotation)}
                      </span>
                    </span>
                  </span>
                </button>
                {isSelected && renderSelectedDetails(annotation)}
              </li>
            );
          })}
        </ul>
      )}

      {/* Export all / selected */}
      <div className="space-y-1.5">
        <h4 className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
          <Download className="w-3.5 h-3.5 text-cyan-500" />
          Export
        </h4>
        <div className="flex items-center gap-2">
          <span className="w-14 shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
            All
          </span>
          {exportButtons('all', annotations, annotations.length === 0)}
        </div>
        <div className="flex items-center gap-2">
          <span className="w-14 shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
            Selected
          </span>
          {exportButtons('selected', selected ? [selected] : [], !selected)}
        </div>
        {exportError && (
          <p role="alert" className="text-[11px] text-rose-600 dark:text-rose-400">
            {exportError}
          </p>
        )}
      </div>

      {/* Import */}
      <div className="space-y-1.5">
        <h4 className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
          <Upload className="w-3.5 h-3.5 text-cyan-500" />
          Import
        </h4>
        <div
          role="group"
          aria-label="Import mode"
          className="inline-flex rounded border border-slate-300 dark:border-slate-700 overflow-hidden"
        >
          {(
            [
              { mode: 'merge', label: 'Merge' },
              { mode: 'replace', label: 'Replace' },
            ] as { mode: ImportMode; label: string }[]
          ).map(({ mode, label }) => (
            <button
              key={mode}
              type="button"
              data-testid={`annotation-import-mode-${mode}`}
              aria-pressed={importMode === mode}
              onClick={() => setImportMode(mode)}
              className={`px-2.5 py-1 text-[11px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
                importMode === mode
                  ? 'bg-cyan-500 text-slate-950'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          {importMode === 'merge'
            ? 'Imported annotations are added to the existing ones.'
            : 'Imported annotations replace all existing ones for this theatre.'}
        </p>
        <input
          type="file"
          data-testid="annotation-import-input"
          accept=".geojson,.json,.kml,application/geo+json,application/json,application/vnd.google-earth.kml+xml"
          onChange={handleImportFile}
          aria-label="Import annotations from GeoJSON or KML file"
          className="w-full text-[11px] text-slate-600 dark:text-slate-300 file:mr-2 file:px-2 file:py-1 file:rounded file:border file:border-slate-300 dark:file:border-slate-700 file:bg-slate-50 dark:file:bg-slate-900 file:text-[11px] file:font-medium file:text-slate-700 dark:file:text-slate-200 hover:file:bg-slate-100 dark:hover:file:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 rounded"
        />
        {importError && (
          <p
            role="alert"
            data-testid="annotation-import-error"
            className="text-[11px] text-rose-600 dark:text-rose-400"
          >
            {importError}
          </p>
        )}
        {importStatus && (
          <p
            role="status"
            data-testid="annotation-import-status"
            className="text-[11px] text-emerald-600 dark:text-emerald-400"
          >
            {importStatus}
          </p>
        )}
      </div>
    </section>
  );
};
