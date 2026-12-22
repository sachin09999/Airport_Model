'use client';

import { useEffect } from 'react';
import { DEFAULT_UI_CONFIG, applyUiConfig, sanitizeUiConfig, type UiConfig } from '@/lib/uiConfig';

export function UiConfigLoader() {
  useEffect(() => {
    let receivedLive = false;
    const onMessage = (e: MessageEvent) => {
      if (e.data && e.data.type === 'airport-ui-config' && e.data.config) {
        receivedLive = true;
        applyUiConfig(sanitizeUiConfig(e.data.config as Partial<UiConfig>));
      }
    };
    window.addEventListener('message', onMessage);

    try {
      const local = localStorage.getItem('airport-ui-config');
      if (local) applyUiConfig(sanitizeUiConfig(JSON.parse(local) as Partial<UiConfig>));
      else applyUiConfig(DEFAULT_UI_CONFIG);
    } catch {
      applyUiConfig(DEFAULT_UI_CONFIG);
    }

    fetch('/airport_dubai/api/v1/ui-config', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && !receivedLive) applyUiConfig(sanitizeUiConfig(data as Partial<UiConfig>));
      })
      .catch(() => {});

    return () => window.removeEventListener('message', onMessage);
  }, []);

  return null;
}

