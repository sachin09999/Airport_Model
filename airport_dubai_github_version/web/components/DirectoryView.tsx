'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import './widgets.css';
import { ICON_MAP, Icon, IconBadge } from './Icon';
import { WIDGETS, apiCall } from '@/lib/airport';

export function DirectoryView() {
  const [origin, setOrigin] = useState('');
  const [copied, setCopied] = useState<Record<string, boolean>>({});
  const [testMode, setTestMode] = useState(false);
  const [toggling, setToggling] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
    apiCall<{ enabled: boolean }>('/test-mode')
      .then((r) => setTestMode(!!r.enabled))
      .catch(() => {});
  }, []);

  const toggleTestMode = async () => {
    setToggling(true);
    try {
      const res = await apiCall<{ enabled: boolean }>('/test-mode', 'POST', { enabled: !testMode });
      setTestMode(!!res.enabled);
    } finally {
      setToggling(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied((prev) => ({ ...prev, [key]: true }));
      setTimeout(() => setCopied((prev) => ({ ...prev, [key]: false })), 1400);
    } catch {}
  };

  return (
    <div className="w-shell dir-shell">
      <main className="directory">
        <header className="directory-hero">
          <div className="directory-hero-top">
            <h1>
              <IconBadge name="grid" />
              <span>Airport Dubai · HUD Widget Studio</span>
            </h1>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="dir-btn"
                disabled={toggling}
                onClick={toggleTestMode}
                style={
                  testMode
                    ? { background: '#4ade80', color: '#052e16', borderColor: '#4ade80', boxShadow: '0 0 12px rgba(74,222,128,0.35)' }
                    : undefined
                }
              >
                {testMode ? '● Test Mode: ON' : '○ Test Mode: OFF'}
              </button>
              <Link className="dir-link" href="/airport_dubai/editor.html">
                UI Size Editor
              </Link>
              <Link className="dir-link" href="/airport_dubai/story1.html">
                Story 1 Demo
              </Link>
              <Link className="dir-link" href="/airport_dubai/story1b.html">
                Story 1B Alerts
              </Link>
              <Link className="dir-link" href="/airport_dubai">
                ← Dashboard HUD
              </Link>
            </div>
          </div>
          <p>Transparent projector-ready HUD widgets styled to match the Oil Rig &amp; Crane control suites.</p>
        </header>

        {Object.entries(WIDGETS).map(([key, title]) => {
          const tank = key.startsWith('silo_');
          const allTanks = key === 'all_tanks';
          const readOnly = tank || allTanks || ['turnaround_time', 'fuel_graph', 'airplane_001', 'airplane_002'].includes(key);
          const height = allTanks ? 370 : tank ? 215 : key === 'fuel_graph' ? 380 : key === 'turnaround_time' ? 295 : readOnly ? 190 : 245;
          const width = allTanks ? 620 : tank ? 460 : key === 'fuel_graph' ? 480 : 460;
          const relUrl = allTanks ? '/airport_dubai/tanks.html' : `/airport_dubai/widget.html?id=${key}`;
          const fullUrl = origin ? `${origin}${relUrl}` : relUrl;
          const iframeCode = `<iframe src="${fullUrl}" width="${width}" height="${height}" style="border:none;max-width:100%;background:transparent" allowtransparency="true" title="${title}"></iframe>`;

          return (
            <section className="entry" key={key}>
              <div className="entry-head">
                <h2>
                  <IconBadge name={ICON_MAP[key] || 'signal'} />
                  <span>{title}</span>
                </h2>
                <span className="entry-tag">{readOnly ? 'Monitoring' : 'Control'}</span>
              </div>

              <div className="entry-preview">
                <iframe src={relUrl} title={title} loading="lazy" width={width} height={height} />
              </div>

              <code>{fullUrl}</code>

              <div className="controls">
                <button type="button" className="dir-btn" onClick={() => handleCopy(`${key}-url`, fullUrl)}>
                  <Icon name={copied[`${key}-url`] ? 'check' : 'copy'} />
                  <span className="dir-btn-label">{copied[`${key}-url`] ? 'Copied' : 'Copy URL'}</span>
                </button>
                <button type="button" className="dir-btn" onClick={() => handleCopy(`${key}-iframe`, iframeCode)}>
                  <Icon name={copied[`${key}-iframe`] ? 'check' : 'code'} />
                  <span className="dir-btn-label">{copied[`${key}-iframe`] ? 'Copied' : 'Copy iframe'}</span>
                </button>
                <a className="dir-link" href={relUrl} target="_blank" rel="noopener noreferrer">
                  <Icon name="external" />
                  <span>Open</span>
                </a>
                {(tank || allTanks) && (
                  <a className="dir-link" href={`/airport_dubai/control.html?id=${key}`}>
                    Tank controls
                  </a>
                )}
              </div>
            </section>
          );
        })}
      </main>
    </div>
  );
}
