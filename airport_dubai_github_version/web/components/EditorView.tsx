'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import './editor.css';
import { DEFAULT_UI_CONFIG, applyUiConfig, sanitizeUiConfig, type UiConfig } from '@/lib/uiConfig';

const PREVIEWS = [
  { key: 'story1b', label: 'Story 1B', url: '/airport_dubai/story1b.html?test=1' },
  { key: 'story1', label: 'Story 1', url: '/airport_dubai/story1.html?test=1' },
  { key: 'tanks', label: 'All Tanks', url: '/airport_dubai/tanks.html?test=1' },
  { key: 'silo1', label: 'Tank 1', url: '/airport_dubai/widget.html?id=silo_1&test=1' },
  { key: 'car', label: 'Runway Car', url: '/airport_dubai/widget.html?id=car&test=1' },
];

type SliderSpec = {
  key: keyof UiConfig;
  label: string;
  min: number;
  max: number;
  unit: string;
};

const GROUPS: Array<{ title: string; items: SliderSpec[] }> = [
  {
    title: 'Card Widths',
    items: [
      { key: 's1bWidth', label: 'Story 1B Width', min: 340, max: 1000, unit: 'px' },
      { key: 's1Width', label: 'Story 1 Width', min: 360, max: 1000, unit: 'px' },
      { key: 'tanksWidth', label: 'All Tanks Width', min: 360, max: 1000, unit: 'px' },
      { key: 'widgetWidth', label: 'Single Widget Width', min: 240, max: 700, unit: 'px' },
    ],
  },
  {
    title: 'Spacing & Corners',
    items: [
      { key: 'cardPadding', label: 'Card Padding', min: 8, max: 36, unit: 'px' },
      { key: 'borderRadius', label: 'Corner Radius', min: 0, max: 32, unit: 'px' },
    ],
  },
  {
    title: 'Text & Buttons',
    items: [
      { key: 'titleSize', label: 'Title Size', min: 12, max: 34, unit: 'px' },
      { key: 'valueSize', label: 'Value / Timer Size', min: 18, max: 60, unit: 'px' },
      { key: 'labelSize', label: 'Label Size', min: 9, max: 22, unit: 'px' },
      { key: 'buttonHeight', label: 'Button Height', min: 28, max: 68, unit: 'px' },
      { key: 'buttonTextSize', label: 'Button Text', min: 10, max: 22, unit: 'px' },
    ],
  },
  {
    title: 'Glass & Transparency',
    items: [
      { key: 'bgOpacity', label: 'Card Opacity', min: 0, max: 100, unit: '%' },
      { key: 'blurStrength', label: 'Blur Strength', min: 0, max: 28, unit: 'px' },
    ],
  },
];

