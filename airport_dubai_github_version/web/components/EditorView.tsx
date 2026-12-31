'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import './editor.css';
import { DEFAULT_UI_CONFIG, applyUiConfig, sanitizeUiConfig, type UiConfig } from '@/lib/uiConfig';

type PreviewItem = { key: string; label: string; url: string };
type StoryGroup = { id: string; label: string; items: PreviewItem[] };

const STORY_GROUPS: StoryGroup[] = [
  {
    id: 'overview',
    label: 'Overview / HUD',
    items: [
      { key: 'hud', label: 'AR HUD', url: '/airport_dubai/hud?transparent=1' },
      { key: 'dashboard', label: 'Full Dashboard', url: '/airport_dubai' },
      { key: 'connection_status', label: 'Connection', url: '/airport_dubai/widget.html?id=connection_status&test=1' },
    ],
  },
  {
    id: 'story1',
    label: 'Story 1 · Turnaround',
    items: [
      { key: 'story1', label: 'Story 1 Panel', url: '/airport_dubai/story1.html?test=1' },
      { key: 'turnaround_time', label: 'Turnaround Timer', url: '/airport_dubai/widget.html?id=turnaround_time&test=1' },
      { key: 'aircraft_movements', label: 'Movements Graph', url: '/airport_dubai/widget.html?id=aircraft_movements&test=1' },
      { key: 'event_log', label: 'Event Log', url: '/airport_dubai/widget.html?id=event_log&test=1' },
      { key: 'airplane_001', label: 'Airplane 001', url: '/airport_dubai/widget.html?id=airplane_001&test=1' },
      { key: 'airplane_002', label: 'Airplane 002', url: '/airport_dubai/widget.html?id=airplane_002&test=1' },
    ],
  },
  {
    id: 'story1b',
    label: 'Story 1B · Security',
    items: [
      { key: 'story1b', label: 'Story 1B Panel', url: '/airport_dubai/story1b.html?test=1' },
      { key: 'unauthorized_alert', label: 'Unauthorized Flight Detection', url: '/airport_dubai/widget.html?id=unauthorized_alert&test=1' },
      { key: 'runway_monitor', label: 'Runway Obstruction Detection', url: '/airport_dubai/widget.html?id=runway_monitor&test=1' },
      { key: 'car', label: 'Runway Car', url: '/airport_dubai/widget.html?id=car&test=1' },
      { key: 'runway_obstruction', label: 'Runway Status', url: '/airport_dubai/widget.html?id=runway_obstruction&test=1' },
    ],
  },
  {
    id: 'tanks',
    label: 'Fuel Tanks',
    items: [
      { key: 'tanks', label: 'All Tanks', url: '/airport_dubai/tanks.html?test=1' },
      { key: 'silo1', label: 'Tank 1', url: '/airport_dubai/widget.html?id=silo_1&test=1' },
      { key: 'silo2', label: 'Tank 2', url: '/airport_dubai/widget.html?id=silo_2&test=1' },
      { key: 'silo3', label: 'Tank 3', url: '/airport_dubai/widget.html?id=silo_3&test=1' },
      { key: 'silo4', label: 'Tank 4', url: '/airport_dubai/widget.html?id=silo_4&test=1' },
    ],
  },
  {
    id: 'fuel_history',
    label: 'Fuel History',
    items: [
      { key: 'fuel_graph', label: 'Tabbed Graph', url: '/airport_dubai/widget.html?id=fuel_graph&test=1' },
      { key: 'fuel_graph_1', label: 'T1 History', url: '/airport_dubai/fuel-history/tank-1?test=1' },
      { key: 'fuel_graph_2', label: 'T2 History', url: '/airport_dubai/fuel-history/tank-2?test=1' },
      { key: 'fuel_graph_3', label: 'T3 History', url: '/airport_dubai/fuel-history/tank-3?test=1' },
      { key: 'fuel_graph_4', label: 'T4 History', url: '/airport_dubai/fuel-history/tank-4?test=1' },
    ],
  },
];

const COLOR_PRESETS = [
  { name: 'Emerald', hex: '#4ade80' },
  { name: 'Mint', hex: '#34d399' },
  { name: 'Lime', hex: '#a3e635' },
  { name: 'Amber', hex: '#f5b942' },
  { name: 'Coral', hex: '#fb7185' },
  { name: 'White', hex: '#f8fafc' },
];

