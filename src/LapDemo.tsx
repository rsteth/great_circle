import { useEffect, useRef } from 'react';

const SIZE = 560, CENTER = SIZE / 2, RADIUS = 206, LAP_MS = 10000, RADIUS_KM = 1;
const at = (angle: number) => ({ x: CENTER + Math.sin(angle) * RADIUS, y: CENTER - Math.cos(angle) * RADIUS });

/** A rider laps a 1 km circle. Distance from the start peaks at the diameter, then returns to zero. */
export default function LapDemo() {
  const rider = useRef<SVGCircleElement>(null), chord = useRef<SVGLineElement>(null);
  const figure = useRef<HTMLSpanElement>(null), caption = useRef<HTMLElement>(null);
  useEffect(() => {
    function draw(turns: number) {
      const lap = Math.floor(turns), angle = (turns - lap) * Math.PI * 2, point = at(angle);
      rider.current?.setAttribute('cx', point.x.toFixed(2)); rider.current?.setAttribute('cy', point.y.toFixed(2));
      chord.current?.setAttribute('x2', point.x.toFixed(2)); chord.current?.setAttribute('y2', point.y.toFixed(2));
      if (figure.current) figure.current.textContent = (2 * RADIUS_KM * Math.sin(angle / 2)).toFixed(2);
      // Just after each lap closes, say so before the next one gets going.
      if (caption.current) caption.current.textContent = lap > 0 && turns - lap < 0.14 ? `Lap ${lap} done. Back where you started.` : `Lap ${lap + 1} · ${(turns * 2 * Math.PI * RADIUS_KM).toFixed(2)} km ridden`;
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { draw(0.375); return; }
    let frame = 0; const began = performance.now() - LAP_MS * 0.08;
    const tick = (now: number) => { draw((now - began) / LAP_MS); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  const start = at(0);
  return <div className="orbit" role="img" aria-label="A rider laps a one kilometre circle. Distance from the start climbs to two kilometres, then returns to zero at the end of every lap.">
    <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true" focusable="false">
      <circle className="orbit-ticks" cx={CENTER} cy={CENTER} r={RADIUS + 38} pathLength="360" strokeDasharray="0.35 4.65" />
      <circle className="orbit-ticks-major" cx={CENTER} cy={CENTER} r={RADIUS + 38} pathLength="360" strokeDasharray="0.5 89.5" strokeDashoffset="0.25" />
      <circle className="orbit-track" cx={CENTER} cy={CENTER} r={RADIUS} />
      <line ref={chord} className="orbit-chord" x1={start.x} y1={start.y} x2={start.x} y2={start.y} />
      <circle className="orbit-start" cx={start.x} cy={start.y} r="13" />
      <circle ref={rider} className="orbit-rider" cx={start.x} cy={start.y} r="13" />
    </svg>
    <div className="orbit-readout" aria-hidden="true">
      <span>Distance from start</span>
      <strong><span ref={figure}>0.00</span><small>km</small></strong>
      <em ref={caption}>Lap 1 · 0.00 km ridden</em>
    </div>
  </div>;
}
