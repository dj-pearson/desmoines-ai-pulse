/**
 * WEB-PERF-084: the weather edge function answers with
 * `Cache-Control: public, max-age=900`, but supabase.functions.invoke defaults
 * to POST and no browser or CDN caches a POST response. Every visitor to /,
 * /events and /events/today therefore reached Deno. The request has to be a
 * bodiless GET for the header to mean anything.
 *
 * These tests drive the real supabase-js client with a stubbed fetch, so they
 * assert what goes on the wire rather than what argument the hook passes.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useWeather } from '../useWeather';

function makeWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

interface SeenRequest {
  url: string;
  method: string;
  body: unknown;
}

function stubFetch(response: () => Response): SeenRequest[] {
  const seen: SeenRequest[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/functions/v1/')) {
        seen.push({ url, method: init?.method ?? 'GET', body: init?.body });
      }
      return response();
    }),
  );
  return seen;
}

const AVAILABLE = {
  available: true,
  observedAt: '2026-11-01T18:00:00Z',
  temperatureF: 64,
  feelsLikeF: 64,
  precipitationProbabilityPct: 10,
  shortForecast: 'Sunny',
  isDaytime: true,
  outdoorFriendly: true,
  conditions: 'Sunny, 64F',
  reason: 'Sunny, 64F, so outdoor picks come first.',
  effectiveTemperatureF: 64,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useWeather request (WEB-PERF-084)', () => {
  it('calls the weather function with a bodiless GET, so max-age can be honoured', async () => {
    const seen = stubFetch(
      () =>
        new Response(JSON.stringify(AVAILABLE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );

    const { result } = renderHook(() => useWeather(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(seen).toHaveLength(1);
    expect(new URL(seen[0].url).pathname).toBe('/functions/v1/weather');
    expect(seen[0].method).toBe('GET');
    expect(seen[0].body).toBeUndefined();
    // Counter-assertion: the stub really answered this request, so the GET
    // above is the call the hook relied on, not one whose answer was dropped.
    expect(result.current.weather.available).toBe(true);
    expect(result.current.weather.temperatureF).toBe(64);
    expect(result.current.hasVerdict).toBe(true);
  });

  it('still fails open when the GET errors', async () => {
    const seen = stubFetch(() => new Response('boom', { status: 500 }));

    const { result } = renderHook(() => useWeather(), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(seen[0]?.method).toBe('GET');
    expect(result.current.weather.available).toBe(false);
    expect(result.current.hasVerdict).toBe(false);
  });
});
