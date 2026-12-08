import React, { useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  Copy,
  Download,
  FolderOpen,
  Pencil,
  Save,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { OperatorProfile, TargetServerProfile } from '../types/gci';
import {
  exportOperatorProfiles,
  MAX_OPERATOR_PROFILE_IMPORT_BYTES,
  MAX_OPERATOR_PROFILE_NAME,
  MAX_OPERATOR_PROFILES,
} from '../utils/operatorProfiles';

export interface OperatorProfileActionResult {
  error?: string;
  notice?: string;
}

export interface OperatorProfileManagerProps {
  profiles: OperatorProfile[];
  activeProfileId: string | null;
  defaultProfileId: string | null;
  /** True when the live setup differs from the active profile. */
  activeProfileDirty: boolean;
  servers: TargetServerProfile[];
  /** App-level notice (e.g. a loaded profile's server is missing). */
  notice: string | null;
  /** App-level error (e.g. persisting the active profile failed). */
  error: string | null;
  onSaveCurrent: (name: string) => OperatorProfileActionResult;
  onLoadProfile: (id: string) => void;
  onUpdateProfile: (id: string) => OperatorProfileActionResult;
  onRenameProfile: (id: string, name: string) => OperatorProfileActionResult;
  onDuplicateProfile: (id: string) => OperatorProfileActionResult;
  onDeleteProfile: (id: string) => OperatorProfileActionResult;
  onSetDefaultProfile: (id: string | null) => OperatorProfileActionResult;
  onSetAutoLoadServer: (id: string, serverId: string | null) => OperatorProfileActionResult;
  onImportProfiles: (text: string, mode: 'merge' | 'replace') => OperatorProfileActionResult;
}

const smallButtonClass =
  'flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap';
const iconButtonClass =
  'p-1 rounded text-slate-400 hover:text-cyan-600 dark:hover:text-cyan-300 disabled:opacity-40';
const inputClass =
  'w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500';

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'profile'
  );
}

