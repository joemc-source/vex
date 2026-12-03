import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Pencil, Plus, RefreshCw, Settings, Shield, Trash2 } from 'lucide-react';
import { pveGet, pveMutate } from '../../lib/api';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Modal,
  Select,
  Switch,
  useToast,
} from '../ui';

export type FirewallScope = 'datacenter' | 'node' | 'guest';

export interface FirewallPanelProps {
  clusterId: string;
  basePath: string;
  scope: FirewallScope;
  title: string;
  canEdit: boolean;
}

interface FirewallRule {
  pos?: number;
  enable?: number | boolean;
  type?: string;
  action?: string;
  macro?: string;
  proto?: string;
  source?: string;
  sport?: string | number;
  dest?: string;
  dport?: string | number;
  iface?: string;
  log?: string;
  comment?: string;
  digest?: string;
  [key: string]: unknown;
}

interface FirewallOptions {
  enable?: number | boolean;
  policy_in?: string;
  policy_out?: string;
  log_level_in?: string;
  log_level_out?: string;
  ndp?: number | boolean;
  nftables?: number | boolean;
  dhcp?: number | boolean;
  ipfilter?: number | boolean;
  macfilter?: number | boolean;
  radv?: number | boolean;
  digest?: string;
  [key: string]: unknown;
}

interface RuleFormState {
  type: string;
  action: string;
  enable: boolean;
  macro: string;
  proto: string;
  source: string;
  sport: string;
  dest: string;
  dport: string;
  iface: string;
  log: string;
  comment: string;
}

interface OptionsFormState {
  enable: boolean;
  policy_in: string;
  policy_out: string;
  log_level_in: string;
  log_level_out: string;
  ndp: boolean;
  nftables: boolean;
  dhcp: boolean;
  ipfilter: boolean;
  macfilter: boolean;
  radv: boolean;
}

const COMMON_MACROS = [
  'SSH',
  'HTTP',
  'HTTPS',
  'DNS',
  'Ping',
  'SMB',
  'RDP',
  'Proxmox',
  'NTP',
];

const COMMON_PROTOS = ['tcp', 'udp', 'icmp', 'icmpv6', 'igmp', 'gre', 'esp', 'ah'];

const LOG_LEVELS = [
  'nolog',
  'emerg',
  'alert',
  'crit',
  'err',
  'warning',
  'notice',
  'info',
  'debug',
];

const POLICIES = ['ACCEPT', 'DROP', 'REJECT'];

const OPTIONAL_RULE_FIELDS = [
  'macro',
  'proto',
  'source',
  'sport',
  'dest',
  'dport',
  'iface',
  'log',
  'comment',
] as const;

const EMPTY_RULE_FORM: RuleFormState = {
  type: 'in',
  action: 'ACCEPT',
  enable: true,
  macro: '',
  proto: '',
  source: '',
  sport: '',
  dest: '',
  dport: '',
  iface: '',
  log: '',
  comment: '',
};

function toBoolFlag(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return Number(value) !== 0;
}

function toStr(value: unknown): string {
  if (value === undefined || value === null) return '';
  return String(value);
}

function formatEndpoint(host: unknown, port: unknown): string {
  const h = toStr(host).trim();
  const p = toStr(port).trim();
  if (h && p) return `${h}:${p}`;
  if (h) return h;
  if (p) return `any:${p}`;
  return 'any';
}

function actionBadgeTone(action: string): 'success' | 'danger' | 'warning' | 'info' | 'neutral' {
  switch (action.toUpperCase()) {
    case 'ACCEPT':
      return 'success';
    case 'DROP':
      return 'danger';
    case 'REJECT':
      return 'warning';
    default:
      return 'info';
  }
}

function directionBadgeTone(dir: string): 'info' | 'accent' | 'warning' | 'neutral' {
  switch (dir.toLowerCase()) {
    case 'in':
      return 'info';
    case 'out':
      return 'accent';
    case 'forward':
      return 'warning';
    default:
      return 'neutral';
  }
}