type NumericConfigKey = Exclude<keyof UiConfig, 'accentColor'>;

type SliderSpec = {
  key: NumericConfigKey;
  label: string;
  min: number;
  max: number;
  unit: string;
};

const WIDTH_BY_PREVIEW: Record<string, SliderSpec> = {
  fuel_graph: { key: 'fuelGraphWidth', label: 'Fuel Graph Width', min: 320, max: 1000, unit: 'px' },
  fuel_graph_1: { key: 'fuelGraphWidth', label: 'History Graph Width', min: 320, max: 1000, unit: 'px' },
  fuel_graph_2: { key: 'fuelGraphWidth', label: 'History Graph Width', min: 320, max: 1000, unit: 'px' },
  fuel_graph_3: { key: 'fuelGraphWidth', label: 'History Graph Width', min: 320, max: 1000, unit: 'px' },
  fuel_graph_4: { key: 'fuelGraphWidth', label: 'History Graph Width', min: 320, max: 1000, unit: 'px' },
  tanks: { key: 'tanksWidth', label: 'All Tanks Width', min: 360, max: 1000, unit: 'px' },
  story1b: { key: 's1bWidth', label: 'Story 1B Width', min: 340, max: 1000, unit: 'px' },
  story1: { key: 's1Width', label: 'Story 1 Width', min: 360, max: 1000, unit: 'px' },
  silo1: { key: 'widgetWidth', label: 'Tank Width', min: 240, max: 700, unit: 'px' },
  silo2: { key: 'widgetWidth', label: 'Tank Width', min: 240, max: 700, unit: 'px' },
  silo3: { key: 'widgetWidth', label: 'Tank Width', min: 240, max: 700, unit: 'px' },
  silo4: { key: 'widgetWidth', label: 'Tank Width', min: 240, max: 700, unit: 'px' },
  car: { key: 'widgetWidth', label: 'Widget Width', min: 240, max: 700, unit: 'px' },
  turnaround_time: { key: 'widgetWidth', label: 'Widget Width', min: 240, max: 700, unit: 'px' },
  airplane_001: { key: 'widgetWidth', label: 'Widget Width', min: 240, max: 700, unit: 'px' },
  airplane_002: { key: 'widgetWidth', label: 'Widget Width', min: 240, max: 700, unit: 'px' },
  runway_obstruction: { key: 'widgetWidth', label: 'Widget Width', min: 240, max: 700, unit: 'px' },
  connection_status: { key: 'widgetWidth', label: 'Widget Width', min: 240, max: 700, unit: 'px' },
  aircraft_movements: { key: 'fuelGraphWidth', label: 'Graph Width', min: 320, max: 1000, unit: 'px' },
  event_log: { key: 'widgetWidth', label: 'Widget Width', min: 280, max: 900, unit: 'px' },
  unauthorized_alert: { key: 'widgetWidth', label: 'Widget Width', min: 280, max: 900, unit: 'px' },
  runway_monitor: { key: 's1Width', label: 'Monitor Width', min: 320, max: 1000, unit: 'px' },
};

