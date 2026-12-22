'use client';

import React, { Suspense } from 'react';
import { StoryOneWidget } from '@/components/StoryOneWidget';

export default function StoryOnePage() {
  return (
    <Suspense fallback={null}>
      <StoryOneWidget />
    </Suspense>
  );
}