function buildOptionsForm(opts: FirewallOptions, scope: FirewallScope): OptionsFormState {
  return {
    enable: toBoolFlag(opts.enable, scope === 'node'),
    policy_in: toStr(opts.policy_in) || 'DROP',
    policy_out: toStr(opts.policy_out) || 'ACCEPT',
    log_level_in: toStr(opts.log_level_in) || 'nolog',
    log_level_out: toStr(opts.log_level_out) || 'nolog',
    ndp: toBoolFlag(opts.ndp, true),
    nftables: toBoolFlag(opts.nftables, false),
    dhcp: toBoolFlag(opts.dhcp, true),
    ipfilter: toBoolFlag(opts.ipfilter, false),
    macfilter: toBoolFlag(opts.macfilter, true),
    radv: toBoolFlag(opts.radv, false),
  };
}

export function FirewallPanel({
  clusterId,
  basePath,
  scope,
  title,
  canEdit,
}: FirewallPanelProps) {
  const { toast } = useToast();
  const macroListId = useId();
  const protoListId = useId();

  const [options, setOptions] = useState<FirewallOptions>({});
  const [rules, setRules] = useState<FirewallRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);

  const [togglingEnable, setTogglingEnable] = useState(false);
  const [togglingRulePos, setTogglingRulePos] = useState<number | null>(null);

  // Options modal state
  const [optionsModalOpen, setOptionsModalOpen] = useState(false);
  const [optionsForm, setOptionsForm] = useState<OptionsFormState>(() =>
    buildOptionsForm({}, scope)
  );
  const [savingOptions, setSavingOptions] = useState(false);

  // Add / Edit Rule modal state
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<FirewallRule | null>(null);
  const [ruleForm, setRuleForm] = useState<RuleFormState>(EMPTY_RULE_FORM);
  const [savingRule, setSavingRule] = useState(false);

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<{ pos: number; summary: string } | null>(null);
  const [deletingRule, setDeletingRule] = useState(false);

  // Stale-response guard across clusterId / basePath changes and overlapping refreshes
  const reqSeqRef = useRef(0);
  const targetKey = `${clusterId}:${basePath}`;
  const targetKeyRef = useRef(targetKey);
  targetKeyRef.current = targetKey;

  const loadFirewall = useCallback(
    async (showLoading = false) => {
      if (!clusterId || !basePath) return;
      const reqSeq = ++reqSeqRef.current;
      const reqKey = `${clusterId}:${basePath}`;
      if (showLoading) setLoading(true);
      try {
        const [optsRes, rulesRes] = await Promise.all([
          pveGet<FirewallOptions>(clusterId, `${basePath}/options`),
          pveGet<FirewallRule[]>(clusterId, `${basePath}/rules`),
        ]);
        if (reqSeqRef.current !== reqSeq || targetKeyRef.current !== reqKey) return;
        setOptions(optsRes && typeof optsRes === 'object' ? optsRes : {});
        setRules(Array.isArray(rulesRes) ? rulesRes : []);
        setLoaded(true);
      } catch (err) {
        if (reqSeqRef.current !== reqSeq || targetKeyRef.current !== reqKey) return;
        toast(err instanceof Error ? err.message : 'Failed to load firewall configuration', 'error');
      } finally {
        if (reqSeqRef.current === reqSeq && targetKeyRef.current === reqKey) {
          setLoading(false);
        }
      }
    },
    [basePath, clusterId, toast]
  );

  // Reset state & reload whenever clusterId or basePath changes
  useEffect(() => {
    setOptions({});
    setRules([]);
    setLoaded(false);
    setOptionsModalOpen(false);
    setRuleModalOpen(false);
    setEditingRule(null);
    setDeleteTarget(null);
    void loadFirewall(true);
  }, [clusterId, basePath, loadFirewall]);

  const isFirewallEnabled = loaded ? toBoolFlag(options.enable, scope === 'node') : false;

  const handleToggleFirewall = async (next: boolean) => {
    setTogglingEnable(true);
    try {
      await pveMutate(clusterId, 'PUT', `${basePath}/options`, {
        enable: next ? 1 : 0,
      });
      setOptions((prev) => ({ ...prev, enable: next ? 1 : 0 }));
      toast(`${title} ${next ? 'enabled' : 'disabled'}`, 'success');
      await loadFirewall(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update firewall state', 'error');
    } finally {
      setTogglingEnable(false);
    }
  };

  const openOptionsModal = () => {
    setOptionsForm(buildOptionsForm(options, scope));
    setOptionsModalOpen(true);
  };

  const handleSaveOptions = async () => {
    setSavingOptions(true);
    try {
      const payload: Record<string, unknown> = {
        enable: optionsForm.enable ? 1 : 0,
      };
      if (scope === 'datacenter') {
        payload.policy_in = optionsForm.policy_in;
        payload.policy_out = optionsForm.policy_out;
      } else if (scope === 'node') {
        payload.log_level_in = optionsForm.log_level_in;
        payload.log_level_out = optionsForm.log_level_out;
        payload.ndp = optionsForm.ndp ? 1 : 0;
        payload.nftables = optionsForm.nftables ? 1 : 0;
      } else {
        payload.policy_in = optionsForm.policy_in;
        payload.policy_out = optionsForm.policy_out;
        payload.log_level_in = optionsForm.log_level_in;
        payload.log_level_out = optionsForm.log_level_out;
        payload.dhcp = optionsForm.dhcp ? 1 : 0;
        payload.ndp = optionsForm.ndp ? 1 : 0;
        payload.ipfilter = optionsForm.ipfilter ? 1 : 0;
        payload.macfilter = optionsForm.macfilter ? 1 : 0;
        payload.radv = optionsForm.radv ? 1 : 0;
      }
      if (typeof options.digest === 'string' && options.digest) {
        payload.digest = options.digest;
      }

      await pveMutate(clusterId, 'PUT', `${basePath}/options`, payload);
      toast('Firewall options updated', 'success');
      setOptionsModalOpen(false);
      await loadFirewall(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save firewall options', 'error');
    } finally {
      setSavingOptions(false);
    }
  };

  const openAddRuleModal = () => {
    setEditingRule(null);
    setRuleForm({ ...EMPTY_RULE_FORM });
    setRuleModalOpen(true);
  };

  const openEditRuleModal = (rule: FirewallRule, fallbackPos: number) => {
    const pos = rule.pos !== undefined ? Number(rule.pos) : fallbackPos;
    setEditingRule({ ...rule, pos });
    const macroVal = toStr(rule.macro);
    setRuleForm({
      type: toStr(rule.type) || 'in',
      action: toStr(rule.action) || 'ACCEPT',
      enable: toBoolFlag(rule.enable, false),
      macro: macroVal,
      proto: macroVal ? '' : toStr(rule.proto),
      source: toStr(rule.source),
      sport: macroVal ? '' : toStr(rule.sport),
      dest: toStr(rule.dest),
      dport: macroVal ? '' : toStr(rule.dport),
      iface: toStr(rule.iface),
      log: toStr(rule.log),
      comment: toStr(rule.comment),
    });
    setRuleModalOpen(true);
  };

  const handleToggleRule = async (rule: FirewallRule, pos: number, next: boolean) => {
    setTogglingRulePos(pos);
    try {
      const payload: Record<string, unknown> = { enable: next ? 1 : 0 };
      if (typeof rule.digest === 'string' && rule.digest) {
        payload.digest = rule.digest;
      }
      await pveMutate(
        clusterId,
        'PUT',
        `${basePath}/rules/${encodeURIComponent(String(pos))}`,
        payload
      );
      toast(`Rule #${pos} ${next ? 'enabled' : 'disabled'}`, 'success');
      await loadFirewall(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : `Failed to update rule #${pos}`, 'error');
    } finally {
      setTogglingRulePos(null);
    }
  };

  const handleSaveRule = async () => {
    setSavingRule(true);
    try {
      const hasMacro = ruleForm.macro.trim() !== '';
      // Enforce Proxmox constraint: macro cannot be combined with proto/sport/dport
      const normalizedForm: RuleFormState = hasMacro
        ? { ...ruleForm, proto: '', sport: '', dport: '' }
        : ruleForm;

      const payload: Record<string, unknown> = {
        type: normalizedForm.type,
        action: normalizedForm.action,
        enable: normalizedForm.enable ? 1 : 0,
      };

      if (editingRule) {
        const pos = Number(editingRule.pos);
        const clearedFields: string[] = [];

        for (const field of OPTIONAL_RULE_FIELDS) {
          const prevVal = toStr(editingRule[field]).trim();
          const nextVal = normalizedForm[field].trim();
          if (nextVal) {
            payload[field] = nextVal;
          } else if (prevVal !== '') {
            clearedFields.push(field);
          }
        }

        if (clearedFields.length > 0) {
          payload.delete = clearedFields.join(',');
        }
        if (typeof editingRule.digest === 'string' && editingRule.digest) {
          payload.digest = editingRule.digest;
        }

        await pveMutate(
          clusterId,
          'PUT',
          `${basePath}/rules/${encodeURIComponent(String(pos))}`,
          payload
        );
        toast(`Firewall rule #${pos} updated`, 'success');
      } else {
        for (const field of OPTIONAL_RULE_FIELDS) {
          const val = normalizedForm[field].trim();
          if (val) {
            payload[field] = val;
          }
        }
        await pveMutate(clusterId, 'POST', `${basePath}/rules`, payload);
        toast('Firewall rule added', 'success');
      }

      setRuleModalOpen(false);
      setEditingRule(null);
      await loadFirewall(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save firewall rule', 'error');
    } finally {
      setSavingRule(false);
    }
  };

  const handleDeleteRule = async () => {
    if (!deleteTarget) return;
    setDeletingRule(true);
    try {
      await pveMutate(
        clusterId,
        'DELETE',
        `${basePath}/rules/${encodeURIComponent(String(deleteTarget.pos))}`
      );
      toast(`Firewall rule #${deleteTarget.pos} deleted`, 'success');
      setDeleteTarget(null);
      await loadFirewall(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete firewall rule', 'error');
    } finally {
      setDeletingRule(false);
    }
  };

  const hasMacro = ruleForm.macro.trim() !== '';
  const hasProtoOrPort =
    ruleForm.proto.trim() !== '' ||
    ruleForm.sport.trim() !== '' ||
    ruleForm.dport.trim() !== '';

  const standardActions = ['ACCEPT', 'DROP', 'REJECT'];
  const customAction =
    ruleForm.action && !standardActions.includes(ruleForm.action) ? ruleForm.action : null;

  return (
    <div className="space-y-3">
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Shield className="h-4 w-4 text-[var(--accent)]" />
            <span>{title}</span>
          </div>

          {canEdit ? (
            <Switch
              checked={isFirewallEnabled}
              disabled={loading || togglingEnable}
              label="Firewall"
              onChange={(next) => void handleToggleFirewall(next)}
            />
          ) : null}

          <Badge tone={isFirewallEnabled ? 'success' : 'neutral'}>
            {loading && !loaded ? 'Loading...' : isFirewallEnabled ? 'Enabled' : 'Disabled'}
          </Badge>

          {loaded && (scope === 'datacenter' || scope === 'guest') && (
            <span className="text-xs text-[var(--text-muted)] font-mono-code">
              IN: {toStr(options.policy_in) || 'DROP'} · OUT: {toStr(options.policy_out) || 'ACCEPT'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => void loadFirewall(true)}
            loading={loading}
            title="Refresh firewall rules and options"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </Button>
          {canEdit && (
            <>
              <Button size="sm" onClick={openOptionsModal} disabled={loading && !loaded}>
                <Settings className="h-3.5 w-3.5" /> Options
              </Button>
              <Button variant="primary" size="sm" onClick={openAddRuleModal}>
                <Plus className="h-3.5 w-3.5" /> Add Rule
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Rules table */}
      <Card padding="p-0" className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-3 py-3 font-medium">#</th>
                <th className="px-3 py-3 font-medium">Enabled</th>
                <th className="px-3 py-3 font-medium">Direction</th>
                <th className="px-3 py-3 font-medium">Action</th>
                <th className="px-3 py-3 font-medium">Macro / Proto</th>
                <th className="px-3 py-3 font-medium">Source</th>
                <th className="px-3 py-3 font-medium">Dest</th>
                <th className="px-3 py-3 font-medium">Interface</th>
                <th className="px-3 py-3 font-medium">Comment</th>
                {canEdit && <th className="px-3 py-3 font-medium text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loading && !loaded && (
                <tr>
                  <td
                    colSpan={canEdit ? 10 : 9}
                    className="px-4 py-8 text-center text-[var(--text-muted)]"
                  >
                    Loading firewall rules...
                  </td>
                </tr>
              )}
              {(!loading || loaded) &&
                rules.map((rule, index) => {
                  const pos = rule.pos !== undefined ? Number(rule.pos) : index;
                  const ruleEnabled = toBoolFlag(rule.enable, false);
                  const dir = toStr(rule.type) || '—';
                  const action = toStr(rule.action) || '—';
                  const macro = toStr(rule.macro);
                  const proto = toStr(rule.proto);
                  const sourceText = formatEndpoint(rule.source, rule.sport);
                  const destText = formatEndpoint(rule.dest, rule.dport);

                  return (
                    <tr key={`${pos}-${index}`} className="hover:bg-[var(--bg-hover)]/40">
                      <td className="px-3 py-2.5 font-mono-code text-[var(--text-muted)]">{pos}</td>
                      <td className="px-3 py-2.5">
                        {canEdit ? (
                          <Switch
                            checked={ruleEnabled}
                            disabled={togglingRulePos === pos}
                            onChange={(next) => void handleToggleRule(rule, pos, next)}
                          />
                        ) : (
                          <Badge tone={ruleEnabled ? 'success' : 'neutral'}>
                            {ruleEnabled ? 'Enabled' : 'Disabled'}
                          </Badge>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={directionBadgeTone(dir)} className="uppercase">
                          {dir}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={actionBadgeTone(action)}>{action}</Badge>
                      </td>
                      <td className="px-3 py-2.5 font-mono-code">
                        {macro ? (
                          <Badge tone="accent">{macro}</Badge>
                        ) : (
                          <span className={proto ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'}>
                            {proto || 'any'}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono-code text-[var(--text-secondary)]">
                        {sourceText}
                      </td>
                      <td className="px-3 py-2.5 font-mono-code text-[var(--text-secondary)]">
                        {destText}
                      </td>
                      <td className="px-3 py-2.5 font-mono-code text-[var(--text-secondary)]">
                        {toStr(rule.iface) || '—'}
                      </td>
                      <td className="px-3 py-2.5 text-[var(--text-secondary)] max-w-[220px] truncate">
                        {toStr(rule.comment) || '—'}
                      </td>
                      {canEdit && (
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              size="sm"
                              title={`Edit rule #${pos}`}
                              aria-label={`Edit rule #${pos}`}
                              onClick={() => openEditRuleModal(rule, pos)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              title={`Delete rule #${pos}`}
                              aria-label={`Delete rule #${pos}`}
                              onClick={() =>
                                setDeleteTarget({
                                  pos,
                                  summary: `${dir.toUpperCase()} ${action}${macro ? ` (${macro})` : proto ? ` (${proto})` : ''}`,
                                })
                              }
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              {loaded && rules.length === 0 && (
                <tr>
                  <td
                    colSpan={canEdit ? 10 : 9}
                    className="px-4 py-8 text-center text-[var(--text-muted)]"
                  >
                    No firewall rules configured
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Firewall Options Modal */}
      <Modal
        open={optionsModalOpen}
        onClose={() => setOptionsModalOpen(false)}
        title={`${title} Options`}
        subtitle={`Configure ${scope}-level Proxmox firewall behavior`}
      >
        <div className="space-y-4">
          <Switch
            checked={optionsForm.enable}
            onChange={(next) => setOptionsForm((prev) => ({ ...prev, enable: next }))}
            label="Enable Firewall"
          />

          {(scope === 'datacenter' || scope === 'guest') && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Select
                label="Input Policy"
                value={optionsForm.policy_in}
                onChange={(e) =>
                  setOptionsForm((prev) => ({ ...prev, policy_in: e.target.value }))
                }
              >
                {POLICIES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </Select>
              <Select
                label="Output Policy"
                value={optionsForm.policy_out}
                onChange={(e) =>
                  setOptionsForm((prev) => ({ ...prev, policy_out: e.target.value }))
                }
              >
                {POLICIES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </Select>
            </div>
          )}

          {(scope === 'node' || scope === 'guest') && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Select
                label="Log Level In"
                value={optionsForm.log_level_in}
                onChange={(e) =>
                  setOptionsForm((prev) => ({ ...prev, log_level_in: e.target.value }))
                }
              >
                {LOG_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </Select>
              <Select
                label="Log Level Out"
                value={optionsForm.log_level_out}
                onChange={(e) =>
                  setOptionsForm((prev) => ({ ...prev, log_level_out: e.target.value }))
                }
              >
                {LOG_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </Select>
            </div>
          )}

          {scope === 'node' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <Switch
                checked={optionsForm.ndp}
                onChange={(next) => setOptionsForm((prev) => ({ ...prev, ndp: next }))}
                label="NDP (IPv6 Neighbor Discovery)"
              />
              <Switch
                checked={optionsForm.nftables}
                onChange={(next) => setOptionsForm((prev) => ({ ...prev, nftables: next }))}
                label="Use nftables"
              />
            </div>
          )}

          {scope === 'guest' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <Switch
                checked={optionsForm.dhcp}
                onChange={(next) => setOptionsForm((prev) => ({ ...prev, dhcp: next }))}
                label="DHCP"
              />
              <Switch
                checked={optionsForm.ndp}
                onChange={(next) => setOptionsForm((prev) => ({ ...prev, ndp: next }))}
                label="NDP"
              />
              <Switch
                checked={optionsForm.ipfilter}
                onChange={(next) => setOptionsForm((prev) => ({ ...prev, ipfilter: next }))}
                label="IP Filter"
              />
              <Switch
                checked={optionsForm.macfilter}
                onChange={(next) => setOptionsForm((prev) => ({ ...prev, macfilter: next }))}
                label="MAC Filter"
              />
              <Switch
                checked={optionsForm.radv}
                onChange={(next) => setOptionsForm((prev) => ({ ...prev, radv: next }))}
                label="Router Advertisement (RADV)"
              />
            </div>
          )}

          <div className="pt-2 flex justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => setOptionsModalOpen(false)}
              disabled={savingOptions}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={savingOptions}
              onClick={() => void handleSaveOptions()}
            >
              Save Options
            </Button>
          </div>
        </div>
      </Modal>

      {/* Add / Edit Rule Modal */}
      <Modal
        open={ruleModalOpen}
        onClose={() => {
          if (!savingRule) {
            setRuleModalOpen(false);
            setEditingRule(null);
          }
        }}
        title={editingRule ? `Edit Firewall Rule #${editingRule.pos}` : 'Add Firewall Rule'}
        maxWidth="max-w-xl"
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <Select
              label="Direction"
              value={ruleForm.type}
              onChange={(e) => setRuleForm((prev) => ({ ...prev, type: e.target.value }))}
            >
              <option value="in">IN</option>
              <option value="out">OUT</option>
              <option value="forward">FORWARD</option>
              {ruleForm.type === 'group' && <option value="group">GROUP</option>}
            </Select>

            <Select
              label="Action"
              value={ruleForm.action}
              onChange={(e) => setRuleForm((prev) => ({ ...prev, action: e.target.value }))}
            >
              <option value="ACCEPT">ACCEPT</option>
              <option value="DROP">DROP</option>
              <option value="REJECT">REJECT</option>
              {customAction && <option value={customAction}>{customAction}</option>}
            </Select>

            <div className="h-9 flex items-center">
              <Switch
                checked={ruleForm.enable}
                onChange={(next) => setRuleForm((prev) => ({ ...prev, enable: next }))}
                label="Enabled"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Input
                label="Macro (optional)"
                list={macroListId}
                placeholder="e.g. SSH, HTTPS, DNS"
                value={ruleForm.macro}
                disabled={hasProtoOrPort}
                className="disabled:opacity-50 disabled:cursor-not-allowed"
                hint={
                  hasProtoOrPort
                    ? 'Clear Protocol / Ports to use a Macro.'
                    : 'Predefined Proxmox macro (mutually exclusive with Protocol/Ports).'
                }
                onChange={(e) => {
                  const val = e.target.value;
                  setRuleForm((prev) => ({
                    ...prev,
                    macro: val,
                    ...(val.trim() ? { proto: '', sport: '', dport: '' } : {}),
                  }));
                }}
              />
              <datalist id={macroListId}>
                {COMMON_MACROS.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>

            <div>
              <Input
                label="Protocol (optional)"
                list={protoListId}
                placeholder="e.g. tcp, udp, icmp"
                value={ruleForm.proto}
                disabled={hasMacro}
                className="disabled:opacity-50 disabled:cursor-not-allowed"
                hint={
                  hasMacro
                    ? 'Disabled while Macro is set. Clear Macro to set Protocol/Ports.'
                    : undefined
                }
                onChange={(e) => {
                  const val = e.target.value;
                  setRuleForm((prev) => ({
                    ...prev,
                    proto: val,
                    ...(val.trim() ? { macro: '' } : {}),
                  }));
                }}
              />
              <datalist id={protoListId}>
                {COMMON_PROTOS.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Source"
              placeholder="IP / CIDR / Alias / +IPSet"
              value={ruleForm.source}
              onChange={(e) => setRuleForm((prev) => ({ ...prev, source: e.target.value }))}
            />
            <Input
              label="Source Port"
              placeholder="e.g. 1024:65535"
              value={ruleForm.sport}
              disabled={hasMacro}
              className="disabled:opacity-50 disabled:cursor-not-allowed"
              onChange={(e) => {
                const val = e.target.value;
                setRuleForm((prev) => ({
                  ...prev,
                  sport: val,
                  ...(val.trim() ? { macro: '' } : {}),
                }));
              }}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Destination"
              placeholder="IP / CIDR / Alias / +IPSet"
              value={ruleForm.dest}
              onChange={(e) => setRuleForm((prev) => ({ ...prev, dest: e.target.value }))}
            />
            <Input
              label="Dest Port"
              placeholder="e.g. 443 or 80,443"
              value={ruleForm.dport}
              disabled={hasMacro}
              className="disabled:opacity-50 disabled:cursor-not-allowed"
              onChange={(e) => {
                const val = e.target.value;
                setRuleForm((prev) => ({
                  ...prev,
                  dport: val,
                  ...(val.trim() ? { macro: '' } : {}),
                }));
              }}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Interface"
              placeholder={scope === 'guest' ? 'e.g. net0' : 'e.g. vmbr0'}
              value={ruleForm.iface}
              onChange={(e) => setRuleForm((prev) => ({ ...prev, iface: e.target.value }))}
            />
            <Select
              label="Log Level"
              value={ruleForm.log}
              onChange={(e) => setRuleForm((prev) => ({ ...prev, log: e.target.value }))}
            >
              <option value="">Default</option>
              {LOG_LEVELS.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {lvl}
                </option>
              ))}
            </Select>
          </div>

          <Input
            label="Comment"
            placeholder="Optional description"
            value={ruleForm.comment}
            onChange={(e) => setRuleForm((prev) => ({ ...prev, comment: e.target.value }))}
          />

          <div className="pt-2 flex justify-end gap-2">
            <Button
              variant="secondary"
              disabled={savingRule}
              onClick={() => {
                setRuleModalOpen(false);
                setEditingRule(null);
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" loading={savingRule} onClick={() => void handleSaveRule()}>
              {editingRule ? 'Save Changes' : 'Add Rule'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Delete Rule Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDeleteRule()}
        title={`Delete Firewall Rule #${deleteTarget?.pos ?? ''}`}
        message={`Are you sure you want to delete firewall rule #${deleteTarget?.pos ?? ''} (${deleteTarget?.summary ?? ''})?`}
        confirmLabel="Delete Rule"
        loading={deletingRule}
      />
    </div>
  );
}
