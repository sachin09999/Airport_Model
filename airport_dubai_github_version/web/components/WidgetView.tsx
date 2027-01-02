'use client';

import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import './widgets.css';
import { ICON_MAP, Icon, IconBadge } from './Icon';
import { RunwayMapCanvas } from './RunwayMapCanvas';
import {
  AIRCRAFT_NAMES,
  AirportState,
  CONTROLS,
  DEFAULT_FUEL_TYPE,
  FUEL_PHASES,
  HistoryEvent,
  LEVELS,
  LITRES_PER_LEVEL,
  LOW_FUEL_LIMIT,
  MONITORS,
  TANK_CAPACITY_GAL,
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
  'fuel_demo',
  'fuel_graph_1',
  'fuel_graph_2',
  'fuel_graph_3',
  'fuel_graph_4',
  'runway_obstruction',
  'runway_map',
  'fuel_alert',
  'fuel_consumption',
  'car_position',
  'car',
  'car_2',
  'person',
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
  const isFull = params.get('full') === '1';
  const testQuery = params.get('test') === '1' ? '?test=1' : '';
  const histQuery = params.get('test') === '1' ? '?limit=2000&test=1' : '?limit=2000';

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
  const [fgLoading, setFgLoading] = useState(false);
  const fgLoadTimerRef = React.useRef<number | null>(null);
  const fgPlotRef = React.useRef<HTMLDivElement | null>(null);
  const [fgSize, setFgSize] = useState<{ w: number; h: number }>({ w: 560, h: 250 });

  useEffect(() => {
    const el = fgPlotRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 40 && r.height > 40) {
        setFgSize({ w: Math.round(r.width), h: Math.round(r.height) });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [id]);
  const [fgDate, setFgDate] = useState(''); // YYYY-MM-DD or '' for all
  const [fgRange, setFgRange] = useState<'1h' | '24h' | '7d' | '30d' | '1y'>('1h');
  const [fgCalOpen, setFgCalOpen] = useState(false);
  const [fgCalMonth, setFgCalMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [fgZoom, setFgZoom] = useState(1); // 1x..6x
  const [fgPan, setFgPan] = useState(0); // normalized 0..1 offset inside zoomed span
  const [fgDrag, setFgDrag] = useState<{ startX: number; startPan: number; width: number } | null>(null);
  const [logFilter, setLogFilter] = useState<'all' | 'flight' | 'fuel'>('all');
  const [widgetBusy, setWidgetBusy] = useState(false);
  const [alarmsArmed, setAlarmsArmed] = useState(false);
  const [alarmMuted, setAlarmMuted] = useState(false);
  const [ackFuelIds, setAckFuelIds] = useState<Record<string, boolean>>({});
  const [selectedUnauthId, setSelectedUnauthId] = useState<number | null>(null);
  const [selectedRunwayId, setSelectedRunwayId] = useState<string | null>(null);
  const [selectedLogEv, setSelectedLogEv] = useState<HistoryEvent | null>(null);
  const [ackRunwayIds, setAckRunwayIds] = useState<Record<string, boolean>>({});
  const alarmCtxRef = React.useRef<AudioContext | null>(null);
  const lastAlarmKeyRef = React.useRef('');

  const speakAlert = (text: string) => {
    try {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 0.98;
      utter.pitch = 1;
      utter.volume = 1;
      window.speechSynthesis.speak(utter);
    } catch {}
  };

  useEffect(() => {
    if (!alarmsArmed || alarmMuted) return;
    if (id === 'unauthorized_alert') {
      const unack = (state?.terminal_monitor?.alerts || []).filter((a) => !a.acknowledged);
      if (unack.length === 0) {
        if (lastAlarmKeyRef.current && lastAlarmKeyRef.current.startsWith('unauth-')) {
          lastAlarmKeyRef.current = 'unauth-clear';
          speakAlert('All stands authorized. Alert cleared.');
        }
        return;
      }
      const key = `unauth-${unack.map((a) => a.id).join(',')}`;
      if (lastAlarmKeyRef.current === key) return;
      lastAlarmKeyRef.current = key;
      const latest = unack[0];
      const ac = latest.aircraft.replace('_', ' ');
      speakAlert(`Security alert. Unauthorized movement detected on ${ac} at ${latest.terminal}.`);
      return;
    }
    if (id === 'runway_monitor') {
      const obs = state?.runway === 'obstructed';
      const carOn = state?.device?.car_position === 'on_runway';
      if (obs || carOn) {
        const key = `rwy-obs-${carOn ? 'car' : 'cam'}`;
        if (lastAlarmKeyRef.current === key) return;
        lastAlarmKeyRef.current = key;
        speakAlert('Warning. Runway obstruction detected on Runway 07 25. Takeoff is blocked.');
      } else if (lastAlarmKeyRef.current && lastAlarmKeyRef.current.startsWith('rwy-obs-')) {
        lastAlarmKeyRef.current = 'rwy-clear';
        speakAlert('Runway is now clear. Takeoff permitted.');
      }
      return;
    }
    if (id !== 'fuel_alert') return;
    const total = state?.total_litres;
    if (total == null) return;
    const silos = state?.device?.silo_litres || [];
    const emptyTanks = silos.map((v, i) => (v === 0 ? i + 1 : null)).filter((x): x is number => x != null);
    const lowTanks = silos.map((v, i) => (v > 0 && v <= 300 ? i + 1 : null)).filter((x): x is number => x != null);
    const isCritTotal = total <= 600;
    const isLowTotal = !!state?.low_fuel;
    const totalGal = toGallons(total);

    const parts: string[] = [];
    let levelKey = 'ok';
    if (isCritTotal) {
      levelKey = `crit-total-${total}`;
      parts.push(`Critical fuel alert. Total fuel is ${totalGal.toLocaleString('en-US')} gallons. Takeoff is blocked. Please refill all tanks immediately.`);
    } else if (isLowTotal) {
      levelKey = `low-total-${total}`;
      parts.push(`Low fuel warning. Total fuel is ${totalGal.toLocaleString('en-US')} gallons, below the 1,667 gallon reserve.`);
    }
    if (emptyTanks.length > 0) {
      levelKey += `-empty-${emptyTanks.join(',')}`;
      parts.push(`${emptyTanks.length === 1 ? `Tank ${emptyTanks[0]} is` : `Tanks ${emptyTanks.join(' and ')} are`} empty.`);
    } else if (lowTanks.length > 0) {
      levelKey += `-low-${lowTanks.join(',')}`;
      parts.push(`${lowTanks.length === 1 ? `Tank ${lowTanks[0]} is` : `Tanks ${lowTanks.join(' and ')} are`} running low.`);
    }

    if (parts.length === 0) {
      if (lastAlarmKeyRef.current && lastAlarmKeyRef.current !== 'ok') {
        lastAlarmKeyRef.current = 'ok';
        speakAlert(`Fuel restored. Total capacity is now ${totalGal.toLocaleString('en-US')} gallons. All tanks normal.`);
      }
      return;
    }

    if (lastAlarmKeyRef.current === levelKey) return;
    lastAlarmKeyRef.current = levelKey;
    const isCrit = isCritTotal || emptyTanks.length > 0;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!alarmCtxRef.current) alarmCtxRef.current = new AudioCtx();
        const ctx = alarmCtxRef.current;
        if (ctx.state === 'suspended') void ctx.resume();
        const now = ctx.currentTime;
        [0, 0.22].forEach((offset, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(isCrit ? 880 : 660, now + offset);
          gain.gain.setValueAtTime(0.0001, now + offset);
          gain.gain.exponentialRampToValueAtTime(0.08, now + offset + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + (idx === 1 ? 0.28 : 0.16));
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + offset);
          osc.stop(now + offset + 0.32);
        });
      }
    } catch {}
    setTimeout(() => speakAlert(parts.join(' ')), 350);
  }, [alarmsArmed, alarmMuted, id, state?.total_litres, state?.low_fuel, state?.device?.silo_litres]);

  const shellClass = [
    'w-shell',
    isLight ? 'light' : '',
    inline ? 'inline' : '',
    isTransparent ? 'transparent' : '',
    isCompact ? 'compact' : '',
    isFull ? 'is-full' : '',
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
          (['fuel_consumption', 'turnaround_time', 'fuel_graph', 'aircraft_movements', 'event_log', 'runway_monitor'].includes(id) ||
            /^fuel_graph_[1-4]$/.test(id)) &&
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
          : body.action === 'set_car_2_position'
            ? 'car_2'
            : body.action === 'set_person_position'
              ? 'person'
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
  const hasControls = !isTankMonitor && !isStatusPlane && (id.startsWith('silo_') || id === 'all_tanks' || isPlane || id === 'car' || id === 'car_2' || id === 'person');
  const isOrange = ORANGE_WIDGETS.has(id);

  const identity = id === 'aircraft' && !isStatusPlane ? ` · ${AIRCRAFT_NAMES[aircraft]}` : '';

  const renderTank = (index: number) => {
    const litres = device?.silo_litres?.[index];
    const level = litres == null ? null : litres / LITRES_PER_LEVEL;
    const pct = litres == null ? 0 : Math.round((litres / 900) * 100);
    const badgeCls = litres == null ? '' : litres <= 300 ? 'is-danger' : litres >= 900 ? 'is-good' : 'is-warn';
    const meta = device?.silo_meta?.[index];
    const fuelType = meta?.fuel_type || DEFAULT_FUEL_TYPE;
    const isTankOnline = meta?.online ?? online;
    return (
      <>
        <div className="sub-tile tank-unified">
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

          <div className="tank-meta-divider" />

          <div className="tank-meta-list">
            <div className="tank-meta-row">
              <span className="tank-meta-key">
                <Icon name="droplet" />
                <span>Fuel type</span>
              </span>
              <span className="tank-meta-val">{fuelType}</span>
            </div>
            <div className="tank-meta-row">
              <span className="tank-meta-key">
                <Icon name="wifi" />
                <span>Connection</span>
              </span>
              <span className={`conn-pill${isTankOnline ? ' is-online' : ' is-offline'}`}>
                {isTankOnline ? 'Online' : 'Offline'}
              </span>
            </div>
          </div>
        </div>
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

  const renderFuelGraph = (fixedTank?: 1 | 2 | 3 | 4) => {
    const activeTank: 1 | 2 | 3 | 4 = fixedTank || graphTab;
    const maxGal = TANK_CAPACITY_GAL; // 1,000 gal max per tank
    const yTicks = [0, 250, 500, 750, 1000];
    const threshGal = toGallons(300); // ~333 gal low-fuel threshold
    const currentLitres = device?.silo_litres?.[activeTank - 1] ?? null;
    const currentGal = currentLitres != null ? toGallons(currentLitres) : null;

    const toDateKey = (ms: number) => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };

    const allChanges = history
      .filter((r) => r.category === 'fuel' && r.silo === activeTank && Number.isFinite(r.after_litres))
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

    const RANGE_MS: Record<'1h' | '24h' | '7d' | '30d' | '1y', number> = {
      '1h': 60 * 60 * 1000,
      '24h': 24 * 60 * 60 * 1000,
      '7d': 7 * 24 * 60 * 60 * 1000,
      '30d': 30 * 24 * 60 * 60 * 1000,
      '1y': 365 * 24 * 60 * 60 * 1000,
    };
    const RANGE_TABS: Array<{ key: '1h' | '24h' | '7d' | '30d' | '1y'; label: string }> = [
      { key: '1h', label: '1 Hour' },
      { key: '24h', label: '24 Hours' },
      { key: '7d', label: '7 Days' },
      { key: '30d', label: '30 Days' },
      { key: '1y', label: '1 Year' },
    ];
    const cutoffMs = nowMs - RANGE_MS[fgRange];
    const rangeStart = fgDate ? new Date(`${fgDate}T00:00:00`).getTime() : cutoffMs;
    const rangeEnd = fgDate ? new Date(`${fgDate}T23:59:59`).getTime() : nowMs;
    const rangeSpan = Math.max(1, rangeEnd - rangeStart);

    const changes = fgDate
      ? allChanges.filter((c) => toDateKey(c.time) === fgDate)
      : allChanges.filter((c) => c.time >= cutoffMs);

    const w = fgSize.w;
    const h = fgSize.h;
    const padL = 74;
    const padR = 14;
    const padT = 26;
    const padB = 46;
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
        ? changes.map((c) => {
            const norm = Math.min(1, Math.max(0, (c.time - rangeStart) / rangeSpan));
            return { x: mapX(norm), y: y(c.val), time: c.time, val: c.val };
          })
        : [
            { x: mapX(0), y: y(currentGal ?? 0), time: rangeStart, val: currentGal ?? 0 },
            { x: mapX(1), y: y(currentGal ?? 0), time: rangeEnd, val: currentGal ?? 0 },
          ];

    // 5 evenly spaced time ticks matching the active range
    const timeTicks = [0, 0.25, 0.5, 0.75, 1].map((norm) => ({
      norm,
      x: mapX(norm),
      time: rangeStart + norm * rangeSpan,
    }));

    const lineD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const areaD =
      points.length > 0
        ? `${lineD} L ${points[points.length - 1].x.toFixed(1)} ${(h - padB).toFixed(1)} L ${points[0].x.toFixed(1)} ${(h - padB).toFixed(1)} Z`
        : '';

    const fmtTime = (ms: number) =>
      new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

    const fmtDateShort = (ms: number) =>
      new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });

    const fmtAxisTick = (ms: number) => {
      if (fgDate || fgRange === '1h' || fgRange === '24h') return fmtTime(ms);
      if (fgRange === '1y') return new Date(ms).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
      return new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
    };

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
        {!fixedTank && (
          <div className="fg-tabs" role="tablist" aria-label="Select fuel tank graph">
            {([1, 2, 3, 4] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={graphTab === tab}
                className={`fg-tab${graphTab === tab ? ' is-active' : ''}`}
                onClick={() => {
                  if (tab === graphTab) return;
                  setGraphTab(tab);
                  setHoveredPt(null);
                  setFgZoom(1);
                  setFgPan(0);
                  setFgLoading(true);
                  if (fgLoadTimerRef.current) window.clearTimeout(fgLoadTimerRef.current);
                  fgLoadTimerRef.current = window.setTimeout(() => {
                    setFgLoading(false);
                  }, 320);
                }}
              >
                {`Tank ${tab}`}
              </button>
            ))}
          </div>
        )}

        <div className="fg-toolbar">
          <div className="fg-range-tabs" role="tablist" aria-label="Time range">
            {RANGE_TABS.map((rt) => (
              <button
                key={rt.key}
                type="button"
                role="tab"
                aria-selected={!fgDate && fgRange === rt.key}
                className={`fg-range-tab${!fgDate && fgRange === rt.key ? ' is-active' : ''}`}
                onClick={() => {
                  if (!fgDate && fgRange === rt.key) return;
                  setFgDate('');
                  setFgRange(rt.key);
                  setHoveredPt(null);
                  setFgZoom(1);
                  setFgPan(0);
                  setFgLoading(true);
                  if (fgLoadTimerRef.current) window.clearTimeout(fgLoadTimerRef.current);
                  fgLoadTimerRef.current = window.setTimeout(() => setFgLoading(false), 320);
                }}
              >
                {rt.label}
              </button>
            ))}
          </div>

          <div className="fg-zoom-bar" aria-label="Pan and zoom controls">
            <button
              type="button"
              className="fg-zoom-btn"
              title="Pan left"
              aria-label="Pan left"
              disabled={zoom <= 1 || fgPan <= 0}
              onClick={() => setFgPan((p) => Math.max(0, +(p - 0.25).toFixed(2)))}
            >
              ‹
            </button>
            <button
              type="button"
              className="fg-zoom-btn"
              title="Zoom out"
              aria-label="Zoom out"
              disabled={zoom <= 1}
              onClick={() => setZoomClamped(zoom - 0.5)}
            >
              −
            </button>
            <span className="fg-zoom-val">{`${zoom.toFixed(1)}×`}</span>
            <button
              type="button"
              className="fg-zoom-btn"
              title="Zoom in"
              aria-label="Zoom in"
              disabled={zoom >= 6}
              onClick={() => setZoomClamped(zoom + 0.5)}
            >
              +
            </button>
            <button
              type="button"
              className="fg-zoom-btn"
              title="Pan right"
              aria-label="Pan right"
              disabled={zoom <= 1 || fgPan >= 1}
              onClick={() => setFgPan((p) => Math.min(1, +(p + 0.25).toFixed(2)))}
            >
              ›
            </button>
            {zoom > 1 && (
              <button
                type="button"
                className="fg-zoom-btn is-reset"
                title="Reset zoom and pan"
                aria-label="Reset zoom and pan"
                onClick={() => {
                  setFgZoom(1);
                  setFgPan(0);
                }}
              >
                ↺
              </button>
            )}
          </div>
        </div>

        <div className="fg-row">
          <div
            ref={fgPlotRef}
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
          onTouchStart={(e) => {
            if (zoom <= 1 || e.touches.length !== 1) return;
            const rect = e.currentTarget.getBoundingClientRect();
            setFgDrag({ startX: e.touches[0].clientX, startPan: fgPan, width: Math.max(1, rect.width) });
          }}
          onTouchMove={(e) => {
            if (!fgDrag || zoom <= 1 || e.touches.length !== 1) return;
            const dx = e.touches[0].clientX - fgDrag.startX;
            const panDelta = -dx / (fgDrag.width * (zoom - 1) * 0.72);
            setFgPan(Math.min(1, Math.max(0, fgDrag.startPan + panDelta)));
          }}
          onTouchEnd={() => setFgDrag(null)}
        >
          {fgLoading && (
            <div className="fg-loader" role="status" aria-live="polite">
              <span className="fg-spinner" />
              <span className="fg-loader-text">{`Tank ${activeTank}`}</span>
            </div>
          )}

          {activePt && !fgDrag && !fgLoading && (
            <div
              className="fg-tooltip"
              style={{
                left: `${Math.min(82, Math.max(18, (activePt.x / w) * 100))}%`,
                top: `${Math.max(4, (activePt.y / h) * 100 - 4)}%`,
              }}
            >
              <span className="fg-tt-val">{`${activePt.val} gal`}</span>
              <span className="fg-tt-meta">{`Tank ${activeTank} · ${fmtDateShort(activePt.time)} ${fmtTime(activePt.time)}`}</span>
            </div>
          )}

          <svg
            key={activeTank}
            className={`fg-svg${fgLoading ? ' is-loading' : ' is-ready'}`}
            viewBox={`0 0 ${w} ${h}`}
            role="img"
            aria-label={`Tank ${activeTank} fuel history in gallons`}
          >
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
                <text x={padL - 10} y={y(v) + 5} textAnchor="end" style={{ fontSize: 14.5 }}>
                  {v}
                </text>
              </g>
            ))}
            <text
              x={16}
              y={padT + plotH / 2}
              textAnchor="middle"
              transform={`rotate(-90 16 ${padT + plotH / 2})`}
              style={{ fill: 'var(--ui-accent, #4ade80)', fontWeight: 700, fontSize: 13.5, letterSpacing: '1px' }}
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
                          y={Math.max(15, p.y - 11)}
                          textAnchor={anchor}
                          style={{ fill: '#f8fafc', fontWeight: 700, fontSize: 13.5 }}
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
              timeTicks.map((tk, i) => {
                if (tk.x < padL - 8 || tk.x > w - padR + 8) return null;
                const anchor = i === 0 ? 'start' : i === timeTicks.length - 1 ? 'end' : 'middle';
                return (
                  <text key={`tk-${i}`} x={tk.x} y={h - 24} textAnchor={anchor} style={{ fontSize: 13 }}>
                    {fmtAxisTick(tk.time)}
                  </text>
                );
              })}

            <text
              x={padL + plotW / 2}
              y={h - 5}
              textAnchor="middle"
              style={{ fill: 'var(--ui-accent, #4ade80)', fontWeight: 700, fontSize: 13.5, letterSpacing: '1px' }}
            >
              TIME
            </text>
          </svg>
        </div>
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
            const meta = device?.silo_meta?.[i];
            const fuelType = meta?.fuel_type || DEFAULT_FUEL_TYPE;
            const isTankOnline = meta?.online ?? online;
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
                <div className="all-tank-meta">
                  <span className="all-tank-meta-item" title="Fuel type">
                    <Icon name="droplet" />
                    <span>{fuelType}</span>
                  </span>
                  <span className={`conn-pill${isTankOnline ? ' is-online' : ' is-offline'}`} style={{ fontSize: 10.5, padding: '1px 7px' }}>
                    {isTankOnline ? 'Online' : 'Offline'}
                  </span>
                </div>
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
    if (id === 'fuel_demo') {
      const demo = state?.fuel_demo;
      const modeVal = demo?.mode || 'off';
      const total = state?.total_litres ?? null;
      const maxGal = toGallons(3600);
      const totalGal = total != null ? toGallons(total) : null;
      const pct = total != null ? Math.round((total / 3600) * 100) : 0;
      const isCrit = total != null && total <= 600;
      const isLow = !!state?.low_fuel;
      const statusCls = total == null ? '' : isCrit ? 'is-crit' : isLow ? 'is-low' : 'is-ok';
      const runDemo = async (payload: Record<string, unknown>) => {
        setWidgetBusy(true);
        try {
          await apiCall('/fuel-demo', 'POST', payload);
          const next = await apiCall<AirportState>(`/state${testQuery}`);
          setState(next);
          setOutcome('');
        } catch (err) {
          setOutcome(err instanceof Error ? err.message : 'Request failed');
        } finally {
          setWidgetBusy(false);
        }
      };
      const toggleAlarms = () => {
        if (!alarmsArmed) {
          setAlarmsArmed(true);
          setAlarmMuted(false);
          lastAlarmKeyRef.current = '';
          speakAlert('Voice alerts enabled.');
        } else if (!alarmMuted && isLow) {
          setAlarmMuted(true);
          try { window.speechSynthesis?.cancel(); } catch {}
        } else {
          setAlarmsArmed(false);
          setAlarmMuted(false);
          try { window.speechSynthesis?.cancel(); } catch {}
        }
      };
      return (
        <div className="fd-root fd-xl">
          <div className={`fd-hero ${statusCls}`}>
            <div className="fd-hero-top">
              <div className="fd-readout">
                <span className="fd-readout-val">{totalGal != null ? totalGal.toLocaleString('en-US') : '—'}</span>
                <span className="fd-readout-unit">gal</span>
              </div>
              <span className={`fd-pct ${statusCls}`}>{total != null ? `${pct}%` : '—'}</span>
            </div>

            <div className="fd-bar-wrap">
              <div className="fd-bar-track">
                <div className={`fd-bar-fill ${statusCls}`} style={{ width: `${pct}%` }} />
              </div>
            </div>
          </div>

          {isLow && (
            <div className={`fd-alert ${isCrit ? 'is-crit' : 'is-warn'}`} role="alert">
              <span className="fd-alert-dot" />
              <span>{isCrit ? 'TAKEOFF BLOCKED · REFILL TANKS' : 'LOW FUEL · REFILL TANKS'}</span>
            </div>
          )}

          <div className="fd-segmented" role="group" aria-label="Fuel consumption mode">
            {(['off', 'timed', 'takeoff'] as const).map((m) => (
              <button
                key={m}
                type="button"
                className={`fd-seg-btn${modeVal === m ? ' is-active' : ''}`}
                disabled={widgetBusy || !online || !!demo?.refill_locked}
                onClick={() => runDemo({ action: 'mode', mode: m })}
              >
                {m === 'off' ? 'OFF' : m === 'timed' ? 'TIMED' : 'TAKEOFF'}
              </button>
            ))}
          </div>

          <div className="fd-actions">
            <button
              type="button"
              className="fd-btn is-primary"
              disabled={widgetBusy || !online || !demo?.can_refill}
              onClick={() => runDemo({ action: 'refill' })}
            >
              <Icon name="droplet" />
              <span>REFILL ALL</span>
            </button>
            <button
              type="button"
              className={`fd-btn${demo?.auto_refill ? ' is-on-green' : ''}`}
              disabled={widgetBusy || !online}
              onClick={() => runDemo({ action: 'auto_refill', enabled: !demo?.auto_refill })}
            >
              <span className={`fd-dot${demo?.auto_refill ? ' is-green' : ''}`} />
              <span>{demo?.auto_refill ? 'AUTO: ON' : 'AUTO REFILL'}</span>
            </button>
          </div>
        </div>
      );
    }
    if (/^fuel_graph_[1-4]$/.test(id)) return renderFuelGraph(Number(id.slice(-1)) as 1 | 2 | 3 | 4);
    if (id === 'car_2' || id === 'person') {
      const pos = device?.[`${id}_position`];
      const onRunway = pos === 'on_runway' ? true : pos === 'off_runway' ? false : null;
      const target = onRunway === true ? 'off_runway' : onRunway === false ? 'on_runway' : null;
      const action = `set_${id}_position`;
      const isBusy = !!pending || (state?.active_operations || []).some((op) => op.resource === id);
      return (
        <>
          <div className="sub-tile" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div className="sub">{id === 'car_2' ? 'AUXILIARY VEHICLE · NO RUNWAY RULE' : 'RUNWAY PERSON · NO RUNWAY RULE'}</div>
              <div className="value">{onRunway == null ? 'UNKNOWN' : onRunway ? 'ON RUNWAY' : 'OFF RUNWAY'}</div>
            </div>
            <span className={`hud-badge ${onRunway == null ? '' : onRunway ? 'is-danger' : 'is-good'}`}>
              {onRunway == null ? 'N/A' : onRunway ? 'ON' : 'OFF'}
            </span>
          </div>
          {hasControls && (
            <div className="controls">
              <button
                type="button"
                className={`action-button${target === 'on_runway' ? '' : ' btn-stop'}`}
                style={{ width: '100%' }}
                disabled={!online || isBusy || !target}
                onClick={() => target && sendCommand({ action, position: target }, target)}
              >
                <Icon name={target === 'off_runway' ? 'car_off' : 'car_on'} />
                {target === 'off_runway' ? 'Move off runway' : 'Move onto runway'}
              </button>
            </div>
          )}
        </>
      );
    }
    if (id === 'car' || id === 'car_position') {
      const carPos = device?.car_position;
      const carOn = carPos === 'on_runway';
      const isOff = carPos === 'off_runway';
      return (
        <div className="rc-root">
          <div className={`rc-status${carOn ? ' is-on' : isOff ? ' is-off' : ''}`}>
            <span className={`rc-dot${carOn ? ' is-on' : isOff ? ' is-off' : ''}`} />
            <div className="rc-state">{carPos == null ? 'WAITING' : carOn ? 'ON RUNWAY' : 'OFF RUNWAY'}</div>
          </div>
          {hasControls && (
            <button
              type="button"
              className={`rm-btn${carOn ? ' is-clear' : ' is-danger'}`}
              disabled={!online || !!pending || carPos == null}
              onClick={() => sendCommand({ action: 'set_car_position', position: carOn ? 'off_runway' : 'on_runway' })}
            >
              <Icon name={carOn ? 'car_off' : 'car_on'} />
              <span>{carOn ? 'CLEAR RUNWAY' : 'MOVE CAR ONTO RUNWAY'}</span>
            </button>
          )}
        </div>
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
      const total = state?.total_litres ?? null;
      const totalGal = total != null ? toGallons(total) : null;
      const silos = state?.device?.silo_litres || [];
      const isCritTotal = total != null && total <= 600;
      const isLowTotal = !!state?.low_fuel;
      const emptyTanks = silos.map((v, i) => (v === 0 ? i + 1 : null)).filter((x): x is number => x != null);
      const lowTanks = silos.map((v, i) => (v > 0 && v <= 300 ? i + 1 : null)).filter((x): x is number => x != null);
      const stamp = new Date(nowMs).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

      const mailItems: Array<{
        id: string;
        type: 'CRITICAL' | 'WARNING' | 'INFO' | 'NORMAL';
        unread: boolean;
        title: string;
        message: string;
        time: string;
        speech: string;
      }> = [];

      if (isCritTotal) {
        mailItems.push({
          id: 'crit-total',
          type: 'CRITICAL',
          unread: true,
          title: 'Takeoff Blocked · Critical Fuel',
          message: `Total fuel is ${totalGal?.toLocaleString('en-US')} gal (≤ 667 gal limit). Refill immediately.`,
          time: stamp,
          speech: `Critical fuel alert. Total fuel is ${totalGal?.toLocaleString('en-US')} gallons. Takeoff is blocked. Please refill immediately.`,
        });
      } else if (isLowTotal) {
        mailItems.push({
          id: 'warn-total',
          type: 'WARNING',
          unread: true,
          title: 'Low Total Fuel Reserve',
          message: `Total fuel is ${totalGal?.toLocaleString('en-US')} gal (≤ 1,667 gal reserve).`,
          time: stamp,
          speech: `Low fuel warning. Total fuel is ${totalGal?.toLocaleString('en-US')} gallons, below the 1,667 gallon reserve.`,
        });
      }
      emptyTanks.forEach((t) =>
        mailItems.push({
          id: `empty-${t}`,
          type: 'CRITICAL',
          unread: true,
          title: `Tank ${t} Empty`,
          message: '0 / 1,000 gal remaining · Refill required.',
          time: stamp,
          speech: `Critical alert. Tank ${t} is empty. Please refill.`,
        })
      );
      lowTanks.forEach((t) =>
        mailItems.push({
          id: `low-${t}`,
          type: 'WARNING',
          unread: true,
          title: `Tank ${t} Low Level`,
          message: `${formatGal(silos[t - 1])} / 1,000 gal remaining.`,
          time: stamp,
          speech: `Low fuel warning. Tank ${t} is running low at ${formatGal(silos[t - 1])}.`,
        })
      );

      if (mailItems.length === 0) {
        mailItems.push({
          id: 'normal',
          type: total == null ? 'INFO' : 'NORMAL',
          unread: false,
          title: total == null ? 'Waiting for Telemetry' : 'All Fuel Tanks Normal',
          message: totalGal != null ? `${totalGal.toLocaleString('en-US')} / 4,000 gal available · No alerts.` : 'Connect ESP32 or enable Test Mode.',
          time: stamp,
          speech: totalGal != null ? `All fuel tanks normal. ${totalGal.toLocaleString('en-US')} gallons available.` : 'Waiting for telemetry.',
        });
      }

      const unreadCount = mailItems.filter((m) => m.unread && !ackFuelIds[m.id]).length;

      const acknowledgeItem = (itemId: string) => {
        try { window.speechSynthesis?.cancel(); } catch {}
        setAlarmMuted(true);
        setAckFuelIds((prev) => ({ ...prev, [itemId]: true }));
      };

      const toggleAlarms = () => {
        if (!alarmsArmed) {
          setAlarmsArmed(true);
          setAlarmMuted(false);
          setAckFuelIds({});
          lastAlarmKeyRef.current = '';
          speakAlert('Voice alerts enabled.');
        } else if (alarmMuted) {
          setAlarmMuted(false);
          lastAlarmKeyRef.current = '';
          speakAlert('Voice alerts resumed.');
        } else {
          setAlarmsArmed(false);
          setAlarmMuted(false);
          try { window.speechSynthesis?.cancel(); } catch {}
        }
      };

      return (
        <div className="mb-root">
          <div className="mb-toolbar">
            <span className={`mb-count${unreadCount > 0 ? ' is-unread' : ''}`}>
              {unreadCount > 0 ? `${unreadCount} Active Alert${unreadCount > 1 ? 's' : ''}` : 'Inbox Clear'}
            </span>
            <button
              type="button"
              className={`mb-voice-btn${alarmsArmed && !alarmMuted ? ' is-on' : ''}`}
              onClick={toggleAlarms}
            >
              <span className={`mb-voice-dot${alarmsArmed && !alarmMuted ? ' is-on' : ''}`} />
              <span>{alarmsArmed ? (alarmMuted ? 'Muted · Resume' : 'Voice ON') : 'Voice Off'}</span>
            </button>
          </div>

          <div className="mb-list" role="log" aria-live="polite">
            {mailItems.map((item) => {
              const isAck = !!ackFuelIds[item.id];
              const cls = isAck
                ? 'is-info'
                : item.type === 'CRITICAL'
                  ? 'is-crit'
                  : item.type === 'WARNING'
                    ? 'is-warn'
                    : item.type === 'NORMAL'
                      ? 'is-ok'
                      : 'is-info';
              return (
                <button
                  type="button"
                  key={item.id}
                  className={`mb-row ${cls}${item.unread && !isAck ? ' is-unread' : ''}${isAck ? ' is-ack' : ''}`}
                  onClick={() => acknowledgeItem(item.id)}
                  title="Click to stop voice alert & acknowledge"
                >
                  <span className={`mb-dot ${cls}`} />
                  <div className="mb-body">
                    <div className="mb-row-top">
                      <span className={`mb-type ${cls}`}>{isAck ? 'ACK' : item.type}</span>
                      <span className="mb-title">{item.title}</span>
                      <span className="mb-time">{item.time}</span>
                    </div>
                    <div className="mb-msg">{item.message}</div>
                  </div>
                </button>
              );
            })}
          </div>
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

    if (id === 'aircraft_movements') {
      const formatDur = (ms: number) => {
        const s = Math.max(0, Math.floor(ms / 1000));
        return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
      };
      const completed = history
        .filter((e) => e.category === 'flight' && e.type === 'takeoff' && (e.turnaround_ms ?? 0) > 0)
        .slice(0, 6)
        .reverse()
        .map((e, idx) => ({
          key: `c-${e.id}-${idx}`,
          label: (e.aircraft_id || '001').replace('airplane_', ''),
          ms: e.turnaround_ms as number,
          live: false,
        }));
      const activeBars = (['airplane_001', 'airplane_002'] as const)
        .map((acId) => {
          const fl = flightFor(state, acId);
          const pos = mapPosition(state, acId);
          const landedMs = fl?.landed ? Date.parse(fl.landed) : NaN;
          const ms = pos === 'parked' && Number.isFinite(landedMs) ? Math.max(0, nowMs + serverOffset - landedMs) : 0;
          return ms > 0
            ? { key: `live-${acId}`, label: acId.replace('airplane_', ''), ms, live: true }
            : null;
        })
        .filter(Boolean) as Array<{ key: string; label: string; ms: number; live: boolean }>;
      const bars = [...completed, ...activeBars].slice(-7);
      const maxMs = Math.max(60_000, ...bars.map((b) => b.ms));
      return (
        <div className="sw-wrap">
          {bars.length === 0 ? (
            <div className="sw-empty">No turnaround durations logged yet — land &amp; take off an aircraft.</div>
          ) : (
            <div className="sw-bars">
              {bars.map((b) => {
                const pct = Math.max(10, Math.round((b.ms / maxMs) * 100));
                return (
                  <div className="sw-bar-col" key={b.key}>
                    <span className="sw-bar-val">{formatDur(b.ms)}</span>
                    <div className="sw-bar-track">
                      <div className={`sw-bar-fill${b.live ? ' is-live' : ''}`} style={{ height: `${pct}%` }} />
                    </div>
                    <span className="sw-bar-lbl">{`#${b.label}${b.live ? '*' : ''}`}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      );
    }

    if (id === 'event_log') {
      const items = history.slice(0, 20);
      const fmtEvTime = (ts?: string) =>
        ts ? new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '--:--';
      const describeEv = (ev: HistoryEvent) => {
        if (ev.category === 'fuel') {
          const tank = ev.silo != null ? `Tank ${ev.silo}` : 'Fuel Tank';
          const amt = ev.after_litres != null ? formatGal(ev.after_litres) : '—';
          return {
            badge: 'FUEL',
            cls: 'is-warn',
            title: `${tank} · ${amt}`,
            sub: `Action: ${ev.type} — click for details`,
            detail: `Tank ${ev.silo ?? '?'} fuel ${ev.type}. Level changed from ${ev.before_litres != null ? formatGal(ev.before_litres) : '—'} to ${amt}.`,
          };
        }
        if (ev.category === 'runway') {
          const obs = ev.type === 'obstructed';
          return {
            badge: obs ? 'BLOCKED' : 'CLEAR',
            cls: obs ? 'is-crit' : 'is-ok',
            title: obs ? 'Runway Obstructed' : 'Runway Cleared',
            sub: obs ? 'Obstruction on RWY 07/25 — click for details' : 'Safe for operations · RWY 07/25',
            detail: obs
              ? 'Runway obstruction detected on RWY 07/25. Takeoff operations were blocked until cleared.'
              : 'Runway RWY 07/25 reported clear and safe for takeoff and landing.',
          };
        }
        const ac = ev.aircraft_name || 'Aircraft';
        const isTakeoff = ev.type === 'takeoff';
        return {
          badge: isTakeoff ? 'TAKEOFF' : 'LAND',
          cls: isTakeoff ? 'is-warn' : 'is-ok',
          title: `${ac} · ${isTakeoff ? 'Departed' : 'Landed'}`,
          sub: ev.turnaround_ms != null
            ? `Turnaround: ${Math.round(ev.turnaround_ms / 1000)}s — click for details`
            : 'Flight movement logged — click for details',
          detail: ev.turnaround_ms != null
            ? `${ac} completed ${ev.type} with turnaround time of ${Math.round(ev.turnaround_ms / 1000)} seconds.`
            : `${ac} ${ev.type} event recorded.`,
        };
      };

      const selInfo = selectedLogEv ? describeEv(selectedLogEv) : null;

      return (
        <div className="ua-root ev-root">
          {selectedLogEv && selInfo ? (
            <div className="ua-detail" role="dialog" aria-modal="false">
              <div className="ua-modal-head">
                <span className={`mb-type ${selInfo.cls}`}>{selInfo.badge}</span>
                <button
                  type="button"
                  className="ua-close-x"
                  onClick={() => setSelectedLogEv(null)}
                  aria-label="Close"
                >
                  ×
                </button>
              </div>
              <div className="ua-modal-title">{selInfo.title}</div>
              <div className="ua-modal-meta">{`${selectedLogEv.category.toUpperCase()} · ${fmtEvTime(selectedLogEv.timestamp)}`}</div>
              <div className="ua-modal-body">{selInfo.detail}</div>
              <div className="ua-modal-actions">
                <button type="button" className="ua-btn-sec" onClick={() => setSelectedLogEv(null)}>
                  Close
                </button>
              </div>
            </div>
          ) : (
            <div className="mb-list ua-mail" role="log" aria-live="polite">
              {items.length === 0 ? (
                <div className="mb-row is-ok ua-mail-row">
                  <span className="mb-dot is-ok" />
                  <div className="mb-body">
                    <div className="mb-row-top">
                      <span className="mb-type is-ok">EMPTY</span>
                      <span className="mb-title">No Events Logged</span>
                    </div>
                    <div className="mb-msg">Waiting for live airport activity.</div>
                  </div>
                </div>
              ) : (
                items.map((ev, idx) => {
                  const info = describeEv(ev);
                  return (
                    <button
                      type="button"
                      key={`${ev.timestamp}-${idx}`}
                      className={`mb-row ua-item ${info.cls}`}
                      onClick={() => setSelectedLogEv(ev)}
                    >
                      <span className={`mb-dot ${info.cls}`} />
                      <div className="mb-body">
                        <div className="mb-row-top">
                          <span className={`mb-type ${info.cls}`}>{info.badge}</span>
                          <span className="mb-title">{info.title}</span>
                          <span className="mb-time">{fmtEvTime(ev.timestamp)}</span>
                        </div>
                        <div className="mb-msg">{info.sub}</div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      );
    }

    if (id === 'unauthorized_alert') {
      const allAlerts = [...(state?.terminal_monitor?.alerts || [])].sort(
        (a, b) => Number(!!a.acknowledged) - Number(!!b.acknowledged) || (b.started || 0) - (a.started || 0)
      );
      const unack = allAlerts.filter((a) => !a.acknowledged);
      const alertCount = unack.length;
      const selectedAlert = selectedUnauthId != null ? allAlerts.find((a) => a.id === selectedUnauthId) || null : null;

      const toggleVoice = () => {
        if (!alarmsArmed) {
          setAlarmsArmed(true);
          setAlarmMuted(false);
          lastAlarmKeyRef.current = '';
          speakAlert('Security voice alerts enabled.');
        } else if (alarmMuted) {
          setAlarmMuted(false);
          lastAlarmKeyRef.current = '';
          speakAlert('Security voice alerts resumed.');
        } else {
          setAlarmsArmed(false);
          setAlarmMuted(false);
          try { window.speechSynthesis?.cancel(); } catch {}
        }
      };

      const ackAlert = async (alertId: number) => {
        try { window.speechSynthesis?.cancel(); } catch {}
        setAckBusy((m) => ({ ...m, [alertId]: true }));
        try {
          await apiCall(`/terminal-alerts${testQuery}`, 'POST', { action: 'acknowledge', id: alertId });
          const next = await apiCall<AirportState>(`/state${testQuery}`);
          setState(next);
          setSelectedUnauthId(null);
        } catch {} finally {
          setAckBusy((m) => ({ ...m, [alertId]: false }));
        }
      };

      const fmtAlertTime = (sec?: number | null) =>
        sec ? new Date(sec * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '--:--';

      return (
        <div className="ua-root">
          <div className="ua-topbar">
            <span className={`ua-count${alertCount > 0 ? ' is-alert' : ''}`}>
              {alertCount > 0 ? `${alertCount} Unread` : 'All Clear'}
            </span>
            <div className="ua-topbar-actions">
              <button
                type="button"
                className={`mb-voice-btn${alarmsArmed && !alarmMuted ? ' is-on' : ''}`}
                onClick={toggleVoice}
              >
                <span className={`mb-voice-dot${alarmsArmed && !alarmMuted ? ' is-on' : ''}`} />
                <span>{alarmsArmed ? (alarmMuted ? 'Muted' : 'Voice ON') : 'Voice Off'}</span>
              </button>
            </div>
          </div>

          {selectedAlert ? (
            <div className="ua-detail" role="dialog" aria-modal="false">
              <div className="ua-modal-head">
                <span className={`mb-type${!selectedAlert.acknowledged ? ' is-crit' : ' is-ok'}`}>
                  {!selectedAlert.acknowledged ? 'UNAUTHORIZED BREACH' : 'ACKNOWLEDGED'}
                </span>
                <button type="button" className="ua-close-x" onClick={() => setSelectedUnauthId(null)} aria-label="Close">
                  ×
                </button>
              </div>
              <div className="ua-modal-title">
                {`${selectedAlert.aircraft.replace('_', ' ').toUpperCase()} · ${selectedAlert.terminal}`}
              </div>
              <div className="ua-modal-meta">
                <span>{fmtAlertTime(selectedAlert.started)}</span>
              </div>
              <p className="ua-modal-desc">
                {!selectedAlert.acknowledged
                  ? 'Unauthorized movement detected without clearance. Acknowledge to stop voice alert.'
                  : 'This unauthorized movement alert has already been acknowledged.'}
              </p>
              <div className="ua-modal-actions">
                <button type="button" className="ua-btn-ghost" onClick={() => setSelectedUnauthId(null)}>
                  ← Back
                </button>
                {!selectedAlert.acknowledged && (
                  <button
                    type="button"
                    className="ua-btn-ack"
                    disabled={!!ackBusy[selectedAlert.id]}
                    onClick={() => ackAlert(selectedAlert.id)}
                  >
                    {ackBusy[selectedAlert.id] ? 'Acknowledging…' : 'Acknowledge'}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="mb-list ua-mail" role="log" aria-live="polite">
              {allAlerts.length === 0 ? (
                <div className="mb-row is-ok ua-mail-row">
                  <span className="mb-dot is-ok" />
                  <div className="mb-body">
                    <div className="mb-row-top">
                      <span className="mb-type is-ok">CLEAR</span>
                      <span className="mb-title">No Unauthorized Movements</span>
                    </div>
                    <div className="mb-msg">Terminal 1 &amp; Terminal 4 authorized.</div>
                  </div>
                </div>
              ) : (
                allAlerts.slice(0, 6).map((a) => {
                  const isNew = !a.acknowledged;
                  const acName = a.aircraft.replace('_', ' ').toUpperCase();
                  return (
                    <button
                      type="button"
                      key={a.id}
                      className={`mb-row ua-item${isNew ? ' is-crit is-unread ua-flash' : ' is-info is-ack'}`}
                      onClick={() => {
                        try { window.speechSynthesis?.cancel(); } catch {}
                        setSelectedUnauthId(a.id);
                      }}
                    >
                      <span className={`mb-dot${isNew ? ' is-crit ua-dot-flash' : ' is-info'}`} />
                      <div className="mb-body">
                        <div className="mb-row-top">
                          <span className={`mb-type${isNew ? ' is-crit' : ' is-info'}`}>
                            {isNew ? 'BREACH' : 'ACK'}
                          </span>
                          <span className="mb-title">{`${acName} · ${a.terminal}`}</span>
                          <span className="mb-time">{fmtAlertTime(a.started)}</span>
                        </div>
                        <div className="mb-msg">
                          {isNew ? 'Unauthorized movement — click to review & acknowledge' : 'Acknowledged movement record'}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}

          <button
            type="button"
            className="ua-sim-btn"
            disabled={widgetBusy}
            onClick={async () => {
              setWidgetBusy(true);
              setOutcome('');
              try {
                const res = await apiCall<{ ok: boolean; aircraft?: string; action?: string; moved?: boolean; reason?: string }>(
                  `/terminal-alerts${testQuery}`,
                  'POST',
                  { action: 'simulate_unauthorized' }
                );
                if (res.moved) {
                  setOutcome(`Moving ${res.aircraft?.replace('_', ' ') || 'aircraft'} (${res.action}) — breach logged.`);
                } else if (res.reason) {
                  setOutcome(`Alert fired (plane not moved: ${res.reason}).`);
                }
                const next = await apiCall<AirportState>(`/state${testQuery}`);
                setState(next);
              } catch (err) {
                setOutcome(err instanceof Error ? err.message : 'Simulation failed');
              } finally {
                setWidgetBusy(false);
              }
            }}
          >
            <Icon name="alert" />
            <span>{widgetBusy ? 'Simulating…' : 'Simulate Unauthorized Flight'}</span>
          </button>
        </div>
      );
    }

    if (id === 'aircraft_control') {
      const carOn = state?.device?.car_position === 'on_runway';
      const obs = state?.runway === 'obstructed' || carOn;
      const fuelBlocked = state?.total_litres != null && state.total_litres <= 600;
      const isBlocked = obs || fuelBlocked;
      const blockTitle = obs
        ? 'Car / Truck on Runway — Unable to Take Off'
        : fuelBlocked
          ? 'Low fuel — refill tanks to take off'
          : undefined;
      const ids = Object.keys(AIRCRAFT_NAMES);

      return (
        <div className="ac-root">
          <div className="ac-grid">
            {ids.map((acId) => {
              const pos = mapPosition(state, acId);
              const flight = flightFor(state, acId);
              const isParked = pos === 'parked';
              const isDeparted = pos === 'departed';
              const busy = pending?.resource === acId;
              const disabled =
                !online ||
                busy ||
                (isParked && isBlocked) ||
                (!isParked && !isDeparted);
              return (
                <div
                  key={acId}
                  className={`ac-tile${isParked ? ' is-parked' : isDeparted ? ' is-departed' : ''}${isParked && isBlocked ? ' is-blocked' : ''}`}
                >
                  <div className="ac-tile-top">
                    <span className="ac-tile-left">
                      <span className="ac-plane-ico">
                        <Icon name={isDeparted ? 'takeoff' : 'land'} />
                      </span>
                      <span className="ac-name">{AIRCRAFT_NAMES[acId].toUpperCase()}</span>
                    </span>
                    <span className={`ac-badge${isParked ? ' is-parked' : isDeparted ? ' is-departed' : ''}`}>
                      {isParked ? 'PARKED' : isDeparted ? 'DEPARTED' : 'UNKNOWN'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`ac-btn${isParked ? (isBlocked ? ' is-blocked' : ' is-takeoff') : ' is-land'}`}
                    disabled={disabled}
                    title={isParked ? blockTitle : undefined}
                    onClick={() =>
                      sendCommand(
                        isParked
                          ? { action: 'takeoff', flight_id: flight?.id, aircraft_id: acId }
                          : { action: 'land', flight_id: uid(), aircraft_id: acId },
                        isParked ? 'departed' : 'parked'
                      )
                    }
                  >
                    {busy ? (
                      'UPDATING…'
                    ) : isParked ? (
                      isBlocked ? (
                        <>
                          <Icon name="alert" />
                          <span>UNABLE TO TAKE OFF</span>
                        </>
                      ) : (
                        <>
                          <Icon name="takeoff" />
                          <span>TAKE OFF</span>
                        </>
                      )
                    ) : (
                      <>
                        <Icon name="land" />
                        <span>LAND</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    if (id === 'runway_map') {
      return (
        <div className="rmap-root">
          <div className="rmap-canvas-wrap">
            <RunwayMapCanvas state={state} transparent={isTransparent} />
            <span className="rmap-tag">RWY 07 / 25</span>
          </div>
        </div>
      );
    }
    if (id === 'runway_monitor') {
      const carOn = state?.device?.car_position === 'on_runway';
      const car2On = state?.device?.car_2_position === 'on_runway';
      const personOn = state?.device?.person_position === 'on_runway';
      const obs = state?.runway === 'obstructed';
      const clr = state?.runway === 'clear';
      const nowStamp = new Date(nowMs).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

      type RwyMsg = { id: string; level: 'BLOCKED' | 'WARN' | 'CLEAR' | 'ACK'; title: string; msg: string; time: string; unread: boolean };
      const liveMsgs: RwyMsg[] = [];
      if (obs || carOn) {
        const mid = 'live-car';
        const isAck = !!ackRunwayIds[mid];
        liveMsgs.push({
          id: mid,
          level: isAck ? 'ACK' : 'BLOCKED',
          title: carOn ? 'VEHICLE ON RUNWAY' : 'RUNWAY OBSTRUCTED',
          msg: isAck ? 'Acknowledged obstruction · RWY 07/25' : 'Takeoff blocked — click to review & acknowledge',
          time: nowStamp,
          unread: !isAck,
        });
      }
      if (car2On) {
        const mid = 'live-car2';
        const isAck = !!ackRunwayIds[mid];
        liveMsgs.push({
          id: mid,
          level: isAck ? 'ACK' : 'WARN',
          title: 'CAR 2 ON RUNWAY',
          msg: isAck ? 'Acknowledged auxiliary vehicle · RWY 07/25' : 'Auxiliary vehicle detected — click to acknowledge',
          time: nowStamp,
          unread: !isAck,
        });
      }
      if (personOn) {
        const mid = 'live-person';
        const isAck = !!ackRunwayIds[mid];
        liveMsgs.push({
          id: mid,
          level: isAck ? 'ACK' : 'WARN',
          title: 'PERSON ON RUNWAY',
          msg: isAck ? 'Acknowledged person alert · RWY 07/25' : 'Person detected on runway — click to acknowledge',
          time: nowStamp,
          unread: !isAck,
        });
      }

      const histMsgs: RwyMsg[] = history
        .filter((e) => e.category === 'runway')
        .slice(0, 8)
        .map((e, i) => {
          const isObs = e.type === 'obstructed';
          const hid = `hist-${e.id || i}`;
          return {
            id: hid,
            level: isObs ? 'ACK' : 'CLEAR',
            title: isObs ? 'Runway Obstruction (Past)' : 'Runway Cleared',
            msg: isObs ? 'Previous obstruction event logged.' : 'Safe for takeoff & landing · RWY 07/25',
            time: new Date(e.timestamp).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }),
            unread: false,
          };
        });

      const allMsgs: RwyMsg[] = [...liveMsgs, ...histMsgs];
      if (allMsgs.length === 0) {
        allMsgs.push({
          id: 'default-clear',
          level: clr ? 'CLEAR' : 'ACK',
          title: clr ? 'Runway Clear' : 'Awaiting Runway Status',
          msg: clr ? 'No obstructions detected · RWY 07/25' : 'Connect camera/ESP32 or enable Test Mode.',
          time: nowStamp,
          unread: false,
        });
      }

      const unreadCount = liveMsgs.filter((m) => m.unread).length;
      const selectedMsg = selectedRunwayId ? allMsgs.find((m) => m.id === selectedRunwayId) || null : null;

      const toggleVoice = () => {
        if (!alarmsArmed) {
          setAlarmsArmed(true);
          setAlarmMuted(false);
          lastAlarmKeyRef.current = '';
          speakAlert('Runway voice alerts enabled.');
        } else if (alarmMuted) {
          setAlarmMuted(false);
          lastAlarmKeyRef.current = '';
          speakAlert('Runway voice alerts resumed.');
        } else {
          setAlarmsArmed(false);
          setAlarmMuted(false);
          try { window.speechSynthesis?.cancel(); } catch {}
        }
      };

      return (
        <div className="ua-root">
          {unreadCount > 0 && (
            <div className="ua-topbar">
              <span className="ua-count is-alert">{`${unreadCount} Blocked`}</span>
            </div>
          )}

          {selectedMsg ? (
            <div className="ua-detail" role="dialog" aria-modal="false">
              <div className="ua-modal-head">
                <span className={`mb-type${selectedMsg.level === 'BLOCKED' ? ' is-crit' : selectedMsg.level === 'WARN' ? ' is-warn' : selectedMsg.level === 'CLEAR' ? ' is-ok' : ' is-info'}`}>
                  {selectedMsg.level}
                </span>
                <button type="button" className="ua-close-x" onClick={() => setSelectedRunwayId(null)} aria-label="Close">
                  ×
                </button>
              </div>
              <div className="ua-modal-title">{selectedMsg.title}</div>
              <div className="ua-modal-meta"><span>RWY 07/25</span><span>·</span><span>{selectedMsg.time}</span></div>
              <p className="ua-modal-desc">
                {selectedMsg.unread
                  ? 'Obstruction detected on active runway. Acknowledge to stop the voice alert.'
                  : selectedMsg.msg}
              </p>
              <div className="ua-modal-actions">
                <button type="button" className="ua-btn-ghost" onClick={() => setSelectedRunwayId(null)}>
                  ← Back
                </button>
                {selectedMsg.unread && (
                  <button
                    type="button"
                    className="ua-btn-ack"
                    onClick={() => {
                      try { window.speechSynthesis?.cancel(); } catch {}
                      setAckRunwayIds((prev) => ({ ...prev, [selectedMsg.id]: true }));
                      setSelectedRunwayId(null);
                    }}
                  >
                    Acknowledge
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="mb-list ua-mail" role="log" aria-live="polite">
              {allMsgs.slice(0, 8).map((m) => {
                const isFlash = m.unread && m.level === 'BLOCKED';
                const isWarn = m.unread && m.level === 'WARN';
                const cls = isFlash ? 'is-crit' : isWarn ? 'is-warn' : m.level === 'CLEAR' ? 'is-ok' : 'is-info';
                return (
                  <button
                    type="button"
                    key={m.id}
                    className={`mb-row ua-item ${cls}${isFlash ? ' is-unread ua-flash' : m.unread ? ' is-unread' : m.level === 'ACK' ? ' is-ack' : ''}`}
                    onClick={() => {
                      try { window.speechSynthesis?.cancel(); } catch {}
                      setSelectedRunwayId(m.id);
                    }}
                  >
                    <span className={`mb-dot ${cls}${isFlash ? ' ua-dot-flash' : ''}`} />
                    <div className="mb-body">
                      <div className="mb-row-top">
                        <span className={`mb-type ${cls}`}>{m.level}</span>
                        <span className="mb-title">{m.title}</span>
                        <span className="mb-time">{m.time}</span>
                      </div>
                      <div className="mb-msg">{m.msg}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      );
    }
    return null;
  };

  const isFuelGraphWidget = id === 'fuel_graph' || /^fuel_graph_[1-4]$/.test(id);
  const renderHeaderCalendar = () => {
    if (!isFuelGraphWidget) return null;
    const activeTank: 1 | 2 | 3 | 4 = /^fuel_graph_[1-4]$/.test(id)
      ? (Number(id.slice(-1)) as 1 | 2 | 3 | 4)
      : graphTab;
    const toDateKey = (ms: number) => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const hasDataDates = new Set(
      history
        .filter((r) => r.category === 'fuel' && r.silo === activeTank && Number.isFinite(r.after_litres))
        .map((r) => Date.parse(r.timestamp))
        .filter((t) => Number.isFinite(t))
        .map(toDateKey)
    );
    const todayKey = toDateKey(nowMs);
    const calYear = fgCalMonth.getFullYear();
    const calMonthIdx = fgCalMonth.getMonth();
    const calFirstDay = new Date(calYear, calMonthIdx, 1).getDay();
    const calDaysInMonth = new Date(calYear, calMonthIdx + 1, 0).getDate();
    const calMonthLabel = fgCalMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const calCells: Array<{ day: number; key: string } | null> = [];
    for (let i = 0; i < calFirstDay; i++) calCells.push(null);
    for (let d = 1; d <= calDaysInMonth; d++) {
      calCells.push({
        day: d,
        key: `${calYear}-${String(calMonthIdx + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      });
    }
    const selectDate = (nextKey: string) => {
      setFgDate(nextKey);
      setFgZoom(1);
      setFgPan(0);
      setHoveredPt(null);
      setFgCalOpen(false);
    };

    return (
      <div className="fg-header-actions">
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
    );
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
          <div className="card-header-right">
            {id === 'runway_map' && (
              <span
                className={`rmap-status${
                  state?.runway === 'obstructed'
                    ? ' is-obs'
                    : state?.runway === 'clear'
                      ? ' is-clr'
                      : ''
                }`}
              >
                {state?.runway === 'obstructed'
                  ? 'OBSTRUCTED'
                  : state?.runway === 'clear'
                    ? 'CLEAR'
                    : 'UNKNOWN'}
              </span>
            )}
            {id === 'runway_monitor' && (
              <button
                type="button"
                className={`mb-voice-btn${alarmsArmed && !alarmMuted ? ' is-on' : ''}`}
                style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                onClick={() => {
                  if (!alarmsArmed) {
                    setAlarmsArmed(true);
                    setAlarmMuted(false);
                    lastAlarmKeyRef.current = '';
                    speakAlert('Runway voice alerts enabled.');
                  } else if (alarmMuted) {
                    setAlarmMuted(false);
                    lastAlarmKeyRef.current = '';
                    speakAlert('Runway voice alerts resumed.');
                  } else {
                    setAlarmsArmed(false);
                    setAlarmMuted(false);
                    try { window.speechSynthesis?.cancel(); } catch {}
                  }
                }}
              >
                <span className={`mb-voice-dot${alarmsArmed && !alarmMuted ? ' is-on' : ''}`} />
                <span>{alarmsArmed ? (alarmMuted ? 'Muted' : 'Voice ON') : 'Voice Off'}</span>
              </button>
            )}
            {renderHeaderCalendar()}
            <span className={`live-dot${online ? ' online' : ''}`} title={online ? 'ESP32 online' : 'ESP32 offline'} />
          </div>
        </div>
        {renderBody()}
        {(outcome || liveError) && <p className="status">{liveError || outcome}</p>}
      </section>
    </div>
  );
}
