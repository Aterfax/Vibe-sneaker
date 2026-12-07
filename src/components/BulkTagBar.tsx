import React, { useState } from 'react';
import { TagProfile } from '../types/gci';
import { normalizeTag } from '../utils/profiles';

interface BulkTagBarProps {
  selectedCount: number;
  /** Tags present on every selected track (effective tags). */
  commonTags: string[];
  profiles: TagProfile[];
  onAddTag: (tag: string) => void;
  onRemoveTag: (tag: string) => void;
  onApplyProfile: (profile: TagProfile) => void;
  onClearSelection: () => void;
  /** Optional: apply the entered tag to the type(s) of the selection. */
  onAddTypeTag?: (tag: string) => void;
  typeCount?: number;
  onWatchSelected?: () => void;
  onUnwatchSelected?: () => void;
}

const chipClass =
  'inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-50 dark:bg-cyan-950 border border-cyan-200 dark:border-cyan-800 text-[11px] font-mono text-cyan-700 dark:text-cyan-300';
const buttonClass =
  'px-2 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap';
const inputClass =
  'px-1.5 py-1 text-[11px] font-mono rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500';

/**
 * Bulk tagging controls for a multi-selection, shared by the inspector
 * (scope view) and the roster. Enter in the tag input tags every
 * selected track; common-tag chips remove that tag from all selected;
 * profile buttons add the profile's tags to all selected.
 */
export const BulkTagBar: React.FC<BulkTagBarProps> = ({
  selectedCount,
  commonTags,
  profiles,
  onAddTag,
  onRemoveTag,
  onApplyProfile,
  onClearSelection,
  onAddTypeTag,
  typeCount,
  onWatchSelected,
  onUnwatchSelected,
}) => {
  const [tagInput, setTagInput] = useState('');

  const submitTag = (apply: (tag: string) => void) => {
    const tag = normalizeTag(tagInput);
    if (!tag) return;
    apply(tag);
    setTagInput('');
  };

  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      role="group"
      aria-label="Bulk tagging"
    >
      <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
        {selectedCount} selected
      </span>
      <input
        value={tagInput}
        onChange={(e) => setTagInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            submitTag(onAddTag);
          }
        }}
        placeholder="tag all + Enter"
        aria-label="Bulk add tag"
        className={`${inputClass} w-32`}
      />
      {onAddTypeTag && (
        <button
          type="button"
          onClick={() => submitTag(onAddTypeTag)}
          disabled={!normalizeTag(tagInput)}
          className={`${buttonClass} disabled:opacity-40`}
          title="Apply the entered tag to every aircraft/vehicle type in the selection, so all current and future tracks of those types carry it"
        >
          Tag type{typeCount && typeCount > 1 ? `s (${typeCount})` : ''}
        </button>
      )}
      {commonTags.map((tag) => (
        <span key={tag} className={chipClass} title="On every selected track">
          @{tag}
          <button
            type="button"
            onClick={() => onRemoveTag(tag)}
            aria-label={`Remove tag ${tag} from selected`}
            className="text-cyan-400 hover:text-rose-500"
          >
            ×
          </button>
        </span>
      ))}
      {profiles.map((profile) => (
        <button
          key={profile.id}
          type="button"
          onClick={() => onApplyProfile(profile)}
          className={buttonClass}
          title={`Add profile tags (${profile.tags.map((t) => `@${t}`).join(' ') || 'none'}) to all selected`}
          aria-label={`Apply profile ${profile.name} to selected`}
        >
          {profile.name}
        </button>
      ))}
      {onWatchSelected && (
        <button type="button" onClick={onWatchSelected} className={buttonClass}>
          Watch
        </button>
      )}
      {onUnwatchSelected && (
        <button type="button" onClick={onUnwatchSelected} className={buttonClass}>
          Unwatch
        </button>
      )}
      <button type="button" onClick={onClearSelection} className={buttonClass}>
        Clear selection
      </button>
    </div>
  );
};
