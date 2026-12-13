import { requestLoop } from './client';
import type { LoopResult } from './types';
import { initialCoverage } from '../routing/coverage';
import { loadNetwork, newFetchBudget } from '../routing/overpass';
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
  load?: typeof loadNetwork;
  requestRemote?: typeof requestLoop;
  hedgeDelayMs?: number;
  localTimeoutMs?: number;
  backgroundCacheMs?: number;
};

type FallbackReason = 'cooldown' | 'timeout' | 'map-service' | 'coverage-gap' | 'budget' | 'no-loop' | 'other';
type LocalPlanResult = { route: Route; metrics: Record<string, unknown> };
type RemoteOk = Extract<LoopResult, { status: 'ok' }>;
type RemoteFail = Exclude<LoopResult, { status: 'ok' }>;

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
 * Runs Tier 2.1 continuous winding-angle routing locally first. If local
 * Overpass fetching has not settled within `hedgeDelayMs` (default 2.5s),
 * hedges in parallel against the upgraded Tier 1 OpenRouteService Worker so
 * typical generation finishes well under 10s while letting the Overpass fetch
 * warm the area cache in the background for instant local re-solves.
 */
export async function planHybridLoop(
  settings: Settings,
  requestId: string,
  signal: AbortSignal,
  progress: (message: string) => void,
  search: SearchClient['search'],
  deps: HybridDependencies = {},
): Promise<{ route: Route; source: 'winding' | 'ors'; metrics: Record<string, unknown> }> {
  const requestRemote = deps.requestRemote ?? requestLoop;
  const load = deps.load ?? loadNetwork;
  const hedgeDelayMs = deps.hedgeDelayMs ?? 2_500;
  const localTimeoutMs = deps.localTimeoutMs ?? 8_000;
  const backgroundCacheMs = Math.max(localTimeoutMs, deps.backgroundCacheMs ?? 35_000);
  const started = performance.now();

  if (signal.aborted) {
    throw signal.reason ?? new DOMException('Cancelled', 'AbortError');
  }

  const searchController = new AbortController();
  const bgController = new AbortController();
  const remoteController = new AbortController();

  let settled = false;
  let localOutcome: { ok: true; value: LocalPlanResult } | { ok: false; error: unknown } | undefined;
  let remoteOutcome: { ok: true; value: RemoteOk } | { ok: false; remote?: RemoteFail; error?: unknown } | undefined;
  let remoteStarted = false;
  let rescueTimedOut = false;
  let localElapsedMs = 0;

  let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
  let rescueTimer: ReturnType<typeof setTimeout> | undefined;
  let bgTimer: ReturnType<typeof setTimeout> | undefined;
  let wake = () => {};
  const notify = () => {
    const current = wake;
    wake = () => {};
    current();
  };

  const onUserAbort = () => {
    searchController.abort(signal.reason);
    bgController.abort(signal.reason);
    remoteController.abort(signal.reason);
    clearTimeout(hedgeTimer);
    clearTimeout(rescueTimer);
    clearTimeout(bgTimer);
    notify();
  };
  signal.addEventListener('abort', onUserAbort, { once: true });

  const startRemote = (message: string) => {
    if (remoteStarted || settled || signal.aborted) return;
    remoteStarted = true;
    clearTimeout(hedgeTimer);
    progress(message);
    requestRemote(settings, requestId, remoteController.signal).then(
      remote => {
        if (remote.status === 'ok') remoteOutcome = { ok: true, value: remote };
        else remoteOutcome = { ok: false, remote };
        notify();
      },
      error => {
        remoteOutcome = { ok: false, error };
        notify();
      },
    );
  };

  const finishLocalOk = (value: LocalPlanResult) => {
    localElapsedMs = Math.round(performance.now() - started);
    localOutcome = { ok: true, value };
    notify();
  };
  const finishLocalErr = (error: unknown) => {
    localElapsedMs = Math.round(performance.now() - started);
    localOutcome = { ok: false, error };
    notify();
  };

  if (deps.planLocal) {
    const budget = {
      ...newFetchBudget(),
      remainingRequests: 1,
      deadline: performance.now() + localTimeoutMs,
    };
    deps.planLocal(settings, searchController.signal, progress, search, {
      searchStrategy: 'winding',
      coverageStrategy: 'hybrid-small',
      budget,
    }).then(finishLocalOk, finishLocalErr);
  } else {
    let coverage: ReturnType<typeof initialCoverage>;
    try {
      coverage = initialCoverage(settings, 'hybrid-small');
    } catch (error) {
      finishLocalErr(error);
      coverage = undefined as never;
    }
    if (coverage) {
      const budget = {
        ...newFetchBudget(),
        remainingRequests: 1,
        deadline: performance.now() + backgroundCacheMs,
      };
      bgTimer = setTimeout(
        () => bgController.abort(new Error('Background road download timed out.')),
        backgroundCacheMs,
      );
      const bgPromise = load(settings, bgController.signal, undefined, { coverage, budget })
        .finally(() => clearTimeout(bgTimer));
      bgPromise.catch(() => { /* Ignored when hedged remote already settled; captured below if still active. */ });

      (async (): Promise<LocalPlanResult> => {
        const network = await bgPromise;
        if (signal.aborted || searchController.signal.aborted || settled) {
          throw new DOMException('Settled remotely', 'AbortError');
        }
        progress('Finding a loop…');
        const result = await search(network, settings, searchController.signal, progress, {
          strategy: 'winding',
          limits: { expansions: 1_800_000, timeMs: localTimeoutMs },
        });
        return {
          route: result.route,
          metrics: {
            coverage: network.coverage.kind,
            network: network.timing,
            worker: result.timing,
            transferMs: result.transferMs,
            searchStrategy: 'winding',
            coverageStrategy: 'hybrid-small',
          },
        };
      })().then(finishLocalOk, finishLocalErr);
    }
  }

  hedgeTimer = setTimeout(() => startRemote('Routing the circle…'), hedgeDelayMs);

  try {
    while (true) {
      if (signal.aborted) {
        throw signal.reason ?? new DOMException('Cancelled', 'AbortError');
      }

      if (localOutcome?.ok) {
        const localResult = localOutcome.value;
        const trueRadius = settings.circleRadiusM ?? localResult.route.circleRadiusM;
        const meanRadialErr = (localResult.route.radialDeviation?.meanAbsoluteM ?? Infinity) / Math.max(1, trueRadius);
        const acceptDirect = !localResult.route.distanceNotice || (meanRadialErr <= 0.16 && localResult.route.repeated <= 0.08);
        if (acceptDirect) {
          settled = true;
          remoteController.abort(new DOMException('Local winding route completed.', 'AbortError'));
          return {
            route: localResult.route,
            source: 'winding',
            metrics: { source: 'winding', localElapsedMs, ...localResult.metrics },
          };
        }

        if (!remoteOutcome) {
          startRemote('Comparing with hosted routing…');
        } else {
          settled = true;
          if (remoteOutcome.ok) {
            const remote = remoteOutcome.value;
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
          return {
            route: localResult.route,
            source: 'winding',
            metrics: { source: 'winding', localElapsedMs, ...localResult.metrics },
          };
        }
      }

      if (remoteOutcome?.ok && (!localOutcome || !localOutcome.ok)) {
        settled = true;
        searchController.abort(new DOMException('Settled remotely', 'AbortError'));
        const remote = remoteOutcome.value;
        const localDone = Boolean(localOutcome && !localOutcome.ok);
        if (localDone) {
          clearTimeout(bgTimer);
          bgController.abort();
        }
        const elapsedMs = Math.round(performance.now() - started);
        const fallback = localOutcome && !localOutcome.ok ? classifyFallback(localOutcome.error) : undefined;
        remote.route.notes.push(
          localDone
            ? 'Used hosted routing fallback after local corridor search did not complete.'
            : 'Used hosted routing fallback after local map download exceeded the fast budget.',
        );
        return {
          route: remote.route,
          source: 'ors',
          metrics: localDone
            ? {
                source: 'ors-fallback',
                fallbackReason: fallback!.fallbackReason,
                fallbackDetail: fallback!.fallbackDetail,
                localElapsedMs,
                totalElapsedMs: elapsedMs,
                requests: remote.requests,
                providerRequests: remote.providerRequests,
                score: remote.score,
              }
            : {
                source: 'ors-hedged',
                hedgeDelayMs,
                localElapsedMs: elapsedMs,
                requests: remote.requests,
                providerRequests: remote.providerRequests,
                score: remote.score,
              },
        };
      }

      if (localOutcome && !localOutcome.ok && !remoteStarted) {
        clearTimeout(bgTimer);
        startRemote('Routing the circle…');
      }

      if (remoteOutcome && !remoteOutcome.ok) {
        const localDone = Boolean(localOutcome && !localOutcome.ok);
        if (localDone || rescueTimedOut) {
          settled = true;
          clearTimeout(bgTimer);
          bgController.abort();
          searchController.abort();
          if (remoteOutcome.remote) throw new HybridFailure(remoteOutcome.remote);
          throw remoteOutcome.error instanceof Error ? remoteOutcome.error : new Error('Routing service is unavailable.');
        }
        if (!rescueTimer) {
          const remainingRescue = Math.max(0, localTimeoutMs - (performance.now() - started));
          rescueTimer = setTimeout(() => {
            rescueTimedOut = true;
            searchController.abort(new Error('Local corridor search timed out.'));
            notify();
          }, remainingRescue);
        }
      }

      await new Promise<void>(resolve => { wake = resolve; });
    }
  } finally {
    clearTimeout(hedgeTimer);
    clearTimeout(rescueTimer);
    signal.removeEventListener('abort', onUserAbort);
    if (signal.aborted) {
      clearTimeout(bgTimer);
      bgController.abort(signal.reason);
      searchController.abort(signal.reason);
      remoteController.abort(signal.reason);
    }
  }
}
