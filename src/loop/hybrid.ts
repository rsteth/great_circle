import { requestLoop } from './client';
import type { LoopResult } from './types';
import { newFetchBudget } from '../routing/overpass';
import { planRoute, PlanningFailure } from '../routing/plan';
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

type FallbackReason = 'cooldown' | 'timeout' | 'map-service' | 'coverage-gap' | 'budget' | 'no-loop' | 'other';

function classifyFallback(error: unknown): { fallbackReason: FallbackReason; fallbackDetail?: string } {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (!message) return { fallbackReason: 'other' };
  if (/wait \d+ seconds|cooldown/i.test(message)) return { fallbackReason: 'cooldown', fallbackDetail: message };
  if (/timed out|took too long|time budget reached/i.test(message)) return { fallbackReason: 'timeout', fallbackDetail: message };
  if (error instanceof PlanningFailure && error.metrics?.mapFailure) return { fallbackReason: 'map-service', fallbackDetail: message };
  if (/HTTP \d+|map download failed|rate-limited|could not reach/i.test(message)) return { fallbackReason: 'map-service', fallbackDetail: message };
  if (/coverage|missing connection|corridor/i.test(message)) return { fallbackReason: 'coverage-gap', fallbackDetail: message };
  if (/download budget reached|search reached its shared work\/time limit/i.test(message)) return { fallbackReason: 'budget', fallbackDetail: message };
  if (/no loop|no sufficiently circular/i.test(message)) return { fallbackReason: 'no-loop', fallbackDetail: message };
  return { fallbackReason: 'other', fallbackDetail: message };
}

/**
 * Runs the local Tier 2.1 continuous winding-angle solver over public Overpass
 * road data first for maximum circularity, falling back to the upgraded Tier 1
 * OpenRouteService Worker on local failure, timeout, or cooldown.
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
  const localTimeoutMs = deps.localTimeoutMs ?? 48_000;
  const localStarted = performance.now();

  const localController = new AbortController();
  const onAbort = () => localController.abort(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) onAbort();
  const timer = setTimeout(() => localController.abort(new Error('Local corridor search timed out.')), localTimeoutMs);

  let localResult: Awaited<ReturnType<typeof planRoute>> | undefined;
  let localError: unknown;
  try {
    const budget = {
      ...newFetchBudget(),
      remainingRequests: 1,
      deadline: performance.now() + localTimeoutMs,
    };
    localResult = await planLocal(settings, localController.signal, progress, search, {
      searchStrategy: 'winding',
      coverageStrategy: 'hybrid-small',
      budget,
    });
  } catch (error) {
    localError = error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
  const localElapsedMs = Math.round(performance.now() - localStarted);

  if (signal.aborted) {
    throw signal.reason ?? new DOMException('Cancelled', 'AbortError');
  }

  if (localResult) {
    if (!localResult.route.distanceNotice) {
      return {
        route: localResult.route,
        source: 'winding',
        metrics: { source: 'winding', localElapsedMs, ...localResult.metrics },
      };
    }

    const trueRadius = settings.circleRadiusM ?? localResult.route.circleRadiusM;
    const meanRadialErr = (localResult.route.radialDeviation?.meanAbsoluteM ?? Infinity) / Math.max(1, trueRadius);
    if (meanRadialErr <= 0.16 && localResult.route.repeated <= 0.08) {
      return {
        route: localResult.route,
        source: 'winding',
        metrics: { source: 'winding', localElapsedMs, ...localResult.metrics },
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
            metrics: {
              source: 'ors-preferred',
              localElapsedMs,
              localRoundness: localResult.route.roundness,
              localRadialError: meanRadialErr,
              requests: remote.requests,
              providerRequests: remote.providerRequests,
              score: remote.score,
            },
          };
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
    }

    return {
      route: localResult.route,
      source: 'winding',
      metrics: { source: 'winding', localElapsedMs, ...localResult.metrics },
    };
  }

  if (signal.aborted) {
    throw localError ?? new DOMException('Cancelled', 'AbortError');
  }

  const fallback = classifyFallback(localError);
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
      metrics: {
        source: 'ors-fallback',
        fallbackReason: fallback.fallbackReason,
        fallbackDetail: fallback.fallbackDetail,
        localElapsedMs,
        requests: remote.requests,
        providerRequests: remote.providerRequests,
        score: remote.score,
      },
    };
  }
  throw new HybridFailure(remote);
}
