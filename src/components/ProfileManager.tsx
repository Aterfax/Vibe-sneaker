import React, { useState } from 'react';
import { Plus, Tag, Trash2 } from 'lucide-react';
import { TagProfile } from '../types/gci';
import { normalizeTags } from '../utils/profiles';

interface ProfileManagerProps {
  profiles: TagProfile[];
  onProfilesChange: (profiles: TagProfile[]) => void;
  typeTags: Record<string, string[]>;
  onRemoveTypeTag: (typeKey: string, tag: string) => void;
}

/**
 * Tag profiles: named tag sets with default WR/TR radii. Tagging a
 * track (in the inspector) applies the first matching profile's radii
 * unless the operator set manual rings for that track.
 */
export const ProfileManager: React.FC<ProfileManagerProps> = ({
  profiles,
  onProfilesChange,
  typeTags,
  onRemoveTypeTag,
}) => {
  const [name, setName] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [warning, setWarning] = useState('');
  const [threat, setThreat] = useState('');

  const addProfile = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const w = parseFloat(warning);
    const t = parseFloat(threat);
    onProfilesChange([
      ...profiles,
      {
        id: `profile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: trimmed.slice(0, 60),
        tags: normalizeTags(tagsText.split(',')),
        ...(Number.isFinite(w) && w > 0 ? { warningRadiusNm: Math.min(500, w) } : {}),
        ...(Number.isFinite(t) && t > 0 ? { threatRadiusNm: Math.min(500, t) } : {}),
      },
    ]);
    setName('');
    setTagsText('');
    setWarning('');
    setThreat('');
  };

  return (
    <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
      <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-2 flex items-center gap-1.5">
        <Tag className="w-3.5 h-3.5 text-cyan-500" />
        <span>Tag Profiles ({profiles.length})</span>
      </h3>
      <div className="space-y-1.5">
        {profiles.map((profile) => (
          <div
            key={profile.id}
            className="flex items-center gap-2 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-800 text-xs"
          >
            <div className="min-w-0 flex-1">
              <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                {profile.name}
              </div>
              <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                {profile.tags.map((t) => `@${t}`).join(' ') || 'no tags'}
                {profile.warningRadiusNm ? ` · WR ${profile.warningRadiusNm}` : ''}
                {profile.threatRadiusNm ? ` · TR ${profile.threatRadiusNm}` : ''}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onProfilesChange(profiles.filter((p) => p.id !== profile.id))}
              className="p-1 rounded text-slate-400 hover:text-rose-500"
              aria-label={`Delete profile ${profile.name}`}
              title={`Delete profile ${profile.name}`}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
        <div className="space-y-1.5 pt-1">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Profile name (e.g. CAP)"
            aria-label="Profile name"
            className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
          />
          <input
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="Tags, comma separated (e.g. cap, escort)"
            aria-label="Profile tags"
            className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
          />
          <div className="flex gap-1.5">
            <input
              type="number"
              min={0}
              max={500}
              value={warning}
              onChange={(e) => setWarning(e.target.value)}
              placeholder="WR NM"
              aria-label="Profile warning radius NM"
              className="w-full px-2 py-1 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-500"
            />
            <input
              type="number"
              min={0}
              max={500}
              value={threat}
              onChange={(e) => setThreat(e.target.value)}
              placeholder="TR NM"
              aria-label="Profile threat radius NM"
              className="w-full px-2 py-1 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
            />
            <button
              type="button"
              onClick={addProfile}
              disabled={!name.trim()}
              className="flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add
            </button>
          </div>
        </div>
      </div>

      <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mt-4 mb-2">
        Type Tag Rules ({Object.keys(typeTags).length})
      </h3>
      {Object.keys(typeTags).length === 0 ? (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          None yet. Tag a whole aircraft/vehicle type from the inspector
          (&ldquo;Type tags&rdquo;) or the roster bulk bar; every track of
          that type then carries the tag.
        </p>
      ) : (
        <div className="space-y-1.5">
          {Object.entries(typeTags)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([typeKey, tags]) => (
              <div
                key={typeKey}
                className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-800 text-xs"
              >
                <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                  {typeKey}
                </div>
                <div className="flex flex-wrap gap-1 mt-1">
                  {tags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-dashed border-cyan-300 dark:border-cyan-700 text-[11px] font-mono text-cyan-700 dark:text-cyan-300"
                    >
                      @{tag}
                      <button
                        type="button"
                        onClick={() => onRemoveTypeTag(typeKey, tag)}
                        aria-label={`Remove type tag ${tag} from ${typeKey}`}
                        className="text-cyan-400 hover:text-rose-500"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            ))}
        </div>
      )}
    </div>
  );
};
