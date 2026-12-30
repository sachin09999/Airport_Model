'use client';

import React, { Suspense } from 'react';
import { WidgetView } from '@/components/WidgetView';

export default function Tank1HistoryPage() {
  return (
    <Suspense fallback={null}>
      <WidgetView mode="monitor" forcedId="fuel_graph_1" />
    </Suspense>
  );
}

