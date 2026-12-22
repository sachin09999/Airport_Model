'use client';

import React, { Suspense } from 'react';
import { StoryOneBWidget } from '@/components/StoryOneBWidget';

export default function StoryOneBPage() {
  return (
    <Suspense fallback={null}>
      <StoryOneBWidget />
    </Suspense>
  );
}

