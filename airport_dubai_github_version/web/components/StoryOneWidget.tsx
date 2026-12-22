'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import './story1.css';
import { Icon } from './Icon';
import {
  AIRCRAFT_NAMES,
  AirportState,
  HistoryEvent,
  apiCall,
  flightFor,
  mapPosition,
  uid,
} from '@/lib/airport';

function formatTimer(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

export function StoryOneWidget() {
  const params = useSearchParams();
  const isTestParam = params.get('test') === '1';
  const stateQuery = isTestParam ? '?test=1' : '';
  const histQuery = isTestParam ? '?limit=200&test=1' : '?limit=200';
  const cmdQuery = isTestParam ? '?test=1' : '';

  const [state, setState] = useState<AirportState | null>(null);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [serverOffset, setServerOffset] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [autoBusy, setAutoBusy] = useState(false);
  const [clearBusy, setClearBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; err?: boolean } | null>(null);

  const refresh = useCallback(async (forceHist = false) => {
    const [nextState, nextHist] = await Promise.all([
      apiCall<AirportState>(`/state${stateQuery}`),
      forceHist ? apiCall<HistoryEvent[]>(`/events${histQuery}`) : Promise.resolve(null),
    ]);
    if (Number.isFinite(nextState.server_time_ms)) {
      setServerOffset(nextState.server_time_ms - Date.now());
    }
    setState(nextState);
    if (nextHist) setHistory(nextHist);
  }, [stateQuery, histQuery]);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let lastHist = 0;

    const poll = async () => {
      const start = Date.now();
      try {
        const needHist = Date.now() - lastHist >= 2000;
        await refresh(needHist);
        if (needHist) lastHist = Date.now();
      } catch (err) {
        if (active) {
          setFeedback({ text: err instanceof Error ? err.message : 'Backend unavailable', err: true });
        }
      } finally {
        if (active) timer = setTimeout(poll, Math.max(0, 900 - (Date.now() - start)));
      }
    };
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [refresh]);

  const sendPlaneCommand = async (aid: string) => {
    if (pending[aid] || !state) return;
    const flight = flightFor(state, aid);
    const action = flight ? 'takeoff' : 'land';
    const cid = uid();
    setPending((p) => ({ ...p, [aid]: true }));
    setFeedback({ text: `${AIRCRAFT_NAMES[aid]} · ${action === 'land' ? 'Landing' : 'Takeoff'} sent…` });
    try {
      let res = await apiCall<{ status: string; detail?: string }>(`/commands${cmdQuery}`, 'POST', {
        command_id: cid,
        action,
        flight_id: flight ? flight.id : uid(),
        aircraft_id: aid,
      });
      let status = res.status || 'pending';
      for (let i = 0; i < 64 && ['pending', 'queued'].includes(status); i++) {
        await new Promise((r) => setTimeout(r, 850));
        res = await apiCall<{ status: string; detail?: string }>(`/commands/${cid}${cmdQuery}`);
        status = res.status;
      }
      setFeedback({
        text:
          status === 'applied'
            ? `${AIRCRAFT_NAMES[aid]} · ${action === 'land' ? 'Landed — turnaround timer started.' : 'Taken off — turnaround cycle complete.'}`
            : res.detail || `Command ${status}`,
        err: status !== 'applied',
      });
      await refresh(true);
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Command failed', err: true });
    } finally {
      setPending((p) => ({ ...p, [aid]: false }));
    }
  };

  const toggleAuto = async (body: Record<string, unknown>) => {
    if (autoBusy || !state?.aircraft_auto) return;
    setAutoBusy(true);
    try {
      await apiCall(`/aircraft-auto${cmdQuery}`, 'POST', body);
      await refresh(true);
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Auto update failed', err: true });
    } finally {
      setAutoBusy(false);
    }
  };

  const clearHistory = async () => {
    if (!window.confirm('Clear operations history and reset graphs? Current aircraft and tank positions stay intact.')) {
      return;
    }
    setClearBusy(true);
    setFeedback({ text: 'Clearing history…' });
    try {
      await apiCall(`/history${cmdQuery}`, 'DELETE');
      setHistory([]);
      await refresh(true);
      setFeedback({ text: 'History cleared — clean graphs ready for recording.' });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Failed to clear history', err: true });
    } finally {
      setClearBusy(false);
    }
  };

  const online = !!state?.esp32_online;
  const auto = state?.aircraft_auto;
  const autoOn = !!auto?.enabled;
  const idleOn = !!auto?.idle_stop_enabled;

  return (
    <div className="s1-shell w-shell">
      <section className="s1-card">
        {/* Header */}
        <header className="s1-header">
          <h1 className="s1-title">Aircraft Turnaround Time</h1>
          <div className="s1-header-right">
            <span className={`s1-pill${online ? ' is-online' : ' is-warn'}`}>
              <i className={`s1-dot${online ? ' online' : ''}`} />
              {online ? (state?.esp32_broker === 'test-mode' ? 'Test Mode' : 'ESP32 Online') : 'Offline'}
            </span>
          </div>
        </header>

        {/* Row 1: AIRPLANE 001 & AIRPLANE 002 */}
        <div className="s1-aircraft-grid">
          {Object.entries(AIRCRAFT_NAMES).map(([aid, name]) => {
            const pos = mapPosition(state, aid);
            const flight = flightFor(state, aid);
            const activeOp = state?.active_operations?.find((op) => op.resource === aid);
            const moving = Boolean(pending[aid] || (activeOp && activeOp.status !== 'queued'));
            const lastMs =
              history.find(
                (r) =>
                  r.category === 'flight' &&
                  (r.aircraft_id || 'airplane_001') === aid &&
                  r.type === 'takeoff'
              )?.turnaround_ms ?? null;
            const elapsedMs = flight ? nowMs + serverOffset - Date.parse(flight.landed) : lastMs;
            const isParked = pos === 'parked';
            const cardCls = moving ? 'is-moving' : isParked ? 'is-parked' : pos === 'departed' ? 'is-departed' : '';
            const badgeText = moving ? 'MOVING' : isParked ? 'PARKED' : pos === 'departed' ? 'DEPARTED' : 'UNKNOWN';

            const disabled =
              autoOn ||
              !online ||
              moving ||
              (aid === 'airplane_002' && !state?.device?.aircraft_positions?.[aid]) ||
              (flight ? state?.takeoff_allowed !== true : state?.landing_allowed === false);

            return (
              <div className={`s1-plane-card ${cardCls}`} key={aid}>
                <div className="s1-plane-head">
                  <div className="s1-plane-name">
                    <span className="s1-plane-icon">
                      <Icon name={isParked ? 'land' : pos === 'departed' ? 'takeoff' : 'aircraft'} />
                    </span>
                    <span>{name}</span>
                  </div>
                  <span className={`s1-status-badge ${cardCls}`}>{badgeText}</span>
                </div>

                <div className="s1-timer-box">
                  <span className="s1-timer-label">{flight ? 'ACTIVE TIMER' : 'LAST CYCLE'}</span>
                  <span className="s1-timer-val">{formatTimer(elapsedMs)}</span>
                </div>

                <button
                  type="button"
                  className={`s1-btn ${flight ? 's1-btn-takeoff' : 's1-btn-land'}`}
                  disabled={disabled}
                  onClick={() => sendPlaneCommand(aid)}
                >
                  <Icon name={flight ? 'takeoff' : 'land'} />
                  {activeOp?.status === 'queued' ? 'QUEUED' : flight ? 'TAKE OFF' : 'LAND AIRCRAFT'}
                </button>
              </div>
            );
          })}
        </div>

        {/* Row 2: AIRCRAFT AUTO SIMULATION */}
        <div className="s1-auto-card">
          <div className="s1-auto-title">Aircraft Auto Simulation</div>

          <div className="s1-auto-controls">
            <span className={`s1-countdown${autoOn && !auto?.pause_reason ? ' is-running' : ''}`}>
              {!auto ? 'N/A' : !autoOn ? 'OFF' : auto.pause_reason ? 'PAUSED' : `NEXT ${auto.next_seconds ?? '—'}S`}
            </span>
            <button
              type="button"
              className={`s1-btn s1-btn-toggle${idleOn ? ' is-on' : ''}`}
              disabled={autoBusy || typeof auto?.idle_stop_enabled !== 'boolean'}
              onClick={() => toggleAuto({ idle_stop_enabled: !idleOn })}
            >
              10-MIN IDLE STOP {idleOn ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              className={`s1-btn s1-btn-auto${autoOn ? ' is-running' : ''}`}
              disabled={autoBusy || !auto || (!autoOn && (!online || state?.fuel_demo?.mode === 'timed'))}
              onClick={() => toggleAuto({ enabled: !autoOn })}
            >
              {autoOn ? 'STOP AUTO' : 'START AUTO'}
            </button>
          </div>
        </div>

        {/* Row 3: OPERATIONS HISTORY -> CLEAR HISTORY */}
        <div className="s1-history-bar">
          <span className="s1-history-title">Operations History · {history.length} events</span>
          <button
            type="button"
            className="s1-btn s1-btn-clear"
            disabled={clearBusy}
            onClick={clearHistory}
          >
            {clearBusy ? 'CLEARING…' : 'CLEAR HISTORY'}
          </button>
        </div>

        {feedback && <div className={`s1-toast${feedback.err ? ' is-err' : ''}`}>{feedback.text}</div>}
      </section>
    </div>
  );
}

