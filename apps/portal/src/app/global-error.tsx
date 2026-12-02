'use client';

import { useEffect } from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[portal global-error]', error);
  }, [error]);

  return (
    <html lang="en">
      <body className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-slate-100 antialiased">
        <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900 p-8 text-center shadow-xl">
          <p className="mb-2 text-xs font-semibold tracking-widest text-sky-400 uppercase">
            Portal Error
          </p>
          <h1 className="mb-3 text-2xl font-bold tracking-tight">Something went wrong</h1>
          <p className="mb-6 text-sm text-slate-400">
            We encountered an unexpected error loading your portal view. Please try again.
            {error.digest ? ` Reference: ${error.digest}` : ''}
          </p>
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex items-center justify-center rounded-lg bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400"
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
