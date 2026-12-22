'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import './story1b.css';
import { Icon } from './Icon';
import { AIRCRAFT_NAMES, AirportState, apiCall, uid } from '@/lib/airport';

export function StoryOneBWidget() {
  const params = useSearchParams();
  const isTestParam = params.get('test') === '1';
  const query = isTestParam ? '?test=1' : '';

  const [state, setState] = useState<AirportState | null>(null);
  const [simBusy, setSimBusy] = useState(false);
  const [autoBusy, setAutoBusy] = useState(false);
  const [ackBusy, setAckBusy] = useState<Record<number, boolean>>({});
  const [alarmsArmed, setAlarmsArmed] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; err?: boolean } | null>(null);

  const alarmCtxRef = useRef<AudioContext | null>(null);
  const alarmStopRef = useRef<(() => void) | null>(null);

  const refresh = useCallback(async () => {
    const next = await apiCall<AirportState>(`/state${query}`);
    setState(next);
  }, [query]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const start = Date.now();
      try {
        await refresh();
      } catch (err) {
        if (active) {
          setFeedback({ text: err instanceof Error ? err.message : 'Backend unavailable', err: true });
        }
      } finally {
        if (active) timer = setTimeout(poll, Math.max(0, 800 - (Date.now() - start)));
      }
    };
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [refresh]);

  const unackAlerts = useMemo(
    () => (state?.terminal_monitor?.alerts || []).filter((a) => a.acknowledged == null),
    [state]
  );

  const isSounding = alarmsArmed && unackAlerts.length > 0;

  useEffect(() => {
    if (!isSounding || !alarmCtxRef.current) {
      alarmStopRef.current?.();
      alarmStopRef.current = null;
      return;
    }
    if (alarmStopRef.current) return;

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
  }, [isSounding]);

  useEffect(() => {
    return () => {
      alarmStopRef.current?.();
      alarmStopRef.current = null;
    };
  }, []);

  const toggleAlarms = async () => {
    try {
      if (alarmsArmed) {
        setAlarmsArmed(false);
        return;
      }
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) throw new Error('Audio alarms unavailable in this browser');
      if (!alarmCtxRef.current) alarmCtxRef.current = new AudioCtx();
      await alarmCtxRef.current.resume();
      setAlarmsArmed(true);
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Alarm error', err: true });
    }
  };

  const triggerUnauthorized = async () => {
    if (simBusy || !state?.esp32_online) return;
    setSimBusy(true);
    setFeedback({ text: 'Moving a random aircraft without camera authorization…' });
    try {
      const move = await apiCall<{
        command_id: string;
        status: string;
        aircraft_id: string;
        action: string;
        detail?: string;
      }>(`/simulate-movement${query}`, 'POST', { command_id: uid() });
      const label = `${AIRCRAFT_NAMES[move.aircraft_id] || move.aircraft_id} · ${move.action === 'land' ? 'Landing' : 'Takeoff'}`;
      let res: { status: string; detail?: string } = move;
      for (let i = 0; i < 64 && ['pending', 'queued'].includes(res.status); i++) {
        await new Promise((r) => setTimeout(r, 850));
        res = await apiCall<{ status: string; detail?: string }>(`/commands/${move.command_id}${query}`);
      }
      setFeedback({
        text:
          res.status === 'applied'
            ? `${label} completed — unauthorized movement alert triggered.`
            : `${label} · ${res.detail || res.status}`,
        err: res.status !== 'applied',
      });
      await refresh();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Simulation failed', err: true });
    } finally {
      setSimBusy(false);
    }
  };

  const acknowledgeAlert = async (id: number) => {
    setAckBusy((prev) => ({ ...prev, [id]: true }));
    try {
      await apiCall(`/terminal-alerts${query}`, 'POST', { action: 'acknowledge', id });
      await refresh();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Acknowledge failed', err: true });
    } finally {
      setAckBusy((prev) => ({ ...prev, [id]: false }));
    }
  };

  const toggleAuto = async () => {
    if (autoBusy || !state?.aircraft_auto) return;
    setAutoBusy(true);
    try {
      await apiCall(`/aircraft-auto${query}`, 'POST', { enabled: !state.aircraft_auto.enabled });
      await refresh();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Auto toggle failed', err: true });
    } finally {
      setAutoBusy(false);
    }
  };

  const online = !!state?.esp32_online;
  const auto = state?.aircraft_auto;
  const autoOn = !!auto?.enabled;

  return (
    <div className="s1b-shell w-shell">
      <section className="s1b-card">
        {/* Header with yellow ENABLE ALARMS button */}
        <header className="s1b-header">
          <h1 className="s1b-title">Unauthorized Flight Detection</h1>

          <div className="s1b-header-actions">
            <span className={`s1b-pill${online ? ' is-online' : ' is-warn'}`}>
              <i className={`s1b-dot${online ? ' online' : ''}`} />
              {online ? (state?.esp32_broker === 'test-mode' ? 'Test Mode' : 'ESP32 Online') : 'Offline'}
            </span>
            <button
              type="button"
              className={`s1b-btn-alarm${isSounding ? ' is-sounding' : alarmsArmed ? ' is-armed' : ''}`}
              aria-pressed={alarmsArmed}
              onClick={toggleAlarms}
            >
              <Icon name="alert" />
              {isSounding ? 'ALARM ACTIVE · MUTE' : alarmsArmed ? 'ALARMS ON' : 'ENABLE ALARMS'}
            </button>
          </div>
        </header>

        {/* Active Alert Banner(s) */}
        <div className="s1b-alerts" role="alert">
          {unackAlerts.length === 0 ? (
            <div className="s1b-alert-ok">
              <Icon name="check" />
              <span>All terminals secure · No active unauthorized movement</span>
            </div>
          ) : (
            unackAlerts.map((a) => {
              const detail =
                a.kind === 'movement' ? '' : (a.simulated ? ' · ' : ' · Possible ') + a.kind;
              return (
                <div className="s1b-alert-row" key={a.id}>
                  <div className="s1b-alert-left">
                    <span className="s1b-alert-icon">
                      <Icon name="alert" />
                    </span>
                    <div>
                      <div className="s1b-alert-title">
                        Unauthorised movement · {AIRCRAFT_NAMES[a.aircraft] || a.aircraft}
                      </div>
                      <div className="s1b-alert-meta">
                        {a.terminal}
                        {detail} · {new Date(a.started * 1000).toLocaleTimeString()}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="s1b-btn-ack"
                    disabled={!!ackBusy[a.id]}
                    onClick={() => acknowledgeAlert(a.id)}
                  >
                    Acknowledge
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Main Card: MOVE RANDOM AIRPLANE */}
        <div className="s1b-sim-card">
          <div className="s1b-sim-title">Unauthorised Aircraft Movement Simulation</div>
          <button
            type="button"
            className="s1b-btn-move"
            disabled={autoOn || simBusy || !online}
            onClick={triggerUnauthorized}
          >
            <Icon name="aircraft" />
            {simBusy ? 'MOVING…' : 'MOVE RANDOM AIRPLANE'}
          </button>
        </div>

        {/* Auto Simulation Strip highlighting 20% chance */}
        <div className="s1b-auto-bar">
          <div className="s1b-auto-title">
            <span>Aircraft Auto Simulation</span>
            <span className="s1b-chance-badge">20% UNAUTHORIZED CHANCE</span>
          </div>
          <div className="s1b-auto-actions">
            <span className="s1b-countdown">
              {!auto ? 'N/A' : !autoOn ? 'OFF' : auto.pause_reason ? 'PAUSED' : `NEXT ${auto.next_seconds ?? '—'}S`}
            </span>
            <button
              type="button"
              className={`s1b-btn-auto${autoOn ? ' is-running' : ''}`}
              disabled={autoBusy || !auto || (!autoOn && (!online || state?.fuel_demo?.mode === 'timed'))}
              onClick={toggleAuto}
            >
              {autoOn ? 'STOP AUTO' : 'START AUTO'}
            </button>
          </div>
        </div>

        {feedback && <div className={`s1b-feedback${feedback.err ? ' is-err' : ''}`}>{feedback.text}</div>}
      </section>
    </div>
  );
}

