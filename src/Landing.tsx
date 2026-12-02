import { ArrowUpRight, MoveUpRight } from 'lucide-react';
import Appearance from './Appearance';
import BrandMark from './BrandMark';
import LapDemo from './LapDemo';
import { ROUTING_MODE } from './loop/client';

// The planner is its own page, so the front door never loads the map.
const PLANNER_HREF = './plan/';

function DrawCircle({ small = false }: { small?: boolean }) {
  return <a className={`cta ${small ? 'cta-small' : ''}`} href={PLANNER_HREF}>Draw your circle{!small && <MoveUpRight size={20} aria-hidden="true" />}</a>;
}

/** Step art reuses the planner's own vocabulary: ring, Size chevron, double-ringed S. */
function StepArt({ step }: { step: 1 | 2 | 3 }) {
  if (step === 1) return <svg className="step-art" viewBox="0 0 200 200" aria-hidden="true" focusable="false">
    <circle className="art-ghost" cx="100" cy="100" r="46" /><circle className="art-ring" cx="100" cy="100" r="74" />
    <line className="art-line" x1="100" y1="100" x2="152.3" y2="152.3" /><circle className="art-dot" cx="100" cy="100" r="4" />
    <circle className="art-handle" cx="152.3" cy="152.3" r="17" /><path className="art-chevron" d="M-3.5 -6.5 L3.5 0 L-3.5 6.5" transform="translate(152.3 152.3) rotate(45)" />
  </svg>;
  if (step === 2) return <svg className="step-art" viewBox="0 0 200 200" aria-hidden="true" focusable="false">
    <circle className="art-ring" cx="100" cy="100" r="74" /><circle className="art-ghost" cx="112.8" cy="27.1" r="17" />
    <circle className="art-handle-start" cx="164.1" cy="63" r="17" /><circle className="art-handle-start" cx="164.1" cy="63" r="12.5" strokeWidth="1.5" /><text className="art-letter" x="164.1" y="63.5">S</text>
  </svg>;
  return <svg className="step-art" viewBox="0 0 200 200" aria-hidden="true" focusable="false">
    <circle className="art-ghost" cx="100" cy="100" r="74" />
    <path className="art-road" d="M100 28 L128 30 L150 46 L168 60 L172 88 L176 112 L160 132 L150 158 L122 168 L98 176 L76 166 L48 156 L38 130 L24 108 L32 82 L36 56 L60 44 L78 28 Z" />
    <circle className="art-dot" cx="100" cy="28" r="7" />
  </svg>;
}

export default function Landing() {
  return <div className="landing">
    <header className="site-header">
      <a className="brand" href="./" aria-label="Great Circle home"><BrandMark />Great Circle</a>
      <div className="header-actions"><Appearance /><a className="header-link" href="https://github.com/rsteth/great_circle" target="_blank" rel="noreferrer">Source <ArrowUpRight size={14} aria-hidden="true" /></a><DrawCircle small /></div>
    </header>
    <main>
      <section className="hero" aria-labelledby="hero-title">
        <div>
          <h1 id="hero-title"><span>Go </span><span>nowhere. </span><span>Precisely.</span></h1>
          <p className="hero-lede">Great Circle plans a bike ride shaped as close to a perfect circle as real roads allow. You finish exactly where you started, only more tired.</p>
          <div className="hero-actions"><DrawCircle /><span className="hero-aside">Free, with no account and no kudos.</span></div>
        </div>
        <LapDemo />
      </section>

      <section className="facts" aria-label="What you get">
        <div><strong>0<small>m</small></strong><span>Net displacement</span><p>Start and finish are the same point. It says so in the GPX.</p></div>
        <div><strong>2πr</strong><span>Target distance</span><p>Pick a radius from 0.5 to 10 km. The circumference is the goal.</p></div>
        <div><strong>?<small>/100</small></strong><span>Roundness, scored</span><p>Every loop is scored for roundness, and you are shown the number, flattering or not.</p></div>
        <div><strong>1<small>file</small></strong><span>GPX to take with you</span><p>The full track for your bike computer, without elevation or turn-by-turn directions.</p></div>
      </section>

      <section className="landing-section" aria-labelledby="steps-title">
        <h2 id="steps-title">Three steps, then one long turn.</h2>
        <ol className="steps">
          <li><StepArt step={1} /><span className="step-number" aria-hidden="true">1</span><h3>Size the circle</h3><p>Drag the Size handle, or type a radius. A bigger circle means a longer ride.</p></li>
          <li><StepArt step={2} /><span className="step-number" aria-hidden="true">2</span><h3>Pick where you start</h3><p>Drag S around the edge. It is also where you finish, which is rather the point.</p></li>
          <li><StepArt step={3} /><span className="step-number" aria-hidden="true">3</span><h3>Generate, then ride it</h3><p>The route follows mapped roads and paths, so it wobbles. Download the GPX and go.</p></li>
        </ol>
      </section>

      <section className="landing-section questions" aria-labelledby="questions-title">
        <h2 id="questions-title">Fair questions.</h2>
        <dl>
          <div><dt>Is it actually a circle?</dt><dd>No. It is the roundest loop the planner can find on mapped roads, drawn over the circle you asked for so you can see exactly how far off it is.</dd></div>
          <div><dt>Why would I want this?</dt><dd>A circle shares the headwind out evenly, and it looks very good on a map afterwards. Those are both of the reasons.</dd></div>
          <div><dt>Does it know where I am?</dt><dd>No. The app does not read your device location. Place searches go to Photon, and your circle goes to the routing service when you generate.</dd></div>
          <div><dt>Elevation? Turn-by-turn?</dt><dd>Neither. The GPX holds the track. The hills are a surprise.</dd></div>
        </dl>
      </section>

      <section className="finish" aria-labelledby="finish-title">
        <h2 id="finish-title">End up where you began.</h2>
        <DrawCircle />
      </section>
    </main>
    <footer>
      <p><span className="footer-dot" /> Approximate routes. Check access and conditions before riding.</p>
      <p className="routing-attribution">{ROUTING_MODE === 'ors' && <><a href="https://openrouteservice.org/" target="_blank" rel="noreferrer">Routing © openrouteservice.org by HeiGIT</a> · </>}<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">Map data © OpenStreetMap contributors</a></p>
    </footer>
  </div>;
}