const HEIGHT_BY_PREVIEW: Record<string, SliderSpec> = {
  fuel_graph: { key: 'fuelGraphHeight', label: 'Fuel Graph Height', min: 220, max: 700, unit: 'px' },
  fuel_graph_1: { key: 'fuelGraphHeight', label: 'History Graph Height', min: 220, max: 700, unit: 'px' },
  fuel_graph_2: { key: 'fuelGraphHeight', label: 'History Graph Height', min: 220, max: 700, unit: 'px' },
  fuel_graph_3: { key: 'fuelGraphHeight', label: 'History Graph Height', min: 220, max: 700, unit: 'px' },
  fuel_graph_4: { key: 'fuelGraphHeight', label: 'History Graph Height', min: 220, max: 700, unit: 'px' },
  tanks: { key: 'tanksHeight', label: 'All Tanks Height', min: 220, max: 750, unit: 'px' },
  story1b: { key: 's1bHeight', label: 'Story 1B Height', min: 180, max: 700, unit: 'px' },
  story1: { key: 's1Height', label: 'Story 1 Height', min: 220, max: 750, unit: 'px' },
  silo1: { key: 'widgetHeight', label: 'Tank Height', min: 120, max: 550, unit: 'px' },
  silo2: { key: 'widgetHeight', label: 'Tank Height', min: 120, max: 550, unit: 'px' },
  silo3: { key: 'widgetHeight', label: 'Tank Height', min: 120, max: 550, unit: 'px' },
  silo4: { key: 'widgetHeight', label: 'Tank Height', min: 120, max: 550, unit: 'px' },
  car: { key: 'widgetHeight', label: 'Widget Height', min: 120, max: 550, unit: 'px' },
  turnaround_time: { key: 'widgetHeight', label: 'Widget Height', min: 120, max: 550, unit: 'px' },
  airplane_001: { key: 'widgetHeight', label: 'Widget Height', min: 120, max: 550, unit: 'px' },
  airplane_002: { key: 'widgetHeight', label: 'Widget Height', min: 120, max: 550, unit: 'px' },
  runway_obstruction: { key: 'widgetHeight', label: 'Widget Height', min: 120, max: 550, unit: 'px' },
  connection_status: { key: 'widgetHeight', label: 'Widget Height', min: 120, max: 550, unit: 'px' },
  aircraft_movements: { key: 'fuelGraphHeight', label: 'Graph Height', min: 200, max: 700, unit: 'px' },
  event_log: { key: 'widgetHeight', label: 'Log Height', min: 180, max: 700, unit: 'px' },
  unauthorized_alert: { key: 'widgetHeight', label: 'Alert Height', min: 140, max: 550, unit: 'px' },
  runway_monitor: { key: 's1Height', label: 'Monitor Height', min: 220, max: 750, unit: 'px' },
};

function getGroupsForPreview(previewKey: string): Array<{ title: string; items: SliderSpec[] }> {
  const widthSpec = WIDTH_BY_PREVIEW[previewKey] || WIDTH_BY_PREVIEW.silo1;
  const heightSpec = HEIGHT_BY_PREVIEW[previewKey] || HEIGHT_BY_PREVIEW.silo1;
  const isSingleHistory = /^fuel_graph_[1-4]$/.test(previewKey);
  const isReadOnlyTank = /^silo[1-4]$/.test(previewKey);
  const isOverviewPage = previewKey === 'hud' || previewKey === 'dashboard';
  if (isOverviewPage) {
    return [
      {
        title: 'Glass & Transparency',
        items: [
          { key: 'bgOpacity', label: 'Card Opacity', min: 0, max: 100, unit: '%' },
          { key: 'blurStrength', label: 'Blur Strength', min: 0, max: 28, unit: 'px' },
        ],
      },
    ];
  }
  const textItems: SliderSpec[] = [
    { key: 'titleSize', label: 'Title Size', min: 12, max: 34, unit: 'px' },
  ];
  if (previewKey !== 'fuel_graph' && !isSingleHistory && previewKey !== 'story1b') {
    textItems.push({ key: 'valueSize', label: 'Value / Timer Size', min: 18, max: 60, unit: 'px' });
  }
  textItems.push({ key: 'labelSize', label: 'Label Size', min: 9, max: 22, unit: 'px' });
  if (!isReadOnlyTank && !isSingleHistory && previewKey !== 'tanks' && previewKey !== 'airplane_001' && previewKey !== 'airplane_002' && previewKey !== 'runway_obstruction' && previewKey !== 'connection_status') {
    textItems.push(
      { key: 'buttonHeight', label: previewKey === 'fuel_graph' ? 'Tab Height' : 'Button Height', min: 28, max: 68, unit: 'px' },
      { key: 'buttonTextSize', label: previewKey === 'fuel_graph' ? 'Tab Text' : 'Button Text', min: 10, max: 22, unit: 'px' }
    );
  }
  return [
    { title: 'Card Size', items: [widthSpec, heightSpec] },
    {
      title: 'Spacing & Corners',
      items: [
        { key: 'cardPadding', label: 'Card Padding', min: 8, max: 36, unit: 'px' },
        { key: 'borderRadius', label: 'Corner Radius', min: 0, max: 32, unit: 'px' },
      ],
    },
    { title: previewKey === 'fuel_graph' ? 'Text & Tabs' : 'Text & Buttons', items: textItems },
    {
      title: 'Glass & Transparency',
      items: [
        { key: 'bgOpacity', label: 'Card Opacity', min: 0, max: 100, unit: '%' },
        { key: 'blurStrength', label: 'Blur Strength', min: 0, max: 28, unit: 'px' },
      ],
    },
  ];
}

