'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import './hud.css';
import { Icon } from './Icon';
import {
  AIRCRAFT_NAMES,
  AirportState,
  DEFAULT_FUEL_TYPE,
  HistoryEvent,
  LEVELS,
  LITRES_PER_LEVEL,
  LOW_FUEL_LIMIT,
  TANK_CAPACITY_GAL,
  apiCall,
  flightFor,
  formatGal,
  formatStamp,
  mapPosition,
  toGallons,
  uid,
} from '@/lib/airport';

type SubTab = 'twin' | 'tanks' | 'turnaround' | 'security' | 'history';

export function HudDashboardView() {
  const [subTab, setSubTab] = useState<SubTab>('twin');
  const [selectedTankGraph, setSelectedTankGraph] = useState<1 | 2 | 3 | 4 | null>(null);
  const [darkBg, setDarkBg] = useState(true);
  const [state, setState] = useState<AirportState | null>(null);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [testMode, setTestMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverOffset, setServerOffset] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    try {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get('transparent') === '1' || qs.get('transparent') === 'true' || window.self !== window.top) {
        setDarkBg(false);
      }
    } catch {}
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const [st, ev] = await Promise.all([
          apiCall<AirportState>('/state'),
          apiCall<HistoryEvent[]>('/events?limit=60'),
        ]);
        if (!alive) return;
        setState(st);
        setHistory(Array.isArray(ev) ? ev : []);
        if (st.server_time_ms) setServerOffset(st.server_time_ms - Date.now());
      } catch {}
    };
    apiCall<{ enabled: boolean }>('/test-mode')
      .then((r) => alive && setTestMode(!!r.enabled))
      .catch(() => {});
    poll();
    const timer = window.setInterval(poll, 1600);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const toggleTest = async () => {
    setBusy(true);
    try {
      const r = await apiCall<{ enabled: boolean }>('/test-mode', 'POST', { enabled: !testMode });
      setTestMode(!!r.enabled);
    } finally {
      setBusy(false);
    }
  };

  const sendAction = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      await apiCall('/command', 'POST', { command_id: uid(), ...body });
      const st = await apiCall<AirportState>('/state');
      setState(st);
    } catch {}
    finally {
      setBusy(false);
    }
  };

  const online = !!state?.esp32_online;
  const device = state?.device || null;
  const totalLitres = state?.total_litres ?? (device?.silo_litres ? device.silo_litres.reduce((a, b) => a + b, 0) : null);
  const totalGal = totalLitres != null ? toGallons(totalLitres) : null;
  const maxTotalGal = TANK_CAPACITY_GAL * 4;
  const totalPct = totalLitres != null ? Math.round((totalLitres / 3600) * 100) : 0;
  const lowFuel = totalLitres != null && totalLitres <= LOW_FUEL_LIMIT;
  const runwayClear = state?.runway === 'clear';
  const runwayObs = state?.runway === 'obstructed';

  const pos1 = mapPosition(state, 'airplane_001');
  const pos2 = mapPosition(state, 'airplane_002');
  const carOn = device?.car_position === 'on_runway';
  const unack = (state?.terminal_monitor?.alerts || []).filter((a) => a.acknowledged == null);
  const alertPlane1 = unack.some((a) => a.aircraft === 'airplane_001');
  const alertPlane2 = unack.some((a) => a.aircraft === 'airplane_002');
  const autoEnabled = !!state?.aircraft_auto?.enabled;
  const fuelRefillActive = !!state?.fuel_demo?.auto_refill;
  const takeoffBlockedFuel = totalLitres != null && totalLitres <= 600;
  const lowFuelWarn = totalLitres != null && totalLitres <= LOW_FUEL_LIMIT;

  const fmtTimer = (aid: string) => {
    const fl = flightFor(state, aid);
    const ms = fl ? Math.max(0, nowMs + serverOffset - Date.parse(fl.landed)) : null;
    if (ms == null) return '—';
    const s = Math.floor(ms / 1000);
    return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');
  };

  const tanksOnlineCount = device?.silo_meta
    ? device.silo_meta.filter((m) => m.online !== false).length
    : online
      ? 4
      : 0;

  return (
    <div className={`ah-shell${darkBg ? ' is-dark-bg' : ''}`}>
      {/* Compact 2-Row Floating Glass Navigation */}
      <header className="ah-nav-frame">
        <div className="ah-nav-row">
          <div className="ah-pill-group">
            <span className="ah-pill is-active">
              <Icon name="runway" />
              <span>Airport HUD</span>
            </span>
          </div>

          <div className="ah-pill-group">
            <button type="button" className={`ah-pill${testMode ? ' is-active' : ''}`} disabled={busy} onClick={toggleTest}>
              {testMode ? '● Test ON' : '○ Test OFF'}
            </button>
            <button type="button" className="ah-pill" onClick={() => setDarkBg((v) => !v)} title="Toggle transparent background">
              {darkBg ? 'BG: Dark' : 'BG: Clear'}
            </button>
            <span className={`ah-pill${!online ? ' is-warn' : ''}`}>
              <span className={`ah-status-dot${online ? ' online' : ''}`} />
              <span>{online ? 'Online' : 'Offline'}</span>
            </span>
          </div>
        </div>

        <div className="ah-nav-row">
          <div className="ah-pill-group">
            {(
              [
                ['twin', 'Digital Twin', 'runway'],
                ['tanks', 'Fuel Tanks', 'tank'],
                ['turnaround', 'Turnaround', 'turnaround'],
                ['security', `Security${unack.length ? ` (${unack.length})` : ''}`, 'alert'],
                ['history', 'History', 'fuel_graph'],
              ] as Array<[SubTab, string, string]>
            ).map(([key, label, icon]) => (
              <button
                key={key}
                type="button"
                className={`ah-pill${subTab === key ? ' is-active' : ''}${key === 'security' && unack.length > 0 && subTab !== key ? ' is-warn' : ''}`}
                onClick={() => {
                  setSubTab(key);
                  if (key !== 'tanks') setSelectedTankGraph(null);
                }}
              >
                <Icon name={icon} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* Main Content */}
      {subTab === 'twin' && (
        <div className="ah-twin-screen">
          {/* Executive Alert Banner Strip (only shown when action needed) */}
          {unack.length > 0 && (
            <div className="ah-alert-strip is-crit" role="alert">
              <div className="ah-alert-left">
                <Icon name="alert" />
                <span>{`UNAUTHORIZED FLIGHT DETECTED · ${unack[0].aircraft.replace('_', ' ').toUpperCase()} · ${unack[0].terminal}`}</span>
              </div>
              <button
                type="button"
                className="ah-btn"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await apiCall('/terminal-alerts', 'POST', { action: 'acknowledge', id: unack[0].id });
                    const st = await apiCall<AirportState>('/state');
                    setState(st);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Acknowledge
              </button>
            </div>
          )}

          {runwayObs && (
            <div className="ah-alert-strip is-warn" role="alert">
              <div className="ah-alert-left">
                <Icon name="runway" />
                <span>RUNWAY OBSTRUCTED · Vehicle on RWY 07/25 — Takeoffs &amp; Landings paused</span>
              </div>
              <button
                type="button"
                className="ah-btn"
                disabled={busy || !online}
                onClick={() => sendAction({ action: 'set_car_position', position: 'off_runway' })}
              >
                Clear Runway
              </button>
            </div>
          )}

          {lowFuelWarn && (
            <div className={`ah-alert-strip${takeoffBlockedFuel ? ' is-crit' : ' is-warn'}`} role="alert">
              <div className="ah-alert-left">
                <Icon name="fuel_total" />
                <span>
                  {takeoffBlockedFuel
                    ? 'CRITICAL FUEL · Takeoff blocked — Refill tanks immediately'
                    : 'LOW FUEL WARNING · Below safe reserve threshold'}
                </span>
              </div>
              <button
                type="button"
                className="ah-btn"
                disabled={busy || !online}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await apiCall('/fuel-demo', 'POST', { action: 'refill' });
                    const st = await apiCall<AirportState>('/state');
                    setState(st);
                  } catch {}
                  finally {
                    setBusy(false);
                  }
                }}
              >
                Refill Tanks
              </button>
            </div>
          )}

          <main className="ah-bento">
            {/* Left Tall Digital Twin Card */}
            <section className="ah-panel ah-twin-panel">
              <div className="ah-twin-head">
                <span className="ah-metric-title">Apron &amp; Runway · RWY 07/25</span>
                <span className={`ah-live-tag${online ? ' is-online' : ''}`}>{online ? 'LIVE RADAR' : 'OFFLINE'}</span>
              </div>
              <div className="ah-twin-canvas">
                <svg className="ah-twin-svg" viewBox="0 0 380 280" role="img" aria-label="Airport Runway Digital Twin">
                  <defs>
                    <pattern id="ahGrid" width="22" height="22" patternUnits="userSpaceOnUse">
                      <path d="M 22 0 L 0 0 0 22" fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="1" />
                    </pattern>
                    <radialGradient id="ahRadarGrad" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor="var(--ui-accent, #4ade80)" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="var(--ui-accent, #4ade80)" stopOpacity="0" />
                    </radialGradient>
                  </defs>
                  <rect x="0" y="0" width="380" height="280" rx="12" fill="url(#ahGrid)" />

                  {/* Subtle Radar Rings + Animated Sweep */}
                  <g transform="translate(190 128)" className="ah-radar-wrap">
                    <circle r="118" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="1" strokeDasharray="4 6" />
                    <circle r="76" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
                    <g className="ah-radar-sweep">
                      <path d="M 0 0 L 0 -118 A 118 118 0 0 1 83 -83 Z" fill="url(#ahRadarGrad)" />
                      <line x1="0" y1="0" x2="0" y2="-118" stroke="var(--ui-accent, #4ade80)" strokeOpacity="0.45" strokeWidth="1.2" />
                    </g>
                  </g>

                  {/* Taxiway connectors to Stands */}
                  <path d="M 122 146 L 100 198" stroke="rgba(255,255,255,0.22)" strokeWidth="2" strokeDasharray="5 5" className="ah-taxi-dash" />
                  <path d="M 258 140 L 280 198" stroke="rgba(255,255,255,0.22)" strokeWidth="2" strokeDasharray="5 5" className="ah-taxi-dash" />

                  {/* Runway 07/25 */}
                  <g transform="rotate(-12 190 124)">
                    <rect x="20" y="92" width="340" height="64" rx="8" fill="rgba(12,18,28,0.92)" stroke={runwayObs ? '#fb923c' : 'var(--ui-accent, #4ade80)'} strokeWidth="2" />
                    <g fill="rgba(255,255,255,0.35)">
                      <rect x="28" y="102" width="12" height="4" rx="1" />
                      <rect x="28" y="112" width="12" height="4" rx="1" />
                      <rect x="28" y="132" width="12" height="4" rx="1" />
                      <rect x="28" y="142" width="12" height="4" rx="1" />
                      <rect x="340" y="102" width="12" height="4" rx="1" />
                      <rect x="340" y="112" width="12" height="4" rx="1" />
                      <rect x="340" y="132" width="12" height="4" rx="1" />
                      <rect x="340" y="142" width="12" height="4" rx="1" />
                    </g>
                    <line x1="68" y1="124" x2="312" y2="124" stroke="#f8fafc" strokeWidth="2.8" strokeDasharray="16 14" className="ah-rwy-center" />
                    <text x="48" y="129" fill="var(--ui-accent, #4ade80)" fontSize="14" fontWeight="900" fontFamily="var(--font-hud)">07</text>
                    <text x="318" y="129" fill="var(--ui-accent, #4ade80)" fontSize="14" fontWeight="900" fontFamily="var(--font-hud)">25</text>

                    {[54, 108, 162, 218, 272, 326].map((lx, idx) => (
                      <React.Fragment key={lx}>
                        <circle cx={lx} cy={92} r="2.6" fill={runwayObs ? '#fb923c' : 'var(--ui-accent, #4ade80)'} className="ah-rwy-light" style={{ animationDelay: `${idx * 0.2}s` }} />
                        <circle cx={lx} cy={156} r="2.6" fill={runwayObs ? '#fb923c' : 'var(--ui-accent, #4ade80)'} className="ah-rwy-light" style={{ animationDelay: `${idx * 0.2}s` }} />
                      </React.Fragment>
                    ))}

                    <g transform={carOn ? 'translate(190 124)' : 'translate(190 66)'} className={carOn ? 'ah-car-alert' : ''}>
                      <rect x="-34" y="-15" width="68" height="30" rx="7" fill={carOn ? '#ea580c' : 'rgba(15,23,34,0.92)'} stroke={carOn ? '#fed7aa' : 'var(--ui-accent, #4ade80)'} strokeWidth="1.6" />
                      <path d="M -25 5 L -25 -1 L -21 -6 L -10 -6 L -6 -1 L -6 5 Z" fill="none" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
                      <text x="14" y="4.5" textAnchor="middle" fill="#fff" fontSize="10.5" fontWeight="800" fontFamily="var(--font-hud)">{carOn ? 'CAR!' : 'CAR'}</text>
                    </g>
                  </g>

                  {/* Stand 001 with unauthorized orange highlight */}
                  <g transform="translate(96 226)" className={alertPlane1 ? 'ah-car-alert' : ''}>
                    <rect x="-74" y="-28" width="148" height="56" rx="10" fill={alertPlane1 ? 'rgba(234,88,12,0.28)' : pos1 === 'parked' ? 'rgba(var(--ui-accent-rgb, 74, 222, 128), 0.14)' : 'rgba(10,14,20,0.82)'} stroke={alertPlane1 ? '#fb923c' : pos1 === 'parked' ? 'var(--ui-accent, #4ade80)' : 'rgba(255,255,255,0.24)'} strokeWidth={alertPlane1 ? '2.2' : '1.5'} />
                    <g transform="translate(-48 0) scale(1.05)">
                      <g className={pos1 === 'parked' ? 'ah-plane-parked' : 'ah-plane-air'}>
                        <path d="M0 -13 L3 -4 L13 2 L13 5 L3 2 L3 9 L7 12 L7 14 L0 12 L-7 14 L-7 12 L-3 9 L-3 2 L-13 5 L-13 2 L-3 -4 Z" fill={alertPlane1 ? '#fb923c' : pos1 === 'parked' ? 'var(--ui-accent, #4ade80)' : '#cbd5e1'} />
                      </g>
                    </g>
                    <text x="17" y="-4" textAnchor="middle" fill="#f8fafc" fontSize="12" fontWeight="800" fontFamily="var(--font-hud)">AIRPLANE 001</text>
                    <text x="17" y="13" textAnchor="middle" fill={alertPlane1 ? '#fdba74' : pos1 === 'parked' ? 'var(--ui-accent, #4ade80)' : '#94a3b8'} fontSize="10.5" fontWeight="700" fontFamily="var(--font-hud)">{alertPlane1 ? 'UNAUTH!' : pos1.toUpperCase()}</text>
                  </g>

                  {/* Stand 002 with unauthorized orange highlight */}
                  <g transform="translate(284 226)" className={alertPlane2 ? 'ah-car-alert' : ''}>
                    <rect x="-74" y="-28" width="148" height="56" rx="10" fill={alertPlane2 ? 'rgba(234,88,12,0.28)' : pos2 === 'parked' ? 'rgba(var(--ui-accent-rgb, 74, 222, 128), 0.14)' : 'rgba(10,14,20,0.82)'} stroke={alertPlane2 ? '#fb923c' : pos2 === 'parked' ? 'var(--ui-accent, #4ade80)' : 'rgba(255,255,255,0.24)'} strokeWidth={alertPlane2 ? '2.2' : '1.5'} />
                    <g transform="translate(-48 0) scale(1.05)">
                      <g className={pos2 === 'parked' ? 'ah-plane-parked' : 'ah-plane-air'}>
                        <path d="M0 -13 L3 -4 L13 2 L13 5 L3 2 L3 9 L7 12 L7 14 L0 12 L-7 14 L-7 12 L-3 9 L-3 2 L-13 5 L-13 2 L-3 -4 Z" fill={alertPlane2 ? '#fb923c' : pos2 === 'parked' ? 'var(--ui-accent, #4ade80)' : '#cbd5e1'} />
                      </g>
                    </g>
                    <text x="17" y="-4" textAnchor="middle" fill="#f8fafc" fontSize="12" fontWeight="800" fontFamily="var(--font-hud)">AIRPLANE 002</text>
                    <text x="17" y="13" textAnchor="middle" fill={alertPlane2 ? '#fdba74' : pos2 === 'parked' ? 'var(--ui-accent, #4ade80)' : '#94a3b8'} fontSize="10.5" fontWeight="700" fontFamily="var(--font-hud)">{alertPlane2 ? 'UNAUTH!' : pos2.toUpperCase()}</text>
                  </g>
                </svg>
              </div>

              <div className="ah-twin-footer">
                <span className="ah-twin-state-label">
                  <Icon name="runway" />
                  <span>Runway</span>
                </span>
                <div className="ah-pill-group">
                  <button
                    type="button"
                    className="ah-pill"
                    disabled={busy || !online}
                    onClick={() => sendAction({ action: 'set_car_position', position: carOn ? 'off_runway' : 'on_runway' })}
                  >
                    {carOn ? 'Move Car Off' : 'Move Car On'}
                  </button>
                  <span className={`ah-state-pill${runwayClear ? ' is-clear' : runwayObs ? ' is-obstructed' : ''}`}>
                    {runwayClear ? 'Clear' : runwayObs ? 'Obstructed' : 'Unknown'}
                  </span>
                </div>
              </div>
            </section>

            {/* Right Stack: Hero Fuel + 3 Metric Cards + Live Activity/Auto Strip */}
            <div className="ah-right-col">
              <section className="ah-panel">
                <div className="ah-hero-head">
                  <div className="ah-hero-title-row">
                    <span className="ah-hero-title">Total Fuel</span>
                    <span className={`ah-badge${lowFuelWarn ? ' is-low' : ''}`}>
                      {totalLitres == null ? 'Wait' : takeoffBlockedFuel ? 'Critical' : lowFuelWarn ? 'Low' : totalPct >= 95 ? 'Full' : 'Normal'}
                    </span>
                    <span className="ah-pct-chip">{`${totalPct}%`}</span>
                  </div>
                  <div className="ah-pill-group">
                    <button
                      type="button"
                      className={`ah-pill${fuelRefillActive ? ' is-active' : ''}`}
                      disabled={busy || !online}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await apiCall('/fuel-demo', 'POST', { action: 'auto_refill', enabled: !fuelRefillActive });
                          const st = await apiCall<AirportState>('/state');
                          setState(st);
                        } catch {}
                        finally {
                          setBusy(false);
                        }
                      }}
                    >
                      {fuelRefillActive ? '● Auto Refill ON' : 'Auto Refill'}
                    </button>
                    <span className="ah-hero-icon-box ah-icon-pulse">
                      <svg viewBox="0 0 36 36" className="ah-anim-svg" aria-hidden="true">
                        <path d="M18 4 C13 12 8 17 8 23 a10 10 0 0 0 20 0 C28 17 23 12 18 4 Z" fill="rgba(var(--ui-accent-rgb, 74, 222, 128), 0.18)" stroke="var(--ui-accent, #4ade80)" strokeWidth="2.2" />
                        <path d="M13 24 a5 5 0 0 0 5 5" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" className="ah-droplet-glint" />
                      </svg>
                    </span>
                  </div>
                </div>

                <div className="ah-hero-readout">
                  {totalGal != null ? `${totalGal.toLocaleString('en-US')} gal` : '—'}
                </div>

                <div className="ah-seg-track">
                  <div className={`ah-seg-fill${lowFuelWarn ? ' is-low' : ''}`} style={{ width: `${totalPct}%` }} />
                  <div className="ah-seg-ticks" />
                </div>

                <div className="ah-seg-labels">
                  <span>0 gal</span>
                  <span>{`${(maxTotalGal / 2).toLocaleString('en-US')} gal`}</span>
                  <span>{`${maxTotalGal.toLocaleString('en-US')} gal`}</span>
                </div>
              </section>

              <div className="ah-metrics-grid">
                <article className={`ah-metric-card${alertPlane1 ? ' is-alert' : ''}`}>
                  <div className="ah-metric-head">
                    <span className="ah-metric-title">Plane 001</span>
                    <span className={`ah-mini-dot${pos1 === 'parked' ? ' is-on' : ''}`} />
                  </div>
                  <div className="ah-metric-box">
                    <svg viewBox="0 0 64 64" className={`ah-big-icon${pos1 === 'parked' ? ' is-parked' : ' is-air'}`} aria-hidden="true">
                      <circle cx="32" cy="32" r="26" fill="rgba(var(--ui-accent-rgb, 74, 222, 128), 0.08)" stroke={alertPlane1 ? '#fb923c' : 'rgba(var(--ui-accent-rgb, 74, 222, 128), 0.3)'} strokeWidth="1.5" strokeDasharray="4 5" className="ah-ring-spin" />
                      <path d="M32 10 L36 25 L52 34 L52 39 L36 34 L36 46 L42 50 L42 54 L32 51 L22 54 L22 50 L28 46 L28 34 L12 39 L12 34 L28 25 Z" fill={alertPlane1 ? '#fb923c' : pos1 === 'parked' ? 'var(--ui-accent, #4ade80)' : '#e2e8f0'} />
                    </svg>
                    <span className="ah-metric-val">{alertPlane1 ? 'Alert!' : pos1 === 'parked' ? 'Parked' : pos1 === 'departed' ? 'Air' : 'N/A'}</span>
                    <span className="ah-metric-sub">{fmtTimer('airplane_001')}</span>
                  </div>
                  <div className="ah-mini-bar">
                    <div className={`ah-mini-fill${alertPlane1 ? ' is-warn' : ''}`} style={{ width: pos1 === 'parked' ? '100%' : '35%' }} />
                  </div>
                </article>

                <article className={`ah-metric-card${alertPlane2 ? ' is-alert' : ''}`}>
                  <div className="ah-metric-head">
                    <span className="ah-metric-title">Plane 002</span>
                    <span className={`ah-mini-dot${pos2 === 'parked' ? ' is-on' : ''}`} />
                  </div>
                  <div className="ah-metric-box">
                    <svg viewBox="0 0 64 64" className={`ah-big-icon${pos2 === 'parked' ? ' is-parked' : ' is-air'}`} aria-hidden="true">
                      <circle cx="32" cy="32" r="26" fill="rgba(var(--ui-accent-rgb, 74, 222, 128), 0.08)" stroke={alertPlane2 ? '#fb923c' : 'rgba(var(--ui-accent-rgb, 74, 222, 128), 0.3)'} strokeWidth="1.5" strokeDasharray="4 5" className="ah-ring-spin" />
                      <path d="M32 10 L36 25 L52 34 L52 39 L36 34 L36 46 L42 50 L42 54 L32 51 L22 54 L22 50 L28 46 L28 34 L12 39 L12 34 L28 25 Z" fill={alertPlane2 ? '#fb923c' : pos2 === 'parked' ? 'var(--ui-accent, #4ade80)' : '#e2e8f0'} />
                    </svg>
                    <span className="ah-metric-val">{alertPlane2 ? 'Alert!' : pos2 === 'parked' ? 'Parked' : pos2 === 'departed' ? 'Air' : 'N/A'}</span>
                    <span className="ah-metric-sub">{fmtTimer('airplane_002')}</span>
                  </div>
                  <div className="ah-mini-bar">
                    <div className={`ah-mini-fill${alertPlane2 ? ' is-warn' : ''}`} style={{ width: pos2 === 'parked' ? '100%' : '35%' }} />
                  </div>
                </article>

                <article className="ah-metric-card ah-clickable" onClick={() => setSubTab('tanks')}>
                  <div className="ah-metric-head">
                    <span className="ah-metric-title">Fuel Farm</span>
                    <span className={`ah-mini-dot${tanksOnlineCount === 4 ? ' is-on' : ''}`} />
                  </div>
                  <div className="ah-metric-box">
                    <div className="ah-mini-farm" aria-hidden="true">
                      {[0, 1, 2, 3].map((idx) => {
                        const pct = device?.silo_litres?.[idx] != null ? Math.round((device.silo_litres[idx] / 900) * 100) : 0;
                        const isLow = device?.silo_litres?.[idx] != null && device.silo_litres[idx] <= 300;
                        return (
                          <div className="ah-cyl-col" key={idx} title={`Tank ${idx + 1}: ${pct}%`}>
                            <div className="ah-mini-cyl">
                              <div className={`ah-mini-cyl-fill${isLow ? ' is-low' : ''}`} style={{ height: `${pct}%` }} />
                            </div>
                            <span className="ah-cyl-lbl">{`T${idx + 1}`}</span>
                          </div>
                        );
                      })}
                    </div>
                    <span className="ah-metric-val">{`${tanksOnlineCount} / 4`}</span>
                    <span className="ah-metric-sub">Click for graphs →</span>
                  </div>
                  <div className="ah-mini-bar">
                    <div className={`ah-mini-fill${tanksOnlineCount < 4 ? ' is-warn' : ''}`} style={{ width: `${(tanksOnlineCount / 4) * 100}%` }} />
                  </div>
                </article>
              </div>

              {/* Compact Live Activity + Auto Mode Bar (fills bottom cleanly) */}
              <section className="ah-panel ah-activity-strip">
                <div className="ah-activity-left">
                  <span className="ah-metric-title" style={{ fontSize: 13 }}>Live Log</span>
                  <div className="ah-activity-items">
                    {history.length === 0 ? (
                      <span className="ah-activity-item">Awaiting airport operations…</span>
                    ) : (
                      history.slice(0, 3).map((ev, idx) => (
                        <span className="ah-activity-item" key={`${ev.timestamp}-${idx}`}>
                          <strong>{formatStamp(Date.parse(ev.timestamp))}</strong>{' '}
                          {ev.category === 'fuel'
                            ? `T${ev.silo} ${ev.type} ${formatGal(ev.after_litres ?? 0)}`
                            : `${ev.aircraft_name || 'Plane'} ${ev.type}`}
                        </span>
                      ))
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className={`ah-btn${autoEnabled ? ' is-danger' : ''}`}
                  disabled={busy || !online}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await apiCall('/aircraft-auto', 'POST', { enabled: !autoEnabled });
                      const st = await apiCall<AirportState>('/state');
                      setState(st);
                    } catch {}
                    finally {
                      setBusy(false);
                    }
                  }}
                >
                  {autoEnabled ? 'Stop Auto' : 'Start Auto'}
                </button>
              </section>
            </div>
          </main>
        </div>
      )}

      {subTab === 'tanks' && selectedTankGraph != null && (
        <section className="ah-panel ah-tank-graph-panel">
          <div className="ah-hero-head">
            <div className="ah-pill-group">
              <button
                type="button"
                className="ah-pill"
                onClick={() => setSelectedTankGraph(null)}
              >
                <span>← Back to Tanks</span>
              </button>
              <span className="ah-hero-title">{`Tank ${selectedTankGraph} · Fuel History`}</span>
            </div>
            <div className="ah-pill-group">
              {([1, 2, 3, 4] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  className={`ah-pill${selectedTankGraph === t ? ' is-active' : ''}`}
                  onClick={() => setSelectedTankGraph(t)}
                >
                  {`T${t}`}
                </button>
              ))}
            </div>
          </div>
          <div className="ah-inline-graph-frame">
            <iframe
              key={selectedTankGraph}
              src={`/airport_dubai/fuel-history/tank-${selectedTankGraph}?transparent=true&full=1`}
              title={`Tank ${selectedTankGraph} Fuel History`}
              className="ah-graph-iframe"
              height="520"
            />
          </div>
        </section>
      )}

      {subTab === 'tanks' && selectedTankGraph == null && (
        <>
          <section className="ah-panel" style={{ marginBottom: 14, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="ah-hero-title" style={{ fontSize: 13 }}>Fuel Mode</span>
              {(['off', 'timed', 'takeoff'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`ah-pill${(state?.fuel_demo?.mode || 'off') === m ? ' is-active' : ''}`}
                  disabled={busy || !online || !!state?.fuel_demo?.refill_locked}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await apiCall('/fuel-demo', 'POST', { action: 'mode', mode: m });
                      setState(await apiCall<AirportState>('/state'));
                    } catch {}
                    finally {
                      setBusy(false);
                    }
                  }}
                >
                  {m === 'off' ? 'Off' : m === 'timed' ? 'Timed' : 'Takeoff'}
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="ah-pill"
                disabled={busy || !online || !state?.fuel_demo?.can_refill}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await apiCall('/fuel-demo', 'POST', { action: 'refill' });
                    setState(await apiCall<AirportState>('/state'));
                  } catch {}
                  finally {
                    setBusy(false);
                  }
                }}
              >
                Refill All
              </button>
            </div>
          </section>
          <section className="ah-tanks-grid">
          {[0, 1, 2, 3].map((i) => {
            const litres = device?.silo_litres?.[i];
            const pct = litres == null ? 0 : Math.round((litres / 900) * 100);
            const lvl = litres == null ? null : litres / LITRES_PER_LEVEL;
            const isLow = litres != null && litres <= 300;
            const meta = device?.silo_meta?.[i];
            const fuelType = meta?.fuel_type || DEFAULT_FUEL_TYPE;
            const tankOnline = meta?.online ?? online;
            return (
              <article className="ah-tank-card" key={i}>
                <div className="ah-metric-head">
                  <span className="ah-metric-title">{`Tank ${i + 1}`}</span>
                  <span className={`ah-tank-conn${tankOnline ? ' is-online' : ' is-offline'}`}>
                    <span className={`ah-mini-dot${tankOnline ? ' is-on' : ''}`} />
                    <span>{tankOnline ? 'Online' : 'Offline'}</span>
                  </span>
                </div>

                <div className="ah-tank-body">
                  <div className="ah-tank-cyl" aria-hidden="true">
                    <div
                      className={`ah-tank-cyl-fill${isLow ? ' is-low' : ''}`}
                      style={{ height: `${pct}%` }}
                    />
                    <span className="ah-tank-cyl-pct">{`${pct}%`}</span>
                  </div>

                  <div className="ah-tank-stats">
                    <span className="ah-tank-gal">{litres != null ? formatGal(litres) : '—'}</span>
                    <span className={`ah-tank-lvl${isLow ? ' is-low' : ''}`}>
                      {lvl != null ? `${LEVELS[lvl]} · ${pct}%` : 'Awaiting'}
                    </span>
                    <span className="ah-tank-fuel">
                      <Icon name="droplet" />
                      <span>{fuelType}</span>
                    </span>
                  </div>
                </div>

                <div className="ah-mini-bar">
                  <div className={`ah-mini-fill${isLow ? ' is-warn' : ''}`} style={{ width: `${pct}%` }} />
                </div>

                <button
                  type="button"
                  className="ah-tank-history-btn"
                  onClick={() => setSelectedTankGraph((i + 1) as 1 | 2 | 3 | 4)}
                >
                  <Icon name="fuel_graph" />
                  <span>View History Graph</span>
                  <span className="ah-arrow">→</span>
                </button>
              </article>
            );
          })}
        </section>
        </>
      )}

      {subTab === 'turnaround' && (
        <div className="ah-fill-screen">
          <div className="ah-turn-top">
            {(['airplane_001', 'airplane_002'] as const).map((aid) => {
              const pos = mapPosition(state, aid);
              const fl = flightFor(state, aid);
              const isParked = pos === 'parked';
              const isAlert = unack.some((a) => a.aircraft === aid);
              return (
                <article className={`ah-panel ah-turn-card${isAlert ? ' is-alert' : ''}`} key={aid}>
                  <div className="ah-hero-head">
                    <span className="ah-hero-title">{AIRCRAFT_NAMES[aid]}</span>
                    <span className={`ah-badge${isAlert ? ' is-low' : ''}`}>
                      {isAlert ? 'Unauth Alert' : pos.toUpperCase()}
                    </span>
                  </div>
                  <div className="ah-turn-body">
                    <svg viewBox="0 0 64 64" className={`ah-turn-icon${isParked ? ' is-parked' : ' is-air'}`} aria-hidden="true">
                      <circle cx="32" cy="32" r="26" fill="rgba(var(--ui-accent-rgb, 74, 222, 128), 0.10)" stroke={isAlert ? '#fb923c' : 'rgba(var(--ui-accent-rgb, 74, 222, 128), 0.4)'} strokeWidth="1.6" strokeDasharray="4 5" className="ah-ring-spin" />
                      <path d="M32 10 L36 25 L52 34 L52 39 L36 34 L36 46 L42 50 L42 54 L32 51 L22 54 L22 50 L28 46 L28 34 L12 39 L12 34 L28 25 Z" fill={isAlert ? '#fb923c' : isParked ? 'var(--ui-accent, #4ade80)' : '#e2e8f0'} />
                    </svg>
                    <div className="ah-turn-timer-wrap">
                      <span className="ah-metric-sub">{isParked ? 'Active Turnaround' : 'Standby / Airborne'}</span>
                      <span className="ah-turn-timer">{fmtTimer(aid)}</span>
                    </div>
                  </div>
                  <div className="ah-turn-btns">
                    <button
                      type="button"
                      className="ah-btn ah-btn-lg"
                      disabled={busy || !online || isParked}
                      onClick={() => sendAction({ action: 'land', flight_id: uid(), aircraft_id: aid })}
                    >
                      <Icon name="land" />
                      <span>Land Aircraft</span>
                    </button>
                    <button
                      type="button"
                      className="ah-btn ah-btn-lg is-danger"
                      disabled={busy || !online || !isParked || !fl}
                      onClick={() => sendAction({ action: 'takeoff', flight_id: fl?.id, aircraft_id: aid })}
                    >
                      <Icon name="takeoff" />
                      <span>Take Off</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          <div className="ah-turn-bottom">
            <section className="ah-panel ah-auto-panel">
              <div className="ah-hero-head">
                <span className="ah-hero-title">Auto Turnaround Mode</span>
                <span className={`ah-badge${autoEnabled ? '' : ' is-muted'}`}>{autoEnabled ? 'Running' : 'Idle'}</span>
              </div>
              <div className="ah-auto-body">
                <div className="ah-auto-kpi">
                  <span className="ah-auto-kpi-val">{`${state?.aircraft_auto?.interval_seconds ?? 16}s`}</span>
                  <span className="ah-metric-sub">Cycle interval</span>
                </div>
                <div className="ah-auto-kpi">
                  <span className="ah-auto-kpi-val">{state?.aircraft_auto?.completed ?? history.filter((e) => e.category === 'flight').length}</span>
                  <span className="ah-metric-sub">Total moves</span>
                </div>
                <div className="ah-auto-kpi">
                  <span className="ah-auto-kpi-val">{runwayClear ? 'SAFE' : 'HOLD'}</span>
                  <span className="ah-metric-sub">Runway status</span>
                </div>
              </div>
              <button
                type="button"
                className={`ah-btn ah-btn-lg${autoEnabled ? ' is-danger' : ''}`}
                disabled={busy || !online}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await apiCall('/aircraft-auto', 'POST', { enabled: !autoEnabled });
                    const st = await apiCall<AirportState>('/state');
                    setState(st);
                  } catch {}
                  finally {
                    setBusy(false);
                  }
                }}
              >
                {autoEnabled ? 'Stop Auto Simulation' : 'Start Auto Simulation'}
              </button>
            </section>

            <section className="ah-panel ah-flex-panel">
              <div className="ah-hero-head">
                <span className="ah-hero-title">Recent Flight Cycles</span>
                <span className="ah-pct-chip">{`${history.filter((e) => e.category === 'flight').length} logged`}</span>
              </div>
              <div className="ah-list ah-list-fill">
                {history.filter((e) => e.category === 'flight').length === 0 ? (
                  <div className="ah-list-row">Awaiting first landing or takeoff event…</div>
                ) : (
                  history
                    .filter((e) => e.category === 'flight')
                    .slice(0, 8)
                    .map((ev, idx) => (
                      <div className="ah-list-row" key={`${ev.timestamp}-${idx}`}>
                        <span className="ah-row-left">
                          <span className={`ah-row-tag${ev.type === 'takeoff' ? ' is-warn' : ''}`}>
                            {ev.type === 'takeoff' ? 'Takeoff' : 'Landing'}
                          </span>
                          <span>{ev.aircraft_name || 'Aircraft'}</span>
                        </span>
                        <span className="ah-row-time">{formatStamp(Date.parse(ev.timestamp))}</span>
                      </div>
                    ))
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {subTab === 'security' && (
        <div className="ah-fill-screen">
          <div className="ah-kpi-row">
            <article className={`ah-panel ah-kpi-card ah-kpi-with-icon${unack.length > 0 ? ' is-crit-card' : ''}`}>
              <div className="ah-kpi-copy">
                <span className="ah-metric-title">Active Alerts</span>
                <span className={`ah-kpi-big${unack.length > 0 ? ' is-crit' : ''}`}>{unack.length}</span>
                <span className="ah-metric-sub">{unack.length > 0 ? 'Action required' : 'All terminals secure'}</span>
              </div>
              <svg className={`ah-kpi-icon${unack.length > 0 ? ' is-alert' : ' is-ok'}`} viewBox="0 0 64 64" aria-hidden="true">
                <circle className="ah-ring-spin" cx="32" cy="32" r="27" fill="none" stroke="currentColor" strokeOpacity="0.28" strokeWidth="2" strokeDasharray="6 6" />
                {unack.length > 0 ? (
                  <>
                    <path d="M32 14 L50 46 H14 Z" fill="rgba(239,68,68,0.18)" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" />
                    <path d="M32 25 V35" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
                    <circle cx="32" cy="41" r="2.2" fill="currentColor" />
                  </>
                ) : (
                  <>
                    <path d="M32 13 L48 19 V32 C48 42 40 49 32 52 C24 49 16 42 16 32 V19 Z" fill="rgba(var(--ui-accent-rgb, 74, 222, 128), 0.14)" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" />
                    <path d="M24 32 L30 38 L41 26" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                  </>
                )}
              </svg>
            </article>

            <article className={`ah-panel ah-kpi-card ah-kpi-with-icon${runwayObs ? ' is-warn-card' : ''}`}>
              <div className="ah-kpi-copy">
                <span className="ah-metric-title">Runway Safety</span>
                <span className={`ah-kpi-big${runwayObs ? ' is-warn' : ''}`}>{runwayClear ? 'CLEAR' : runwayObs ? 'BLOCKED' : 'UNKNOWN'}</span>
                <span className="ah-metric-sub">{carOn ? 'Vehicle detected on RWY' : 'No obstruction'}</span>
              </div>
              <svg className={`ah-kpi-icon${runwayObs ? ' is-warn' : ' is-ok'}`} viewBox="0 0 64 64" aria-hidden="true">
                <rect x="8" y="21" width="48" height="22" rx="5" fill="rgba(255,255,255,0.04)" stroke="currentColor" strokeOpacity="0.45" strokeWidth="2" />
                <line className="ah-rwy-center" x1="14" y1="32" x2="50" y2="32" stroke="currentColor" strokeWidth="2.5" strokeDasharray="5 5" strokeLinecap="round" />
                {runwayObs ? (
                  <g className="ah-car-alert">
                    <rect x="22" y="24" width="20" height="16" rx="4" fill="rgba(245,158,11,0.32)" stroke="currentColor" strokeWidth="2.4" />
                    <path d="M26 24 L29 20 H35 L38 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
                  </g>
                ) : (
                  <circle className="ah-rwy-light" cx="32" cy="32" r="5" fill="currentColor" fillOpacity="0.85" />
                )}
              </svg>
            </article>

            <article className="ah-panel ah-kpi-card ah-kpi-with-icon">
              <div className="ah-kpi-copy">
                <span className="ah-metric-title">Camera Feed</span>
                <span className="ah-kpi-big">{online ? 'LIVE' : 'OFFLINE'}</span>
                <span className="ah-metric-sub">{testMode ? 'Simulation mode active' : 'Hardware telemetry'}</span>
              </div>
              <svg className={`ah-kpi-icon${online ? ' is-ok' : ' is-muted'}`} viewBox="0 0 64 64" aria-hidden="true">
                <circle cx="32" cy="32" r="24" fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.8" />
                <circle cx="32" cy="32" r="14" fill="none" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.8" strokeDasharray="4 4" />
                <g className="ah-radar-sweep" style={{ transformOrigin: '32px 32px' }}>
                  <path d="M32 32 L32 8 A24 24 0 0 1 52.8 20 Z" fill="currentColor" fillOpacity="0.24" />
                  <line x1="32" y1="32" x2="32" y2="8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </g>
                <circle cx="32" cy="32" r="3.5" fill="currentColor" />
              </svg>
            </article>
          </div>

          <div className="ah-sec-bottom">
            <section className="ah-panel ah-flex-panel">
              <div className="ah-hero-head">
                <span className="ah-hero-title">Security &amp; Runway Alerts</span>
                <div className="ah-pill-group">
                  <button
                    type="button"
                    className="ah-btn"
                    disabled={busy || !online}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await apiCall('/terminal-alerts', 'POST', { action: 'simulate_unauthorized' });
                        const st = await apiCall<AirportState>('/state');
                        setState(st);
                      } catch {}
                      finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Move Random Plane
                  </button>
                  <button
                    type="button"
                    className={`ah-btn${carOn ? '' : ' is-danger'}`}
                    disabled={busy || !online}
                    onClick={() => sendAction({ action: 'set_car_position', position: carOn ? 'off_runway' : 'on_runway' })}
                  >
                    {carOn ? 'Clear Runway' : 'Car on RWY'}
                  </button>
                </div>
              </div>

              <div className={`ah-sec-rwy-card${runwayObs ? ' is-warn' : ''}`}>
                <div className="ah-alert-left">
                  <svg className="ah-sec-rwy-icon" viewBox="0 0 48 48" aria-hidden="true">
                    <rect x="4" y="14" width="40" height="20" rx="4" fill="rgba(255,255,255,0.05)" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.8" />
                    <line className="ah-rwy-center" x1="8" y1="24" x2="40" y2="24" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4" />
                    {carOn && (
                      <rect className="ah-car-alert" x="17" y="17" width="14" height="14" rx="3" fill="rgba(245,158,11,0.45)" stroke="#fbbf24" strokeWidth="2" />
                    )}
                  </svg>
                  <div>
                    <div className="ah-alert-card-title">{`Runway 07/25 · ${runwayObs ? 'OBSTRUCTED' : 'CLEAR'}`}</div>
                    <div className="ah-metric-sub">
                      {runwayObs ? 'Service vehicle inside camera zone — takeoffs blocked' : 'No vehicles or obstacles detected on active runway'}
                    </div>
                  </div>
                </div>
                <span className={`ah-badge${runwayObs ? ' is-low' : ''}`}>{runwayObs ? 'Blocked' : 'Safe'}</span>
              </div>

              <div className="ah-list ah-list-fill">
                {unack.length === 0 ? (
                  <div className="ah-sec-empty">
                    <svg className="ah-sec-ok-svg" viewBox="0 0 64 64" aria-hidden="true">
                      <circle className="ah-ring-spin" cx="32" cy="32" r="26" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="2" strokeDasharray="6 6" />
                      <path d="M32 14 L48 20 V33 C48 42 40 49 32 52 C24 49 16 42 16 33 V20 Z" fill="rgba(var(--ui-accent-rgb, 74, 222, 128), 0.14)" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" />
                      <path d="M24 32 L30 38 L41 26" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span className="ah-sec-empty-title">All Stands Authorized</span>
                    <span className="ah-metric-sub">Zero unauthorized aircraft movements detected</span>
                  </div>
                ) : (
                  unack.map((a) => (
                    <div className="ah-alert-card" key={a.id}>
                      <div className="ah-alert-left">
                        <div className="ah-alert-pulse-badge" aria-hidden="true">
                          <Icon name="alert" />
                        </div>
                        <div>
                          <div className="ah-alert-card-title">{`Unauthorized Movement · ${a.aircraft.replace('_', ' ').toUpperCase()}`}</div>
                          <div className="ah-metric-sub">{`${a.terminal} · Unscheduled movement detected by camera`}</div>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="ah-btn"
                        onClick={async () => {
                          await apiCall('/terminal-alerts', 'POST', { action: 'acknowledge', id: a.id });
                          const st = await apiCall<AirportState>('/state');
                          setState(st);
                        }}
                      >
                        Acknowledge
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section className="ah-panel ah-flex-panel">
              <div className="ah-hero-head">
                <span className="ah-hero-title">Terminal Stand Status</span>
                <span className="ah-pct-chip">{`${4 - [1, 2, 3, 4].filter((num) => unack.some((a) => { const m = a.terminal?.match(/(\d+)/); return m ? Number(m[1]) === num : a.zone === num; })).length} / 4 Clear`}</span>
              </div>
              <div className="ah-stands-grid">
                {[1, 2, 3, 4].map((num) => {
                  const zoneAlert = unack.find((a) => {
                    const m = a.terminal?.match(/(\d+)/);
                    if (m) return Number(m[1]) === num;
                    return a.zone === num;
                  });
                  return (
                    <div className={`ah-stand-box${zoneAlert ? ' is-alert' : ''}`} key={num}>
                      <div className="ah-stand-head">
                        <span className="ah-metric-title" style={{ fontSize: 13.5 }}>{`Terminal ${num}`}</span>
                        <span className={`ah-mini-dot${zoneAlert ? ' is-danger-dot' : ' is-on'}`} />
                      </div>
                      <svg className={`ah-stand-icon${zoneAlert ? ' is-alert' : ''}`} viewBox="0 0 64 64" aria-hidden="true">
                        <circle className={zoneAlert ? 'ah-ring-spin' : ''} cx="32" cy="32" r="24" fill="none" stroke="currentColor" strokeOpacity="0.28" strokeWidth="2" strokeDasharray="5 5" />
                        <path
                          fill="currentColor"
                          d="M32 14 L35.2 26.5 L49 33.5 V37.2 L35.2 33.5 L34.2 43.2 L38.5 46.5 V49.2 L32 47.2 L25.5 49.2 V46.5 L29.8 43.2 L28.8 33.5 L15 37.2 V33.5 L28.8 26.5 Z"
                        />
                      </svg>
                      <span className={`ah-badge${zoneAlert ? ' is-low' : ''}`}>{zoneAlert ? 'Alert!' : 'Authorized'}</span>
                      <span className="ah-metric-sub">{zoneAlert ? zoneAlert.aircraft.replace('_', ' ').toUpperCase() : 'Stand clear · No violation'}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </div>
      )}

      {subTab === 'history' && (
        <div className="ah-fill-screen">
          <div className="ah-kpi-row">
            <article className="ah-panel ah-kpi-card">
              <span className="ah-metric-title">Total Events</span>
              <span className="ah-kpi-big">{history.length}</span>
              <span className="ah-metric-sub">Recorded in session</span>
            </article>
            <article className="ah-panel ah-kpi-card">
              <span className="ah-metric-title">Flight Events</span>
              <span className="ah-kpi-big">{history.filter((e) => e.category === 'flight').length}</span>
              <span className="ah-metric-sub">Landings &amp; takeoffs</span>
            </article>
            <article className="ah-panel ah-kpi-card">
              <span className="ah-metric-title">Fuel Used</span>
              <span className="ah-kpi-big">
                {formatGal(
                  history
                    .filter((e) => e.category === 'fuel' && (e.before_litres ?? 0) > (e.after_litres ?? 0))
                    .reduce((s, e) => s + (e.amount_litres ?? 0), 0)
                )}
              </span>
              <span className="ah-metric-sub">Cumulative logged usage</span>
            </article>
          </div>

          <section className="ah-panel ah-flex-panel">
            <div className="ah-hero-head">
              <span className="ah-hero-title">Operations Event Log</span>
              <div className="ah-pill-group">
                <button
                  type="button"
                  className="ah-btn is-danger"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await apiCall('/history', 'DELETE');
                      setHistory([]);
                    } catch {}
                    finally {
                      setBusy(false);
                    }
                  }}
                >
                  Clear History
                </button>
                <button
                  type="button"
                  className="ah-pill"
                  onClick={() => {
                    setSubTab('tanks');
                    setSelectedTankGraph(1);
                  }}
                >
                  Tank Graphs →
                </button>
              </div>
            </div>
            <div className="ah-list ah-list-fill">
              {history.length === 0 ? (
                <div className="ah-sec-empty">
                  <Icon name="fuel_graph" />
                  <span>No events recorded yet</span>
                </div>
              ) : (
                history.slice(0, 40).map((ev, idx) => (
                  <div className="ah-list-row" key={`${ev.timestamp}-${idx}`}>
                    <span className="ah-row-left">
                      <span className={`ah-row-tag${ev.category === 'fuel' ? ' is-fuel' : ev.type === 'takeoff' ? ' is-warn' : ''}`}>
                        {ev.category === 'fuel' ? 'Fuel' : ev.type}
                      </span>
                      <span>
                        {ev.category === 'fuel'
                          ? `Tank ${ev.silo} · ${ev.type} · ${formatGal(ev.after_litres ?? 0)}`
                          : `${ev.aircraft_name || 'Aircraft'} · ${ev.type}`}
                      </span>
                    </span>
                    <span className="ah-row-time">{formatStamp(Date.parse(ev.timestamp))}</span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

