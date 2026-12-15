import { useEffect, useRef } from 'react';

// A 4×4 contact sheet of tonal frames, marked up the way an editor would:
// keepers circled, rejects crossed. The marks are what Decisively does.
// Each mark is drawn in its own frame's 150×100 box, so it never stretches.
const TONES: [string, string, number][] = [
  ['#8d949a', '#4b5157', 160], ['#a7adb1', '#6a7177', 200], ['#5a6168', '#2f3439', 120], ['#9ba1a6', '#5f666c', 180],
  ['#767d83', '#3a3f45', 140], ['#b3b8bb', '#7b8288', 220], ['#6b7278', '#2b3035', 100], ['#90979c', '#545b61', 190],
  ['#a0a6aa', '#62696f', 150], ['#5e656b', '#33383d', 210], ['#868d92', '#474d53', 130], ['#adb2b5', '#6f767c', 170],
  ['#72797f', '#3d4248', 200], ['#979ea2', '#596066', 110], ['#626970', '#30353a', 160], ['#a9aeb2', '#6d7479', 230],
];
const KEEP = new Set([1, 6, 13]);
const REJECT = new Set([3, 8, 10, 15]);

/** A loose loop that overshoots its start, like a marker circle. */
function loop(i: number): string {
  const pts: string[] = [];
  const start = -2.5 + (i % 3) * 0.35;
  const n = 64;
  for (let k = 0; k <= n; k++) {
    const t = start + (k / n) * Math.PI * 2.14;
    const grow = 1 + 0.06 * (k / n);                   // the end lands a little wide
    const wob = 1 + 0.025 * Math.sin(k * 0.45 + i);
    pts.push(`${(75 + Math.cos(t) * 82 * grow * wob).toFixed(1)},${(50 + Math.sin(t) * 56 * grow * wob).toFixed(1)}`);
  }
  return `M${pts.join(' L')}`;
}

const CROSS = 'M38,26 L113,75 M111,24 L40,73';

export function ContactSheet() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.querySelectorAll<SVGPathElement>('.mark').forEach((p) => p.style.setProperty('--len', String(Math.ceil(p.getTotalLength()))));
    el.classList.add('draw');
  }, []);

  let order = 0;
  return (
    <figure style={{ margin: 0 }}>
      <div className="sheet" ref={ref} role="img"
        aria-label="A contact sheet of sixteen frames. Three are circled as keepers and four are crossed out as rejects.">
        <div className="sheet-grid">
          {TONES.map(([a, b, deg], i) => {
            const mark = KEEP.has(i) ? loop(i) : REJECT.has(i) ? CROSS : null;
            return (
              <div key={i} className="cell">
                <div className="frame" style={{
                  background: `radial-gradient(ellipse at ${30 + (i * 17) % 45}% ${35 + (i * 11) % 30}%, #ffffff22, transparent 55%), linear-gradient(${deg}deg, ${a}, ${b})`,
                }}><span>{14 + Math.floor(i / 2)}{i % 2 ? 'A' : ''}</span></div>
                {mark && (
                  <svg className="cell-mark" viewBox="0 0 150 100" aria-hidden="true">
                    <path d={mark} className={`mark${REJECT.has(i) ? ' mark-x' : ''}`} style={{ ['--delay' as string]: `${300 + order++ * 170}ms` }} />
                  </svg>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <figcaption className="sheet-caption">Circled: keep. Crossed out: reject. Decisively marks every frame this way, and you check its work.</figcaption>
    </figure>
  );
}
