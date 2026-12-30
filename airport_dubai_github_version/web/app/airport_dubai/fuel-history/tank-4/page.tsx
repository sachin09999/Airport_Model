'use client';

import React, { Suspense } from 'react';
import { WidgetView } from '@/components/WidgetView';

export default function Tank4HistoryPage() {
  return (
    <Suspense fallback={null}>
      <WidgetView mode="monitor" forcedId="fuel_graph_4" />
    </Suspense>
  );
}

