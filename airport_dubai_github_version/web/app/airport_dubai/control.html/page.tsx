'use client';

import React, { Suspense } from 'react';
import { WidgetView } from '@/components/WidgetView';

export default function ControlPage() {
  return (
    <Suspense fallback={null}>
      <WidgetView mode="control" />
    </Suspense>
  );
}

