'use client';

import React, { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { DirectoryView } from '@/components/DirectoryView';
import { WidgetView } from '@/components/WidgetView';

function WidgetPageInner() {
  const params = useSearchParams();
  const id = params.get('id');
  if (!id) return <DirectoryView />;
  return <WidgetView mode="monitor" />;
}

export default function WidgetPage() {
  return (
    <Suspense fallback={null}>
      <WidgetPageInner />
    </Suspense>
  );
}

