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
  mapPosition,
  shownTakeoffReason,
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
              <span className="value">{litres == null ? '—' : `${litres} L`}</span>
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
                  {targetLitres}
                  <span className="btn-unit">L</span>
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
    const changes = history
      .filter((r) => r.category === 'fuel' && Number.isFinite(r.total_remaining_litres))
      .slice()
      .reverse();
    const w = 360;
    const h = 150;
    const padL = 38;
    const padR = 10;
    const padT = 12;
    const padB = 22;
    const y = (val: number) => padT + ((h - padT - padB) * (3600 - val)) / 3600;
    const points =
      changes.length > 0
        ? changes.map((c, i) => {
            const x =
              changes.length === 1
                ? padL + (w - padL - padR) / 2
                : padL + (i / (changes.length - 1)) * (w - padL - padR);
            return { x, y: y(c.total_remaining_litres ?? 0) };
          })
        : [
            { x: padL, y: y(state?.total_litres ?? 0) },
            { x: w - padR, y: y(state?.total_litres ?? 0) },
          ];

    const lineD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const areaD = `${lineD} L ${points[points.length - 1].x.toFixed(1)} ${(h - padB).toFixed(1)} L ${points[0].x.toFixed(1)} ${(h - padB).toFixed(1)} Z`;

    return (
      <div className="sub-tile fuel-graph">
        <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Fuel remaining history">
          <defs>
            <linearGradient id="fuelAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopOpacity="0.32" />
              <stop offset="100%" stopOpacity="0.0" />
            </linearGradient>
          </defs>
          {[0, 1800, 3600].map((v) => (
            <g key={v}>
              <line className="grid" x1={padL} y1={y(v)} x2={w - padR} y2={y(v)} />
              <text x={padL - 6} y={y(v) + 3} textAnchor="end">
                {v}
              </text>
            </g>
          ))}
          <line className="threshold" x1={padL} y1={y(LOW_FUEL_LIMIT)} x2={w - padR} y2={y(LOW_FUEL_LIMIT)} />
          <path className="fuel-area" d={areaD} />
          <path className="fuel-line" d={lineD} />
          {changes.length > 0 && points.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={3} />)}
        </svg>
        <div className="sub" style={{ marginTop: 6 }}>
          {state?.total_litres != null ? `CURRENT: ${state.total_litres.toLocaleString('en-IN')} / 3,600 L` : 'Awaiting telemetry'}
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
                  <span className="all-tank-val">{litres == null ? '—' : `${litres} L`}</span>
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
                          {target}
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
              {total == null ? '—' : `${total.toLocaleString('en-IN')} / 3,600 L · ${totalPct}%`}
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
              <div className="value">{state?.total_litres != null ? `${state.total_litres.toLocaleString('en-IN')} L` : '—'}</div>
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
            <div className="sub">THRESHOLD {LOW_FUEL_LIMIT.toLocaleString('en-IN')} L</div>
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
          <div className="value">{used.toLocaleString('en-IN')} L</div>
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
