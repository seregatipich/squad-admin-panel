'use client';
import { loader } from '@monaco-editor/react';
import dynamic from 'next/dynamic';

// Serve the AMD loader from our own origin: the pinned `monaco-editor` is vendored into
// `public/monaco/vs` by `scripts/sync-monaco.mjs`, so a client that cannot reach a CDN does
// not hang on "Loading..." and the CSP needs no CDN.
loader.config({ paths: { vs: '/monaco/vs' } });

export const MonacoEditor = dynamic(() => import('@monaco-editor/react'), { ssr: false });
export const MonacoDiff = dynamic(
  () => import('@monaco-editor/react').then((m) => ({ default: m.DiffEditor })),
  { ssr: false },
);
