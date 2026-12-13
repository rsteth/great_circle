import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { changeCircle } from '../src/circle';
import { planHybridLoop, HybridFailure } from '../src/loop/hybrid';
import { effectiveRoutingMode } from '../src/loop/client';
import { initialCoverage, expandCoverage, CoverageGapError } from '../src/routing/coverage';
import { RoutingEngine } from '../src/routing/engine';
import { distance, offset } from '../src/routing/geo';
import { buildGraph, turnAllowed } from '../src/routing/graph';
import { toGpx } from '../src/routing/gpx';
import type { Edge, OsmData, OsmNode, OsmWay, Route } from '../src/routing/types';
import { exampleSettings } from '../src/selection';
import { circleFixture, center } from './fixtures';
import { denseGrid, ringRoads, selectCompleteWays } from './corridor-fixtures';

afterEach(() => vi.restoreAllMocks());

function assertLegalWinding(route: Route, data: OsmData, settings: ReturnType<typeof exampleSettings>, coverage = initialCoverage(settings)) {
  const graph = buildGraph(data, settings, coverage);
  expect(route.points[0]).toEqual(route.points.at(-1));
  const ids = new Map([...graph.nodes.values()].map(node => [`${node.lat}/${node.lon}`, node.id]));
  const edges: Edge[] = [];
  for (let i = 1; i < route.points.length; i++) {
    const from = ids.get(`${route.points[i - 1].lat}/${route.points[i - 1].lon}`);
    const to = ids.get(`${route.points[i].lat}/${route.points[i].lon}`);
    const edge = graph.edges.get(from!)?.find(candidate => candidate.to === to);
    expect(edge).toBeDefined();
    expect(turnAllowed(graph, edges.at(-1), edge!)).toBe(true);
    edges.push(edge!);
  }
  expect(turnAllowed(graph, edges.at(-1), edges[0])).toBe(true);
  expect(route.repeated).toBeLessThanOrEqual(0.2);
  expect(toGpx(route).match(/<trkpt /g)).toHaveLength(route.points.length);
}

it('continuous winding solver finds an in-tolerance legal loop on a Manhattan grid', () => {
  const settings = changeCircle(circleFixture().settings, { radiusM: 1000, bearing: 90 });
  const coverage = initialCoverage(settings);
  const data = selectCompleteWays(denseGrid(), coverage);
  const engine = new RoutingEngine();
  engine.setData(data, coverage);

  const result = engine.solve(settings, () => {}, coverage, { strategy: 'winding' });
  expect(result.route.searchStrategy).toBe('winding');
  expect(result.route.error).toBeLessThanOrEqual(settings.tolerance);
  expect(result.route.roundness).toBeGreaterThan(0.5);
  expect(result.route.repeated).toBe(0);
  expect(distance(result.route.points[0], settings.start)).toBeLessThan(0.1);
  assertLegalWinding(result.route, data, settings, coverage);
});

it('continuous winding solver improves radial fidelity on the real Vancouver snapshot quickly', () => {
  const settings = exampleSettings();
  const initial = initialCoverage(settings);
  const initialData = JSON.parse(gunzipSync(readFileSync(new URL('./data/vancouver-corridor-initial-2026-10-28.osm.json.gz', import.meta.url))).toString()) as OsmData;
  const engine = new RoutingEngine();
  engine.setData(initialData, initial);

  let gap: CoverageGapError | undefined;
  try {
    engine.solve(settings, () => {}, initial, { strategy: 'nearest' });
  } catch (error) {
    if (error instanceof CoverageGapError) gap = error;
    else throw error;
  }
  expect(gap).toBeDefined();
  if (initial.kind !== 'corridor') throw new Error('expected corridor');
  const coverage = expandCoverage(initial, gap!.gaps)!;
  const expandedData = JSON.parse(gunzipSync(readFileSync(new URL('./data/vancouver-corridor-expanded-2026-10-28.osm.json.gz', import.meta.url))).toString()) as OsmData;
  engine.setData(expandedData, coverage);

  const joint = engine.solve(settings, () => {}, coverage, { strategy: 'joint', pinnedStartId: gap!.startNodeId });
  const winding = engine.solve(settings, () => {}, coverage, { strategy: 'winding', pinnedStartId: gap!.startNodeId });

  expect(winding.timing.searchMs).toBeLessThan(250);
  expect(winding.route.startNodeId).toBe(gap!.startNodeId);
  expect(winding.route.repeated).toBe(0);
  expect(winding.route.roundness).toBeGreaterThan(joint.route.roundness);
  expect(winding.route.error).toBeLessThanOrEqual(joint.route.error);
  expect(winding.route.radialDeviation!.meanAbsoluteM).toBeLessThan(165);
  assertLegalWinding(winding.route, expandedData, settings, coverage);
});

