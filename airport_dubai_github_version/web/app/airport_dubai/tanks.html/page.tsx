'use client';

import React, { Suspense } from 'react';
import { WidgetView } from '@/components/WidgetView';

export default function AllTanksPage() {
  return (
    <Suspense fallback={null}>
      <WidgetView mode="monitor" forcedId="all_tanks" />
    </Suspense>
  );
}

