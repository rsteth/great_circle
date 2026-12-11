import { StrictMode, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import App from '../src/App';
import Landing from '../src/Landing';
import Appearance from '../src/Appearance';
import NumberControl from '../src/NumberControl';
import RadiusControl from '../src/RadiusControl';
import { exampleSettings } from '../src/selection';
import { errorStates, fixtureRoute, installOfflineFixtures, scenarios } from './fixtures';
import { installThemeAdapter } from './theme-adapter.mjs';
import '@fontsource-variable/jost/wght.css';
import '@fontsource-variable/jost/wght-italic.css';
import 'leaflet/dist/leaflet.css';
import '../src/style.css';
import './workbench.css';

const favicon = document.createElement('link');
favicon.rel = 'icon';
favicon.type = 'image/svg+xml';
favicon.href = new URL('../public/circle.svg', import.meta.url).href;
document.head.append(favicon);

const requested = new URLSearchParams(location.search).get('fixture');
const scenario = scenarios.find(([id]) => id === requested)?.[0] ?? 'landing';
const params = new URL(location.href).searchParams;
function selectScenario(id: string) {
  const next = new URL(location.href);
  next.searchParams.set('fixture', id);
  next.searchParams.set('workbenchTheme', document.documentElement.dataset.theme ?? 'light');
  location.assign(next);
}
const initial = params.get('workbenchTheme');
const root = document.documentElement;
root.dataset.theme = initial === 'dark' || initial === 'light' ? initial : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
root.dataset.themeExplicit = 'true';
root.dataset.palette = 'standard';
// Fixture theme interactions never touch the user's real app preferences.
const temporaryStore = new Map<string, string>();
Object.defineProperty(window, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => temporaryStore.get(key) ?? null,
  setItem: (key: string, value: string) => { temporaryStore.set(key, String(value)); },
  removeItem: (key: string) => { temporaryStore.delete(key); },
} });
installOfflineFixtures(scenario);

function Workbench() {
  const [value, setValue] = useState(2);
  useEffect(() => {
    const uninstall = installThemeAdapter((theme: string) => {
      if (theme !== 'light' && theme !== 'dark') throw new Error('Unsupported theme');
      if (root.dataset.theme !== theme) {
        const toggle = document.querySelector<HTMLButtonElement>('button[aria-label="Dark mode"]');
        if (toggle) flushSync(() => toggle.click());
        else root.dataset.theme = theme;
      }
      if (root.dataset.theme !== theme) throw new Error('Theme did not apply');
    });
    const frame = requestAnimationFrame(() => {
      const click = (selector: string) => flushSync(() => document.querySelector<HTMLElement>(selector)?.click());
      const fill = (selector: string, value: string) => {
        const input = document.querySelector<HTMLInputElement>(selector);
        if (!input) throw new Error('Missing fixture control: ' + selector);
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        flushSync(() => input.dispatchEvent(new Event('input', { bubbles: true })));
      };
      if (scenario === 'appearance') click('button[aria-label="Accessibility"]');
      if (['settings', 'coordinates'].includes(scenario)) click('.settings-button');
      if (scenario === 'coordinates') {
        const scope = matchMedia('(max-width: 760px)').matches ? '#route-settings' : '.planner';
        if (!document.querySelector(scope + ' .coordinates')) click('.settings-button');
        const panel = document.querySelector('dialog[open] .coordinates') ? 'dialog[open]' : '.planner';
        click(panel + ' .coordinates summary');
        fill(panel + ' .coordinates input', '99');
        click(panel + ' .coordinates button');
      }
      root.dataset.workbenchReady = 'true';
    });
    return () => { cancelAnimationFrame(frame); uninstall(); delete root.dataset.workbenchReady; };
  }, []);
  const simple = ['appearance','number','radius','disabled'].includes(scenario);
  function navigate(event: React.MouseEvent) {
    const submit = (event.target as Element).closest<HTMLButtonElement>('form[aria-label="Place search"] button[type="submit"]');
    if (submit && !submit.disabled) {
      event.preventDefault();
      submit.form?.dispatchEvent(new SubmitEvent('submit', { bubbles:true, cancelable:true, submitter:submit }));
      return;
    }
    const link = (event.target as Element).closest<HTMLAnchorElement>('a');
    if (!link) return;
    const href = link.getAttribute('href');
    if (href === './plan/' || (link.getAttribute('aria-label') === 'Great Circle home')) {
      event.preventDefault(); selectScenario(href === './plan/' ? 'planner' : 'landing');
    }
  }
  return <div onClickCapture={navigate}>
    <nav className="workbench-nav" aria-label="Workbench scenarios"><strong>Great Circle · Workbench</strong>
      <label>Scenario <select value={scenario} onChange={e => selectScenario(e.target.value)}>
        {scenarios.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
      </select></label><small>Synthetic routes, search and map tiles. No live provider or saved selections.</small>
    </nav>
    {scenario === 'landing' ? <Landing /> : simple ? <main className="workbench-component"><h1>{scenarios.find(([id])=>id===scenario)?.[1]}</h1>
      {scenario==='appearance'?<Appearance />:scenario==='number'?<NumberControl id="fixture-number" label="Start angle" value={value} min={0} max={360} step={1} onCommit={setValue}/>:<RadiusControl value={value} disabled={scenario==='disabled'} onCommit={setValue}/>}
    </main> : <App preview={{settings:exampleSettings(),route:['route','larger'].includes(scenario)?fixtureRoute(undefined,scenario==='larger'):undefined,busy:scenario==='loading',search:scenario.startsWith('search') && !scenario.endsWith('stopped'),status:errorStates[scenario]?.status ?? (scenario==='loading'?'Offline fixture: waiting for route…':['route','larger'].includes(scenario)?'Offline fixture: synthetic loop loaded.':undefined),error:errorStates[scenario]?.message}}/>}
  </div>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Workbench /></StrictMode>);
