import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, Check, ChevronDown, CircleDashed, Flag, LoaderCircle, MoveUpRight, RotateCcw, Route as RouteIcon, SlidersHorizontal, X } from 'lucide-react';
import Appearance from './Appearance';
import BrandMark from './BrandMark';
import MapView from './MapView';
import GenerationOverlay from './GenerationOverlay';
import NumberControl from './NumberControl';
import RadiusControl from './RadiusControl';
import SettingsDrawer from './SettingsDrawer';
import useMobileLayout from './useMobileLayout';
import { bearingTo, changeCircle, circleRadius } from './circle';
import { toGpx } from './routing/gpx';
import { comparisonOptions } from './routing/strategies';
import { effectiveRoutingMode, requestLoop, ROUTING_MODE } from './loop/client';
import { HybridFailure, planHybridLoop } from './loop/hybrid';
import { planRoute, PlanningFailure } from './routing/plan';
import { SearchClient } from './routing/searchClient';
import { validateSettings } from './routing/solve';
import type { Point, Route, Settings } from './routing/types';
import { exampleSettings, readSelection, writeSelection } from './selection';

function Coordinates({ point, onApply }: { point: Point; onApply: (point: Point) => void }) {
  const [lat, setLat] = useState(String(point.lat));
  const [lon, setLon] = useState(String(point.lon));
  const [error, setError] = useState('');
  useEffect(() => { setLat(point.lat.toFixed(5)); setLon(point.lon.toFixed(5)); setError(''); }, [point]);
  return <details className="coordinates"><summary>Coordinates <ChevronDown size={13} /></summary><div className="coordinate-inputs"><label>Latitude<input inputMode="decimal" value={lat} onChange={e => setLat(e.target.value)} /></label><label>Longitude<input inputMode="decimal" value={lon} onChange={e => setLon(e.target.value)} /></label></div><button type="button" className="text-button" onClick={() => {
    const next = { lat: Number(lat), lon: Number(lon) };
    if (!lat.trim() || !lon.trim() || !Number.isFinite(next.lat) || !Number.isFinite(next.lon) || Math.abs(next.lat) > 75 || Math.abs(next.lon) > 180) { setError('Use latitude −75 to 75 and longitude −180 to 180.'); return; }
    setError(''); onApply(next);
  }}>Set pin <ArrowUpRight size={13} /></button>{error && <p className="input-error" role="alert">{error}</p>}</details>;
}
export default function App() {
  const [settings, setSettings] = useState<Settings>(() => readSelection() ?? exampleSettings());
  const userSelected = useRef(false);
  useEffect(() => { if (userSelected.current) writeSelection(settings); }, [settings]);
  const [route, setRoute] = useState<Route>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('Size the circle, then drag S to choose a start.');
  const [error, setError] = useState('');
  const [downloaded, setDownloaded] = useState(false);
  const mobile = useMobileLayout();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerFocus, setDrawerFocus] = useState<string>();
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const drawerReturn = useRef<HTMLButtonElement | null>(null);
  const errorBox = useRef<HTMLDivElement>(null);
  const dockResult = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!mobile) setDrawerOpen(false); }, [mobile]);
  useEffect(() => { if (mobile && error && !drawerOpen) errorBox.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' }); }, [error, mobile, drawerOpen]);
  useEffect(() => { if (mobile && route) dockResult.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' }); }, [route, mobile]);
  function closeDrawer() { setDrawerOpen(false); setDrawerFocus(undefined); }
  const searchClient = useRef<SearchClient | null>(null);
  if (!searchClient.current) searchClient.current = new SearchClient();
  const requestSequence = useRef(0);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => { abort.current?.abort(); searchClient.current?.cancel(); }, []);
  function update(patch: Partial<Settings>) {
    userSelected.current = true;
    setSettings(previous => ({ ...previous, ...patch })); setRoute(undefined); setError(''); setDownloaded(false); setStatus('Ready to generate.');
  }
  function circle(change: { center?: Point; radiusM?: number; bearing?: number }) {
    update(changeCircle(settings, change));
  }
  function cancel() {
    abort.current?.abort(); abort.current = null;
    searchClient.current?.cancel(); requestSequence.current++;
    setBusy(false); setStatus('Cancelled. Any server request may still finish within its time limit.');
  }
  async function generate() {
    if (abort.current) return;
    const invalid = [...document.querySelectorAll<HTMLInputElement>('.number-control input')].find(input => !input.value.trim() || !Number.isFinite(Number(input.value)) || Number(input.value) < Number(input.min) || Number(input.value) > Number(input.max));
    if (invalid) {
      setError('Check the circle size or start angle.');
      if (mobile && invalid.closest('dialog')) { drawerReturn.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : settingsTrigger.current; setDrawerFocus(invalid.id); setDrawerOpen(true); }
      else invalid.focus();
      return;
    }
    try { validateSettings(settings); } catch (cause) { setError((cause as Error).message); return; }
    const id = ++requestSequence.current;
    const generationStarted = performance.now();
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true); setRoute(undefined); setError(''); setDownloaded(false);
    setStatus('Loading roads & paths…');
    const mode = effectiveRoutingMode();
    try {
      if (mode === 'ors') {
        setStatus('Routing the circle…');
        const result = await requestLoop(settings, String(id), controller.signal);
        if (controller.signal.aborted || id !== requestSequence.current) return;
        performance.clearMeasures('great-circle-generation'); performance.measure('great-circle-generation', { start: generationStarted, detail: { provider: 'openrouteservice', status: result.status, requests: result.requests, providerRequests: result.providerRequests, score: 'score' in result ? result.score : undefined } });
        if (result.status === 'ok') { setRoute(result.route); setStatus(result.route.distanceNotice ? 'Larger loop found.' : 'Loop found.'); }
        else { setError(result.message + (result.retryAfterSeconds ? ` Wait at least ${result.retryAfterSeconds} seconds.` : '')); setStatus(result.status === 'unavailable' ? 'Routing unavailable.' : result.status === 'cancelled' ? 'Cancelled.' : result.status === 'shape-tolerance' ? 'Circle fit unavailable.' : 'No loop found.'); }
        setBusy(false); abort.current = null; return;
      }
      if (mode === 'hybrid') {
        const result = await planHybridLoop(settings, String(id), controller.signal, message => { if (!controller.signal.aborted && id === requestSequence.current) setStatus(message); }, searchClient.current!.search);
        if (controller.signal.aborted || id !== requestSequence.current) return;
        performance.clearMeasures('great-circle-generation');
        performance.measure('great-circle-generation', { start: generationStarted, detail: { ...result.metrics, totalMs: performance.now() - generationStarted } });
        setRoute(result.route); setStatus(result.route.distanceNotice ? 'Larger loop found.' : 'Loop found.');
        setBusy(false); abort.current = null; return;
      }
      const searchOptions = mode === 'winding' ? { ...comparisonOptions(window.location.search), searchStrategy: 'winding' as const } : comparisonOptions(window.location.search);
      const result = await planRoute(settings, controller.signal, message => { if (!controller.signal.aborted && id === requestSequence.current) setStatus(message); }, searchClient.current!.search, searchOptions);
      if (controller.signal.aborted || id !== requestSequence.current) return;
      performance.clearMeasures('great-circle-generation');
      performance.measure('great-circle-generation', { start: generationStarted, detail: { ...result.metrics, totalMs: performance.now() - generationStarted } });
      setRoute(result.route); setStatus(result.route.distanceNotice ? 'Larger loop found.' : 'Loop found.');
      setBusy(false); abort.current = null;
    } catch (cause) {
      if (controller.signal.aborted || id !== requestSequence.current) return;
      if (cause instanceof HybridFailure) {
        setError(cause.message);
        setBusy(false); abort.current = null;
        setStatus(cause.remote.status === 'unavailable' ? 'Routing unavailable.' : cause.remote.status === 'cancelled' ? 'Cancelled.' : cause.remote.status === 'shape-tolerance' ? 'Circle fit unavailable.' : 'No loop found.');
        return;
      }
      setError(cause instanceof Error ? cause.message : 'Couldn’t load map data. Try again.');
      if (cause instanceof PlanningFailure) {
        performance.clearMeasures('great-circle-generation');
        performance.measure('great-circle-generation', { start: generationStarted, detail: { ...cause.metrics, outcome: 'error', phase: cause.phase, totalMs: performance.now() - generationStarted } });
      }
      setBusy(false); abort.current = null; setStatus(mode === 'ors' ? 'Routing unavailable.' : cause instanceof PlanningFailure && cause.phase === 'search' ? (cause.message.startsWith('Search stopped') ? 'Search stopped.' : 'No loop found.') : cause instanceof PlanningFailure && cause.phase === 'budget' ? 'Planning stopped.' : cause instanceof PlanningFailure && cause.metrics.mapFailure ? 'Map service error.' : 'Map download stopped.');
    }
  }
  function download() {
    if (!route) return;
    const url = URL.createObjectURL(new Blob([toGpx(route)], { type: 'application/gpx+xml' }));
    const link = document.createElement('a'); link.href = url;
    link.download = `great-circle-${(route.lengthM / 1000).toFixed(1)}km.gpx`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000); setDownloaded(true);
  }
  const bearing = bearingTo(settings.center, settings.start);
  const radiusKm = circleRadius(settings) / 1000;
  const scaleControls = <div className="variation-control"><label htmlFor="variation">Route variation<input id="variation" aria-label="Route variation" aria-valuetext={`${Math.round(settings.tolerance * 1000) / 10}% distance variation` } type="range" min="0.1" max="0.3" step="0.001" value={settings.tolerance} onChange={event => update({ tolerance: Number(event.target.value) })} /><span className="variation-ends" aria-hidden="true"><span>Tight</span><span>Flexible</span></span></label><RadiusControl value={radiusKm} disabled={busy} onCommit={km => circle({ radiusM: km * 1000 })} /></div>;
  const primaryAction = <>{busy ? <button className="primary cancel" onClick={cancel}><X size={17} /> Cancel</button> : <button className="primary" onClick={generate}><CircleDashed size={18} /> Generate loop <MoveUpRight size={18} /></button>}</>;
  const loopFigure = <><div className="loop-figure"><strong>{settings.targetKm.toFixed(1)}</strong><span>km around</span></div><p className="helper">2π × {radiusKm.toFixed(2)} km. Resize on the map.</p></>;
  const startSection = <section className="control-section"><div className="section-label"><h2>Start position</h2></div><p className="helper">Drag S around the edge. Drag the center padlock to unlock and move the circle.</p><div className="start-controls"><div className="compass" role="group" aria-label="Start direction"><span className="compass-needle" aria-hidden="true" style={{ transform: `rotate(${bearing}deg)` }} />{([['N', 0], ['E', 90], ['S', 180], ['W', 270]] as const).map(([label, angle]) => <button key={label} type="button" className={`compass-${label.toLowerCase()}`} aria-label={`Start ${label}`} aria-pressed={Math.abs(((bearing - angle + 540) % 360) - 180) < 0.5} onClick={() => circle({ bearing: angle })}>{label}</button>)}</div><div className="compass-side"><NumberControl id="start-bearing" label="Start angle (° clockwise from north)" value={Number(bearing.toFixed(1))} min={0} max={360} step={1} onCommit={bearing => circle({ bearing })} /><div className="pin-readout"><span className="pin-dot" />{settings.start.lat.toFixed(5)}, {settings.start.lon.toFixed(5)}</div></div></div></section>;
  const preferencesSection = <section className="control-section preferences"><div className="section-label"><h2>Ride preferences</h2></div><label className="select-row" htmlFor="style">Roads<select id="style" value={settings.style} onChange={e => update({ style: e.target.value as Settings['style'] })}><option value="quiet">{ROUTING_MODE === 'ors' ? 'Recommended cycling' : 'Quieter roads'}</option><option value="balanced">{ROUTING_MODE === 'ors' ? 'Shorter route' : 'Balanced'}</option></select></label><label className="select-row" htmlFor="surface">Surface<select id="surface" value={settings.surface} onChange={e => update({ surface: e.target.value as Settings['surface'] })}><option value="mixed">Mixed surfaces</option><option value="paved">Paved only</option></select></label><p className="helper">{settings.surface === 'paved' ? 'Requires known paved surfaces along the whole route.' : 'Includes unpaved and unknown surfaces.'}</p></section>;
  const desktopFields = <fieldset disabled={busy}>
          <section className="control-section">{loopFigure}{scaleControls}<Coordinates point={settings.center} onApply={center => circle({ center })} /></section>
          {startSection}
          {preferencesSection}
        </fieldset>;
  const secondaryFields = <fieldset disabled={busy} className="settings-fields">
          <section className="control-section"><div className="section-label"><h2>Circle center</h2></div>{loopFigure}<Coordinates point={settings.center} onApply={center => circle({ center })} /></section>
          {startSection}
          {preferencesSection}
        </fieldset>;
  return <><div className={`app ${mobile ? 'mobile-layout' : ''}`} inert={busy} aria-busy={busy}>
    <header className="site-header"><a className="brand" href="../" aria-label="Great Circle home"><BrandMark />Great Circle</a><div className="header-actions"><Appearance /><a className="header-link" href="https://github.com/rsteth/great_circle" target="_blank" rel="noreferrer">Source <ArrowUpRight size={14} /></a></div></header>
    {mobile && <h1 className="sr-only">Make a loop</h1>}
    <main className="workspace">
      {!mobile && <aside className="planner" aria-label="Route settings">
        <div className="panel-heading"><h1>Make a loop.</h1><p>Any size, as long as it is round.</p></div><div className="generate-area">{primaryAction}</div>
        {desktopFields}

      </aside>}
      <section className="route-space" aria-label="Route preview">
        <MapView settings={settings} route={route} busy={busy} onChange={next => update(next)} />
        <div className="status-bar" role="status" aria-label="Route status" aria-live="polite">{busy ? <LoaderCircle size={15} className="spin" /> : route ? <Check size={15} /> : <span className="status-dot" />}<span>{status}</span></div>
        {route?.distanceNotice && <div className="distance-notice" role="status" aria-label="Route distance warning"><Flag size={18} /><div><strong>Larger loop · {(route.lengthM / 1000).toFixed(2)} km</strong><p>{(route.distanceNotice.excessM / 1000).toFixed(2)} km (+{(route.error * 100).toFixed(1)}%) longer than the {(route.distanceNotice.targetM / 1000).toFixed(2)} km circle target. Outside your selected distance variation.</p></div></div>}
        {mobile && <section className="map-dock" aria-label="Map controls">
          <div className="dock-actions">{primaryAction}<button ref={settingsTrigger} type="button" className="settings-button" aria-haspopup="dialog" aria-expanded={drawerOpen} aria-controls="route-settings-drawer" disabled={busy} onClick={event => { drawerReturn.current = event.currentTarget; setDrawerFocus(undefined); setDrawerOpen(true); }}><SlidersHorizontal size={17} /> Settings</button></div>
          <div className="dock-scale"><fieldset disabled={busy}>{scaleControls}</fieldset></div>
          {route && <div ref={dockResult} className="dock-result"><strong>{(route.lengthM / 1000).toFixed(2)} km <small>{route.distanceNotice ? 'larger closed loop' : 'closed loop'}</small></strong><button type="button" className="export-button" onClick={download}><ArrowDownToLine size={17} />{downloaded ? 'Download again' : 'Download GPX'}</button></div>}
        </section>}
        {error && <div ref={errorBox} className="error-box" role="alert"><Flag size={18} /><div><strong>{status === 'Routing unavailable.' || status === 'Map service error.' || status === 'Map download stopped.' ? (status === 'Routing unavailable.' ? 'Routing unavailable.' : 'Road download failed.') : 'Couldn’t make a loop.'}</strong><p>{error}</p></div></div>}
        <div className="metrics" aria-label="Route metrics"><div><span>Distance</span><strong>{route ? (route.lengthM / 1000).toFixed(2) : '—'} <small>km</small></strong></div><div><span>From target</span><strong>{route ? `${route.error < 0.005 ? '' : route.lengthM > settings.targetKm * 1000 ? '+' : '−'}${(route.error * 100).toFixed(1)}` : '—'} <small>%</small></strong></div><div><span>Repeated</span><strong>{route ? Math.round(route.repeated * 100) : '—'} <small>%</small></strong></div><div><span>Net displacement</span><strong>{route ? 0 : '—'} <small>m</small></strong></div></div>
        <div className="route-bottom">{route ? <>{!mobile && <div className="export-heading"><span className="export-icon"><RouteIcon size={22} /></span><div><h2>Save your route</h2><p>For your cycling app or GPS.</p></div><button className="export-button" onClick={download}>{downloaded ? <Check size={17} /> : <ArrowDownToLine size={17} />}{downloaded ? 'Download again' : 'Download GPX'}</button></div>}<div className="route-notes">{route.snapM > 25 && <p>Start moved {Math.round(route.snapM)} m to a mapped route. Getting there isn’t included.</p>}<details><summary>Route details</summary><p>Roundness: {Math.round(route.roundness * 100)}/100 · {route.candidates} loops compared · {route.points.length.toLocaleString()} track points.</p><p>The circle is a guide. Distance and shape follow mapped roads.</p>{route.radialDeviation && <p>Distance from center: {Math.round(route.radialDeviation.minM)}–{Math.round(route.radialDeviation.maxM)} m. Average departure from target radius: {Math.round(route.radialDeviation.meanAbsoluteM)} m.</p>}<p>No elevation or turn-by-turn directions.</p>{route.notes.filter(note => !note.startsWith('Start snapped')).map(note => <p key={note}>{note}</p>)}{route.dataTimestamp && <p className="data-time">Map updated: {new Date(route.dataTimestamp).toLocaleString()}</p>}</details></div></> : <div className="empty-state"><span className="empty-orbit" aria-hidden="true"><i /></span><div><h2>Your loop will appear here.</h2><button className="text-button" disabled={busy} onClick={() => update(exampleSettings())}><RotateCcw size={13} /> Vancouver example</button></div></div>}</div>
      </section>
    </main>
    {mobile && <SettingsDrawer open={drawerOpen} onClose={closeDrawer} trigger={drawerReturn} focusId={drawerFocus}>{secondaryFields}</SettingsDrawer>}
    <footer><p><span className="footer-dot" /> Approximate routes. Check access and conditions before riding.</p>{ROUTING_MODE !== 'legacy' && <p className="routing-attribution"><a href="https://openrouteservice.org/" target="_blank" rel="noreferrer">Routing © openrouteservice.org by HeiGIT</a> · <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer">CC BY-SA 4.0</a></p>}<details><summary>About routes <ChevronDown size={13} /></summary><div><p>Loops won’t be perfect circles. Map errors, missing tags and closures can affect access. Some restrictions exclude roads.</p><p>Locate me is temporarily unavailable; this app does not access your device location. Place searches go to Photon; your chosen area and Start go to the routing service when you generate. Requests are rate-limited; the service may be busy.</p><p>{ROUTING_MODE !== 'legacy' && <>Routing © HeiGIT / openrouteservice · results CC BY-SA 4.0. </>}Data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors · ODbL</a>.</p></div></details></footer>
  </div>{busy && <GenerationOverlay status={status} onCancel={cancel} />}</>;
}