export function EditorView() {
  const [cfg, setCfg] = useState<UiConfig>(DEFAULT_UI_CONFIG);
  const [activePreview, setActivePreview] = useState(PREVIEWS[0]);
  const [bgMode, setBgMode] = useState<'dark' | 'tank' | 'light'>('dark');
  const [status, setStatus] = useState('');
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const pushToIframe = (next: UiConfig) => {
    try {
      iframeRef.current?.contentWindow?.postMessage({ type: 'airport-ui-config', config: next }, '*');
    } catch {}
  };

  useEffect(() => {
    fetch('/airport_dubai/api/v1/ui-config', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) {
          const clean = sanitizeUiConfig(data as Partial<UiConfig>);
          setCfg(clean);
          applyUiConfig(clean);
          pushToIframe(clean);
        }
      })
      .catch(() => {});
  }, []);

  const updateKey = (key: keyof UiConfig, val: number) => {
    setCfg((prev) => {
      const next = { ...prev, [key]: val };
      applyUiConfig(next);
      pushToIframe(next);
      return next;
    });
  };

  const handleSave = async () => {
    setStatus('Saving…');
    try {
      localStorage.setItem('airport-ui-config', JSON.stringify(cfg));
      const res = await fetch('/airport_dubai/api/v1/ui-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cfg),
      });
      if (!res.ok) throw new Error('Save failed');
      setStatus('Saved & applied to all widgets');
      setTimeout(() => setStatus(''), 2500);
    } catch {
      setStatus('Error saving config');
    }
  };

  const handleReset = async () => {
    setCfg(DEFAULT_UI_CONFIG);
    applyUiConfig(DEFAULT_UI_CONFIG);
    pushToIframe(DEFAULT_UI_CONFIG);
    try {
      localStorage.removeItem('airport-ui-config');
      await fetch('/airport_dubai/api/v1/ui-config', { method: 'DELETE' });
    } catch {}
    setStatus('Reset to defaults');
    setTimeout(() => setStatus(''), 2000);
  };

  const handleCopyUrl = async () => {
    const full = `${window.location.origin}${activePreview.url.replace('?test=1', '').replace('&test=1', '')}`;
    try {
      await navigator.clipboard.writeText(full);
      setStatus('Copied URL');
      setTimeout(() => setStatus(''), 1800);
    } catch {}
  };

  return (
    <div className="ed-shell">
      <aside className="ed-sidebar">
        <div className="ed-side-head">
          <h1>UI Size Editor</h1>
          <Link className="ed-back" href="/airport_dubai/widgets.html">
            ← Studio
          </Link>
        </div>

        <div className="ed-controls">
          {GROUPS.map((group) => (
            <div className="ed-group" key={group.title}>
              <div className="ed-group-title">{group.title}</div>
              {group.items.map((item) => (
                <label className="ed-slider-row" key={item.key}>
                  <span className="ed-slider-top">
                    <span>{item.label}</span>
                    <span className="ed-val">
                      {cfg[item.key]}
                      {item.unit}
                    </span>
                  </span>
                  <input
                    className="ed-range"
                    type="range"
                    min={item.min}
                    max={item.max}
                    value={cfg[item.key]}
                    onChange={(e) => updateKey(item.key, Number(e.target.value))}
                  />
                </label>
              ))}
            </div>
          ))}
        </div>

        <div className="ed-actions">
          <button type="button" className="ed-btn-save" onClick={handleSave}>
            Save &amp; Apply Globally
          </button>
          <div className="ed-btn-row">
            <button type="button" className="ed-btn-sec" onClick={handleReset}>
              Reset
            </button>
            <button type="button" className="ed-btn-sec" onClick={handleCopyUrl}>
              Copy URL
            </button>
          </div>
          {status && <div className="ed-toast">{status}</div>}
        </div>
      </aside>

      <section className="ed-stage">
        <div className="ed-topbar">
          <div className="ed-tabs">
            {PREVIEWS.map((p) => (
              <button
                key={p.key}
                type="button"
                className={`ed-tab${activePreview.key === p.key ? ' is-active' : ''}`}
                onClick={() => setActivePreview(p)}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="ed-tabs">
            <button
              type="button"
              className={`ed-tab${bgMode === 'dark' ? ' is-active' : ''}`}
              onClick={() => setBgMode('dark')}
            >
              Dark
            </button>
            <button
              type="button"
              className={`ed-tab${bgMode === 'tank' ? ' is-active' : ''}`}
              onClick={() => setBgMode('tank')}
            >
              Yellow Tank
            </button>
            <button
              type="button"
              className={`ed-tab${bgMode === 'light' ? ' is-active' : ''}`}
              onClick={() => setBgMode('light')}
            >
              Light
            </button>
          </div>
        </div>

        <div className={`ed-canvas${bgMode === 'tank' ? ' bg-tank' : bgMode === 'light' ? ' bg-light' : ''}`}>
          <iframe
            ref={iframeRef}
            className="ed-iframe"
            src={activePreview.url}
            title={activePreview.label}
            onLoad={() => pushToIframe(cfg)}
          />
        </div>
      </section>
    </div>
  );
}

