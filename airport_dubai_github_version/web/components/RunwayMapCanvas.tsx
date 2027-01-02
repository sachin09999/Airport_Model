'use client';

import React, { useEffect, useRef } from 'react';
import { AIRCRAFT_NAMES, AirportState, mapPosition } from '@/lib/airport';

export function RunwayMapCanvas({
  state,
  transparent = false,
  className = '',
}: {
  state: AirportState | null;
  transparent?: boolean;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const draw = () => {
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
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, c.width, c.height);
      g.scale((d * w) / 740, (d * h) / 275);

      if (!transparent) {
        g.fillStyle = '#0c161f';
        g.fillRect(0, 0, 740, 275);
      } else {
        g.fillStyle = 'rgba(8, 14, 22, 0.35)';
        g.fillRect(0, 0, 740, 275);
      }

      g.strokeStyle = transparent ? 'rgba(255,255,255,0.06)' : '#1b2b36';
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
      g.strokeStyle = state?.runway === 'obstructed' ? '#f87171' : '#9db1ba';
      g.lineWidth = state?.runway === 'obstructed' ? 2 : 1;
      g.strokeRect(-332, -30, 664, 60);

      for (let x = -224; x < 230; x += 34) {
        g.fillStyle = '#d7e0df';
        g.fillRect(x, -1, 18, 2);
      }
      for (const x of [-320, 296]) {
        for (let y = -23; y <= 22; y += 9) g.fillRect(x, y, 24, 4);
      }
      const edgeColor = state?.runway === 'obstructed' ? '#f87171' : '#4ade80';
      for (let x = -330; x < 332; x += 18) {
        g.fillStyle = edgeColor;
        g.fillRect(x, -39, 2.5, 2.5);
        g.fillRect(x, 37, 2.5, 2.5);
      }

      g.fillStyle = '#e4ecec';
      g.font = 'bold 19px Consolas, monospace';
      g.fillText('07', -282, 7);
      g.fillText('25', 255, 7);

      const unackAlerts = (state?.terminal_monitor?.alerts || []).filter((a) => !a.acknowledged);
      Object.keys(AIRCRAFT_NAMES).forEach((id, index) => {
        const standX = index === 0 ? -115 : 60;
        g.fillStyle = '#23343e';
        g.fillRect(standX - 40, 56, 80, 46);
        g.strokeStyle = '#607680';
        g.lineWidth = 1;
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

      const carOn = state?.device?.car_position == null ? null : state.device.car_position === 'on_runway';
      if (carOn != null) {
        g.save();
        const cx = carOn ? 104 : 215;
        const cy = carOn ? 0 : 77;
        g.fillStyle = carOn ? '#ff6d00' : '#00e676';
        g.fillRect(cx - 10, cy - 5, 20, 10);
        g.fillStyle = '#181e28';
        g.fillRect(cx - 3, cy - 4, 7, 8);
        g.strokeStyle = carOn ? '#ff6d00' : '#00e676';
        g.lineWidth = 2;
        g.strokeRect(cx - 16, cy - 12, 32, 24);
        g.restore();
      }
      g.restore();

      g.fillStyle = '#94a3b8';
      g.font = 'bold 11px Consolas, monospace';
      g.fillText('N ↑', 16, 22);
    };

    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [state, transparent]);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={{ width: '100%', height: '100%', display: 'block' }}
      aria-label="Top-down runway monitor showing both aircraft stands and the service car"
    />
  );
}