export function EditorView() {
  const [cfg, setCfg] = useState<UiConfig>(DEFAULT_UI_CONFIG);
  const [activeStoryId, setActiveStoryId] = useState(STORY_GROUPS[0].id);
  const [activePreview, setActivePreview] = useState<PreviewItem>(STORY_GROUPS[0].items[0]);
  const [bgMode, setBgMode] = useState<'dark' | 'tank' | 'light'>('dark');
  const [status, setStatus] = useState('');
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeStory = STORY_GROUPS.find((g) => g.id === activeStoryId) || STORY_GROUPS[0];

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

  useEffect(() => {
    pushToIframe(cfg);
  }, [activePreview.key]);

  const updateKey = (key: NumericConfigKey, val: number) => {
    setCfg((prev) => {
      const next = { ...prev, [key]: val };
      applyUiConfig(next);
      pushToIframe(next);
      return next;
    });
  };

  const updateColor = (hex: string) => {
    setCfg((prev) => {
      const next = { ...prev, accentColor: hex };
      applyUiConfig(next);
      pushToIframe(next);
      return next;
    });
  };

  const handleSave = async () => {
    setStatus('Saving…');
    try {
      localStorage.setItem('airport-ui-config', JSON.stringify(cfg));
      pushToIframe(cfg);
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
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(full);
      } else {
        const ta = document.createElement('textarea');
        ta.value = full;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setStatus('Copied URL');
      setTimeout(() => setStatus(''), 1800);
    } catch {
      setStatus('Could not copy URL');
      setTimeout(() => setStatus(''), 1800);
    }
  };

  return (
    <div className="ed-shell">
      <aside className="ed-sidebar">
        <div className="ed-side-head">
          <h1>UI Size Editor</h1>
          <div style={{ display: 'flex', gap: 6 }}>
            <Link className="ed-back" href="/airport_dubai/hud">
              HUD
            </Link>
            <Link className="ed-back" href="/airport_dubai/widgets.html">
              Studio
            </Link>
          </div>
        </div>

        <div className="ed-controls">
          <div className="ed-group">
            <div className="ed-group-title">Theme Color (All UI)</div>
            <div className="ed-color-row">
              <label className="ed-color-picker" title="Pick custom accent color">
                <input
                  type="color"
                  value={cfg.accentColor}
                  onChange={(e) => updateColor(e.target.value)}
                  aria-label="Accent color"
                />
                <span className="ed-color-swatch" style={{ background: cfg.accentColor }} />
                <span className="ed-val">{cfg.accentColor.toUpperCase()}</span>
              </label>
              <div className="ed-presets">
                {COLOR_PRESETS.map((p) => (
                  <button
                    key={p.hex}
                    type="button"
                    className={`ed-preset${cfg.accentColor.toLowerCase() === p.hex.toLowerCase() ? ' is-active' : ''}`}
                    style={{ background: p.hex }}
                    title={p.name}
                    aria-label={p.name}
                    onClick={() => updateColor(p.hex)}
                  />
                ))}
              </div>
            </div>
          </div>

          {getGroupsForPreview(activePreview.key).map((group) => (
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
          <div className="ed-topbar-row">
            <div className="ed-tabs">
              {STORY_GROUPS.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  className={`ed-tab ed-story-tab${activeStoryId === g.id ? ' is-active' : ''}`}
                  onClick={() => {
                    setActiveStoryId(g.id);
                    setActivePreview(g.items[0]);
                  }}
                >
                  {g.label}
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

          <div className="ed-topbar-row ed-subrow">
            <div className="ed-tabs">
              {activeStory.items.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  className={`ed-tab ed-widget-tab${activePreview.key === p.key ? ' is-active' : ''}`}
                  onClick={() => setActivePreview(p)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className={`ed-canvas${bgMode === 'tank' ? ' bg-tank' : bgMode === 'light' ? ' bg-light' : ''}`}>
          <iframe
            ref={iframeRef}
            className="ed-iframe"
            style={{ background: 'transparent' }}
            src={(() => {
              const base = activePreview.url.replace(/transparent=1\b/, 'transparent=true');
              if (bgMode === 'dark' || /[?&]transparent=true\b/.test(base)) return base;
              return `${base}${base.includes('?') ? '&' : '?'}transparent=true`;
            })()}
            title={activePreview.label}
            onLoad={() => pushToIframe(cfg)}
          />
        </div>
      </section>
    </div>
  );
}

