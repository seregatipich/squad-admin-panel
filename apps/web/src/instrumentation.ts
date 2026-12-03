/**
 * Next calls `register()` once per server runtime on start. In mock mode
 * (`NEXT_PUBLIC_API_MODE=mock`, dev only) it starts the local MSW server of
 * `.local-mocks/` so server-side requests to `${API_URL}/api/v1/...` are
 * answered by the mock. `@local-mocks` resolves to a stub when the folder is
 * absent (`next.config.mjs`), and any failure leaves the real API in place.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PUBLIC_API_MODE !== 'mock') return;
  try {
    const { server } = await import('@local-mocks/node');
    server?.listen({ onUnhandledRequest: 'bypass' });
  } catch (error) {
    // A broken mock must not take the dev server down; say why it is off.
    process.emitWarning(
      `local mocks are off: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