it('continuous winding solver skirts a localized obstacle even when nearest-sector anchors fail', () => {
  const settings = changeCircle(circleFixture().settings, { radiusM: 1000, bearing: 90 });
  const coverage = initialCoverage(settings, 'hybrid-small');
  const full = denseGrid();
  // Remove grid nodes around the northeast 45° sector where nearest-sector selection anchors.
  const obstacleCenter = offset(center, 707, 707);
  const filteredNodes = full.elements.filter((el): el is OsmNode => el.type === 'node' && distance(el, obstacleCenter) > 420);
  const keptIds = new Set(filteredNodes.map(n => n.id));
  const filteredWays = full.elements.filter((el): el is OsmWay => el.type === 'way' && el.nodes.every(id => keptIds.has(id)));
  const holedGrid: OsmData = { elements: [...filteredNodes, ...filteredWays] };

  const data = selectCompleteWays(holedGrid, coverage);
  const engine = new RoutingEngine();
  engine.setData(data, coverage);

  expect(() => engine.solve(settings, () => {}, coverage, { strategy: 'nearest' })).toThrow();
  const result = engine.solve(settings, () => {}, coverage, { strategy: 'winding' });
  expect(result.route.error).toBeLessThanOrEqual(settings.tolerance);
  expect(result.route.repeated).toBe(0);
  assertLegalWinding(result.route, data, settings, coverage);
});

it('effectiveRoutingMode respects query overrides cleanly', () => {
  expect(effectiveRoutingMode('')).toBe('hybrid');
  expect(effectiveRoutingMode('?routing=ors')).toBe('ors');
  expect(effectiveRoutingMode('?routing=winding')).toBe('winding');
  expect(effectiveRoutingMode('?routing=legacy')).toBe('legacy');
  expect(effectiveRoutingMode('?routing=unknown')).toBe('hybrid');
});

it('planHybridLoop uses Tier 2.1 locally with zero ORS calls, falls back to ORS on failure, and honors user abort', async () => {
  const settings = changeCircle(circleFixture().settings, { radiusM: 1000, bearing: 90 });
  const ring = ringRoads(false);
  const localRoute: Route = {
    points: [settings.start, ...ring.elements.filter((e): e is OsmNode => e.type === 'node').slice(1, 5), settings.start],
    lengthM: 6283,
    error: 0,
    roundness: 0.9,
    repeated: 0,
    unknownSurface: 0,
    snapM: 0,
    circleCenter: settings.center,
    circleRadiusM: 1000,
    candidates: 2,
    notes: [],
    radialDeviation: { minM: 980, maxM: 1020, meanAbsoluteM: 15 },
    searchStrategy: 'winding',
  };

  // 1. Local winding succeeds in-tolerance -> 0 remote ORS calls.
  const remoteUnused = vi.fn();
  const ok = await planHybridLoop(
    settings,
    'hybrid-local-ok',
    new AbortController().signal,
    () => {},
    async () => { throw new Error('unused search'); },
    {
      planLocal: async () => ({ route: localRoute, timing: {} as never, transferMs: 0, metrics: { timing: 1 } as never }),
      requestRemote: remoteUnused,
    },
  );
  expect(ok.source).toBe('winding');
  expect(remoteUnused).not.toHaveBeenCalled();

  // 2. Local Overpass fails -> transparently falls back to upgraded Tier 1 ORS with reason & elapsed diagnostics.
  const remoteFallback = vi.fn().mockResolvedValue({
    status: 'ok',
    requestId: 'hybrid-fallback',
    requests: 1,
    providerRequests: 1,
    score: { lengthM: 6300, distanceError: 0.01, roundness: 0.85, radialError: 0.04, angularCoverage: 1, winding: 1, retraced: 0, snapM: 0 },
    route: { ...localRoute, notes: [] },
  });
  const progress: string[] = [];
  const fb = await planHybridLoop(
    settings,
    'hybrid-fallback',
    new AbortController().signal,
    msg => progress.push(msg),
    async () => { throw new Error('unused search'); },
    {
      planLocal: async () => { throw new Error('The map service is busy or rate-limited (HTTP 429).'); },
      requestRemote: remoteFallback,
    },
  );
  expect(fb.source).toBe('ors');
  expect(fb.metrics.fallbackReason).toBe('map-service');
  expect(fb.metrics.fallbackDetail).toContain('HTTP 429');
  expect(typeof fb.metrics.localElapsedMs).toBe('number');
  expect(remoteFallback).toHaveBeenCalledTimes(1);
  expect(fb.route.notes.join(' ')).toContain('Used hosted routing fallback');
  expect(progress).toContain('Routing the circle…');

  // 3. Remote fallback failure raises HybridFailure carrying remote status.
  await expect(planHybridLoop(
    settings,
    'hybrid-both-fail',
    new AbortController().signal,
    () => {},
    async () => { throw new Error('unused'); },
    {
      planLocal: async () => { throw new Error('timeout'); },
      requestRemote: vi.fn().mockResolvedValue({ status: 'unavailable', requestId: 'hybrid-both-fail', message: 'Busy', requests: 1, retryAfterSeconds: 45 }),
    },
  )).rejects.toBeInstanceOf(HybridFailure);

  // 4. User abort never triggers remote fallback.
  const abortController = new AbortController();
  const remoteNever = vi.fn();
  await expect(planHybridLoop(
    settings,
    'hybrid-abort',
    abortController.signal,
    () => {},
    async () => { throw new Error('unused'); },
    {
      planLocal: async (_s, localSignal) => {
        abortController.abort(new DOMException('Cancelled', 'AbortError'));
        localSignal.throwIfAborted();
        throw new Error('aborted');
      },
      requestRemote: remoteNever,
    },
  )).rejects.toThrow();
  expect(remoteNever).not.toHaveBeenCalled();
});

