import { requestLoop } from './client';
import type { LoopResult } from './types';
import { planRoute } from '../routing/plan';
import type { SearchClient } from '../routing/searchClient';
import type { Route, Settings } from '../routing/types';

export class HybridFailure extends Error {
  constructor(readonly remote: Exclude<LoopResult, { status: 'ok' }>) {
    super(remote.message + (remote.retryAfterSeconds ? ` Wait at least ${remote.retryAfterSeconds} seconds.` : ''));
    this.name = 'HybridFailure';
  }
}

export type HybridDependencies = {
  planLocal?: typeof planRoute;
  requestRemote?: typeof requestLoop;
  localTimeoutMs?: number;
};

/**
 * Runs the local Tier 2.1 continuous winding-angle solver over public Overpass
 * corridor data first for maximum road circularity, falling back to the
 * upgraded Tier 1 OpenRouteService Worker on local failure, timeout, or busyness.
 */
export async function planHybridLoop(
  settings: Settings,
  requestId: string,
  signal: AbortSignal,
  progress: (message: string) => void,
  search: SearchClient['search'],
  deps: HybridDependencies = {},
): Promise<{ route: Route; source: 'winding' | 'ors'; metrics: Record<string, unknown> }> {
  const planLocal = deps.planLocal ?? planRoute;
  const requestRemote = deps.requestRemote ?? requestLoop;
  const localTimeoutMs = deps.localTimeoutMs ?? 14_000;

  const localController = new AbortController();
  const onAbort = () => localController.abort(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) onAbort();
  const timer = setTimeout(() => localController.abort(new Error('Local corridor search timed out.')), localTimeoutMs);

  let localResult: Awaited<ReturnType<typeof planRoute>> | undefined;
  let localError: unknown;
  try {
    localResult = await planLocal(settings, localController.signal, progress, search, {
      searchStrategy: 'winding',
      coverageStrategy: 'corridor',
    });
  } catch (error) {
    localError = error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }

  if (signal.aborted) {
    throw signal.reason ?? new DOMException('Cancelled', 'AbortError');
  }

  if (localResult) {
    if (!localResult.route.distanceNotice) {
      return {
        route: localResult.route,
        source: 'winding',
        metrics: { source: 'winding', ...localResult.metrics },
      };
    }

    const trueRadius = settings.circleRadiusM ?? localResult.route.circleRadiusM;
    const meanRadialErr = (localResult.route.radialDeviation?.meanAbsoluteM ?? Infinity) / Math.max(1, trueRadius);
    if (meanRadialErr <= 0.16 && localResult.route.repeated <= 0.08) {
      return {
        route: localResult.route,
        source: 'winding',
        metrics: { source: 'winding', ...localResult.metrics },
      };
    }

    progress('Comparing with hosted routing…');
    try {
      const remote = await requestRemote(settings, requestId, signal);
      if (signal.aborted) throw signal.reason ?? new DOMException('Cancelled', 'AbortError');
      if (remote.status === 'ok') {
        const preferRemote = !remote.route.distanceNotice || (remote.score.radialError + remote.route.repeated < meanRadialErr + localResult.route.repeated);
        if (preferRemote) {
          return {
            route: remote.route,
            source: 'ors',
            metrics: { source: 'ors-preferred', requests: remote.requests, providerRequests: remote.providerRequests, score: remote.score },
          };
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
    }

    return {
      route: localResult.route,
      source: 'winding',
      metrics: { source: 'winding', ...localResult.metrics },
    };
  }

  if (signal.aborted) {
    throw localError ?? new DOMException('Cancelled', 'AbortError');
  }

  progress('Routing the circle…');
  const remote = await requestRemote(settings, requestId, signal);
  if (signal.aborted || remote.status === 'cancelled') {
    throw signal.reason ?? new DOMException('Cancelled', 'AbortError');
  }
  if (remote.status === 'ok') {
    remote.route.notes.push('Used hosted routing fallback after local corridor search did not complete.');
    return {
      route: remote.route,
      source: 'ors',
      metrics: { source: 'ors-fallback', requests: remote.requests, providerRequests: remote.providerRequests, score: remote.score },
    };
  }
  throw new HybridFailure(remote);
}