function downloadExport(profiles: OperatorProfile[], filename: string): void {
  const blob = new Blob([exportOperatorProfiles(profiles)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Saved operator profiles: named snapshots of the whole console setup
 * (settings, feed, viewports, zones, annotations, tags, rings, ground
 * visibility), stored in this browser only. The scratch pad and
 * watched-track ids are not part of a profile. Distinct from tag
 * profiles below, which only map tags to warning/threat rings.
 */
export const OperatorProfileManager: React.FC<OperatorProfileManagerProps> = ({
  profiles,
  activeProfileId,
  defaultProfileId,
  activeProfileDirty,
  servers,
  notice,
  error,
  onSaveCurrent,
  onLoadProfile,
  onUpdateProfile,
  onRenameProfile,
  onDuplicateProfile,
  onDeleteProfile,
  onSetDefaultProfile,
  onSetAutoLoadServer,
  onImportProfiles,
}) => {
  const [newName, setNewName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [status, setStatus] = useState<OperatorProfileActionResult>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const applyResult = (result: OperatorProfileActionResult) => setStatus(result);

  const saveCurrent = () => {
    const name = newName.trim();
    if (!name) return;
    const result = onSaveCurrent(name);
    applyResult(result);
    if (!result.error) setNewName('');
  };

  const commitRename = (profile: OperatorProfile) => {
    const result = onRenameProfile(profile.id, renameDraft);
    applyResult(result);
    if (!result.error) setRenamingId(null);
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_OPERATOR_PROFILE_IMPORT_BYTES) {
      setStatus({
        error: `Import file is too large (limit ${MAX_OPERATOR_PROFILE_IMPORT_BYTES / (1024 * 1024)} MiB).`,
      });
      return;
    }
    if (
      importMode === 'replace' &&
      profiles.length > 0 &&
      !window.confirm(
        `Replace all ${profiles.length} saved operator profile${profiles.length === 1 ? '' : 's'} with the contents of ${file.name}?`
      )
    ) {
      return;
    }
    try {
      const text = await file.text();
      applyResult(onImportProfiles(text, importMode));
    } catch {
      setStatus({ error: `Could not read ${file.name}.` });
    }
  };

  const serverName = (serverId: string | null): string => {
    if (!serverId) return 'no feed';
    return servers.find((s) => s.id === serverId)?.name ?? `${serverId} (not in roster)`;
  };

  const shownError = status.error ?? error;
  const shownNotice = status.notice ?? notice;

  return (
    <div className="pt-3 border-t border-slate-200 dark:border-slate-800" data-tour="operator-profiles">
      <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-1 flex items-center gap-1.5">
        <Bookmark className="w-3.5 h-3.5 text-cyan-500" />
        <span>
          Operator Profiles ({profiles.length}/{MAX_OPERATOR_PROFILES})
        </span>
      </h3>
      <p className="text-[10px] text-slate-500 dark:text-slate-400 mb-2">
        Save the whole console setup — settings, feed, scope and explorer viewports, watch
        zones, annotations, tags, rings and ground visibility — in this browser. The scratch
        pad and watched tracks are not included.
      </p>

      {/* Save current setup as a new profile */}
      <div className="flex gap-1.5">
        <input
          id="operator-profile-name-input"
          value={newName}
          maxLength={MAX_OPERATOR_PROFILE_NAME}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') saveCurrent();
          }}
          placeholder="Profile name (e.g. GAW CAP)"
          aria-label="Operator profile name"
          className={inputClass}
        />
        <button
          type="button"
          onClick={saveCurrent}
          disabled={!newName.trim()}
          className="flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 whitespace-nowrap"
        >
          <Save className="w-3.5 h-3.5" />
          Save current
        </button>
      </div>

      {(shownError || shownNotice) && (
        <p
          role={shownError ? 'alert' : 'status'}
          aria-live="polite"
          className={`mt-2 px-2 py-1.5 rounded border text-[11px] ${
            shownError
              ? 'border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
              : 'border-cyan-300 dark:border-cyan-800 bg-cyan-50 dark:bg-cyan-950/40 text-cyan-800 dark:text-cyan-200'
          }`}
        >
          {shownError ?? shownNotice}
        </p>
      )}

      <div className="space-y-1.5 mt-2">
        {profiles.length === 0 ? (
          <p className="text-[11px] text-slate-500 dark:text-slate-400 py-1">
            No saved profiles yet. Set up the scope, name it above, and save — then reload it
            here or from the command palette.
          </p>
        ) : (
          profiles.map((profile) => {
            const isActive = profile.id === activeProfileId;
            const isDefault = profile.id === defaultProfileId;
            const autoLoadServerId = profile.autoLoadForServerId ?? null;
            const autoLoadMissing =
              autoLoadServerId !== null && !servers.some((s) => s.id === autoLoadServerId);
            return (
              <div
                key={profile.id}
                className={`px-2 py-1.5 rounded border text-xs space-y-1.5 ${
                  isActive
                    ? 'border-cyan-500 bg-cyan-50/70 dark:bg-cyan-950/30'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                {renamingId === profile.id ? (
                  <div className="flex gap-1.5">
                    <input
                      value={renameDraft}
                      maxLength={MAX_OPERATOR_PROFILE_NAME}
                      autoFocus
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename(profile);
                        if (e.key === 'Escape') setRenamingId(null);
                      }}
                      aria-label={`Rename operator profile ${profile.name}`}
                      className={inputClass}
                    />
                    <button
                      type="button"
                      onClick={() => commitRename(profile)}
                      disabled={!renameDraft.trim()}
                      className={iconButtonClass}
                      aria-label={`Save name for operator profile ${profile.name}`}
                      title="Save name"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingId(null)}
                      className={iconButtonClass}
                      aria-label="Cancel rename"
                      title="Cancel rename"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                          {profile.name}
                        </span>
                        {isActive && (
                          <span className="shrink-0 inline-flex items-center gap-1 px-1 py-px rounded bg-cyan-500 text-[9px] font-bold uppercase tracking-wide text-slate-950">
                            Active
                            {activeProfileDirty && (
                              <span
                                className="w-1.5 h-1.5 rounded-full bg-amber-400"
                                title="Unsaved changes since this profile was loaded"
                                aria-label="unsaved changes"
                              />
                            )}
                          </span>
                        )}
                        {isDefault && (
                          <span className="shrink-0 px-1 py-px rounded border border-amber-400 text-[9px] font-bold uppercase tracking-wide text-amber-600 dark:text-amber-300">
                            Default
                          </span>
                        )}
                      </div>
                      <div
                        className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate"
                        title={`${serverName(profile.snapshot.serverId)} · updated ${new Date(
                          profile.updatedAt
                        ).toLocaleString()}`}
                      >
                        {serverName(profile.snapshot.serverId)} · updated{' '}
                        {new Date(profile.updatedAt).toLocaleString([], {
                          day: 'numeric',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingId(profile.id);
                        setRenameDraft(profile.name);
                      }}
                      className={iconButtonClass}
                      aria-label={`Rename operator profile ${profile.name}`}
                      title={`Rename ${profile.name}`}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => applyResult(onDuplicateProfile(profile.id))}
                      className={iconButtonClass}
                      aria-label={`Duplicate operator profile ${profile.name}`}
                      title={`Duplicate ${profile.name}`}
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadExport(
                          [profile],
                          `linesman-operator-profile-${slugify(profile.name)}.json`
                        )
                      }
                      className={iconButtonClass}
                      aria-label={`Export operator profile ${profile.name}`}
                      title={`Export ${profile.name} as JSON`}
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          window.confirm(
                            `Delete operator profile "${profile.name}"? This cannot be undone.`
                          )
                        ) {
                          applyResult(onDeleteProfile(profile.id));
                        }
                      }}
                      className="p-1 rounded text-slate-400 hover:text-rose-500"
                      aria-label={`Delete operator profile ${profile.name}`}
                      title={`Delete ${profile.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setStatus({});
                      onLoadProfile(profile.id);
                    }}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950 whitespace-nowrap"
                    aria-label={`Load operator profile ${profile.name}`}
                  >
                    <FolderOpen className="w-3 h-3" />
                    Load
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        window.confirm(
                          `Update "${profile.name}" with the current setup? Its saved snapshot will be overwritten.`
                        )
                      ) {
                        applyResult(onUpdateProfile(profile.id));
                      }
                    }}
                    className={smallButtonClass}
                    aria-label={`Update operator profile ${profile.name} with current setup`}
                    title="Overwrite this profile with the current setup"
                  >
                    <Save className="w-3 h-3" />
                    Update
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      applyResult(onSetDefaultProfile(isDefault ? null : profile.id))
                    }
                    aria-pressed={isDefault}
                    className={`${smallButtonClass} ${
                      isDefault
                        ? 'border-amber-400 text-amber-700 dark:text-amber-300'
                        : ''
                    }`}
                    aria-label={
                      isDefault
                        ? `Clear default operator profile ${profile.name}`
                        : `Set operator profile ${profile.name} as default`
                    }
                    title="Load automatically on startup"
                  >
                    <Star
                      className="w-3 h-3"
                      fill={isDefault ? 'currentColor' : 'none'}
                      aria-hidden="true"
                    />
                    Default
                  </button>
                </div>

                <label className="flex items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400">
                  <span className="shrink-0">Auto-load on server</span>
                  <select
                    value={autoLoadServerId ?? ''}
                    onChange={(e) =>
                      applyResult(
                        onSetAutoLoadServer(profile.id, e.target.value || null)
                      )
                    }
                    aria-label={`Auto-load server for operator profile ${profile.name}`}
                    title="Opt-in: load this profile when you manually switch to that server"
                    className="min-w-0 flex-1 px-1 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 text-[11px]"
                  >
                    <option value="">Never</option>
                    {autoLoadMissing && (
                      <option value={autoLoadServerId ?? ''}>
                        {autoLoadServerId} (not in roster)
                      </option>
                    )}
                    {servers.map((server) => (
                      <option key={server.id} value={server.id}>
                        {server.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            );
          })
        )}
      </div>

      {/* Export all / import */}
      <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
        <button
          type="button"
          disabled={profiles.length === 0}
          onClick={() => downloadExport(profiles, 'linesman-operator-profiles.json')}
          className={smallButtonClass}
          aria-label="Export all operator profiles"
        >
          <Download className="w-3 h-3" />
          Export all
        </button>
        <select
          value={importMode}
          onChange={(e) => setImportMode(e.target.value as 'merge' | 'replace')}
          aria-label="Operator profile import mode"
          title="Merge keeps existing profiles (renaming clashes); replace discards them"
          className="px-1 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 text-[11px]"
        >
          <option value="merge">Merge import</option>
          <option value="replace">Replace import</option>
        </select>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className={smallButtonClass}
          aria-label="Import operator profiles"
        >
          <Upload className="w-3 h-3" />
          Import…
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          aria-label="Import operator profiles file"
          onChange={handleImportFile}
        />
      </div>
    </div>
  );
};
