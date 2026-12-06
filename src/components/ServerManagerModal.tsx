import React, { useState } from 'react';
import { Check, Lock, RadioTower, Server, ShieldCheck, X } from 'lucide-react';
import { RelayPolicy, TargetServerProfile, TheaterData } from '../types/gci';

interface ServerManagerModalProps {
  open: boolean;
  onClose: () => void;
  servers: TargetServerProfile[];
  activeServerId: string;
  theaters: TheaterData[];
  relayPolicy: RelayPolicy | null;
  onSelectServer: (id: string) => void;
}

export const ServerManagerModal: React.FC<ServerManagerModalProps> = ({
  open,
  onClose,
  servers,
  activeServerId,
  theaters,
  relayPolicy,
  onSelectServer,
}) => {
  const [modalTab, setModalTab] = useState<'SERVERS' | 'WHITELIST'>('SERVERS');

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
      <div className="w-full max-w-2xl rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] shadow-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-cyan-500" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Operator Server Roster &amp; Whitelist Policy
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center p-0.5 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setModalTab('SERVERS')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                  modalTab === 'SERVERS'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                Configured Servers
              </button>
              <button
                type="button"
                onClick={() => setModalTab('WHITELIST')}
                className={`flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                  modalTab === 'WHITELIST'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 text-cyan-500" />
                <span>Operator Whitelist</span>
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1 text-slate-400 hover:text-slate-900 dark:hover:text-white"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4 max-h-[78vh] overflow-y-auto">
          {modalTab === 'SERVERS' ? (
            <>
              <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300">
                <Lock className="w-4 h-4 text-cyan-500 shrink-0 mt-0.5" />
                <div>
                  Target servers are preselected by the server operator in{' '}
                  <span className="font-mono text-slate-900 dark:text-slate-100">
                    {relayPolicy?.configSource || 'config/servers.json'}
                  </span>
                  . Arbitrary browser-entered endpoints are disabled.
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Preselected Server Roster ({servers.length})
                </div>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-md border border-slate-200 dark:border-slate-800 overflow-hidden">
                  {servers.map((srv) => {
                    const isActive = srv.id === activeServerId;
                    const theaterObj = theaters.find((t) => t.id === srv.theaterId);
                    const endpointDisplay =
                      srv.kind === 'LOCAL_SIM'
                        ? 'Client-side browser radar simulation'
                        : `tacview://${srv.host ?? 'operator-managed'}:${srv.port ?? 42674}`;

                    return (
                      <div
                        key={srv.id}
                        className={`p-3 flex items-center justify-between gap-4 transition-colors ${
                          isActive
                            ? 'bg-cyan-50/70 dark:bg-cyan-950/25'
                            : 'bg-white dark:bg-[#0B1018] hover:bg-slate-50 dark:hover:bg-slate-900/50'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {srv.name}
                            </span>
                            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                              · {srv.kind === 'LOCAL_SIM' ? 'Simulation' : 'Tacview ACMI'}
                            </span>
                            {theaterObj && (
                              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                · {theaterObj.name}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            {endpointDisplay}
                          </div>
                          {srv.notes && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              {srv.notes}
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            onSelectServer(srv.id);
                            onClose();
                          }}
                          className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                            isActive
                              ? 'bg-cyan-500 text-slate-950'
                              : 'border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          {isActive ? <Check className="w-3.5 h-3.5" /> : <RadioTower className="w-3.5 h-3.5" />}
                          <span>{isActive ? 'Selected' : 'Select'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <div className="p-4 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                    <Lock className="w-3.5 h-3.5 text-cyan-500" />
                    <span>Filesystem-Controlled Relay Whitelist (Read-Only)</span>
                  </div>
                  <span
                    className={`text-[11px] font-mono font-semibold ${
                      relayPolicy?.mode === 'strict'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {relayPolicy?.mode === 'strict' ? 'STRICT ENFORCED' : 'OPEN PUBLIC'}
                  </span>
                </div>

                {relayPolicy ? (
                  <div className="space-y-2.5 text-xs text-slate-600 dark:text-slate-400">
                    <div>
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        Config Source:{' '}
                      </span>
                      <span className="font-mono text-slate-900 dark:text-slate-100">
                        {relayPolicy.configSource || 'config/servers.json'}
                      </span>
                    </div>
                    <div>
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        Allowed Host Patterns:{' '}
                      </span>
                      <span className="font-mono">
                        {relayPolicy.mode === 'open'
                          ? 'Any verified public host'
                          : relayPolicy.allowedHosts.join(', ')}
                      </span>
                    </div>
                    <div>
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        Allowed Ports:{' '}
                      </span>
                      <span className="font-mono tabular-nums">
                        {relayPolicy.allowedPorts.join(', ')}
                      </span>
                    </div>
                    <div>
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        Private / Internal IPs:{' '}
                      </span>
                      <span className="font-mono">
                        {relayPolicy.allowPrivate ? 'Allowed' : 'Blocked'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200 dark:border-slate-800">
                      This whitelist is controlled exclusively by the server operator on the host filesystem (and optional{' '}
                      <span className="font-mono">TACVIEW_*</span> environment overrides). Browser clients cannot modify whitelist rules or dial arbitrary targets.
                    </p>
                  </div>
                ) : (
                  <div className="text-xs text-slate-500">Loading operator whitelist policy...</div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
