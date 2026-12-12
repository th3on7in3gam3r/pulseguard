'use client';

import React from 'react';
import { useFirebaseAuth } from '@/components/FirebaseProvider';
import { LandingView } from '@/components/LandingView';
import { DashboardApp } from '@/components/DashboardApp';

export default function HomePage() {
  const { user, authReady } = useFirebaseAuth();

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <div className="w-full max-w-sm space-y-3 p-6">
          <div className="h-5 w-40 bg-slate-200 dark:bg-slate-800 rounded animate-pulse mx-auto" />
          <div className="h-3 w-56 bg-slate-200 dark:bg-slate-800 rounded animate-pulse mx-auto" />
        </div>
      </div>
    );
  }

  if (!user) {
    return <LandingView />;
  }

  return <DashboardApp />;
}
