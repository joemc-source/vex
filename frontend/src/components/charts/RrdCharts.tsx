import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Thermometer } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch, pveGet } from '../../lib/api';
import { formatBytes } from '../../lib/format';
import type {
  NodeTemperatureResponse,
  NodeTemperatureSnapshot,
  TemperatureHistoryPoint,
} from '../../types';
import { Badge, Card } from '../ui';

interface RrdPoint {
  time: number;
  cpu?: number;
  memused?: number;
  memtotal?: number;
  mem?: number;
  maxmem?: number;
  netin?: number;
  netout?: number;
  diskread?: number;
  diskwrite?: number;
}

type Timeframe = 'hour' | 'day' | 'week' | 'month' | 'year';

function formatTimeLabel(unixSec: number, timeframe: Timeframe): string {
  const date = new Date(unixSec * 1000);
  return timeframe === 'hour' || timeframe === 'day'
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function tempTone(tempC: number): 'success' | 'warning' | 'danger' {
  if (tempC >= 80) return 'danger';
  if (tempC >= 65) return 'warning';
  return 'success';
}

function formatTemp(val: number): string {
  return Number.isInteger(val) ? `${val}°C` : `${val.toFixed(1)}°C`;
}

export function RrdCharts({
  clusterId,
  apiPath,
  temperatureEndpoint,
  onTemperatureUpdate,
}: {
  clusterId: string;
  apiPath: string; // e.g. /nodes/pve01/rrddata or /nodes/pve01/qemu/100/rrddata
  temperatureEndpoint?: string; // e.g. /api/pve/{clusterId}/nodes/{node}/temperatures
  onTemperatureUpdate?: (snapshot: NodeTemperatureSnapshot | null) => void;
}) {
  const [timeframe, setTimeframe] = useState<Timeframe>('hour');
  const [data, setData] = useState<RrdPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [tempCurrent, setTempCurrent] = useState<NodeTemperatureSnapshot | null>(null);
  const [tempHistory, setTempHistory] = useState<TemperatureHistoryPoint[]>([]);
  const [tempLoading, setTempLoading] = useState(Boolean(temperatureEndpoint));

  useEffect(() => {
    let active = true;
    setLoading(true);
    pveGet<RrdPoint[]>(clusterId, apiPath, { timeframe })
      .then((res) => {
        if (!active) return;
        setData(Array.isArray(res) ? res.filter((p) => p && typeof p.time === 'number') : []);
      })
      .catch(() => {
        if (active) setData([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [clusterId, apiPath, timeframe]);

  useEffect(() => {
    if (!temperatureEndpoint) {
      setTempCurrent(null);
      setTempHistory([]);
      setTempLoading(false);
      onTemperatureUpdate?.(null);
      return;
    }

    let active = true;
    setTempLoading(true);

    const fetchTemps = async () => {
      try {
        const res = await apiFetch<NodeTemperatureResponse>(
          `${temperatureEndpoint}?timeframe=${encodeURIComponent(timeframe)}`
        );
        if (!active) return;
        setTempCurrent(res.current ?? null);
        setTempHistory(Array.isArray(res.history) ? res.history : []);
        onTemperatureUpdate?.(res.current ?? null);
      } catch {
        if (!active) return;
        setTempCurrent(null);
        setTempHistory([]);
        onTemperatureUpdate?.(null);
      } finally {
        if (active) setTempLoading(false);
      }
    };

    void fetchTemps();
    const timer = setInterval(() => {
      if (document.hidden) return;
      void fetchTemps();
    }, 15_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [temperatureEndpoint, timeframe, onTemperatureUpdate]);

  const chartData = data.map((d) => {
    const label = formatTimeLabel(d.time, timeframe);
    const memVal = d.memused ?? d.mem ?? 0;
    return {
      label,
      cpuPct: d.cpu !== undefined ? Number((d.cpu * 100).toFixed(2)) : 0,
      memGiB: Number((memVal / (1024 * 1024 * 1024)).toFixed(2)),
      netInKB: d.netin !== undefined ? Number((d.netin / 1024).toFixed(1)) : 0,
      netOutKB: d.netout !== undefined ? Number((d.netout / 1024).toFixed(1)) : 0,
      diskReadKB: d.diskread !== undefined ? Number((d.diskread / 1024).toFixed(1)) : 0,
      diskWriteKB: d.diskwrite !== undefined ? Number((d.diskwrite / 1024).toFixed(1)) : 0,
      rawMem: memVal,
    };
  });

  const tempChartPoints: TemperatureHistoryPoint[] =
    tempHistory.length > 0
      ? tempHistory
      : tempCurrent &&
          (tempCurrent.cpuTemp !== null ||
            tempCurrent.boardTemp !== null ||
            tempCurrent.diskTemp !== null)
        ? [
            {
              time: Math.floor(tempCurrent.updatedAt / 1000),
              cpuTemp: tempCurrent.cpuTemp,
              boardTemp: tempCurrent.boardTemp,
              diskTemp: tempCurrent.diskTemp,
              maxTemp: tempCurrent.maxTemp,
            },
          ]
        : [];

  const tempChartData = tempChartPoints.map((p) => ({
    label: formatTimeLabel(p.time, timeframe),
    cpuTemp: p.cpuTemp,
    boardTemp: p.boardTemp,
    diskTemp: p.diskTemp,
  }));

  const hasCpuSeries = tempChartData.some((p) => p.cpuTemp !== null);
  const hasBoardSeries = tempChartData.some((p) => p.boardTemp !== null);
  const hasDiskSeries = tempChartData.some((p) => p.diskTemp !== null);

  const timeframes: Timeframe[] = ['hour', 'day', 'week', 'month', 'year'];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Performance Telemetry</h3>
        <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
          {timeframes.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => setTimeframe(tf)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors cursor-pointer ${
                timeframe === tf
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {tf}
            </button>
          ))}
        </div>
      </div>

      {loading && chartData.length === 0 ? (
        <Card className="h-48 flex items-center justify-center text-xs text-[var(--text-muted)]">
          Loading telemetry...
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card>
            <div className="mb-2 text-xs font-medium text-[var(--text-secondary)]">CPU Utilization (%)</div>
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <defs>
                    <linearGradient id="cpuGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#f97316" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#f97316" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--text-muted)' }} minTickGap={24} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--text-muted)' }} domain={[0, 'auto']} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-strong)',
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                    formatter={(val: number) => [`${val}%`, 'CPU']}
                  />
                  <Area type="monotone" dataKey="cpuPct" stroke="#f97316" fill="url(#cpuGrad)" strokeWidth={1.8} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </Card>

          <Card>
            <div className="mb-2 text-xs font-medium text-[var(--text-secondary)]">Memory Usage (GiB)</div>
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <defs>
                    <linearGradient id="memGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--text-muted)' }} minTickGap={24} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--text-muted)' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-strong)',
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                    formatter={(_val: number, _name: string, props: { payload?: { rawMem?: number } }) => [
                      formatBytes(props?.payload?.rawMem ?? 0),
                      'Memory',
                    ]}
                  />
                  <Area type="monotone" dataKey="memGiB" stroke="#10b981" fill="url(#memGrad)" strokeWidth={1.8} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </Card>

          <Card>
            <div className="mb-2 text-xs font-medium text-[var(--text-secondary)]">Network Traffic (KiB/s)</div>
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--text-muted)' }} minTickGap={24} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--text-muted)' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-strong)',
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                  />
                  <Area type="monotone" dataKey="netInKB" name="RX KiB/s" stroke="#38bdf8" fillOpacity={0.12} fill="#38bdf8" strokeWidth={1.6} />
                  <Area type="monotone" dataKey="netOutKB" name="TX KiB/s" stroke="#a855f7" fillOpacity={0.12} fill="#a855f7" strokeWidth={1.6} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </Card>

          <Card>
            <div className="mb-2 text-xs font-medium text-[var(--text-secondary)]">Disk I/O (KiB/s)</div>
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--text-muted)' }} minTickGap={24} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--text-muted)' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-strong)',
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                  />
                  <Area type="monotone" dataKey="diskReadKB" name="Read KiB/s" stroke="#f59e0b" fillOpacity={0.12} fill="#f59e0b" strokeWidth={1.6} />
                  <Area type="monotone" dataKey="diskWriteKB" name="Write KiB/s" stroke="#ef4444" fillOpacity={0.12} fill="#ef4444" strokeWidth={1.6} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </Card>

          {temperatureEndpoint && (
            <Card className="lg:col-span-2">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]">
                  <Thermometer className="h-3.5 w-3.5 text-rose-400" />
                  <span>Temperature (°C)</span>
                  {tempCurrent?.sources && tempCurrent.sources.length > 0 && (
                    <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      · {tempCurrent.sources.join(' + ')}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {tempCurrent?.cpuTemp !== null && tempCurrent?.cpuTemp !== undefined && (
                    <Badge tone={tempTone(tempCurrent.cpuTemp)}>
                      CPU {formatTemp(tempCurrent.cpuTemp)}
                    </Badge>
                  )}
                  {tempCurrent?.boardTemp !== null && tempCurrent?.boardTemp !== undefined && (
                    <Badge tone={tempTone(tempCurrent.boardTemp)}>
                      Board {formatTemp(tempCurrent.boardTemp)}
                    </Badge>
                  )}
                  {tempCurrent?.diskTemp !== null && tempCurrent?.diskTemp !== undefined && (
                    <Badge tone={tempTone(tempCurrent.diskTemp)}>
                      Disk {formatTemp(tempCurrent.diskTemp)}
                    </Badge>
                  )}
                </div>
              </div>

              {tempLoading && tempChartData.length === 0 ? (
                <div className="h-44 flex items-center justify-center text-xs text-[var(--text-muted)]">
                  Reading thermal sensors...
                </div>
              ) : tempChartData.length === 0 ? (
                <div className="h-44 flex flex-col items-center justify-center gap-1.5 px-4 text-center text-xs text-[var(--text-muted)]">
                  <span>No temperature sensors reported for this node yet.</span>
                  {tempCurrent?.sshError ? (
                    <span className="text-amber-400/90">SSH sensor read error: {tempCurrent.sshError}</span>
                  ) : !tempCurrent?.sshConfigured ? (
                    <span>
                      Configure an SSH key in{' '}
                      <Link to="/settings" className="text-[var(--accent)] hover:underline">
                        Settings → Clusters
                      </Link>{' '}
                      to collect CPU &amp; board temperatures.
                    </span>
                  ) : null}
                </div>
              ) : (
                <div className="h-44">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={tempChartData}>
                      <defs>
                        <linearGradient id="tempCpuGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#f43f5e" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#f43f5e" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                      <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--text-muted)' }} minTickGap={24} />
                      <YAxis
                        tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                        unit="°"
                        domain={[
                          (dataMin: number) => Math.max(0, Math.floor(dataMin - 5)),
                          (dataMax: number) => Math.ceil(dataMax + 5),
                        ]}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: 'var(--bg-elevated)',
                          border: '1px solid var(--border-strong)',
                          borderRadius: 8,
                          fontSize: 12,
                        }}
                        formatter={(val: number, name: string) => [formatTemp(val), name]}
                      />
                      {hasCpuSeries && (
                        <Area
                          type="monotone"
                          dataKey="cpuTemp"
                          name="CPU"
                          stroke="#f43f5e"
                          fill="url(#tempCpuGrad)"
                          strokeWidth={1.8}
                          connectNulls
                          dot={tempChartData.length <= 3 ? { r: 3 } : false}
                        />
                      )}
                      {hasBoardSeries && (
                        <Area
                          type="monotone"
                          dataKey="boardTemp"
                          name="Board"
                          stroke="#f59e0b"
                          fill="#f59e0b"
                          fillOpacity={0.1}
                          strokeWidth={1.6}
                          connectNulls
                          dot={tempChartData.length <= 3 ? { r: 3 } : false}
                        />
                      )}
                      {hasDiskSeries && (
                        <Area
                          type="monotone"
                          dataKey="diskTemp"
                          name="Disk"
                          stroke="#38bdf8"
                          fill="#38bdf8"
                          fillOpacity={0.1}
                          strokeWidth={1.6}
                          connectNulls
                          dot={tempChartData.length <= 3 ? { r: 3 } : false}
                        />
                      )}
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}

              {tempCurrent && (tempCurrent.sensors.length > 0 || (!tempCurrent.sshConfigured && tempCurrent.cpuTemp === null)) && (
                <div className="mt-3 pt-2.5 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {tempCurrent.sensors.map((s) => (
                      <span
                        key={s.id}
                        title={`${s.chip}${s.highC ? ` · High: ${s.highC}°C` : ''}${s.critC ? ` · Crit: ${s.critC}°C` : ''}`}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                      >
                        <span className="truncate max-w-[180px]">{s.label}</span>
                        <span
                          className={`font-mono-code font-semibold ${
                            s.tempC >= 80
                              ? 'text-red-400'
                              : s.tempC >= 65
                                ? 'text-amber-400'
                                : 'text-emerald-400'
                          }`}
                        >
                          {formatTemp(s.tempC)}
                        </span>
                      </span>
                    ))}
                  </div>
                  {!tempCurrent.sshConfigured && tempCurrent.cpuTemp === null && tempCurrent.sensors.length > 0 && (
                    <span className="text-[11px] text-[var(--text-muted)]">
                      Add an SSH key in{' '}
                      <Link to="/settings" className="text-[var(--accent)] hover:underline">
                        Settings
                      </Link>{' '}
                      for CPU sensors
                    </span>
                  )}
                </div>
              )}
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
