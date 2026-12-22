'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import './dashboard.css';
import {
  AIRCRAFT_NAMES,
  AirportState,
  FUEL_PHASES,
  HistoryEvent,
  LEVELS,
  LITRES_PER_LEVEL,
  formatGal,
  toGallons,
  LOW_FUEL_LIMIT,
  apiCall,
  flightFor,
  formatDuration,
  formatStamp,
  mapPosition,
  shownBlockReason,
  shownTakeoffReason,
  uid,
} from '@/lib/airport';

interface ChartRecord {
  time: number;
  type: 'Fuel change' | 'Landing' | 'Takeoff';
  aircraft?: string;
  silo?: number;
  before?: number;
  after?: number;
  total?: number;
  turnaroundMs?: number;
}

const OVERVIEW_AIRCRAFT = 'airplane_001';

export default function DashboardPage() {
  const [view, setView] = useState<'demo' | 'controls'>('demo');
  const [state, setState] = useState<AirportState | null>(null);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [connText, setConnText] = useState('Connecting…');
  const [clockText, setClockText] = useState('');
  const [zoneLabel, setZoneLabel] = useState('');
  const [serverOffset, setServerOffset] = useState(0);

  const [pendingResources, setPendingResources] = useState<Record<string, string>>({});
  const [actionMessages, setActionMessages] = useState<Record<string, string>>({});
  const [simulationBusy, setSimulationBusy] = useState(false);
  const [movementFeedback, setMovementFeedback] = useState(
    'Moves one available model aircraft at random, from parked to departed or back.'
  );
  const [autoPending, setAutoPending] = useState(false);
  const [autoError, setAutoError] = useState('');
  const [fuelDemoPending, setFuelDemoPending] = useState(false);
  const [fuelDemoError, setFuelDemoError] = useState('');
  const [historyResult, setHistoryResult] = useState('');
  const [historyClearing, setHistoryClearing] = useState(false);
  const [ackBusy, setAckBusy] = useState<Record<number, boolean>>({});
  const [testMode, setTestMode] = useState(false);
  const [testModeBusy, setTestModeBusy] = useState(false);
  const [alarmsArmed, setAlarmsArmed] = useState(false);
  const [alarmError, setAlarmError] = useState('');
  const [tooltip, setTooltip] = useState<{ text: string; left: number; top: number } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const airChartRef = useRef<HTMLDivElement | null>(null);
  const alarmCtxRef = useRef<AudioContext | null>(null);
  const alarmStopRef = useRef<(() => void) | null>(null);
  const alarmsMutedRef = useRef<boolean>(false);
  const historyFetchedAtRef = useRef<number>(0);
  const lastActivityRef = useRef<number | null>(null);
  const activityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const followLatestRef = useRef<boolean>(true);
  const savedScrollLeftRef = useRef<number>(0);
  const [canScrollOlder, setCanScrollOlder] = useState(false);
  const [canScrollNewer, setCanScrollNewer] = useState(false);

  useEffect(() => {
    try {
      const tz = new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' })
        .formatToParts(new Date())
        .find((p) => p.type === 'timeZoneName')?.value;
      if (tz) setZoneLabel(tz);
    } catch {}
    try {
      localStorage.removeItem('apron-control-history-v1');
      alarmsMutedRef.current = localStorage.getItem('airport-fuel-audio-muted') === 'true';
    } catch {}

    const syncHash = () => setView(window.location.hash === '#controls' ? 'controls' : 'demo');
    syncHash();
    window.addEventListener('hashchange', syncHash);
    apiCall<{ enabled: boolean }>('/test-mode')
      .then((r) => setTestMode(!!r.enabled))
      .catch(() => {});
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);

  const refreshLive = useCallback(async (forceHistory = false) => {
    const needHistory = forceHistory || Date.now() - historyFetchedAtRef.current >= 2000;
    const [nextState, nextHistory] = await Promise.all([
      apiCall<AirportState>('/state'),
      needHistory
        ? apiCall<HistoryEvent[]>('/events?limit=2000').then((rows) => {
            historyFetchedAtRef.current = Date.now();
            return rows;
          })
        : Promise.resolve(null),
    ]);
    if (Number.isFinite(nextState.server_time_ms)) {
      setServerOffset(nextState.server_time_ms - Date.now());
    }
    setState(nextState);
    setConnText(
      nextState.esp32_online
        ? 'ESP32 online'
        : nextState.mqtt_connected
          ? 'Waiting for ESP32'
          : 'Broker disconnected'
    );
    if (nextHistory) setHistory(nextHistory);
  }, []);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const start = Date.now();
      try {
        await refreshLive();
      } catch (err) {
        if (active) {
          setConnText(err instanceof Error ? err.message : 'Backend unreachable');
        }
      } finally {
        if (active) {
          timer = setTimeout(poll, Math.max(0, 500 - (Date.now() - start)));
        }
      }
    };
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [refreshLive]);

  const currentFlight = useMemo(() => flightFor(state, OVERVIEW_AIRCRAFT), [state]);
  const lastTurnaroundMs = useMemo(() => {
    const flightEvents = history.filter(
      (r) => r.category === 'flight' && (r.aircraft_id || 'airplane_001') === OVERVIEW_AIRCRAFT
    );
    return flightEvents.find((r) => r.type === 'takeoff')?.turnaround_ms || 0;
  }, [history]);

  const [timerText, setTimerText] = useState('—');
  useEffect(() => {
    const updateClock = () => {
      const now = Date.now();
      setClockText(`${formatStamp(now)} ${zoneLabel}`.trim());
      if (currentFlight || lastTurnaroundMs) {
        const started = currentFlight ? Date.parse(currentFlight.landed) : now;
        const s = Math.max(
          0,
          Math.floor((currentFlight ? now + serverOffset - started : lastTurnaroundMs) / 1000)
        );
        setTimerText(
          [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
            .map((n) => String(n).padStart(2, '0'))
            .join(':')
        );
      } else {
        setTimerText('—');
      }
    };
    updateClock();
    const id = setInterval(updateClock, 1000);
    return () => clearInterval(id);
  }, [currentFlight, lastTurnaroundMs, serverOffset, zoneLabel]);

  // Derived telemetry
  const model = state?.device || null;
  const fuelLevels = useMemo(
    () => (model?.silo_litres || [null, null, null, null]).map((n) => (n == null ? null : n / LITRES_PER_LEVEL)),
    [model]
  );
  const totalFuel = useMemo(() => {
    if (state?.total_litres != null) return state.total_litres;
    if (fuelLevels.every((v): v is number => v !== null)) {
      return fuelLevels.reduce((sum, lvl) => sum + lvl * LITRES_PER_LEVEL, 0);
    }
    return null;
  }, [state, fuelLevels]);

  const lowFuel = state ? state.low_fuel === true : totalFuel !== null && totalFuel <= LOW_FUEL_LIMIT;
  const unackAlerts = useMemo(
    () => (state?.terminal_monitor?.alerts || []).filter((a) => a.acknowledged == null),
    [state]
  );

  // Top alerts & siren
  const vehicleOnRunway =
    !!state?.esp32_online &&
    [state.takeoff_block_reason, state.runway_block_reason].some(
      (r) => shownBlockReason(r) === 'Runway obstructed'
    );
  const runwayObstructed = state?.runway === 'obstructed' || vehicleOnRunway;
  const takeoffReason =
    state?.esp32_online && state?.takeoff_allowed === false ? shownTakeoffReason(state) : '';
  const blockedTakeoff =
    takeoffReason &&
    !(runwayObstructed && /^(Runway obstructed|Car or truck detected on Runway)/i.test(takeoffReason))
      ? takeoffReason
      : '';

  const runwayTopAlert = runwayObstructed ? 'Runway obstructed' : '';
  const fuelTopAlert = lowFuel
    ? state?.esp32_online
      ? 'Low fuel · Refill tanks'
      : 'Last known fuel was low'
    : '';
  const takeoffTopAlert = blockedTakeoff
    ? 'No takeoff · ' +
      blockedTakeoff
        .replace(/^Takeoff blocked · 600 L or less remaining\. /i, 'No Enough Fuel for takeoff · ')
        .replace(/^Takeoff blocked · /i, '')
    : '';

  useEffect(() => {
    const activeCount =
      unackAlerts.length +
      (runwayTopAlert ? 1 : 0) +
      (lowFuel && state?.esp32_online ? 1 : 0) +
      (takeoffTopAlert ? 1 : 0);

    if (!alarmsArmed || activeCount === 0) {
      alarmStopRef.current?.();
      alarmStopRef.current = null;
      return;
    }
    if (alarmStopRef.current || !alarmCtxRef.current) return;

    const ctx = alarmCtxRef.current;
    const siren = ctx.createOscillator();
    const sweep = ctx.createOscillator();
    const depth = ctx.createGain();
    const volume = ctx.createGain();
    const at = ctx.currentTime;
    siren.type = 'square';
    siren.frequency.setValueAtTime(770, at);
    sweep.type = 'square';
    sweep.frequency.setValueAtTime(1, at);
    depth.gain.setValueAtTime(110, at);
    volume.gain.setValueAtTime(0.001, at);
    volume.gain.exponentialRampToValueAtTime(0.08, at + 0.05);
    sweep.connect(depth).connect(siren.frequency);
    siren.connect(volume).connect(ctx.destination);
    siren.start(at);
    sweep.start(at);

    alarmStopRef.current = () => {
      const end = ctx.currentTime;
      volume.gain.setValueAtTime(0.08, end);
      volume.gain.exponentialRampToValueAtTime(0.001, end + 0.05);
      siren.stop(end + 0.06);
      sweep.stop(end + 0.06);
    };
  }, [alarmsArmed, unackAlerts.length, runwayTopAlert, lowFuel, state?.esp32_online, takeoffTopAlert]);

  const toggleAlarms = async () => {
    setAlarmError('');
    try {
      if (alarmsArmed) {
        alarmsMutedRef.current = true;
        setAlarmsArmed(false);
      } else {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) throw new Error('Alarms are unavailable in this browser');
        if (!alarmCtxRef.current) alarmCtxRef.current = new AudioCtx();
        await alarmCtxRef.current.resume();
        alarmsMutedRef.current = false;
        setAlarmsArmed(true);
      }
      try {
        localStorage.setItem('airport-fuel-audio-muted', String(alarmsMutedRef.current));
      } catch {}
    } catch (err) {
      setAlarmError(err instanceof Error ? err.message : 'Alarm error');
    }
  };

  // Activity tracking for 10-minute idle stop
  useEffect(() => {
    const reportActivity = () => {
      const auto = state?.aircraft_auto;
      if (lastActivityRef.current === null) return;
      const idleMs = Math.floor(performance.now() - lastActivityRef.current);
      lastActivityRef.current = null;
      if (auto?.enabled && auto.idle_stop_enabled && idleMs < auto.idle_timeout_seconds * 1000) {
        apiCall('/aircraft-auto/activity', 'POST', { idle_ms: idleMs }).catch(() => {});
      }
    };
    const onActivity = (e: Event) => {
      const auto = state?.aircraft_auto;
      if (!e.isTrusted || !auto?.enabled || !auto.idle_stop_enabled) return;
      lastActivityRef.current = performance.now();
      if (activityTimerRef.current !== null) return;
      reportActivity();
      activityTimerRef.current = setTimeout(() => {
        activityTimerRef.current = null;
        reportActivity();
      }, 2000);
    };
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const;
    events.forEach((ev) => window.addEventListener(ev, onActivity, { passive: true, capture: true }));
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, onActivity, true));
    };
  }, [state?.aircraft_auto]);

  // Draw runway canvas
  const drawMap = useCallback(() => {
    if (view !== 'demo') return;
    const c = canvasRef.current;
    if (!c) return;
    const g = c.getContext('2d');
    if (!g) return;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (!w || !h) return;
    const d = window.devicePixelRatio || 1;
    c.width = w * d;
    c.height = h * d;
    g.scale((d * w) / 740, (d * h) / 275);
    g.fillStyle = '#0c161f';
    g.fillRect(0, 0, 740, 275);
    g.strokeStyle = '#1b2b36';
    g.lineWidth = 0.6;
    for (let x = 0; x < 740; x += 20) {
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, 275);
      g.stroke();
    }
    for (let y = 0; y < 275; y += 20) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(740, y);
      g.stroke();
    }
    g.save();
    g.translate(370, 138);
    g.rotate(-0.22);
    const line = (points: [number, number][], color: string, width: number) => {
      g.beginPath();
      points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.strokeStyle = color;
      g.lineWidth = width;
      g.stroke();
    };
    for (const x of [-200, -25, 150]) {
      line([[x, 28], [x + 42, 77], [x + 100, 77]], '#3f4f59', 23);
      line([[x, 28], [x + 42, 77], [x + 100, 77]], '#a29568', 1);
    }
    g.fillStyle = '#31414b';
    g.fillRect(-337, -35, 674, 70);
    g.strokeStyle = '#9db1ba';
    g.strokeRect(-332, -30, 664, 60);
    for (let x = -224; x < 230; x += 34) {
      g.fillStyle = '#d7e0df';
      g.fillRect(x, -1, 18, 2);
    }
    for (const x of [-320, 296]) {
      for (let y = -23; y <= 22; y += 9) g.fillRect(x, y, 24, 4);
    }
    for (let x = -330; x < 332; x += 18) {
      g.fillStyle = '#4ade80';
      g.fillRect(x, -39, 2, 2);
      g.fillRect(x, 37, 2, 2);
    }
    g.fillStyle = '#e4ecec';
    g.font = 'bold 19px Consolas, monospace';
    g.fillText('07', -282, 7);
    g.fillText('25', 255, 7);

    Object.keys(AIRCRAFT_NAMES).forEach((id, index) => {
      const standX = index === 0 ? -115 : 60;
      g.fillStyle = '#23343e';
      g.fillRect(standX - 40, 56, 80, 46);
      g.strokeStyle = '#607680';
      g.strokeRect(standX - 40, 56, 80, 46);
      g.fillStyle = '#abc3cd';
      g.font = '10px Consolas, monospace';
      g.fillText(id.slice(-3), standX - 36, 69);

      const flagged = unackAlerts.some((a) => a.aircraft === id);
      const pos = mapPosition(state, id);
      const onStand = pos === 'parked';
      const onRunway = pos === 'departed';
      if (!onStand && !onRunway && !flagged) return;

      g.save();
      g.translate(onRunway ? standX - 45 : standX + 7, onRunway ? 0 : onStand ? 79 : -75);
      g.fillStyle = flagged ? '#ffb52e' : '#e8eff0';
      if (onRunway || flagged) {
        g.font = 'bold 12px Consolas, monospace';
        g.fillText(id.slice(-3), 30, 4);
      }
      if (flagged) {
        g.shadowColor = '#ffb52e';
        g.shadowBlur = 10;
      }
      g.beginPath();
      [
        [25, 0], [8, -3], [-2, -18], [-7, -18], [-3, -3], [-16, -3],
        [-21, -8], [-24, -7], [-20, 0], [-24, 7], [-21, 8], [-16, 3],
        [-3, 3], [-7, 18], [-2, 18], [8, 3],
      ].forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath();
      g.fill();
      g.restore();
    });

    const carOn = model?.car_position == null ? null : model.car_position === 'on_runway';
    g.save();
    if (carOn == null) g.globalAlpha = 0;
    const cx = carOn ? 104 : 215;
    const cy = carOn ? 0 : 77;
    g.fillStyle = carOn ? '#ff6d00' : '#00e676';
    g.fillRect(cx - 10, cy - 5, 20, 10);
    g.fillStyle = '#181e28';
    g.fillRect(cx - 3, cy - 4, 7, 8);
    g.strokeStyle = carOn ? '#ff6d00' : '#00e676';
    g.strokeRect(cx - 16, cy - 12, 32, 24);
    g.restore();
    g.restore();

    g.font = '11px Consolas, monospace';
    g.fillStyle = '#abc3cd';
    g.fillText('N ↑', 18, 24);
  }, [view, state, model, unackAlerts]);

  useEffect(() => {
    drawMap();
    window.addEventListener('resize', drawMap);
    return () => window.removeEventListener('resize', drawMap);
  }, [drawMap]);

  // History records for charts & journal
  const records: ChartRecord[] = useMemo(() => {
    return history
      .filter((r) => r.category === 'flight' || r.category === 'fuel')
      .slice()
      .reverse()
      .map((r) => ({
        time: Date.parse(r.timestamp),
        type: r.category === 'fuel' ? 'Fuel change' : r.type === 'land' ? 'Landing' : 'Takeoff',
        aircraft: r.aircraft_name,
        silo: r.silo,
        before: r.before_litres,
        after: r.after_litres,
        total: r.total_remaining_litres,
        turnaroundMs: r.turnaround_ms ?? undefined,
      }));
  }, [history]);

  const baseline = useMemo(() => {
    const firstFuel = records.find((r) => r.type === 'Fuel change');
    return {
      time: records[0]?.time || Date.now(),
      total: firstFuel
        ? (firstFuel.total ?? 0) - (firstFuel.after ?? 0) + (firstFuel.before ?? 0)
        : totalFuel ?? 0,
    };
  }, [records, totalFuel]);

  const chartEnd = Math.max(baseline.time + 1000, Date.now(), records.at(-1)?.time || 0);

  const updateScrollButtons = useCallback(() => {
    const el = airChartRef.current;
    if (!el || !el.clientWidth) return;
    const end = el.scrollWidth - el.clientWidth;
    setCanScrollOlder(el.scrollLeft > 1);
    setCanScrollNewer(el.scrollLeft < end - 1);
  }, []);

  useEffect(() => {
    const el = airChartRef.current;
    if (!el || view !== 'demo') return;
    el.scrollLeft = followLatestRef.current ? el.scrollWidth : savedScrollLeftRef.current;
    updateScrollButtons();
  }, [records, view, updateScrollButtons]);

  // Commands & helpers
  const resourceLabel = (res: string) =>
    res.startsWith('tank_') ? `Tank ${res.slice(5)}` : res === 'car' ? 'Car' : AIRCRAFT_NAMES[res] || res;

  const resourceBusy = (res: string) => {
    const running = state?.active_operations || [];
    if (!state?.concurrent_operations) {
      const otherBusy = (r: string) => r === res || !res.startsWith('airplane_') || !r.startsWith('airplane_');
      return Object.keys(pendingResources).some(otherBusy) || running.some((op) => otherBusy(op.resource));
    }
    return Boolean(pendingResources[res]) || running.some((op) => op.resource === res);
  };

  const sendCommand = async (body: Record<string, unknown>) => {
    const res =
      body.action === 'set_fuel'
        ? `tank_${body.silo}`
        : body.action === 'set_car_position'
          ? 'car'
          : String(body.aircraft_id);
    if (resourceBusy(res)) return;
    if (body.action === 'takeoff' && state?.takeoff_allowed !== true) {
      setActionMessages((prev) => ({
        ...prev,
        [res]: shownTakeoffReason(state) || (state ? '' : 'Waiting for backend'),
      }));
      return;
    }
    const cid = uid();
    setPendingResources((prev) => ({ ...prev, [res]: cid }));
    setActionMessages((prev) => {
      const next = { ...prev };
      delete next[res];
      return next;
    });
    try {
      let result = await apiCall<{ command_id: string; status: string; detail?: string }>('/commands', 'POST', {
        ...body,
        command_id: cid,
      });
      let status = result.status || 'pending';
      if (status === 'queued') await refreshLive(true);
      for (let i = 0; i < 64 && ['pending', 'queued'].includes(status); i++) {
        await new Promise((r) => setTimeout(r, 850));
        result = await apiCall<{ command_id: string; status: string; detail?: string }>(`/commands/${cid}`);
        status = result.status;
      }
      setActionMessages((prev) => ({
        ...prev,
        [res]: status === 'applied' ? 'Completed.' : result.detail || `Command ${status}. Check device state.`,
      }));
    } catch (err) {
      setActionMessages((prev) => ({
        ...prev,
        [res]: err instanceof Error ? err.message : 'Command failed',
      }));
    } finally {
      await refreshLive(true).catch(() => {});
      setPendingResources((prev) => {
        const next = { ...prev };
        delete next[res];
        return next;
      });
    }
  };

  const handleSimulateMovement = async () => {
    setSimulationBusy(true);
    setMovementFeedback('Selecting an available aircraft…');
    try {
      const move = await apiCall<{ command_id: string; status: string; aircraft_id: string; action: string; detail?: string }>(
        '/simulate-movement',
        'POST',
        { command_id: uid() }
      );
      const label = `${AIRCRAFT_NAMES[move.aircraft_id]} · ${move.action === 'land' ? 'Landing' : 'Takeoff'}`;
      setMovementFeedback(move.status === 'queued' ? `${label} · ${move.detail}` : `${label} in progress…`);
      let result: { status: string; detail?: string } = move;
      for (let i = 0; i < 64 && ['pending', 'queued'].includes(result.status); i++) {
        await new Promise((r) => setTimeout(r, 850));
        result = await apiCall<{ status: string; detail?: string }>(`/commands/${move.command_id}`);
        if (result.status === 'pending') setMovementFeedback(`${label} in progress…`);
      }
      setMovementFeedback(
        label +
          (result.status === 'applied'
            ? ' confirmed.'
            : ` · ${result.detail || result.status}. Check model position.`)
      );
    } catch (err) {
      setMovementFeedback(err instanceof Error ? err.message : 'Simulation failed');
    } finally {
      await refreshLive(true).catch(() => {});
      setSimulationBusy(false);
    }
  };

  const requestAircraftAuto = async (body: Record<string, unknown>) => {
    if (autoPending || !state?.aircraft_auto) return;
    setAutoPending(true);
    setAutoError('');
    try {
      await apiCall('/aircraft-auto', 'POST', body);
      await refreshLive(true);
    } catch (err) {
      setAutoError(err instanceof Error ? err.message : 'Auto error');
    } finally {
      setAutoPending(false);
    }
  };

  const requestFuelDemo = async (body: Record<string, unknown>) => {
    if (fuelDemoPending) return;
    setFuelDemoPending(true);
    setFuelDemoError('');
    try {
      await apiCall('/fuel-demo', 'POST', body);
      await refreshLive(true);
    } catch (err) {
      setFuelDemoError(err instanceof Error ? err.message : 'Fuel demo error');
    } finally {
      setFuelDemoPending(false);
    }
  };

  const handleClearHistory = async () => {
    if (
      !window.confirm(
        'Permanently clear operations history? The latest tank levels, airplane positions and car position will be kept.'
      )
    )
      return;
    setHistoryClearing(true);
    setHistoryResult('Clearing history…');
    try {
      await apiCall('/history', 'DELETE');
      setHistory([]);
      await refreshLive(true);
      setHistoryResult('History cleared. Graphs refreshed.');
    } catch (err) {
      setHistoryResult(err instanceof Error ? err.message : 'Failed to clear history');
    } finally {
      setHistoryClearing(false);
    }
  };

  // Fuel manual block reason
  const fuelManualBlockReason = (() => {
    const demo = state?.fuel_demo;
    if (!demo?.manual_locked) return '';
    if (demo.manual_block_reason) return demo.manual_block_reason;
    if (state?.aircraft_auto?.enabled) {
      return `Aircraft Auto Simulation is using Takeoff fuel mode. ${demo.auto_refill ? 'Stop Auto and turn off Auto Refill' : 'Stop Auto'}, then set Fuel simulation to Off.`;
    }
    if (demo.refill_locked) return 'Wait for the refill to finish before changing tank levels.';
    if (demo.auto_refill) return 'Turn off Auto Refill, then set Fuel simulation to Off to change tank levels.';
    if (demo.mode === 'timed') return 'Timed fuel mode is controlling the tanks. Set Fuel simulation to Off to change tank levels.';
    if (demo.mode === 'takeoff') return 'Takeoff fuel mode manages fuel deductions. Set Fuel simulation to Off after any deduction finishes.';
    return demo.detail || 'Wait for the current fuel operation to finish before changing tank levels.';
  })();

  const actionStatusText = (() => {
    const map = new Map<string, string>(Object.entries(actionMessages));
    for (const r of Object.keys(pendingResources)) map.set(r, 'In progress…');
    for (const op of state?.active_operations || []) {
      map.set(op.resource, op.status === 'queued' ? op.detail || 'Queued' : 'In progress…');
    }
    return Array.from(map, ([r, m]) => `${resourceLabel(r)}: ${m}`).join(' | ');
  })();

  const carOn = model?.car_position == null ? null : model.car_position === 'on_runway';
  const carPosText = carOn == null ? 'Car position unknown' : carOn ? 'Car on runway' : 'Car off runway';
  const runwayStatusLabel =
    state?.runway === 'clear'
      ? '● Clear'
      : state?.runway === 'obstructed'
        ? '● Obstructed'
        : 'Camera offline / unknown';
  const runwayStatusClass =
    state?.runway === 'clear' ? 'chip good' : state?.runway === 'obstructed' ? 'chip warn' : 'chip';

  const recentEvents = history.slice(0, 3).map((r) => {
    const msg =
      r.category === 'flight'
        ? `${r.aircraft_name || 'Aircraft'} · ${r.type}`
        : r.category === 'runway'
          ? `Runway ${r.type}`
          : `Tank ${r.silo} · ${r.type} ${formatGal(r.amount_litres ?? 0)}`;
    return { id: r.id, time: Date.parse(r.timestamp), msg };
  });

  // Render SVG Charts cleanly in React
  const renderFlightsChart = () => {
    const flights = records.filter((r) => r.type !== 'Fuel change');
    const width = flights.length < 2 ? 490 : Math.max(720, 145 + flights.length * 86);
    const left = 80;
    const right = width - 15;
    const top = 20;
    const bottom = 134;
    const x = (t: number) => left + ((right - left) * (t - baseline.time)) / (chartEnd - baseline.time);
    const y = (n: number) => bottom - ((bottom - top) * n) / 3600;
    const lanes: number[] = [];

    const nodes = flights.map((r, i) => {
      const px = x(r.time);
      const py = y(r.type === 'Takeoff' ? 2700 : 900);
      const depart = r.type === 'Takeoff';
      const prev = flights[i - 1];
      const ms =
        r.turnaroundMs ??
        (depart && prev?.type === 'Landing' && prev.aircraft === r.aircraft ? r.time - prev.time : null);
      let duration = '';
      let labelEl: React.ReactNode = null;
      if (depart && ms != null && Number.isFinite(ms) && ms >= 0) {
        duration = formatDuration(ms);
        const half = duration.length * 3.6 + 4;
        const c = Math.min(right - half, Math.max(left + half, px));
        let lane = lanes.findIndex((edge) => edge < c - half);
        if (lane < 0) lane = lanes.length;
        lanes[lane] = c + half;
        const ty = py - 14 - lane * 16;
        labelEl = (
          <g key={`lbl-${i}`}>
            <line x1={px} y1={py - 6} x2={c} y2={ty + 3} stroke="#648273" />
            <text x={c} y={ty} textAnchor="middle" fill="#b3c4cf" fontSize="11">
              {duration}
            </text>
          </g>
        );
      }
      const detail = `${r.aircraft || 'Unassigned'} · ${r.type} · ${formatStamp(r.time)}${zoneLabel ? ' ' + zoneLabel : ''}${duration ? ' · Turnaround ' + duration : ''}`;
      return (
        <g key={`pt-${i}`}>
          {labelEl}
          <circle
            className="point"
            tabIndex={0}
            cx={px}
            cy={py}
            r={5}
            fill={depart ? '#4ade80' : '#f8fafc'}
            aria-label={detail}
            onPointerEnter={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              setTooltip({ text: detail, left: box.left + box.width / 2, top: box.top });
            }}
            onPointerLeave={() => setTooltip(null)}
            onFocus={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              setTooltip({ text: detail, left: box.left + box.width / 2, top: box.top });
            }}
            onBlur={() => setTooltip(null)}
          />
        </g>
      );
    });

    const extra = Math.max(0, (lanes.length - 2) * 16);
    const polyPoints = flights.map((r) => `${x(r.time)},${y(r.type === 'Takeoff' ? 2700 : 900)}`).join(' ');

    return (
      <svg
        style={flights.length >= 2 ? { minWidth: `${width}px` } : undefined}
        viewBox={`0 ${-extra} ${width} ${166 + extra}`}
        role="group"
        aria-label="Takeoff and landing timeline"
      >
        {[
          ['Takeoff', 2700],
          ['Landing', 900],
        ].map(([lbl, val]) => (
          <g key={String(lbl)}>
            <text x={left - 8} y={y(Number(val)) + 4} textAnchor="end" fill="#b3c4cf" fontSize="11">
              {lbl}
            </text>
            <line x1={left} y1={y(Number(val))} x2={right} y2={y(Number(val))} stroke="#2a3a46" />
          </g>
        ))}
        {!flights.length && (
          <text x={275} y={82} textAnchor="middle" fill="#8fa2b4" fontSize="12">
            Awaiting first aircraft movement
          </text>
        )}
        {flights.length > 1 && (
          <polyline points={polyPoints} fill="none" stroke="#8fc7db" strokeWidth="2.5" strokeLinejoin="round" />
        )}
        {nodes}
        <text x={left} y={157} fill="#8fa2b4" fontSize="11">
          {formatStamp(baseline.time)}
        </text>
        <text x={right} y={157} textAnchor="end" fill="#8fa2b4" fontSize="11">
          {formatStamp(chartEnd)}
        </text>
      </svg>
    );
  };

  const renderFuelChart = () => {
    const width = 490;
    const left = 80;
    const right = width - 15;
    const top = 20;
    const bottom = 134;
    const x = (t: number) => left + ((right - left) * (t - baseline.time)) / (chartEnd - baseline.time);
    const y = (n: number) => bottom - ((bottom - top) * n) / 3600;
    const changes = records.filter((r) => r.type === 'Fuel change');
    let d = `M ${left} ${y(baseline.total)}`;
    for (const row of changes) {
      d += ` H ${x(row.time)} V ${y(row.total ?? 0)}`;
    }
    d += ` H ${right}`;

    return (
      <svg viewBox={`0 0 ${width} 166`} role="group" aria-label="Total fuel history">
        {[
          [formatGal(3600), 3600],
          [formatGal(1500), 1500],
          ['0 gal', 0],
        ].map(([lbl, val]) => (
          <g key={String(lbl)}>
            <text x={left - 8} y={y(Number(val)) + 4} textAnchor="end" fill="#b3c4cf" fontSize="11">
              {lbl}
            </text>
            <line
              x1={left}
              y1={y(Number(val))}
              x2={right}
              y2={y(Number(val))}
              stroke={val === 1500 ? '#976e4c' : '#2a3a46'}
            />
          </g>
        ))}
        <path d={d} fill="none" stroke="#4ade80" strokeWidth="3" />
        {changes.map((row, i) => {
          const delta = (row.after ?? 0) - (row.before ?? 0);
          const action = `${delta > 0 ? 'Filled ' : 'Used '}${formatGal(Math.abs(delta))}`;
          const detail = `${action} · Tank ${row.silo} · ${formatStamp(row.time)} · ${toGallons(row.before ?? 0)} → ${formatGal(row.after ?? 0)} · Total ${formatGal(row.total ?? 0)}`;
          return (
            <circle
              key={`fpt-${i}`}
              className="point"
              tabIndex={0}
              cx={x(row.time)}
              cy={y(row.total ?? 0)}
              r={5}
              fill={delta > 0 ? '#00e676' : '#ff6d00'}
              aria-label={detail}
              onPointerEnter={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setTooltip({ text: detail, left: box.left + box.width / 2, top: box.top });
              }}
              onPointerLeave={() => setTooltip(null)}
              onFocus={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setTooltip({ text: detail, left: box.left + box.width / 2, top: box.top });
              }}
              onBlur={() => setTooltip(null)}
            />
          );
        })}
        <text x={left} y={157} fill="#8fa2b4" fontSize="11">
          {formatStamp(baseline.time)}
        </text>
        <text x={right} y={157} textAnchor="end" fill="#8fa2b4" fontSize="11">
          {formatStamp(chartEnd)}
        </text>
      </svg>
    );
  };

  const demo = state?.fuel_demo;
  const auto = state?.aircraft_auto;
  const online = !!state?.esp32_online;

  return (
    <>
      <header>
        <div className="brand">
          <span className="logo">✈</span> Apron Control
        </div>
        <nav aria-label="Dashboard views">
          <a
            href="#demo"
            aria-current={view === 'demo' ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              window.location.hash = '#demo';
              setView('demo');
            }}
          >
            Demo
          </a>
          <a
            href="#controls"
            aria-current={view === 'controls' ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              window.location.hash = '#controls';
              setView('controls');
            }}
          >
            Controls
          </a>
          <Link href="/airport_dubai/widgets.html">Widgets</Link>
        </nav>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            disabled={testModeBusy}
            onClick={async () => {
              setTestModeBusy(true);
              try {
                const res = await apiCall<{ enabled: boolean }>('/test-mode', 'POST', { enabled: !testMode });
                setTestMode(!!res.enabled);
                await refreshLive(true);
              } finally {
                setTestModeBusy(false);
              }
            }}
            style={
              testMode
                ? { background: '#4ade80', color: '#052e16', borderColor: '#4ade80', boxShadow: '0 0 12px rgba(74,222,128,0.35)', padding: '6px 12px', fontSize: 12.5 }
                : { padding: '6px 12px', fontSize: 12.5 }
            }
          >
            {testMode ? '● TEST ON' : '○ TEST OFF'}
          </button>
          <span className="chip">
            <i className={`dot${online ? '' : ' offline'}`} /> <span>{connText}</span>
          </span>
        </div>
      </header>

      {view === 'demo' ? (
        <main>
          <div className="heading">
            <div>
              <div className="kicker">Airport Dubai</div>
              <h1>Operations overview</h1>
            </div>
            <div className="clock">
              <time>{clockText}</time>
              <small>Local time</small>
            </div>
          </div>

          <div role="alert">
            {runwayTopAlert && <p className="movement-alert">{runwayTopAlert}</p>}
            {fuelTopAlert && <p className="movement-alert">{fuelTopAlert}</p>}
            {takeoffTopAlert && <p className="movement-alert">{takeoffTopAlert}</p>}
          </div>

          {unackAlerts.length > 0 && (
            <div role="alert">
              {unackAlerts.map((a) => {
                const detail =
                  a.kind === 'movement' ? '' : (a.simulated ? ' · ' : ' · Possible ') + a.kind;
                return (
                  <div className="movement-alert" key={a.id}>
                    <span>
                      Unauthorised aircraft movement · {a.terminal} · {AIRCRAFT_NAMES[a.aircraft] || a.aircraft}
                      {detail} · {new Date(a.started * 1000).toLocaleTimeString()}
                    </span>
                    <button
                      type="button"
                      disabled={!!ackBusy[a.id]}
                      onClick={async () => {
                        setAckBusy((prev) => ({ ...prev, [a.id]: true }));
                        try {
                          await apiCall('/terminal-alerts', 'POST', { action: 'acknowledge', id: a.id });
                          await refreshLive(true);
                        } finally {
                          setAckBusy((prev) => ({ ...prev, [a.id]: false }));
                        }
                      }}
                    >
                      Acknowledge
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="layout">
            <section className="glass">
              <div className="bar">
                <div>
                  <h2>Runway monitor</h2>
                  <p className="sub">Camera obstruction detection</p>
                </div>
                <span className={runwayStatusClass} role="status">
                  {runwayStatusLabel}
                </span>
              </div>
              <div className="map">
                <canvas
                  ref={canvasRef}
                  aria-label="Simulated top-down runway showing both aircraft stands and the service car"
                />
                <span className="tag">RWY 07 / 25</span>
              </div>
              <div className="actions">
                <span className="meta">
                  {Object.entries(AIRCRAFT_NAMES)
                    .map(([id, name]) => `${name} · ${mapPosition(state, id)}`)
                    .join(' | ')}
                </span>
                <span className="meta">{carPosText}</span>
              </div>
            </section>

            <div className="side">
              <section className="glass pad">
                <div className="section" style={{ margin: 0 }}>
                  <h2>Aircraft turnaround</h2>
                  <span className="chip">
                    {model?.aircraft_positions?.[OVERVIEW_AIRCRAFT]
                      ? model.aircraft_positions[OVERVIEW_AIRCRAFT] === 'parked'
                        ? 'Parked'
                        : 'Departed'
                      : 'Unknown'}
                  </span>
                </div>
                <p className="sub">{AIRCRAFT_NAMES[OVERVIEW_AIRCRAFT]}</p>
                <div className="flight">
                  <span>{timerText}</span> <small>{currentFlight ? 'ELAPSED' : 'LAST CYCLE'}</small>
                </div>
              </section>

              <section className="glass pad">
                <h2>Recent activity</h2>
                <div style={{ marginTop: 9 }} aria-live="polite">
                  {recentEvents.length === 0 ? (
                    <p className="sub">No recent events yet.</p>
                  ) : (
                    recentEvents.map((ev) => (
                      <div className="event" key={ev.id}>
                        <span>{ev.msg}</span>
                        <time>{formatStamp(ev.time)}</time>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          </div>

          {(model?.silo_litres?.some((v) => Number.isFinite(v)) || state?.total_litres != null) && (
            <div>
              <div className="section">
                <h2>Fuel inventory</h2>
                <span className="meta">4 TANKS · {toGallons(900)} GAL EACH</span>
              </div>
              <div className="glass actions" style={{ marginBottom: 14, flexWrap: 'wrap' }}>
                <div>
                  <span className="meta">Total remaining</span>{' '}
                  <strong>{totalFuel != null ? `${toGallons(totalFuel).toLocaleString('en-US')} / ${toGallons(3600).toLocaleString('en-US')} gal` : 'Unknown'}</strong>
                </div>
                <span className={totalFuel == null ? 'chip' : lowFuel ? 'chip warn' : 'chip good'}>
                  {totalFuel == null ? 'Fuel status unknown' : lowFuel ? 'Low fuel' : 'Fuel above threshold'}
                </span>
              </div>
              <div className="silos">
                {fuelLevels.map((n, i) => (
                  <section className="glass silo" key={i}>
                    <h3>Fuel tank {i + 1}</h3>
                    <div className="middle">
                      <div>
                        <div className="level">{n == null ? 'Unknown' : formatGal(n * LITRES_PER_LEVEL)}</div>
                        <div className="sub">{n != null ? LEVELS[n] : ''}</div>
                      </div>
                      <div className="tank">
                        {[1, 2, 3].map((k) => (
                          <i key={k} className={n != null && k <= n ? 'lit' : ''} />
                        ))}
                      </div>
                    </div>
                  </section>
                ))}
              </div>
            </div>
          )}

          <div className="section">
            <h2>Operations history</h2>
            <span className="meta">Timeline</span>
          </div>

          <div className="charts">
            <section className="glass pad">
              <h3>Aircraft movements</h3>
              <p className="sub">Aircraft turnaround time appears above each completed takeoff.</p>
              <div
                ref={airChartRef}
                className="chart-scroll"
                tabIndex={0}
                role="region"
                aria-label="Scrollable aircraft movement graph"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  savedScrollLeftRef.current = el.scrollLeft;
                  followLatestRef.current = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
                  setTooltip(null);
                  updateScrollButtons();
                }}
              >
                {renderFlightsChart()}
              </div>
              <div className="timelineNav">
                <button
                  type="button"
                  disabled={!canScrollOlder}
                  onClick={() => airChartRef.current?.scrollBy({ left: -airChartRef.current.clientWidth * 0.8, behavior: 'smooth' })}
                >
                  ← Earlier
                </button>
                <button
                  type="button"
                  disabled={!canScrollNewer}
                  onClick={() => airChartRef.current?.scrollBy({ left: airChartRef.current.clientWidth * 0.8, behavior: 'smooth' })}
                >
                  Later →
                </button>
              </div>
            </section>

            <section className="glass pad">
              <h3>Fuel remaining</h3>
              <p className="sub">Hover over a fuel change to see its amount and time.</p>
              <div>{renderFuelChart()}</div>
            </section>
          </div>

          {tooltip && (
            <div
              className="chart-tip"
              style={{
                left: Math.max(8, Math.min(window.innerWidth - 260, tooltip.left - 110)),
                top: Math.max(8, tooltip.top - 42),
              }}
            >
              {tooltip.text}
            </div>
          )}

          <section className="glass pad journal">
            <h3>Event log</h3>
            <div className="scroll-log">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Event</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {records.length === 0 ? (
                    <tr>
                      <td colSpan={3}>Aircraft movements and fuel changes will appear here.</td>
                    </tr>
                  ) : (
                    records
                      .slice()
                      .reverse()
                      .map((r, i) => (
                        <tr key={i}>
                          <td>{formatStamp(r.time)}</td>
                          <td>{r.type}</td>
                          <td>
                            {r.type === 'Fuel change'
                              ? `Tank ${r.silo} · ${toGallons(r.before ?? 0)} → ${formatGal(r.after ?? 0)} · Total ${formatGal(r.total ?? 0)}`
                              : `${r.aircraft || 'Unassigned'} · ${
                                  r.type === 'Landing'
                                    ? 'Turnaround started'
                                    : `Turnaround completed${
                                        Number.isFinite(r.turnaroundMs) ? ` (${formatDuration(r.turnaroundMs!)})` : ''
                                      }`
                                }`}
                          </td>
                        </tr>
                      ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </main>
      ) : (
        <main>
          <div className="heading">
            <div>
              <div className="kicker">Airport Dubai</div>
              <h1>Model controls</h1>
            </div>
            <div className="alarm-controls">
              <button
                type="button"
                className={`control${alarmsArmed ? ' alarm-armed' : ''}`}
                aria-pressed={alarmsArmed}
                onClick={toggleAlarms}
              >
                {alarmsArmed ? 'Disable alarms' : 'Enable alarms'}
              </button>
              {alarmError && <small className="warn">{alarmError}</small>}
            </div>
          </div>

          {!online && (
            <p role="status" className="chip warn" style={{ marginBottom: 12 }}>
              No incoming data from the ESP32.{state?.device ? ' Showing last known data.' : ' No saved readings available.'}
            </p>
          )}
          {actionStatusText && <p className="sub">{actionStatusText}</p>}

          <div className="controls-grid">
            {Object.entries(AIRCRAFT_NAMES).map(([id, name]) => {
              const flight = flightFor(state, id);
              const queued = state?.active_operations?.find((op) => op.resource === id && op.status === 'queued');
              const isAuto = !!auto?.enabled;
              const disabled =
                isAuto ||
                !online ||
                resourceBusy(id) ||
                (id === 'airplane_002' && !model?.aircraft_positions?.[id]) ||
                (flight ? state?.takeoff_allowed !== true : state?.landing_allowed === false);

              const hint = queued
                ? queued.detail
                : isAuto
                  ? 'Aircraft Auto Simulation is on. Stop Auto to use manual controls.'
                  : flight
                    ? shownTakeoffReason(state) ||
                      (state?.runway === 'unknown' ? 'Waiting for runway clearance' : 'Runway clear')
                    : shownBlockReason(state?.runway_block_reason);

              return (
                <section className="glass pad" key={id}>
                  <h2>{name}</h2>
                  {!flight && <p className="sub">No active flight</p>}
                  <p className="sub">Reported position: {mapPosition(state, id)}</p>
                  <button
                    type="button"
                    className="control"
                    disabled={disabled}
                    onClick={() =>
                      sendCommand({
                        action: flight ? 'takeoff' : 'land',
                        flight_id: flight ? flight.id : uid(),
                        aircraft_id: id,
                      })
                    }
                  >
                    {queued ? 'Queued' : flight ? 'Take off' : 'Land aircraft'}
                  </button>
                  {hint && <p className={`sub${isAuto || queued || (flight && shownTakeoffReason(state)) ? ' warn' : ''}`}>{hint}</p>}
                </section>
              );
            })}

            <section className="glass pad movement-tile">
              <h2>Runway obstruction simulation</h2>
              <p className="sub">{carPosText}</p>
              {state?.runway && state.runway !== 'clear' && (
                <p className="sub warn">
                  {state.runway === 'obstructed' ? 'Runway obstructed' : 'Camera data unavailable'}
                </p>
              )}
              <button
                type="button"
                className="control"
                disabled={!online || resourceBusy('car')}
                onClick={() => sendCommand({ action: 'set_car_position', position: carOn ? 'off_runway' : 'on_runway' })}
              >
                {carOn ? 'Remove car from runway' : 'Move car onto runway'}
              </button>
            </section>

            <section className="glass pad movement-tile">
              <h2>Unauthorised aircraft movement simulation</h2>
              <p className={`sub${auto?.enabled ? ' warn' : ''}`}>
                {auto?.enabled ? 'Aircraft Auto Simulation is on. Stop Auto to move a random airplane manually.' : movementFeedback}
              </p>
              <button
                type="button"
                className="control"
                disabled={!!auto?.enabled || simulationBusy || !online}
                onClick={handleSimulateMovement}
              >
                Move random airplane
              </button>
            </section>
          </div>

          <section className="glass pad settings-row">
            <div>
              <h2>Aircraft Auto Simulation</h2>
              <p className="sub">
                One random aircraft every 16 seconds. Each automatic move has a 20% chance of simulating an unauthorised movement.
              </p>
              <p className={`sub${auto?.enabled && state?.runway === 'obstructed' ? ' warn' : ''}`}>
                {autoError ||
                  (!auto
                    ? 'Waiting for backend'
                    : auto.enabled
                      ? (state?.runway === 'obstructed' ? 'Runway is obstructed' : auto.pause_reason) ||
                        `${auto.completed} automatic movements completed`
                      : auto.stopped_for_inactivity
                        ? 'Auto stopped after 10 minutes without dashboard activity.'
                        : demo?.mode === 'timed'
                          ? 'Stop timed fuel mode before starting Auto.'
                          : 'Starting Auto selects Takeoff fuel mode. Stop Auto to use manual aircraft controls.')}
              </p>
            </div>
            <span className="auto-count">
              {!auto ? 'Unavailable' : !auto.enabled ? 'Off' : auto.pause_reason ? 'Paused' : `Next in ${auto.next_seconds}s`}
            </span>
            <button
              type="button"
              className="control btn-secondary"
              aria-pressed={!!auto?.idle_stop_enabled}
              disabled={autoPending || typeof auto?.idle_stop_enabled !== 'boolean'}
              onClick={() => requestAircraftAuto({ idle_stop_enabled: !auto?.idle_stop_enabled })}
            >
              10-minute idle stop{typeof auto?.idle_stop_enabled === 'boolean' ? (auto.idle_stop_enabled ? ' on' : ' off') : ''}
            </button>
            <button
              type="button"
              className={`control${auto?.enabled ? ' alarm-armed' : ''}`}
              aria-pressed={!!auto?.enabled}
              disabled={autoPending || !auto || (!auto.enabled && (!online || demo?.mode === 'timed'))}
              onClick={() => requestAircraftAuto({ enabled: !auto?.enabled })}
            >
              {auto?.enabled ? 'Stop Auto' : 'Start Auto'}
            </button>
          </section>

          {state?.reviews && state.reviews.length > 0 && (
            <section className="glass pad" style={{ marginTop: 18 }}>
              <h2>Verify uncertain commands</h2>
              <p className="sub">
                These settle on their own from live ESP32 readings within about a minute. Confirm one now if you have checked the model.
              </p>
              {state.reviews.map((item) => (
                <div className="review-row" key={item.id}>
                  <span>
                    {item.resource} · {item.action} · requested {item.target} · reported{' '}
                    {item.actual ?? 'waiting for idle hardware'}
                  </span>
                  <button
                    type="button"
                    className="control"
                    disabled={item.actual == null}
                    onClick={async () => {
                      if (!window.confirm('Check the physical model. Confirm this reading without repeating the command?')) return;
                      await apiCall('/reconcile', 'POST', {
                        command_id: item.id,
                        actual: item.actual,
                        verified: true,
                      });
                      await refreshLive(true);
                    }}
                  >
                    {item.actual === item.target ? 'Confirm completed' : 'Confirm not completed'}
                  </button>
                </div>
              ))}
            </section>
          )}

          <section className="glass pad fuel-demo-panel">
            <h2>Fuel simulation</h2>
            <div className="fuel-demo-actions">
              <label htmlFor="fuelMode">Mode</label>
              <select
                id="fuelMode"
                value={demo?.mode || 'off'}
                disabled={
                  fuelDemoPending ||
                  !demo ||
                  demo.auto_refill ||
                  demo.refill_locked ||
                  !!auto?.enabled ||
                  ['awaiting_takeoff', 'deducting'].includes(demo.phase)
                }
                onChange={(e) => requestFuelDemo({ action: 'mode', mode: e.target.value })}
              >
                <option value="off">Off</option>
                <option value="timed">Timed</option>
                <option value="takeoff">Takeoff</option>
              </select>
              <button
                type="button"
                disabled={fuelDemoPending || !demo?.can_refill}
                onClick={() => requestFuelDemo({ action: 'refill' })}
              >
                Refill all
              </button>
              <button
                type="button"
                className={demo?.auto_refill ? 'control' : undefined}
                style={{ width: 'auto', margin: 0 }}
                aria-pressed={!!demo?.auto_refill}
                disabled={fuelDemoPending || !demo || demo.mode === 'timed'}
                onClick={() => requestFuelDemo({ action: 'auto_refill', enabled: !demo?.auto_refill })}
              >
                Auto Refill {demo?.auto_refill ? 'ON' : 'OFF'}
              </button>
              {demo?.can_retry && (
                <button type="button" disabled={fuelDemoPending || !online} onClick={() => requestFuelDemo({ action: 'retry' })}>
                  {demo.refill_locked ? 'Retry refill' : 'Retry deduction'}
                </button>
              )}
              {demo?.can_clear && (
                <button type="button" disabled={fuelDemoPending || !online} onClick={() => requestFuelDemo({ action: 'clear' })}>
                  Clear after checking
                </button>
              )}
            </div>
            <p className="sub">
              {demo?.refill_locked
                ? `${demo.refill_seconds != null ? `Refill starts in ${demo.refill_seconds}s · ` : ''}Takeoffs and Auto paused until all four tanks reach ${formatGal(900)}.`
                : demo?.mode === 'timed'
                  ? 'Stop timed fuel mode to enable Auto Refill.'
                  : 'Auto Refill selects Takeoff mode and waits 10 seconds at 159 gal or less.'}
            </p>
            <p className="sub">{fuelDemoError || demo?.detail || (demo ? FUEL_PHASES[demo.phase] : 'Waiting for backend')}</p>
            {lowFuel && <p className="warn">{online ? 'Low fuel · Refill tanks' : 'Last known fuel was low'}</p>}
          </section>

          <div className="section">
            <h2>Fuel levels</h2>
            <span className="meta">{formatGal(300)} per step</span>
          </div>
          {fuelManualBlockReason && <p className="sub warn" style={{ marginBottom: 12 }}>{fuelManualBlockReason}</p>}
          <div className="silos control-fuel">
            {fuelLevels.map((n, i) => (
              <section className="glass silo" key={i}>
                <label htmlFor={`input-${i}`}>Fuel tank {i + 1}</label>
                <select
                  id={`input-${i}`}
                  value={n == null ? '' : String(n)}
                  disabled={!online || !!fuelManualBlockReason || resourceBusy(`tank_${i + 1}`)}
                  onChange={(e) => {
                    const litres = Number(e.target.value) * LITRES_PER_LEVEL;
                    sendCommand({ action: 'set_fuel', silo: i + 1, litres });
                  }}
                >
                  {n == null && (
                    <option value="" disabled>
                      Unknown
                    </option>
                  )}
                  {LEVELS.map((label, k) => (
                    <option key={k} value={k}>
                      {label} · {formatGal(k * LITRES_PER_LEVEL)}
                    </option>
                  ))}
                </select>
              </section>
            ))}
          </div>

          <p className="sub" style={{ marginTop: 10 }}>
            {totalFuel != null ? `${toGallons(totalFuel).toLocaleString('en-US')} / ${toGallons(3600).toLocaleString('en-US')} gal` : 'Unknown'} remaining ·{' '}
            {totalFuel == null ? 'Fuel status unknown' : lowFuel ? 'Low fuel' : 'Fuel above threshold'}
          </p>

          <section className="glass pad settings-row">
            <div>
              <h2>Operations history</h2>
              <p className="sub">
                Clear past events and restart the graphs from the latest recorded tank levels and vehicle positions.
              </p>
              {historyResult && <p className="sub">{historyResult}</p>}
            </div>
            <button type="button" className="control" disabled={historyClearing} onClick={handleClearHistory}>
              Clear history
            </button>
          </section>
        </main>
      )}
    </>
  );
}

