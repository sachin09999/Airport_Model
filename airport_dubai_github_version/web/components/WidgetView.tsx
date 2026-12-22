'use client';

import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import './widgets.css';
import { ICON_MAP, Icon, IconBadge } from './Icon';
import {
  AIRCRAFT_NAMES,
  AirportState,
  CONTROLS,
  HistoryEvent,
  LEVELS,
  LITRES_PER_LEVEL,
  LOW_FUEL_LIMIT,
  MONITORS,
  WIDGETS,
  apiCall,
  flightFor,
  formatGal,
  mapPosition,
  shownTakeoffReason,
  toGallons,
  uid,
} from '@/lib/airport';

const ORANGE_WIDGETS = new Set([
  'turnaround_time',
  'fuel_graph',
  'runway_obstruction',
  'fuel_alert',
  'fuel_consumption',
  'car_position',
  'car',
]);

export function WidgetView({ mode, forcedId }: { mode: 'monitor' | 'control'; forcedId?: string }) {
  const params = useSearchParams();
  const id = forcedId || params.get('id') || '';
  const initialAircraft =
    id === 'airplane_001' || id === 'airplane_002' ? id : params.get('aircraft') || 'airplane_001';
  const [aircraft, setAircraft] = useState(initialAircraft);
  const inline = params.get('layout') !== 'card';
  const showIcon = params.get('showIcon') !== 'false';
  const isLight = params.get('theme') === 'light';
  const isTransparent = params.get('transparent') === 'true';
  const isCompact = params.get('compact') === 'true';
  const testQuery = params.get('test') === '1' ? '?test=1' : '';
  const histQuery = params.get('test') === '1' ? '?limit=200&test=1' : '?limit=200';

  const [state, setState] = useState<AirportState | null>(null);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [liveError, setLiveError] = useState('');
  const [outcome, setOutcome] = useState('');
  const [pending, setPending] = useState<{ resource: string; target?: unknown } | null>(null);
  const [serverOffset, setServerOffset] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [ackBusy, setAckBusy] = useState<Record<number, boolean>>({});
  const [graphTab, setGraphTab] = useState<1 | 2 | 3 | 4>(1); // 1..4 = Tank 1..4
  const [hoveredPt, setHoveredPt] = useState<number | null>(null);
  const [fgDate, setFgDate] = useState(''); // YYYY-MM-DD or '' for all
  const [fgCalOpen, setFgCalOpen] = useState(false);
  const [fgCalMonth, setFgCalMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [fgZoom, setFgZoom] = useState(1); // 1x..6x
  const [fgPan, setFgPan] = useState(0); // normalized 0..1 offset inside zoomed span
  const [fgDrag, setFgDrag] = useState<{ startX: number; startPan: number; width: number } | null>(null);

  const shellClass = [
    'w-shell',
    isLight ? 'light' : '',
    inline ? 'inline' : '',
    isTransparent ? 'transparent' : '',
    isCompact ? 'compact' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const catalog = mode === 'control' ? { ...CONTROLS, ...WIDGETS } : { ...MONITORS, ...WIDGETS };
  const title = Object.hasOwn(catalog, id) ? catalog[id] : null;

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!title) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let lastHistoryAt = 0;

    const refresh = async () => {
      const start = Date.now();
      try {
        const needHist =
          ['fuel_consumption', 'turnaround_time', 'fuel_graph'].includes(id) &&
          Date.now() - lastHistoryAt >= 2000;
        const [nextState, nextHist] = await Promise.all([
          apiCall<AirportState>(`/state${testQuery}`),
          needHist
            ? apiCall<HistoryEvent[]>(`/events${histQuery}`).then((r) => {
                lastHistoryAt = Date.now();
                return r;
              })
            : Promise.resolve(null),
        ]);
        if (!active) return;
        if (Number.isFinite(nextState.server_time_ms)) {
          setServerOffset(nextState.server_time_ms - Date.now());
        }
        setState(nextState);
        setLiveError('');
        if (nextHist) setHistory(nextHist);
      } catch (err) {
        if (active) setLiveError(err instanceof Error ? err.message : 'Backend unavailable');
      } finally {
        if (active) timer = setTimeout(refresh, Math.max(0, 1000 - (Date.now() - start)));
      }
    };

    refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, title, testQuery, histQuery]);

  const sendCommand = async (body: Record<string, unknown>, target?: unknown) => {
    const resource =
      body.action === 'set_fuel'
        ? `tank_${body.silo}`
        : body.action === 'set_car_position'
          ? 'car'
          : String(body.aircraft_id);
    if (pending) return;
    const cid = uid();
    setPending({ resource, target });
    setOutcome('Sending command…');
    try {
      let result = await apiCall<{ status: string; detail?: string }>('/commands', 'POST', {
        ...body,
        command_id: cid,
      });
      let status = result.status || 'pending';
      for (let i = 0; i < 64 && ['pending', 'queued'].includes(status); i++) {
        await new Promise((r) => setTimeout(r, 850));
        result = await apiCall<{ status: string; detail?: string }>(`/commands/${cid}`);
        status = result.status;
      }
      setOutcome(status === 'applied' ? 'Completed.' : result.detail || `Command ${status}.`);
      const nextState = await apiCall<AirportState>('/state');
      setState(nextState);
    } catch (err) {
      setOutcome(err instanceof Error ? err.message : 'Command failed');
    } finally {
      setPending(null);
    }
  };

  const site = params.get('site') || 'dubai';
  if (!['dubai', 'airport_dubai'].includes(site) || !['airplane_001', 'airplane_002'].includes(aircraft)) {
    return (
      <div className={shellClass}>
        <p className="card">Unsupported site or aircraft. This server controls Airport Dubai only.</p>
      </div>
    );
  }

  if (!title) {
    return (
      <div className={shellClass}>
        <p className="card">Unknown {mode} ID. Open /airport_dubai/widgets.html for available widgets.</p>
      </div>
    );
  }

  const online = !!state?.esp32_online;
  const device = state?.device || null;
  const isStatusPlane = id === 'airplane_001' || id === 'airplane_002';
  const isPlane = id === 'aircraft' || isStatusPlane;
  const isTankMonitor = mode === 'monitor' && (/^silo_[1-4]$/.test(id) || id === 'all_tanks');
  const hasControls = !isTankMonitor && !isStatusPlane && (id.startsWith('silo_') || id === 'all_tanks' || isPlane || id === 'car');
  const isOrange = ORANGE_WIDGETS.has(id);

  const identity = id === 'aircraft' && !isStatusPlane ? ` · ${AIRCRAFT_NAMES[aircraft]}` : '';

  const renderTank = (index: number) => {
    const litres = device?.silo_litres?.[index];
    const level = litres == null ? null : litres / LITRES_PER_LEVEL;
    const pct = litres == null ? 0 : Math.round((litres / 900) * 100);
    const badgeCls = litres == null ? '' : litres <= 300 ? 'is-danger' : litres >= 900 ? 'is-good' : 'is-warn';
    return (
      <>
        <div className="sub-tile tank-reading">
          <div className="tank-main">
            <div className="tank-indicator" aria-hidden="true">
              {[1, 2, 3].map((k) => (
                <span key={k} className={level != null && k <= level ? 'lit' : ''} />
              ))}
            </div>
            <div className="tank-readout">
              <span className="value">{litres == null ? '—' : formatGal(litres)}</span>
              <span className={`tank-status ${badgeCls}`}>
                {level != null ? `${LEVELS[level]} · ${pct}%` : 'Awaiting telemetry'}
              </span>
            </div>
          </div>
        </div>

        <div className="led-track" aria-label={`Tank ${index + 1} ${pct}%`}>
          <div className={`led-fill${litres != null && litres <= 300 ? ' is-low' : ''}`} style={{ width: `${pct}%` }} />
          <div className="led-ticks" />
        </div>

        {hasControls && (
          <div className="controls controls-fuel">
            {[0, 1, 2, 3].map((k) => {
              const targetLitres = k * LITRES_PER_LEVEL;
              const isActive = litres === targetLitres;
              return (
                <button
                  key={k}
                  type="button"
                  className={`action-button${k === 0 ? ' btn-stop' : ''}${isActive ? ' active' : ''}`}
                  disabled={!online || !!pending || !!state?.fuel_demo?.manual_locked}
                  onClick={() => sendCommand({ action: 'set_fuel', silo: index + 1, litres: targetLitres }, targetLitres)}
                >
                  {toGallons(targetLitres)}
                  <span className="btn-unit">gal</span>
                </button>
              );
            })}
          </div>
        )}
      </>
    );
  };

  const renderPlane = () => {
    const pos = mapPosition(state, aircraft);
    const flight = flightFor(state, aircraft);
    const activeOp = state?.active_operations?.find((op) => op.resource === aircraft);
    const moving = Boolean(activeOp && activeOp.status !== 'queued');
    const stateCls = moving
      ? 'is-moving'
      : pos === 'parked'
        ? 'is-landed'
        : pos === 'departed'
          ? 'is-departed'
          : 'is-stale';
    const badgeCls = moving ? 'is-warn' : pos === 'parked' ? 'is-good' : pos === 'departed' ? 'is-sky' : '';

    return (
      <>
        {id === 'aircraft' && (
          <label className="w-label">
            Select Aircraft
            <select className="w-select" value={aircraft} onChange={(e) => setAircraft(e.target.value)}>
              {Object.entries(AIRCRAFT_NAMES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className={`sub-tile plane-status ${stateCls}`}>
          <div className="plane-left">
            <div className="plane-status-icon">
              <Icon name={pos === 'parked' ? 'land' : pos === 'departed' ? 'takeoff' : 'aircraft'} />
            </div>
            <div>
              <div className="value">{moving ? 'MOVING' : pos === 'parked' ? 'LANDED' : pos === 'departed' ? 'DEPARTED' : 'UNKNOWN'}</div>
              <div className="sub">{flight ? 'Turnaround active' : 'No active flight'}</div>
            </div>
          </div>
          <span className={`hud-badge ${badgeCls}`}>{moving ? 'BUSY' : pos === 'parked' ? 'PARKED' : pos === 'departed' ? 'AIR' : 'N/A'}</span>
        </div>
        {hasControls && (
          <div className="controls controls-binary">
            <button
              type="button"
              className={`action-button${pos === 'parked' ? ' active' : ''}`}
              disabled={!online || !!pending || !!state?.aircraft_auto?.enabled || pos === 'parked' || !state?.landing_allowed}
              onClick={() => sendCommand({ action: 'land', flight_id: uid(), aircraft_id: aircraft })}
            >
              <Icon name="land" /> Land
            </button>
            <button
              type="button"
              className={`action-button btn-stop${pos === 'departed' ? ' active' : ''}`}
              disabled={!online || !!pending || !!state?.aircraft_auto?.enabled || pos !== 'parked' || !flight || !state?.takeoff_allowed}
              onClick={() => sendCommand({ action: 'takeoff', flight_id: flight?.id, aircraft_id: aircraft })}
            >
              <Icon name="takeoff" /> Take off
            </button>
          </div>
        )}
      </>
    );
  };

  const renderTurnaround = () => {
    const unack = (state?.terminal_monitor?.alerts || []).filter((a) => a.acknowledged == null);
    return (
      <>
        {unack.length > 0 && (
          <div className="alerts">
            {unack.map((a) => (
              <div className="alert-row" key={a.id}>
                <span className="alert-icon">
                  <Icon name="alert" />
                </span>
                <div className="alert-copy">
                  <span className="alert-title">{AIRCRAFT_NAMES[a.aircraft] || a.aircraft}</span>
                  <span className="alert-meta">
                    {a.terminal} · {a.kind}
                  </span>
                </div>
                <button
                  type="button"
                  className="ack-button"
                  disabled={!!ackBusy[a.id]}
                  onClick={async () => {
                    setAckBusy((prev) => ({ ...prev, [a.id]: true }));
                    try {
                      await apiCall('/terminal-alerts', 'POST', { action: 'acknowledge', id: a.id });
                      const nextState = await apiCall<AirportState>('/state');
                      setState(nextState);
                    } finally {
                      setAckBusy((prev) => ({ ...prev, [a.id]: false }));
                    }
                  }}
                >
                  Ack
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="timers">
          {Object.entries(AIRCRAFT_NAMES).map(([aid, name]) => {
            const flight = flightFor(state, aid);
            const lastMs = history.find(
              (r) => r.category === 'flight' && (r.aircraft_id || 'airplane_001') === aid && r.type === 'takeoff'
            )?.turnaround_ms;
            const elapsedMs = flight ? nowMs + serverOffset - Date.parse(flight.landed) : lastMs ?? null;
            const sec = elapsedMs != null ? Math.max(0, Math.floor(elapsedMs / 1000)) : null;
            const clock =
              sec != null
                ? [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60]
                    .map((n) => String(n).padStart(2, '0'))
                    .join(':')
                : '—';
            const alertActive = unack.some((a) => a.aircraft === aid);
            return (
              <div className={`timer-row${flight ? ' is-active' : ''}${alertActive ? ' is-alert' : ''}`} key={aid}>
                <div className="timer-meta">
                  <Icon name="turnaround" />
                  <div className="timer-copy">
                    <span className="timer-name">{name}</span>
                    <span className="timer-state">{flight ? 'Parked · active' : lastMs != null ? 'Last cycle' : 'Idle'}</span>
                  </div>
                </div>
                <span className="timer-value">{clock}</span>
              </div>
            );
          })}
        </div>
      </>
    );
  };

  const renderFuelGraph = () => {
    const maxGal = toGallons(900); // 238 gal max per tank
    const yTicks = [0, toGallons(300), toGallons(600), maxGal]; // 0, 79, 159, 238
    const threshGal = toGallons(300); // 79 gal low-fuel threshold
    const currentLitres = device?.silo_litres?.[graphTab - 1] ?? null;
    const currentGal = currentLitres != null ? toGallons(currentLitres) : null;

    const toDateKey = (ms: number) => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };

    const allChanges = history
      .filter((r) => r.category === 'fuel' && r.silo === graphTab && Number.isFinite(r.after_litres))
      .slice()
      .reverse()
      .map((r) => ({ time: Date.parse(r.timestamp), val: toGallons(r.after_litres ?? 0) }))
      .filter((c) => Number.isFinite(c.time));

    const hasDataDates = new Set(allChanges.map((c) => toDateKey(c.time)));
    const todayKey = toDateKey(nowMs);
    const calYear = fgCalMonth.getFullYear();
    const calMonthIdx = fgCalMonth.getMonth();
    const calFirstDay = new Date(calYear, calMonthIdx, 1).getDay();
    const calDaysInMonth = new Date(calYear, calMonthIdx + 1, 0).getDate();
    const calMonthLabel = fgCalMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const calCells: Array<{ day: number; key: string } | null> = [];
    for (let i = 0; i < calFirstDay; i++) calCells.push(null);
    for (let d = 1; d <= calDaysInMonth; d++) {
      const key = `${calYear}-${String(calMonthIdx + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      calCells.push({ day: d, key });
    }

    const selectDate = (nextKey: string) => {
      setFgDate(nextKey);
      setFgZoom(1);
      setFgPan(0);
      setHoveredPt(null);
      setFgCalOpen(false);
    };

    const changes = fgDate ? allChanges.filter((c) => toDateKey(c.time) === fgDate) : allChanges;

    const w = 460;
    const h = 260;
    const padL = 62;
    const padR = 24;
    const padT = 28;
    const padB = 48;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const y = (val: number) => padT + (plotH * (maxGal - Math.max(0, Math.min(maxGal, val)))) / maxGal;

    // Horizontal zoom & pan over [0, plotW]
    const zoom = Math.min(6, Math.max(1, fgZoom));
    const maxOffset = plotW * (zoom - 1);
    const panOffset = Math.min(maxOffset, Math.max(0, fgPan * maxOffset));
    const mapX = (norm: number) => padL + norm * plotW * zoom - panOffset;

    const hasNoDateMatches = Boolean(fgDate && changes.length === 0);

    const points = hasNoDateMatches
      ? []
      : changes.length > 0
        ? changes.map((c, i) => {
            const norm = changes.length === 1 ? 0.5 : i / (changes.length - 1);
            return { x: mapX(norm), y: y(c.val), time: c.time, val: c.val };
          })
        : [
            { x: mapX(0), y: y(currentGal ?? 0), time: nowMs, val: currentGal ?? 0 },
            { x: mapX(1), y: y(currentGal ?? 0), time: nowMs, val: currentGal ?? 0 },
          ];

    const lineD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const areaD =
      points.length > 0
        ? `${lineD} L ${points[points.length - 1].x.toFixed(1)} ${(h - padB).toFixed(1)} L ${points[0].x.toFixed(1)} ${(h - padB).toFixed(1)} Z`
        : '';

    const fmtTime = (ms: number) =>
      new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

    const fmtDateShort = (ms: number) =>
      new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });

    const activePt = hoveredPt != null && points[hoveredPt] ? points[hoveredPt] : null;

    const setZoomClamped = (nextZoom: number) => {
      const z = Math.min(6, Math.max(1, Number(nextZoom.toFixed(2))));
      setFgZoom(z);
      if (z === 1) setFgPan(0);
    };

    const handleResetView = () => {
      setFgZoom(1);
      setFgPan(0);
      setFgDate('');
      setHoveredPt(null);
    };

    return (
      <div className="sub-tile fuel-graph">
        <div className="fg-tabs" role="tablist" aria-label="Select fuel tank graph">
          {([1, 2, 3, 4] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={graphTab === tab}
              className={`fg-tab${graphTab === tab ? ' is-active' : ''}`}
              onClick={() => {
                setGraphTab(tab);
                setHoveredPt(null);
                setFgZoom(1);
                setFgPan(0);
              }}
            >
              {`Tank ${tab}`}
            </button>
          ))}
        </div>

        <div className="fg-toolbar">
          <div className="fg-date-right">
            {fgDate && (
              <button
                type="button"
                className="fg-date-chip"
                onClick={() => selectDate('')}
                title="Clear date filter"
              >
                {`${new Date(`${fgDate}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })} ×`}
              </button>
            )}
            <div className="fg-cal-anchor">
              <button
                type="button"
                className={`fg-cal-btn${fgDate || fgCalOpen ? ' is-active' : ''}`}
                onClick={() => setFgCalOpen((v) => !v)}
                aria-expanded={fgCalOpen}
                aria-label="Choose date"
                title={fgDate ? `Date: ${fgDate}` : 'Choose date'}
              >
                <svg viewBox="0 0 24 24" className="fg-cal-icon" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="17" rx="3" />
                  <line x1="8" y1="2.5" x2="8" y2="6" />
                  <line x1="16" y1="2.5" x2="16" y2="6" />
                  <line x1="3" y1="9.5" x2="21" y2="9.5" />
                  <circle cx="8" cy="14" r="1" fill="currentColor" stroke="none" />
                  <circle cx="12" cy="14" r="1" fill="currentColor" stroke="none" />
                  <circle cx="16" cy="14" r="1" fill="currentColor" stroke="none" />
                </svg>
              </button>

              {fgCalOpen && (
                <>
                  <div className="fg-cal-backdrop" onClick={() => setFgCalOpen(false)} />
                  <div className="fg-cal-popover" role="dialog" aria-label="Calendar">
                    <div className="fg-cal-head">
                      <span className="fg-cal-month">{calMonthLabel}</span>
                      <div className="fg-cal-nav">
                        <button
                          type="button"
                          className="fg-cal-nav-btn"
                          onClick={() => setFgCalMonth(new Date(calYear, calMonthIdx - 1, 1))}
                          aria-label="Previous month"
                        >
                          ‹
                        </button>
                        <button
                          type="button"
                          className="fg-cal-nav-btn"
                          onClick={() => setFgCalMonth(new Date(calYear, calMonthIdx + 1, 1))}
                          aria-label="Next month"
                        >
                          ›
                        </button>
                      </div>
                    </div>

                    <div className="fg-cal-weekdays">
                      {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((wd) => (
                        <span key={wd}>{wd}</span>
                      ))}
                    </div>

                    <div className="fg-cal-grid">
                      {calCells.map((cell, idx) =>
                        cell ? (
                          <button
                            key={cell.key}
                            type="button"
                            className={[
                              'fg-cal-day',
                              cell.key === fgDate ? 'is-selected' : '',
                              cell.key === todayKey ? 'is-today' : '',
                              hasDataDates.has(cell.key) ? 'has-data' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            onClick={() => selectDate(cell.key)}
                          >
                            {cell.day}
                          </button>
                        ) : (
                          <span key={`empty-${idx}`} className="fg-cal-empty" />
                        )
                      )}
                    </div>

                    <div className="fg-cal-foot">
                      <button type="button" className="fg-cal-foot-btn" onClick={() => selectDate('')}>
                        Clear
                      </button>
                      <button
                        type="button"
                        className="fg-cal-foot-btn is-accent"
                        onClick={() => {
                          const now = new Date(nowMs);
                          setFgCalMonth(new Date(now.getFullYear(), now.getMonth(), 1));
                          selectDate(todayKey);
                        }}
                      >
                        Today
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        <div
          className={`fg-plot${zoom > 1 ? (fgDrag ? ' is-dragging' : ' is-pannable') : ''}`}
          onDoubleClick={handleResetView}
          onMouseLeave={() => {
            setHoveredPt(null);
            setFgDrag(null);
          }}
          onWheel={(e) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.35 : -0.35;
            setZoomClamped(zoom + delta);
          }}
          onMouseDown={(e) => {
            if (zoom <= 1) return;
            const rect = e.currentTarget.getBoundingClientRect();
            setFgDrag({ startX: e.clientX, startPan: fgPan, width: Math.max(1, rect.width) });
          }}
          onMouseMove={(e) => {
            if (!fgDrag || zoom <= 1) return;
            const dx = e.clientX - fgDrag.startX;
            const panDelta = -dx / (fgDrag.width * (zoom - 1) * 0.72);
            setFgPan(Math.min(1, Math.max(0, fgDrag.startPan + panDelta)));
          }}
          onMouseUp={() => setFgDrag(null)}
        >
          {activePt && !fgDrag && (
            <div
              className="fg-tooltip"
              style={{
                left: `${Math.min(82, Math.max(18, (activePt.x / w) * 100))}%`,
                top: `${Math.max(4, (activePt.y / h) * 100 - 4)}%`,
              }}
            >
              <span className="fg-tt-val">{`${activePt.val} gal`}</span>
              <span className="fg-tt-meta">{`Tank ${graphTab} · ${fmtDateShort(activePt.time)} ${fmtTime(activePt.time)}`}</span>
            </div>
          )}

          <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Tank ${graphTab} fuel history in gallons`}>
            <defs>
              <linearGradient id="fuelAreaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopOpacity="0.30" />
                <stop offset="100%" stopOpacity="0.0" />
              </linearGradient>
              <clipPath id="fgPlotClip">
                <rect x={padL - 8} y={0} width={plotW + 16} height={h - padB + 8} />
              </clipPath>
            </defs>
            {yTicks.map((v) => (
              <g key={v}>
                <line className="grid" x1={padL} y1={y(v)} x2={w - padR} y2={y(v)} />
                <text x={padL - 10} y={y(v) + 5} textAnchor="end" style={{ fontSize: 13.5 }}>
                  {v}
                </text>
              </g>
            ))}
            <text
              x={16}
              y={padT + plotH / 2}
              textAnchor="middle"
              transform={`rotate(-90 16 ${padT + plotH / 2})`}
              style={{ fill: '#4ade80', fontWeight: 700, fontSize: 12.5, letterSpacing: '1px' }}
            >
              FUEL (GAL)
            </text>
            <line className="threshold" x1={padL} y1={y(threshGal)} x2={w - padR} y2={y(threshGal)} />

            {hasNoDateMatches ? (
              <text
                x={padL + plotW / 2}
                y={padT + plotH / 2}
                textAnchor="middle"
                style={{ fill: '#94a3b8', fontWeight: 600, fontSize: 13 }}
              >
                {`No readings for ${fgDate}`}
              </text>
            ) : (
              <g clipPath="url(#fgPlotClip)">
                <path className="fuel-area" d={areaD} />
                <path className="fuel-line" d={lineD} />
                {activePt && (
                  <line
                    className="fg-guide"
                    x1={activePt.x}
                    y1={padT}
                    x2={activePt.x}
                    y2={h - padB}
                  />
                )}
                {points.map((p, i) => {
                  const isFirst = i === 0;
                  const isLast = i === points.length - 1;
                  const isHov = hoveredPt === i;
                  const anchor = points.length === 1 ? 'middle' : isFirst ? 'start' : isLast ? 'end' : 'middle';
                  const labelX = points.length === 1 ? p.x : isFirst ? p.x + 6 : isLast ? p.x - 6 : p.x;
                  return (
                    <g
                      key={i}
                      className="fg-point"
                      onMouseEnter={() => {
                        if (!fgDrag) setHoveredPt(i);
                      }}
                    >
                      <circle className="fg-hit" cx={p.x} cy={p.y} r={18} />
                      <circle cx={p.x} cy={p.y} r={isHov ? 7 : 5} />
                      {!isHov && (
                        <text
                          x={labelX}
                          y={Math.max(14, p.y - 12)}
                          textAnchor={anchor}
                          style={{ fill: '#f8fafc', fontWeight: 700, fontSize: 12.5 }}
                        >
                          {`${p.val} gal`}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            )}

            {!hasNoDateMatches &&
              points.map((p, i) => {
                if (p.x < padL - 6 || p.x > w - padR + 6) return null;
                const isFirst = i === 0;
                const isLast = i === points.length - 1;
                if (!(changes.length <= 5 || isFirst || isLast || i % Math.ceil(points.length / 4) === 0)) return null;
                const anchor = points.length === 1 ? 'middle' : isFirst ? 'start' : isLast ? 'end' : 'middle';
                const labelX = points.length === 1 ? p.x : isFirst ? p.x + 6 : isLast ? p.x - 6 : p.x;
                return (
                  <text key={`t-${i}`} x={labelX} y={h - 26} textAnchor={anchor} style={{ fontSize: 12.5 }}>
                    {fmtTime(p.time)}
                  </text>
                );
              })}

            <text
              x={padL + plotW / 2}
              y={h - 6}
              textAnchor="middle"
              style={{ fill: '#4ade80', fontWeight: 700, fontSize: 12.5, letterSpacing: '1px' }}
            >
              TIME
            </text>
          </svg>
        </div>
      </div>
    );
  };

  const renderAllTanks = () => {
    const total = state?.total_litres ?? (device?.silo_litres ? device.silo_litres.reduce((a, b) => a + b, 0) : null);
    const totalPct = total == null ? 0 : Math.round((total / 3600) * 100);
    const low = total != null && total <= LOW_FUEL_LIMIT;
    return (
      <>
        <div className="all-tanks-grid">
          {[0, 1, 2, 3].map((i) => {
            const litres = device?.silo_litres?.[i];
            const level = litres == null ? null : litres / LITRES_PER_LEVEL;
            const pct = litres == null ? 0 : Math.round((litres / 900) * 100);
            const cls = litres == null ? '' : litres <= 300 ? 'is-danger' : litres >= 900 ? 'is-good' : 'is-warn';
            return (
              <div className="sub-tile all-tank-cell" key={i}>
                <div className="all-tank-top">
                  <span className="all-tank-label">TANK {i + 1}</span>
                  <span className={`tank-status all-tank-status ${cls}`}>
                    {level != null ? `${LEVELS[level]} · ${pct}%` : 'WAIT'}
                  </span>
                </div>
                <div className="all-tank-mid">
                  <div className="tank-indicator all-tank-mini" aria-hidden="true">
                    {[1, 2, 3].map((k) => (
                      <span key={k} className={level != null && k <= level ? 'lit' : ''} />
                    ))}
                  </div>
                  <span className="all-tank-val">{litres == null ? '—' : formatGal(litres)}</span>
                </div>
                <div className="led-track" aria-label={`Tank ${i + 1} ${pct}%`}>
                  <div className={`led-fill${litres != null && litres <= 300 ? ' is-low' : ''}`} style={{ width: `${pct}%` }} />
                  <div className="led-ticks" />
                </div>
                {hasControls && (
                  <div className="controls controls-fuel all-tank-btns">
                    {[0, 1, 2, 3].map((k) => {
                      const target = k * LITRES_PER_LEVEL;
                      return (
                        <button
                          key={k}
                          type="button"
                          className={`action-button all-tank-btn${k === 0 ? ' btn-stop' : ''}${litres === target ? ' active' : ''}`}
                          disabled={!online || !!pending || !!state?.fuel_demo?.manual_locked}
                          onClick={() => sendCommand({ action: 'set_fuel', silo: i + 1, litres: target }, target)}
                        >
                          {toGallons(target)}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="sub-tile all-tanks-total">
          <div className="all-tank-top">
            <span className="all-tank-label">TOTAL FUEL</span>
            <span className={`tank-status all-tank-status ${total == null ? '' : low ? 'is-danger' : total >= 2700 ? 'is-good' : 'is-warn'}`}>
              {total == null ? '—' : `${toGallons(total).toLocaleString('en-US')} / ${toGallons(3600).toLocaleString('en-US')} gal · ${totalPct}%`}
            </span>
          </div>
          <div className="led-track" style={{ marginTop: 6 }}>
            <div className={`led-fill${low ? ' is-low' : ''}`} style={{ width: `${totalPct}%` }} />
            <div className="led-ticks" />
          </div>
        </div>
      </>
    );
  };

  const renderBody = () => {
    if (id === 'all_tanks') return renderAllTanks();
    if (id.startsWith('silo_')) return renderTank(Number(id.slice(5)) - 1);
    if (isPlane) return renderPlane();
    if (id === 'turnaround_time') return renderTurnaround();
    if (id === 'fuel_graph') return renderFuelGraph();
    if (id === 'car' || id === 'car_position') {
      const carOn = device?.car_position == null ? null : device.car_position === 'on_runway';
      return (
        <>
          <div className="sub-tile" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div className="sub">SERVICE VEHICLE</div>
              <div className="value">{carOn == null ? 'UNKNOWN' : carOn ? 'ON RUNWAY' : 'OFF RUNWAY'}</div>
            </div>
            <span className={`hud-badge ${carOn == null ? '' : carOn ? 'is-danger' : 'is-good'}`}>
              {carOn == null ? 'N/A' : carOn ? 'ALERT' : 'SAFE'}
            </span>
          </div>
          {hasControls && (
            <div className="controls controls-binary">
              <button
                type="button"
                className={`action-button btn-stop${carOn === true ? ' active' : ''}`}
                disabled={!online || !!pending || carOn === true}
                onClick={() => sendCommand({ action: 'set_car_position', position: 'on_runway' })}
              >
                <Icon name="car_on" /> On runway
              </button>
              <button
                type="button"
                className={`action-button${carOn === false ? ' active' : ''}`}
                disabled={!online || !!pending || carOn === false}
                onClick={() => sendCommand({ action: 'set_car_position', position: 'off_runway' })}
              >
                <Icon name="car_off" /> Off runway
              </button>
            </div>
          )}
        </>
      );
    }
    if (id === 'total_fuel') {
      const pct = state?.total_litres == null ? 0 : Math.round((state.total_litres / 3600) * 100);
      return (
        <>
          <div className="sub-tile" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <div className="sub">TOTAL CAPACITY</div>
              <div className="value">{state?.total_litres != null ? formatGal(state.total_litres) : '—'}</div>
            </div>
            <span className={`hud-badge ${state?.low_fuel ? 'is-danger' : 'is-good'}`}>{pct}%</span>
          </div>
          <div className="led-track">
            <div className={`led-fill${state?.low_fuel ? ' is-low' : ''}`} style={{ width: `${pct}%` }} />
            <div className="led-ticks" />
          </div>
        </>
      );
    }
    if (id === 'fuel_alert') {
      return (
        <div className="sub-tile" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div className="sub">THRESHOLD {formatGal(LOW_FUEL_LIMIT)}</div>
            <div className="value">{state?.low_fuel == null ? 'UNKNOWN' : state.low_fuel ? 'LOW FUEL' : 'NORMAL'}</div>
          </div>
          <span className={`hud-badge ${state?.low_fuel ? 'is-danger' : 'is-good'}`}>
            {state?.low_fuel ? 'ALERT' : 'OK'}
          </span>
        </div>
      );
    }
    if (id === 'fuel_consumption') {
      const used = history
        .filter((r) => r.category === 'fuel' && (r.before_litres ?? 0) > (r.after_litres ?? 0))
        .reduce((sum, r) => sum + (r.amount_litres ?? 0), 0);
      return (
        <div className="sub-tile">
          <div className="sub">RECORDED USAGE</div>
          <div className="value">{formatGal(used)}</div>
        </div>
      );
    }
    if (id === 'runway_obstruction') {
      const obs = state?.runway === 'obstructed';
      const clr = state?.runway === 'clear';
      return (
        <div className="sub-tile" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <div className="sub">{shownTakeoffReason(state) || state?.runway_block_reason || 'RWY 07 / 25'}</div>
            <div className="value">{state?.runway ? state.runway.toUpperCase() : 'UNKNOWN'}</div>
          </div>
          <span className={`hud-badge ${obs ? 'is-danger' : clr ? 'is-good' : ''}`}>{obs ? 'BLOCK' : clr ? 'CLEAR' : 'N/A'}</span>
        </div>
      );
    }
    if (id === 'connection_status') {
      return (
        <div className="sub-tile" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div className="sub">{state?.mqtt_connected ? `BROKER: ${state.esp32_broker || 'ACTIVE'}` : 'BROKER OFFLINE'}</div>
            <div className="value">{online ? 'ONLINE' : 'OFFLINE'}</div>
          </div>
          <span className={`hud-badge ${online ? 'is-good' : 'is-danger'}`}>{online ? 'LIVE' : 'WAIT'}</span>
        </div>
      );
    }
    if (id === 'refuel') {
      return <div className="sub-tile sub">Aircraft refuelling is controlled from the main HUD Fuel Simulation panel.</div>;
    }
    return null;
  };

  return (
    <div className={shellClass}>
      <section className={`card${isOrange ? ' card-orange' : ''}`}>
        <div className="card-header">
          <h1>
            {showIcon && <IconBadge name={ICON_MAP[id] || 'signal'} />}
            <span className="title-text">
              {title}
              {identity}
            </span>
          </h1>
          <span className={`live-dot${online ? ' online' : ''}`} title={online ? 'ESP32 online' : 'ESP32 offline'} />
        </div>
        {renderBody()}
        {(outcome || liveError) && <p className="status">{liveError || outcome}</p>}
      </section>
    </div>
  );
}