it('planHybridLoop hedges ORS at 2.5s on slow Overpass (<10s), warms cache in background, and short-circuits errors', async () => {
  vi.useFakeTimers();
  try {
    const settings = changeCircle(circleFixture().settings, { radiusM: 500, bearing: 90 });
    const ring = ringRoads(false);
    const localRoute: Route = {
      points: [settings.start, ...ring.elements.filter((e): e is OsmNode => e.type === 'node').slice(1, 5), settings.start],
      lengthM: 3142,
      error: 0,
      roundness: 0.9,
      repeated: 0,
      unknownSurface: 0,
      snapM: 0,
      circleCenter: settings.center,
      circleRadiusM: 500,
      candidates: 2,
      notes: [],
      radialDeviation: { minM: 490, maxM: 510, meanAbsoluteM: 10 },
      searchStrategy: 'winding',
    };
    const fakeNetwork = {
      data: ring,
      cached: false,
      datasetId: 'fake-1',
      sourceCoverage: initialCoverage(settings, 'hybrid-small'),
      coverage: initialCoverage(settings, 'hybrid-small'),
      timing: { fetchMs: 25_000, parseMs: 5, bytes: 1000, cacheHit: false, elements: 10, queryAreaM2: 1, queryVertices: 1 },
    };

    // 1. Fast local (< 2.5s) wins directly with zero remote ORS calls.
    const unusedRemote = vi.fn();
    const fastPromise = planHybridLoop(
      settings,
      'hybrid-fast-local',
      new AbortController().signal,
      () => {},
      async () => ({ route: localRoute, timing: {} as never, transferMs: 0 }),
      {
        load: async () => fakeNetwork,
        requestRemote: unusedRemote,
      },
    );
    await vi.advanceTimersByTimeAsync(10);
    const fast = await fastPromise;
    expect(fast.source).toBe('winding');
    expect(unusedRemote).not.toHaveBeenCalled();

    // 2. Slow Overpass (25s) triggers ORS hedge at 2.5s, resolves in 4.0s (<10s) as ors-hedged,
    //    skips search(), and allows Overpass load() to finish warming cache in the background.
    let loadCompleted = false;
    const searchNeverCalled = vi.fn();
    const hedgedRemote = vi.fn().mockImplementation(async (_s, id, sig) => {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 1_500);
        sig.addEventListener('abort', () => { clearTimeout(t); reject(sig.reason); }, { once: true });
      });
      return {
        status: 'ok' as const,
        requestId: id,
        requests: 1,
        providerRequests: 1,
        score: { lengthM: 3142, distanceError: 0.01, roundness: 0.85, radialError: 0.04, angularCoverage: 1, winding: 1, retraced: 0, snapM: 0 },
        route: { ...localRoute, notes: [] },
      };
    });
    const hedgedPromise = planHybridLoop(
      settings,
      'hybrid-hedged',
      new AbortController().signal,
      () => {},
      searchNeverCalled,
      {
        load: async (_s, sig) => {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(() => { loadCompleted = true; resolve(); }, 25_000);
            sig.addEventListener('abort', () => { clearTimeout(t); reject(sig.reason); }, { once: true });
          });
          return fakeNetwork;
        },
        requestRemote: hedgedRemote,
      },
    );

    await vi.advanceTimersByTimeAsync(2_400);
    expect(hedgedRemote).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_700);
    const hedged = await hedgedPromise;
    expect(hedged.source).toBe('ors');
    expect(hedged.metrics.source).toBe('ors-hedged');
    expect(hedged.metrics.hedgeDelayMs).toBe(2_500);
    expect(hedged.metrics.localElapsedMs).toBeLessThan(10_000);
    expect(hedged.route.notes.join(' ')).toContain('exceeded the fast budget');
    expect(hedgedRemote).toHaveBeenCalledTimes(1);
    expect(loadCompleted).toBe(false);
    await vi.advanceTimersByTimeAsync(21_500);
    expect(loadCompleted).toBe(true);
    expect(searchNeverCalled).not.toHaveBeenCalled();

    // 3. Immediate Overpass error (<2.5s) starts ORS without waiting for hedgeDelayMs.
    const immediateRemote = vi.fn().mockResolvedValue({
      status: 'ok' as const,
      requestId: 'hybrid-err-fast',
      requests: 1,
      providerRequests: 1,
      score: { lengthM: 3142, distanceError: 0.01, roundness: 0.85, radialError: 0.04, angularCoverage: 1, winding: 1, retraced: 0, snapM: 0 },
      route: { ...localRoute, notes: [] },
    });
    const errFast = await planHybridLoop(
      settings,
      'hybrid-err-fast',
      new AbortController().signal,
      () => {},
      async () => { throw new Error('unused'); },
      {
        load: async () => { throw new Error('The map service is busy or rate-limited (HTTP 502).'); },
        requestRemote: immediateRemote,
      },
    );
    expect(errFast.source).toBe('ors');
    expect(errFast.metrics.source).toBe('ors-fallback');
    expect(immediateRemote).toHaveBeenCalledTimes(1);

    // 4. User abort cancels background load and hedged remote cleanly without falling back.
    const ac = new AbortController();
    let loadAborted = false;
    let remoteAborted = false;
    const abortingPromise = planHybridLoop(
      settings,
      'hybrid-user-abort',
      ac.signal,
      () => {},
      async () => { throw new Error('unused'); },
      {
        load: async (_s, sig) => new Promise((_r, reject) => {
          sig.addEventListener('abort', () => { loadAborted = true; reject(sig.reason); }, { once: true });
        }),
        requestRemote: async (_s, _id, sig) => new Promise((_r, reject) => {
          sig.addEventListener('abort', () => { remoteAborted = true; reject(sig.reason); }, { once: true });
        }),
      },
    );
    await vi.advanceTimersByTimeAsync(2_600);
    ac.abort(new DOMException('Cancelled', 'AbortError'));
    await expect(abortingPromise).rejects.toThrow();
    expect(loadAborted).toBe(true);
    expect(remoteAborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('loadNetwork short-circuits immediately when remainingRequests is exhausted instead of waiting on cooldown', async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  const fetchMock = vi.fn().mockResolvedValue(Response.json(circleFixture().data));
  vi.stubGlobal('fetch', fetchMock);
  try {
    const client = await import('../src/routing/overpass');
    const settings = changeCircle(circleFixture().settings, { radiusM: 1000 });
    const budget = { ...client.newFetchBudget(), remainingRequests: 1 };
    await client.loadNetwork(settings, new AbortController().signal, undefined, { budget });
    expect(budget.remainingRequests).toBe(0);

    const onWait = vi.fn();
    await expect(
      client.loadNetwork(
        changeCircle(circleFixture().settings, { radiusM: 1500 }),
        new AbortController().signal,
        undefined,
        { budget, waitForCooldown: true, onWait },
      ),
    ).rejects.toThrow('download budget reached');
    expect(onWait).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
