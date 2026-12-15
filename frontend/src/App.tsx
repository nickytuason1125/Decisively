import { useState, useEffect, useCallback, useMemo, useRef, memo, lazy, Suspense } from "react";
import axios from "axios";
import {
  FolderOpen, Layers, FileDown, RefreshCw,
  ImageOff, X, Sparkles, Flag,
  LayoutGrid, RectangleHorizontal, SlidersHorizontal,
  Download, CheckSquare, ArrowUpDown, ArrowUp, ArrowDown,
  Wand2, Zap, Eye, EyeOff, Upload, Search,
} from "lucide-react";
import { Button } from "./components/ui/Button";
import { Chip } from "./components/ui/Chip";
import { Segmented } from "./components/ui/Segmented";
import { AnnotatedMark } from "./components/ui/GradeRule";
import { Modal } from "./components/ui/Modal";
import { CommandPalette } from "./components/ui/CommandPalette";
import { KbdHint } from "./components/ui/Kbd";
import { Field, TextArea } from "./components/ui/Field";
import { StarRating } from "./components/ui/StarRating";
import { ExifPanel } from "./components/ExifPanel";
import { CloudLLMSettings, type CloudStatusSummary } from "./components/CloudLLMSettings";
import { AppHeader, CloudPill } from "./components/chrome/AppHeader";
import { AppRail } from "./components/chrome/AppRail";
import { ConnectionBanner } from "./components/chrome/ConnectionBanner";
import { GalleryFilterBar } from "./components/chrome/GalleryFilterBar";
import { CloudSettingsModal } from "./components/chrome/CloudSettingsModal";
import { Switch } from "./components/ui/Switch";
import { BrandMark } from "./components/ui/BrandMark";
import { Thumb } from "./components/photo/Thumb";
import { Filmstrip, GridView as GridViewRaw } from "./components/views/GridView";
import { WelcomeStage } from "./components/views/WelcomeStage";
import { LoupeStage as LoupeStageRaw } from "./components/views/LoupeStage";
import { AnalysisPanel as AnalysisPanelRaw } from "./components/views/AnalysisPanel";
import { regionGuide, tierColor, tierIcon, tierHeat } from "./lib/regions";
import type { RegionTier } from "./lib/regions";
import { aspectDim } from "./lib/aspects";
import { mergeDropped, nativeArrivedFor, shouldOpenPicker, dropCullTarget, parentDir, emptyDropMessage, NATIVE_DROP_WAIT_MS } from "./lib/dropIntake";

// Code-split secondary tabs and modals so initial JS heap and parse cost stay small.
const CreativeDirector = lazy(() => import("./components/views/CreativeDirector").then(m => ({ default: m.CreativeDirector })));
const ExportModal      = lazy(() => import("./components/views/ExportModal").then(m => ({ default: m.ExportModal })));
const RatingCheck      = lazy(() => import("./components/views/RatingCheck").then(m => ({ default: m.RatingCheck })));
const SimilarShots     = lazy(() => import("./components/views/SimilarShots").then(m => ({ default: m.SimilarShots })));
const FolderBrowser    = lazy(() => import("./components/views/FolderBrowser").then(m => ({ default: m.FolderBrowser })));
const DropPreview      = lazy(() => import("./components/views/DropPreview").then(m => ({ default: m.DropPreview })));
import { T, gradeRule, gradeKey, gradeLabel, formatScore } from "./theme/tokens";
import { cn } from "./lib/cn";
import ErrorBoundary from "./ErrorBoundary";
import { API, isTauri, photoUrl, sanitizePath, thumbUrl } from "./lib/api";
import { cullScope } from "./lib/cullScope";
import { APP_VERSION } from "./lib/version";
import { useGuardedInterval } from "./hooks/useGuardedInterval";
import { useConnectionWatch } from "./hooks/useConnectionWatch";
import { useWindowedGrid } from "./hooks/useWindowedGrid";
import { gc, ramReadiness, calibratedAspects } from "./lib/grading";
import { cullEstimate } from "./lib/cullEstimate";
import { lruSetRecord } from "./lib/lru";

/* The three hot views are memoized at the import boundary: during grading,
 * progress ticks re-render App, but with stable props these 60 KB+ subtrees
 * are skipped entirely. Prop stability is maintained by useCallback handlers
 * (handleGridSelect / handleToggleDupes) and memoized derived data. */
const GridView      = memo(GridViewRaw);
const LoupeStage    = memo(LoupeStageRaw);
const AnalysisPanel = memo(AnalysisPanelRaw);

/* The second palette that used to live here is gone.
 *
 * `C` declared its own twenty literals — a blue-black ground (#0a0a0d), a
 * blue-grey ink ramp and a green/amber/red grade set — while src/theme/tokens.css
 * declared a neutral ground (#1a1a1a), a neutral ink ramp and a teal/silent/dim
 * grade set. Both were live at once, in the same window, so the app rendered two
 * different greys depending on which half of the file drew the pixel, and editing
 * tokens.css moved only half the UI.
 *
 * Everything now reads T.* from theme/tokens.ts, which returns var(--x) rather
 * than a value, so tokens.css is the only file where a colour is decided. */

/* The grade vocabulary. Everything downstream inherits from these, which is why
 * they are the first thing converted — see src/theme/tokens.ts.
 *
 * Mid is deliberately silent. It is the majority bucket, so an amber badge on
 * every Mid frame put colour on most of the grid and made the machine's least
 * confident verdict its loudest. Neutral ink and no rule instead. */

/* Stable photo identity. IDs used to be `p-${index}`, so re-grading or
 * restoring the catalog re-indexed every photo mid-session — any selection
 * state keyed by id pointed at the wrong frame afterwards. Deriving the id
 * from the path keeps identity stable across reloads, re-grades and merges. */
/** Case- and separator-insensitive folder keys (Windows hands back C:\x and c:/x). */
const folderKey = (f: string): string => f.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const parentKey = (path: string): string => folderKey(path.replace(/[\\/][^\\/]*$/, ''));

/** The platform's shortcut modifier, as Windows and macOS users read it (UX audit #11). */
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** A /api/list-folder entry → a gallery photo. Photos graded before arrive
 * with their stored grade (UX audit #3); new ones start as Pending. */
const fromListing = (p: any) => ({
  breakdown:{}, critique:'', reasoning_log:'', is_verified:false, stars:0, score:0,
  ...p, grade: p.grade || 'Pending', exif: p.exif || {}, id: photoId(p.path),
});

const photoId = (path: string): string => {
  let h = 5381;
  for (let i = 0; i < path.length; i++) h = ((h << 5) + h + path.charCodeAt(i)) | 0;
  return `p-${(h >>> 0).toString(36)}`;
};

/* Vision-critique region guide + tier colours moved to lib/regions.ts —
 * shared by the loupe stage, the analysis panel and the critique heatmap. */

/* gLow() mapped each grade to a 14% tinted badge background. Deleted: the
 * machine's verdict is a 2px rule under the frame, not a filled badge behind
 * text. gl() was a duplicate of gradeLabel() in theme/tokens.ts. */
// gIcon() lived here — it mapped grades to ✅ / ⚠️ / ❌. It had no callers left,
// and emoji-as-status is the clearest "generated interface" tell there is. The
// grade is carried by the rule under each frame instead. Do not reintroduce it.

const _SLOGANS: Array<[RegExp, string]> = [
  // Patterns match the backend's (model-agnostic) progress wording. Never put a
  // model name in the SLOGAN text — these strings are shown to the user.
  [/scanning folder|found \d+|already graded/i, "Pulling the contact sheet…"],
  [/checking image files|unusable images/i,     "Culling the camera-shake casualties…"],
  [/analyz|image analysis/i,                    "Reading the light in every frame…"],
  [/near-duplicate|marking duplicates/i,        "Picking the best frame from each burst…"],
  [/preparing deep analysis/i,                  "The photo editor is pulling up a chair…"],
  [/judging each photo|deep analysis ready/i,   "Studying composition, moment, and story…"],
  [/scoring image quality|quality scoring/i,    "Running the darkroom technical check…"],
  [/light and contrast/i,                       "Measuring the exposure…"],
  [/style reference|creative brief/i,           "Comparing against the reference portfolio…"],
  [/taste profile/i,                            "Recalling your editorial eye…"],
  [/refining composition/i,                     "Second shooter weighing in…"],
  [/sequenc|assigning grades|building your gallery/i, "Building the selects…"],
  [/combining scores/i,                         "Matching each frame to its genre…"],
  [/saving results|photo details/i,             "Filing the contact sheet…"],
];
function toSlogan(desc: string): string {
  if (!desc) return '';
  for (const [re, slogan] of _SLOGANS) {
    if (re.test(desc)) return slogan;
  }
  return desc;
}


/* RevealSentinel moved to components/views/SimilarShots.tsx with its only
 * consumer. FilmThumb and GridView moved to components/views/GridView.tsx —
 * see that file. StarRating moved to components/ui/StarRating.tsx. The copy
 * that lived here shadowed it, so the shared component sat imported by nobody
 * while this one painted stars in oklch(70% .18 72) — an amber about ten
 * degrees in hue from the old grade accent. At 11px over a photograph the two
 * were the same colour, carrying two unrelated meanings inside one cell.
 * Stars are the photographer's judgement, so they belong to --mark; the
 * machine's grade gives up colour. */

/* ExifBlock moved to components/ExifPanel.tsx — see that file for why it is
 * grouped now. It was the last component still setting its values in
 * 'SF Mono', a macOS font that does not exist on this machine, so the one
 * panel that is entirely numbers was the one not set in the app's mono face. */

/* ExportModal moved to components/views/ExportModal.tsx. */

/* GridView moved to components/views/GridView.tsx. */

/* ── Critique trigger parser ────────────────────────────────────── */
// Parses <trigger type="blur|heatmap|grid">text</trigger> tags emitted by the
// jury LLM into hoverable inline spans that drive the image overlay state.
// Falls back to plain text if the LLM produces no tags.
function parseCritique(
  text: string,
  onEnter: (type: string) => void,
  onLeave: () => void,
): React.ReactNode[] {
  const RE = /<trigger\s+type="([^"]+)">([^<]*)<\/trigger>/g;
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let key  = 0;
  let m: RegExpExecArray | null;
  const COLORS: Record<string, string> = {
    blur:    T.alarmWarn,
    heatmap: T.alarmCrit,
    grid:    T.ink2,
  };
  while ((m = RE.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const typ   = m[1];
    const label = m[2];
    const col   = COLORS[typ] ?? T.ink2;
    nodes.push(
      <span key={key++}
        onMouseEnter={() => onEnter(typ)}
        onMouseLeave={onLeave}
        style={{ cursor:'pointer', textDecorationLine:'underline', textDecorationStyle:'dotted',
                 textUnderlineOffset:'2px', color:col, fontWeight:600 }}
      >{label}</span>
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes.length ? nodes : [text];
}

function buildReasoningFromBreakdown(score: number, grade: string, breakdown: Record<string,number>): string {
  // Intentional low-light / chiaroscuro / soft-focus detection.
  // Strong Narrative intent alongside lower Lighting CLIP score = deliberate mood.
  const narrativeScore = (breakdown['Narrative'] ?? 0) as number;
  const lightingScore  = (breakdown['Lighting']  ?? 1.0) as number;
  const isMoody = narrativeScore >= 0.38 && lightingScore < 0.55;

  const NOTES_LIGHTING: [number,string][] = isMoody
    ? [[0.78,"Light has direction and authority — shadow play is doing the work."],[0.62,"Light is readable; contrast holds."],[0.45,"Low-key rendering — shadow weight reads as intentional mood."],[0,"Deep shadow dominance. Chiaroscuro or available-light approach — darkness as intent."]]
    : [[0.78,"Light has direction and authority — shadow play is doing the work."],[0.62,"Light is readable; contrast holds."],[0.45,"Flat light. No drama, no depth — nothing to push the subject forward."],[0,"Light is fighting the image. Blown highlights or dead-flat exposure."]];

  const NOTES_TECHNICAL: [number,string][] = isMoody
    ? [[0.78,"Technical execution disappears into the image — as it should."],[0.62,"Technically clean. No distraction."],[0.45,"Soft rendering or organic grain — intentional aesthetic signature, not a failure."],[0,"Technical compromise is visible — in fine-art work, intentional grain and glow are valid."]]
    : [[0.78,"Technical execution disappears into the image — as it should."],[0.62,"Technically clean. No distraction."],[0.45,"Some softness or exposure drift. Manageable, not invisible."],[0,"Technical failure is visible — motion blur, clipping, or heavy noise."]];

  const NOTES: Record<string, [number,string][]> = {
    Composition:     [[0.78,"Frame is airtight — every element earns its place."],[0.62,"Geometry works; the eye moves without fighting the edges."],[0.45,"Framing is serviceable but the edges carry dead weight."],[0,"Frame is loose — crop it or reshoot it."]],
    Lighting:        NOTES_LIGHTING,
    Narrative:       [[0.78,"The moment is decisive — gesture or tension frozen at exactly the right frame."],[0.62,"A moment caught, not staged — feels authentic."],[0.45,"Something is happening but nothing is at stake."],[0,"No moment. The scene is static and the camera just witnessed it."]],
    'Human/Culture': [[0.78,"The human subject commands the frame — presence is undeniable."],[0.62,"Human element adds weight; the figure belongs here."],[0.45,"Figures are present but incidental — they don't anchor anything."],[0,"No human element. Architectural or environmental — works only if intentional."]],
    Technical:       NOTES_TECHNICAL,
  };

  const tier = grade?.includes('Strong') ? 'strong' : grade?.includes('Weak') ? 'weak' : 'mid';
  // Use the actual graded score for display — this is the final fused pipeline value.
  // avgScore is kept for internal note selection only (moody/chiaroscuro detection).
  const bdVals = Object.values(breakdown).filter(v => typeof v === 'number') as number[];
  const avgScore = bdVals.length > 0 ? bdVals.reduce((s, v) => s + v, 0) / bdVals.length : score;
  // Aspect notes are picked against the calibrated cut-points (0.78/0.62/0.45),
  // so the raw CLIP-scale subscores must be remapped onto the photo's own
  // calibrated score scale first — otherwise a Strong photo reads "Frame is
  // loose" in every row of its own analysis (2026-09-16).
  const cal = calibratedAspects(
    Object.fromEntries(Object.entries(breakdown).filter(([, v]) => typeof v === 'number')) as Record<string, number>,
    typeof score === 'number' && isFinite(score) ? score : avgScore,
  );
  const pct  = Math.round(score * 100);
  // Only rank real photographic aspects (keys with copy in NOTES). Excludes private
  // metadata and technical-audit fields so the Best/Weakest footer never names jargon.
  const sorted = Object.entries(cal)
    .filter(([k,v]) => typeof v === 'number' && k in NOTES)
    .sort((a,b) => b[1]-a[1]);
  const topKey    = sorted[0]?.[0]       ?? 'Narrative';
  const bottomKey = sorted.at(-1)?.[0]   ?? 'Technical';

  const VERDICT_LIGHTING_WEAK = isMoody
    ? "Atmospheric depth through shadow — low-key is the visual language here."
    : "Light is the problem here, not the solution.";
  const VERDICT_LIGHTING_MID = isMoody
    ? "Shadow and atmosphere doing most of the work — mood over exposure."
    : "Light is present but not working hard enough.";

  const VERDICT: Record<string, Record<string,string>> = {
    strong: { Narrative:"Street photographer's instinct — right place, right frame, right moment.", Composition:"Geometric authority. The structure carries the image.", Lighting:"Light as subject. Everything else serves the atmosphere.", 'Human/Culture':"The figure is the photograph. Everything else is context.", Technical:"Technically confident — the craft is invisible." },
    mid:    { Narrative:"The moment is there but the frame doesn't fully commit to it.", Composition:"Decent bones. The structure works but doesn't surprise.", Lighting: VERDICT_LIGHTING_MID, 'Human/Culture':"The human element is in the frame but not in control of it.", Technical:"Technically adequate. Won't lose the shot but won't win it either." },
    weak:   { Narrative:"No decisive moment — the shutter fired but nothing was caught.", Composition:"The frame is not resolved. Too much, too little, or in the wrong place.", Lighting: VERDICT_LIGHTING_WEAK, 'Human/Culture':"The subject is lost. Distance, angle, or timing killed it.", Technical:"Technical compromise dominates. The image can't recover from it." },
  };

  const LBL: Record<string,string> = { Narrative:'Moment', 'Human/Culture':'Human' };
  const verdict = VERDICT[tier]?.[topKey] ?? '';
  const lines: string[] = [tier[0].toUpperCase()+tier.slice(1)];
  if (verdict) lines.push(verdict);
  lines.push('');
  for (const [k,v] of sorted) {
    const note = (NOTES[k] ?? []).find(([t]) => v >= t)?.[1] ?? '';
    if (note) lines.push(`${LBL[k]??k}: ${note}`);
  }
  lines.push(`\nBest: ${LBL[topKey]??topKey}   ·   Weakest: ${LBL[bottomKey]??bottomKey}`);
  return lines.join('\n');
}

/* Aspect -> canonical dimension classifier moved to lib/aspects.ts - shared by App and the analysis panel. */

/* ── Factor Annotations overlay ────────────────────────────────── */
const REGION_BOX: Record<string, [number,number,number,number]> = {
  'top-third':    [0,      0,      1,    0.33],
  'center':       [0.2,    0.2,    0.6,  0.6],
  'bottom-third': [0,      0.67,   1,    0.33],
  'full':         [0,      0,      1,    1],
  'left-half':    [0,      0,      0.5,  1],
  'right-half':   [0.5,    0,      0.5,  1],
  'top-left':     [0,      0,      0.5,  0.5],
  'top-right':    [0.5,    0,      0.5,  0.5],
  'bottom-left':  [0,      0.5,    0.5,  0.5],
  'bottom-right': [0.5,    0.5,    0.5,  0.5],
};
/* Annotation marks are the MACHINE's, not the photographer's, so they stay cold
 * or neutral — --mark is reserved for his own rings and stars, and a factor
 * overlay wearing it would claim his authorship. */
const FACTOR_COLORS: Record<string, string> = {
  blur:    T.alarmWarn,
  heatmap: T.alarmCrit,
  grid:    T.ink2,
};

const _INK  = T.ink;
const _SH   = `0 0 8px ${T.well}, 0 1px 3px ${T.well}`;
const _MONO = "var(--font-mono)";

function FactorAnnotations({ factors }: { factors: any[] }) {
  if (!factors || factors.length === 0) return null;
  return (
    <svg
      style={{ position:'absolute', top:0, left:0, width:'100%', height:'100%', pointerEvents:'none' }}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="fa-txt" x="-5%" y="-20%" width="110%" height="140%">
          <feDropShadow dx="0" dy="0" stdDeviation="2.5" floodColor={T.well} floodOpacity="1"/>
        </filter>
      </defs>
      {factors.map((f: any, i: number) => {
        const [bx, by, bw, bh] = REGION_BOX[f.region] ?? REGION_BOX['full'];
        const isStrength = (f.impact ?? 0) > 0;
        const isWeakness = (f.impact ?? 0) < 0;
        const color = isStrength ? T.gradeStrong : isWeakness ? T.alarmCrit : (FACTOR_COLORS[f.type] ?? T.ink2);

        // Region in %, clamped so edges are always inside the frame
        const rx = bx * 100, ry = by * 100, rw = bw * 100, rh = bh * 100;
        const rx2 = rx + rw, ry2 = ry + rh;
        // Center point
        const cx = rx + rw / 2, cy = ry + rh / 2;

        // Label: inside top-left of region, always on-screen
        const lx = Math.max(1, Math.min(rx + 1.5, 70));
        const ly = Math.max(4, ry + 5);

        const impactAbs = Math.round(Math.abs(f.impact ?? 0) * 100);
        const badge = isStrength ? `[+${impactAbs}]` : isWeakness ? `[-${impactAbs}]` : null;
        const glyph = isStrength ? '●' : isWeakness ? '✕' : '○';

        return (
          <g key={i}>
            {/* Region fill wash */}
            <rect x={`${rx}%`} y={`${ry}%`} width={`${rw}%`} height={`${rh}%`}
              fill={color} fillOpacity="0.10" stroke="none"/>

            {/* Region border */}
            <rect x={`${rx}%`} y={`${ry}%`} width={`${rw}%`} height={`${rh}%`}
              fill="none" stroke={color} strokeWidth="1.8" strokeOpacity="0.75"
              strokeDasharray="6 3"/>

            {/* Strength: bold dashed ellipse around region */}
            {isStrength && (
              <ellipse cx={`${cx}%`} cy={`${cy}%`}
                rx={`${rw * 0.44}%`} ry={`${rh * 0.42}%`}
                fill="none" stroke={T.gradeStrong} strokeWidth="2.2"
                strokeOpacity="0.85" strokeDasharray="7 4"/>
            )}

            {/* Weakness: bold X-strike */}
            {isWeakness && (<>
              <line x1={`${rx + rw*0.06}%`} y1={`${ry + rh*0.06}%`}
                    x2={`${rx + rw*0.94}%`} y2={`${ry + rh*0.94}%`}
                stroke={T.alarmCrit} strokeWidth="2.2" strokeOpacity="0.8"/>
              <line x1={`${rx + rw*0.94}%`} y1={`${ry + rh*0.06}%`}
                    x2={`${rx + rw*0.06}%`} y2={`${ry + rh*0.94}%`}
                stroke={T.alarmCrit} strokeWidth="2.2" strokeOpacity="0.8"/>
            </>)}

            {/* Center dot */}
            <circle cx={`${cx}%`} cy={`${cy}%`} r="0.6%"
              fill={color} fillOpacity="1"/>

            {/* Connector: center dot → label */}
            <line x1={`${cx}%`} y1={`${cy}%`} x2={`${lx}%`} y2={`${ly}%`}
              stroke={color} strokeWidth="1" strokeOpacity="0.5" strokeDasharray="3 3"/>

            {/* Label: glyph + name + badge, inside region */}
            <text x={`${lx}%`} y={`${ly}%`}
              fill={color} fontSize="12" fontWeight="700"
              fontFamily="var(--font-mono)"
              filter="url(#fa-txt)">
              {glyph} {f.label}{badge ? ` ${badge}` : ''}
            </text>

            {/* Note on second line */}
            {f.note && (
              <text x={`${lx}%`} y={`${Math.min(ly + 4, ry2 - 2)}%`}
                fill={color} fontSize="10" fillOpacity="0.75"
                fontFamily="var(--font-mono)"
                filter="url(#fa-txt)">
                {f.note}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/* ── Analysis HUD — pen-notation corner annotation on the image ──── */
function AnalysisHUD({ grade, score, breakdown }: { grade: string; score: number; breakdown: Record<string,number> }) {
  const ASPECT_KEYS = ['Technical','Composition','Lighting','Narrative','Human/Culture'];
  const aspects = ASPECT_KEYS.map(k => [k, (breakdown[k] ?? 0)] as [string,number]);
  const maxV = Math.max(...aspects.map(([,v]) => v));
  const minV = Math.min(...aspects.map(([,v]) => v));
  const pct  = Math.round(score * 100);
  const gradeColor = gc(grade);
  return (
    <div style={{ position:'absolute', bottom:62, left:20, pointerEvents:'none', zIndex:2 }}>
      {/* Score + grade written directly on the photo */}
      <div style={{ display:'flex', alignItems:'baseline', gap:6, marginBottom:10 }}>
        <span style={{ fontFamily:_MONO, fontSize:'var(--text-xl)', fontWeight:500, lineHeight:'var(--leading-none)',
          color:gradeColor, textShadow:_SH, letterSpacing:'var(--track-tight)' }}>{pct}</span>
        <span style={{ fontFamily:_MONO, fontSize:'var(--text-xs)', color:_INK, textShadow:_SH, opacity:.45 }}>/100</span>
        <span style={{ fontFamily:_MONO, fontSize:'var(--text-xs)', fontWeight:500, 
          color:gradeColor, textShadow:_SH, marginLeft:4 }}>{gradeLabel(grade).toUpperCase()}</span>
      </div>
      {/* Aspect scores as pen-ruled tick lines */}
      <div style={{ display:'flex', flexDirection:'column', gap:5 }}>
        {aspects.map(([k, v]) => {
          const vpct = Math.round((v as number) * 100);
          const isTop = v === maxV;
          const isBot = v === minV && v !== maxV;
          const col = isTop ? T.gradeStrong : isBot ? T.gradeWeak : _INK;
          const filled = vpct * 0.76;
          return (
            <div key={k} style={{ display:'flex', alignItems:'center', gap:8 }}>
              <span style={{ fontFamily:_MONO, fontSize:'var(--text-xs)', color:col, textShadow:_SH,
                width:82, textAlign:'right', flexShrink:0, opacity:.85, letterSpacing:'var(--track-body)' }}>
                {k}
              </span>
              <svg width="80" height="9" style={{ flexShrink:0, overflow:'visible' }}>
                <line x1="0" y1="4.5" x2="76" y2="4.5" stroke={`${col}`} strokeWidth="0.75" opacity="0.25"/>
                <line x1="0" y1="4.5" x2={filled} y2="4.5" stroke={col} strokeWidth="1.5" strokeLinecap="round"/>
                <line x1={filled} y1="1" x2={filled} y2="8" stroke={col} strokeWidth="1.5" strokeLinecap="round"/>
              </svg>
              <span style={{ fontFamily:_MONO, fontSize:'var(--text-xs)', fontWeight:500, color:col,
                textShadow:_SH, flexShrink:0, width:22 }}>{vpct}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── Niche registry (mirrors src/niche_registry.py) ─────────────── */
const NICHE_GROUPS = [
  { category: "Street & Documentary", niches: [
    { key: "classic_street",  label: "Classic Street" },
    { key: "documentary",     label: "Documentary" },
    { key: "photojournalism", label: "Photojournalism" },
    { key: "travel_cultural", label: "Travel & Cultural" },
  ]},
  { category: "Architecture & Space", niches: [
    { key: "architectural", label: "Architectural" },
    { key: "liminal",       label: "Liminal / Atmospheric" },
    { key: "urban_city",    label: "Urban & City" },
  ]},
  { category: "Light & Mood", niches: [
    { key: "night",         label: "Night Photography" },
    { key: "long_exposure", label: "Long Exposure" },
    { key: "fine_art",      label: "Fine Art" },
    { key: "minimalist",    label: "Minimalist" },
  ]},
  { category: "Subject-Focused", niches: [
    { key: "portrait",          label: "Portrait" },
    { key: "wildlife",          label: "Wildlife" },
    { key: "fashion_editorial", label: "Fashion & Editorial" },
    { key: "sports_action",     label: "Sports & Action" },
    { key: "wedding",           label: "Wedding" },
  ]},
  { category: "Creative & Specialized", niches: [
    { key: "landscape",    label: "Landscape" },
    { key: "abstract",     label: "Abstract" },
    { key: "macro",        label: "Macro / Close-up" },
    { key: "experimental", label: "Experimental" },
  ]},
];

/* ── App ────────────────────────────────────────────────────────── */
export default function App() {
  const [folder,     setFolder]     = useState("");
  const [preset,     setPreset]     = useState("classic_street");
  const [photos,     setPhotos]     = useState<any[]>([]);
  const [carousel,   setCarousel]   = useState<any[]>([]);
  const [saved,      setSaved]      = useState<{name: string; sequence: any[]}[]>([]);
  const [loading,      setLoading]      = useState(false);
  const [listLoading,  setListLoading]  = useState(false);
  const [gradeProgress, setGradeProgress] = useState(0);
  // Smoothed twin of gradeProgress: the backend emits progress in coarse,
  // unevenly spaced jumps (and a fully-cached run fires a single 1.0 tick),
  // so the raw value snaps 0→100 in one frame. The bar renders this eased
  // value instead; gradeProgress stays the exact target for ETA math.
  const [gradeProgressDisplay, setGradeProgressDisplay] = useState(0);
  const gradeProgressDisplayRef = useRef(0);
  const [gradeDesc,     setGradeDesc]     = useState("");
  // Encoder quality tier chosen for this run ("Fast" | "Balanced" | "Pro").
  // Deliberately a plain quality word — never a model name.
  const [gradeQuality,  setGradeQuality]  = useState("");
  const [gradeStartMs,  setGradeStartMs]  = useState<number | null>(null);
  const [gradeEtaSecs,  setGradeEtaSecs]  = useState<number | null>(null);
  const [toast,      setToast]      = useState<{msg: string; type: "success"|"error"|"info"; ms?: number} | null>(null);
  const [catalogSaveFailed, setCatalogSaveFailed] = useState(false);
  const [selId,      setSelId]      = useState<string | null>(null);
  /* Rehydrated per-photo detail (breakdown/reasoning_log) for the selected
   * photo — catalog rows ship slim; an entry here means "already fetched". */
  const [detailById, setDetailById] = useState<Record<string, any>>({});
  const [nicheRec,   setNicheRec]   = useState<any>(null);
  const [nicheDetecting, setNicheDetecting] = useState(false);
  const [infoTab,    setInfoTab]    = useState<"exif"|"breakdown"|"analysis">("breakdown");
  const [scanMode,   setScanMode]   = useState(false);
  const [deepGrade,  setDeepGrade]  = useState(false);
  // LLM work is cloud-only: Deep grade, critiques and Story need the cloud
  // model. Fetched on mount and updated by <CloudLLMSettings>.
  const [cloudStatus, setCloudStatus] = useState<CloudStatusSummary | null>(null);
  const [cloudModalOpen, setCloudModalOpen] = useState(false);
  const sseConnectedRef = useRef(false);
  const refreshCloudStatus = useCallback(() => {
    axios.get(`${API}/api/cloud-llm`)
      .then(r => {
        const d = r.data;
        if (!d) return;
        setCloudStatus({
          active: Boolean(d.active),
          model: String(d.model ?? ''),
          enabled: Boolean(d.enabled),
          has_key: Boolean(d.has_key),
          month_usd: typeof d.month_usd === 'number' ? d.month_usd : 0,
          monthly_cap_usd: typeof d.monthly_cap_usd === 'number' ? d.monthly_cap_usd : 0,
          requests: typeof d.usage?.requests === 'number' ? d.usage.requests : 0,
        });
      })
      .catch(() => {});
  }, []);
  useEffect(() => { refreshCloudStatus(); }, [refreshCloudStatus]);
  // Deep grade is OFF by default (UX audit #9): it costs money per photo and
  // lost its accuracy A/B against the local grader. It needs the cloud model.
  const onDeepGradeChange = useCallback((v: boolean) => { setDeepGrade(v); }, []);
  useEffect(() => {
    if (cloudStatus && !cloudStatus.active) setDeepGrade(false);
  }, [cloudStatus]);   // OFF = fast SigLIP zero-shot; ON = cloud model reads each photo
  const [graderUsed, setGraderUsed] = useState<'fast'|'deep'|'scan'|null>(null);  // which grader actually ran (transparency badge)
  // How often Strong/Mid/Weak matched the photographer's ratings on shoots the
  // grader was not trained on (GET /api/accuracy) — null until measured.
  const [matchRate, setMatchRate] = useState<number | null>(null);
  const [mainTab,    setMainTab]    = useState<"gallery"|"duplicates"|"creative">("gallery");
  /* Duplicates view: groups render incrementally (4 at a time via a scroll
   * sentinel) so 119 groups × ~150 thumbs never mount at once. */
  const [dupGroupsShown, setDupGroupsShown] = useState(4);
  useEffect(() => { setDupGroupsShown(4); }, [mainTab]);
  const revealMoreDupGroups = useCallback(() => setDupGroupsShown(n => n + 4), []);
  /* RAM chip popover — the crit chip must offer an action, not just an alarm. */
  const [ramPopoverOpen, setRamPopoverOpen] = useState(false);
  const [seqMode,    setSeqMode]    = useState<'auto'|'director'|'story'|'competition'>('story');
  const [directorPrompt,  setDirectorPrompt]  = useState('');
  const [directorResult,  setDirectorResult]  = useState<any>(null);
  const [directorLoading, setDirectorLoading] = useState(false);
  const [directorPool,    setDirectorPool]    = useState<any[]>([]);
  const [mogcoTarget]     = useState(5);   // default story length; story building lives in the Story tab, not culling
  const [mogcoMinScore,   setMogcoMinScore]   = useState(0.45);
  const [uploadLoading,   setUploadLoading]   = useState(false);
  const [uploadDragOver,  setUploadDragOver]  = useState(false);
  const [loupeMode,  setLoupeMode]  = useState<"loupe"|"grid">("loupe");
  const [subjType,   setSubjType]   = useState<string | null>(null);
  const [locked,     setLocked]     = useState<Set<string>>(new Set());
  const [used,       setUsed]       = useState<Set<string>>(new Set());
  const [redacted,      setRedacted]      = useState<Set<string>>(new Set());
  const [showDuplicates,setShowDuplicates] = useState(false);
  const [missingNoteHidden, setMissingNoteHidden] = useState(false);
  const [folders,      setFolders]      = useState<string[]>([]);
  // A folder in `folders` grades in FULL unless it's ALSO a key with entries
  // in the explicit_paths sent to /api/grade/v2/stream. `wholeFolders` tracks
  // which folders in `folders` were added whole (handleAddFolder) rather than
  // via individually-checked photos — those always win over any narrowing,
  // even if some of their photos were also individually picked at some point.
  const [wholeFolders, setWholeFolders] = useState<Set<string>>(new Set());
  // Every individually-checked (not whole-folder) photo path added so far,
  // across every folder visited this session. Grouped by parent folder at
  // grade time to build the request's explicit_paths.
  const [pickedPaths,  setPickedPaths]  = useState<Set<string>>(new Set());
  const [browserMode,  setBrowserMode]  = useState<'open'|'add'|'relink'>('open');
  const [catalogBanner,setCatalogBanner]= useState(false);
  const saveTimerRef       = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipFolderLoadRef  = useRef(false);
  const [showBrowser,setShowBrowser]= useState(false);
  // Last folder browsed (UX audit #14); empty → the picker starts in Pictures.
  const [bPath,      setBPath]      = useState<string>(() => localStorage.getItem('fc.lastBrowsePath') ?? '');
  useEffect(() => { if (bPath) localStorage.setItem('fc.lastBrowsePath', bPath); }, [bPath]);
  const [bFolders,   setBFolders]   = useState<string[]>([]);
  const [bImages,    setBImages]    = useState<string[]>([]);
  const [bSelFolders, setBSelFolders] = useState<Set<string>>(new Set());
  // Individually-checked photos in the folder browser's image grid (add mode
  // only). Ephemeral — resets on navigate/close, unlike pickedPaths which
  // accumulates for the whole session.
  const [bSelImages, setBSelImages] = useState<Set<string>>(new Set());
  const [lastBClick, setLastBClick] = useState<number | null>(null);
  const [bLoading,   setBLoading]   = useState(false);
  const [copied,     setCopied]     = useState(false);
  const [rightW,     setRightW]     = useState(280);
  const [filmThumbH, setFilmThumbH] = useState(84);
  const [showFilename,setShowFilename] = useState(true);
  const [showTweaks, setShowTweaks] = useState(false);
  const [filterGrade,setFilterGrade] = useState<string | null>(null);
  const [filterStars,setFilterStars] = useState<number | null>(null);
  /* Face-signal filter — 'any': at least one detected face; 'soft': the
   * subject was detected but measures softer than the frame (face_signals
   * focus ratio < 0.6), i.e. the missed-focus case no aesthetic grader
   * catches. null: off. Works on the 24k+ existing rows that already carry
   * grade-time face summaries — no re-grade needed. */
  const [filterFaces,setFilterFaces] = useState<'any'|'soft'|null>(null);
  const [sortScore,  setSortScore]   = useState<'desc'|'asc'|null>(null);
  const [exportModal,setExportModal] = useState(false);
  const [ratingCheck, setRatingCheck] = useState(false);
  const [selectedIds,setSelectedIds] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode]  = useState(false);
  const [showStarSort, setShowStarSort] = useState(false);
  const [seqMinStars, setSeqMinStars]   = useState(0);
  const [dragOver,    setDragOver]      = useState(false);
  const [backendReady,   setBackendReady]   = useState(false);
  const [backendError,   setBackendError]   = useState(false);
  // Batch 4: non-null when the backend's build version disagrees with the UI's.
  const [staleBackend,   setStaleBackend]   = useState<string | null>(null);
const [staleBundle,    setStaleBundle]    = useState(false);
  const [graderStatus,   setGraderStatus]   = useState<{last_mode:string,draft_available:boolean,verify_available:boolean,last_error:string|null,qwen_warm:boolean,qwen_int4_cached?:boolean,qwen_loading:boolean,qwen_download_pct:number|null,warmup_done:boolean,warmup_running:boolean,compute_device?:string,vram_free_gb?:number|null,vram_total_gb?:number|null,gpu_name?:string|null,ram_free_gb?:number|null,ram_total_gb?:number|null,ram_min_gb?:number}|null>(null);
  // Live system-memory snapshot, polled every 2 s (see /api/system/ram) so the RAM
  // readiness indicator tracks Task Manager in real time rather than refreshing
  // only on modal open.
  const [sysRam, setSysRam] = useState<{ram_free_gb:number|null,ram_total_gb:number|null,ram_percent:number|null,ram_min_gb:number,ram_phys_free_gb?:number|null,ram_commit_free_gb?:number|null,commit_limited?:boolean,cloud_engine?:boolean}|null>(null);
  const [preGradeModal,  setPreGradeModal]  = useState<{photoCount:number; gradedCount?:number}|null>(null);
  const preGradeDialogRef = useRef<HTMLDivElement>(null);
  const [dropPreview, setDropPreview] = useState<{paths: string[]; skipped: number; subfolders: number} | null>(null);
  const nativeDropAt = useRef(0);          // when the Python handler last delivered paths
  // Drop-to-cull: the ticked photos the next cull must grade EXACTLY (set by
  // the preview's Cull, consumed when that cull starts, dropped if the dialog
  // is dismissed). cullToken fires the auto-open effect once per Cull click.
  const dropCullRef = useRef<{folders: string[]; explicit: Record<string, string[]>; count: number} | null>(null);
  const [cullToken, setCullToken] = useState(0);
  const lastCullToken = useRef(0);
  // Modal accessibility: Escape closes, Tab is trapped inside the dialog, and
  // focus is restored to the trigger on close (WCAG 2.1.2 / 2.4.3).
  useEffect(() => {
    if (!preGradeModal) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setPreGradeModal(null); return; }
      if (e.key !== 'Tab') return;
      const root = preGradeDialogRef.current;
      if (!root) return;
      const nodes = root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (!nodes.length) return;
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prevFocus?.focus?.(); };
  }, [preGradeModal]);
  // Default scope: "New photos only". Re-grading everything is the rarer,
  // heavier choice — an SD-card upload session must never silently re-grade
  // the whole library just because the user clicked through the modal.
  const [rescanAll,      setRescanAll]      = useState(false);
  const [heatmapB64,     setHeatmapB64]     = useState<string | null>(null);
  const [heatmapPath,    setHeatmapPath]    = useState<string | null>(null);
  const [showHeatmap,    setShowHeatmap]    = useState(false);
  const [critTrigger,    setCritTrigger]    = useState<string>('');
  const [heatmapLoading, setHeatmapLoading] = useState(false);
  const [pegFile,        setPegFile]        = useState<File | null>(null);
  const [pegHash,        setPegHash]        = useState<string | null>(null);
  // Pinned source paths (2026-09-22): frames the user locked from the last
  // build; sent with every creative-direction run so they reappear.
  const [creativePinned, setCreativePinned] = useState<string[]>([]);
  const [pegLoading,     setPegLoading]     = useState(false);
  // ── Semantic search state ─────────────────────────────────────────────────
  const [searchQuery,    setSearchQuery]    = useState("");
  const [searchResults,  setSearchResults]  = useState<Set<string> | null>(null); // Set of paths
  const [searchLoading,  setSearchLoading]  = useState(false);
  // ── Jury critique state ───────────────────────────────────────────────────
  const [juryLoading,    setJuryLoading]    = useState(false);
  const [juryCritique,   setJuryCritique]   = useState<string | null>(null);
  const [juryThink,      setJuryThink]      = useState<string | null>(null);
  const [juryCritPath,   setJuryCritPath]   = useState<string | null>(null);
  // ── Engine health state ───────────────────────────────────────────────────
  const [engineHealth,        setEngineHealth]        = useState<{ status: "checking"|"online"|"offline"; missing: string[] }>({ status: "checking", missing: [] });
  /* ollamaPs state removed 2026-08-30: polled every 15 s, never rendered anywhere. */
  const [bannerDismissed,     setBannerDismissed]     = useState(false);
  const [isDownloading,       setIsDownloading]       = useState(false);
  const [downloadProgress,    setDownloadProgress]    = useState(0);
  const [currentDownloadModel,setCurrentDownloadModel]= useState("");
  const [downloadError,       setDownloadError]       = useState<string | null>(null);
  const [updateRequired,      setUpdateRequired]      = useState(false);
  // ── Creative Direction state ──────────────────────────────────────────────
  const [creativeAnchor,   setCreativeAnchor]   = useState<string | null>(null);
  const [creativeResultsB, setCreativeResultsB] = useState<any[]>([]);
  const [creativePrompt,   setCreativePrompt]   = useState("");
  const [creativeMode,     setCreativeMode]     = useState<"canny"|"depth">("canny");
  // 4-10. Below 4 there is no sequence to speak of; above 10 the set stops
  // holding together. Default 7. Maps straight onto the API's n_target.
  const [creativeCount,    setCreativeCount]    = useState(7);
  const [creativeLoading,  setCreativeLoading]  = useState(false);
  const [creativeProgress, setCreativeProgress] = useState(0);
  const [creativeStage,    setCreativeStage]    = useState("");
  const [creativeResults,     setCreativeResults]     = useState<any[]>([]);
  const [creativeOutDir,      setCreativeOutDir]      = useState("");
  // Non-empty when the sequence was NOT art-directed: a score sort wearing a
  // story™s clothes. Shown, never swallowed.
  const [creativeFallback,    setCreativeFallback]    = useState("");
const [creativeDirectorNote, setCreativeDirectorNote] = useState("");
  // How tightly the chosen set hangs together, reported by story_selector.
  // Deliberately a readout, not a gate: no cohesion floor could be justified
  // without grading on a curve, so the number is shown and the user judges.
  const [creativeSelection,   setCreativeSelection]   = useState<any>(null);
const [creativeRotation,    setCreativeRotation]    = useState<{ used_total?: number; last_sequence?: number; pool_eligible?: number | null; pool_total?: number | null; saved_excluded?: number; saved_dups_excluded?: number; recent_dup_dropped?: number; used_paths?: string[]; last_paths?: string[] } | null>(null);
  const [creativeRuleSet,     setCreativeRuleSet]     = useState<any>(null);
  const [creativeTimings,     setCreativeTimings]     = useState<any>(null);
  // Judge's Verdict + provenance (2026 protocol), first-class in the payload.
  const [creativeVerdict,     setCreativeVerdict]     = useState<string | null>(null);
  const [creativeJudgeMeta,   setCreativeJudgeMeta]   = useState<any>(null);
  const [creativeShowOriginal,setCreativeShowOriginal]= useState(false);
  const [usedCount,           setUsedCount]           = useState(0);
  const [sequenceSaving,      setSequenceSaving]      = useState(false);
  // ── PDF RAG state ─────────────────────────────────────────────────────────
  const [ragPdfs,       setRagPdfs]       = useState<{name:string,pages:number,phrases:number}[]>([]);
  const [ragUploading,  setRagUploading]  = useState(false);
  // ── Auditor / XAI overlay state ───────────────────────────────────────────
  const [isAuditModeActive,     setIsAuditModeActive]     = useState(false);
  const [reasoningOverlayUrl,   setReasoningOverlayUrl]   = useState<string | null>(null);
  const [reasoningOverlayPath,  setReasoningOverlayPath]  = useState<string | null>(null);
  const [showEyeOverlay,        setShowEyeOverlay]        = useState(false);
  const [photoNatDims,          setPhotoNatDims]          = useState<{w:number;h:number}|null>(null);
  const [deepCritique,          setDeepCritique]          = useState<{narrative_arc:string;geometry_composition:string}|null>(null);
  const [deepCritiqueLoading,   setDeepCritiqueLoading]   = useState(false);
  /* Loupe full-preview failure. /api/photo falls back to a RAW full decode;
   * when even that fails the stage used to go silently black. Now the loupe
   * degrades to the thumbnail with an honest note and a real retry. */
  const [loupePreviewFailed,    setLoupePreviewFailed]    = useState(false);
  const [loupeRetry,            setLoupeRetry]            = useState(0);
  useEffect(() => { setLoupePreviewFailed(false); setLoupeRetry(0); }, [selId]);

  /* filmRef removed — the filmstrip is extracted to <Filmstrip>, which owns
   * its own ref and index-based auto-scroll. */
  const dragCounter = useRef(0);

  const notify = useCallback((msg: string, type: "success"|"error"|"info" = "info", ms?: number) =>
    setToast({ msg, type, ms }), []);

  // Drop-to-cull: the window's Python side calls this with real file paths.
  useEffect(() => {
    // Sent by Python the moment a native drop is seen, before its (possibly
    // slow) path resolution, so the HTML fallback never opens the picker.
    (window as any).__firstcutDropPending = () => { nativeDropAt.current = Date.now(); };
    (window as any).__firstcutDropped = (payload: {paths: string[]; skipped: number; subfolders?: number}) => {
      nativeDropAt.current = Date.now();
      const sub = payload?.subfolders ?? 0;
      if (!payload?.paths?.length) {
        notify(emptyDropMessage(payload?.skipped ?? 0, sub), 'info', sub > 0 ? 8000 : undefined);
        return;
      }
      setDropPreview(prev => prev
        ? { paths: mergeDropped(prev.paths, payload.paths), skipped: prev.skipped + payload.skipped, subfolders: prev.subfolders + sub }
        : { paths: mergeDropped([], payload.paths), skipped: payload.skipped, subfolders: sub });
    };
    return () => { delete (window as any).__firstcutDropped; delete (window as any).__firstcutDropPending; };
  }, [notify]);

  useEffect(() => {
    if (!toast) return;
    // Errors need longer — they usually name something the user must act on,
    // and 3.2 s is not enough to read a path or a reason.
    const t = setTimeout(() => setToast(null), toast.ms ?? (toast.type === "error" ? 10_000 : 3200));
    return () => clearTimeout(t);
  }, [toast]);

  /* live ETA countdown while grading is in progress */
  const gradeProgressRef = useRef(gradeProgress);
  gradeProgressRef.current = gradeProgress;
  // Highest progress seq applied. Both SSE messages and /api/grade/state
  // reconciles carry the runner's monotonic seq; anything older is stale
  // (replayed lines, buffer flushes, a slow poll) and must not move the UI.
  const lastSeqRef = useRef(0);
  /* Eased progress: step the display value toward the backend target on an
     80 ms interval (not per-frame — App re-renders are not free). Backwards
     jumps (a new run resetting to 0) snap immediately; forward jumps glide. */
  useEffect(() => {
    if (!loading) {
      gradeProgressDisplayRef.current = gradeProgressRef.current;
      setGradeProgressDisplay(gradeProgressRef.current);
      return;
    }
    const id = setInterval(() => {
      const target = gradeProgressRef.current;
      setGradeProgressDisplay(prev => {
        if (target <= prev) { gradeProgressDisplayRef.current = target; return target; }
        const next = prev + (target - prev) * 0.18;
        const eased = (target - next) < 0.004 ? target : next;
        gradeProgressDisplayRef.current = eased;
        return eased;
      });
    }, 80);
    return () => clearInterval(id);
  }, [loading]);
  /* Grade-state reconciler (single source of truth): while a grade runs, poll
     /api/grade/state every 3 s and adopt anything newer than the last applied
     seq. SSE stays for snappy updates; this is the safety net that catches
     dropped streams, missed ticks, and parked-encoder explanations. */
  useEffect(() => {
    if (!loading) return;
    let dead = false;
    const id = setInterval(async () => {
      try {
        const d = (await axios.get(`${API}/api/grade/state`)).data;
        if (dead) return;
        if (typeof d.seq === 'number' && d.seq > lastSeqRef.current) {
          if (typeof d.progress === 'number') setGradeProgress(d.progress);
          if (d.desc) setGradeDesc(String(d.desc));
          lastSeqRef.current = d.seq;
        }
        if (d.encoder_pause) setGradeDesc(`Encoder paused — ${d.encoder_pause}`);
      } catch { /* server busy — next tick retries */ }
    }, 3000);
    return () => { dead = true; clearInterval(id); };
  }, [loading]);
  useEffect(() => {
    if (!loading || gradeStartMs === null) {
      setGradeEtaSecs(null);
      return;
    }
    const id = setInterval(() => {
      const p = gradeProgressRef.current;
      if (p <= 0.02) return;
      const elapsed = (Date.now() - gradeStartMs) / 1000;
      const total   = elapsed / p;
      setGradeEtaSecs(Math.max(0, Math.round(total - elapsed)));
    }, 1000);
    return () => clearInterval(id);
  }, [loading, gradeStartMs]);

  /* poll backend until it responds — shows loading screen until ready */
  useEffect(() => {
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const check = () => {
      attempts++;
      if (attempts > 100) { // 60 s timeout
        if (!cancelled) setBackendError(true);
        return;
      }
      fetch(`${API}/`)
        .then(r => {
          // Retry on ANY non-ready outcome — a non-OK response used to stop the
          // loop silently and leave the app on "Starting…" forever.
          if (r.ok && !cancelled) setBackendReady(true);
          else if (!cancelled && attempts <= 100) timerId = setTimeout(check, 600);
        })
        .catch(() => {
          if (!cancelled) timerId = setTimeout(check, 600);
        });
    };
    check();
    return () => { cancelled = true; clearTimeout(timerId); };
  }, []);

  /* poll Ollama engine health every 10 s */
  const fetchEngineHealth = useCallback(async () => {
    try {
      const r = await fetch(`${API}/api/health/engine`);
      if (r.ok) {
        const d = await r.json();
        const status = d.status ?? "offline";
        if (status === "offline") setBannerDismissed(false);
        // Batch 4: version handshake — the backend reports the build it is
        // running. If it disagrees with the UI bundle, the server predates a
        // restart (the stale-instance failure mode: old code, old safety
        // policy, old endpoints behind a UI that expects the new ones).
        const v = d.version;
        if (v && v !== "unknown" && v !== APP_VERSION) setStaleBackend(v);
        else setStaleBackend(null);
        // Bundle staleness: source is newer than the built dist/ the server
        // serves — the on-screen UI is not the code in the repo. Fix is
        // `npm run build`, then reload.
        setStaleBundle(d.bundle_stale === true);
        // change-guard: a new object identity every poll re-rendered the whole
        // tree 6×/min even when nothing changed. Identity moves on real change.
        setEngineHealth(prev => {
          const missing = d.missing_models ?? [];
          const same = prev.status === status &&
                       (prev.missing ?? []).join("\u0000") === missing.join("\u0000");
          return same ? prev : { status, missing };
        });
      } else {
        setBannerDismissed(false);
        setEngineHealth(prev => prev.status === "offline" && (prev.missing ?? []).length === 0
          ? prev : { status: "offline", missing: [] });
      }
    } catch {
      setBannerDismissed(false);
      setEngineHealth(prev => prev.status === "offline" && (prev.missing ?? []).length === 0
        ? prev : { status: "offline", missing: [] });
    }
  }, []);

  useGuardedInterval(fetchEngineHealth, 30_000, [fetchEngineHealth]);

  // Backend-lost banner: probes /api/whoami; on recovery, refresh engine health.
  const { lost: connLost, attempts: connAttempts } = useConnectionWatch(() => { void fetchEngineHealth(); });

  /* fetchOllamaPs removed 2026-08-30: ollamaPs was polled every 15 s but never
     rendered anywhere — a dead state whose only effect was one full-tree
     re-render per poll. */

  // Live RAM fallback — /api/events SSE already pushes live RAM updates, so we
  // only hit /api/system/ram once on mount and on a 15 s fallback when SSE is
  // disconnected, instead of hammering the backend every 2 s.
  const fetchSysRam = useCallback(async (force = false) => {
    if (!force && sseConnectedRef.current) return;
    try {
      const r = await fetch(`${API}/api/system/ram`);
      if (r.ok) {
        const d = await r.json();
        setSysRam(prev => {
          const same = prev && prev.ram_free_gb === d.ram_free_gb &&
                       prev.ram_total_gb === d.ram_total_gb &&
                       prev.ram_percent === d.ram_percent &&
                       prev.ram_phys_free_gb === d.ram_phys_free_gb &&
                       prev.ram_commit_free_gb === d.ram_commit_free_gb &&
                       prev.cloud_engine === d.cloud_engine;
          return same ? prev : d;
        });
      }
    } catch { /* leave last reading */ }
  }, []);
  useEffect(() => { void fetchSysRam(true); }, [fetchSysRam]);
  useGuardedInterval(() => { void fetchSysRam(false); }, 15_000, [fetchSysRam]);

  const fetchRagStatus = useCallback(async () => {
    try {
      const resp = await axios.get<{phrases: string[], pdfs: {name:string,pages:number,phrases:number}[]}>(`${API}/api/rag/concepts`);
      setRagPdfs(resp.data.pdfs ?? []);
    } catch { /* silent */ }
  }, []);

  useEffect(() => { fetchRagStatus(); }, [fetchRagStatus]);

  /* Fetch the optional GGUF models the app is missing.

     This used to filter engineHealth.missing for names NOT ending in .gguf,
     because in the Ollama era those were Ollama tags. Ollama was removed; the
     filter survived. The registry offers nothing BUT .gguf, so the filter
     emptied the list every time and the button silently did nothing -- leaving
     Story mode permanently on its score-sort fallback on any fresh install.

     The server takes the keyword "optional" and runs
     scripts/fetch_models.py --with-optional --json, which streams ndjson
     records of {name, status, message}. It is not Ollama's pull protocol, so
     the old total/completed/status:"success" parsing never matched either. */
  const handleDownloadMissing = useCallback(async () => {
    const missing = engineHealth.missing ?? [];
    if (missing.length === 0) return;
    setIsDownloading(true);
    setDownloadError(null);
    setUpdateRequired(false);
    let failure: string | null = null;
    let done = 0;
    try {
      setCurrentDownloadModel('optional models');
      setDownloadProgress(0);
      const resp = await fetch(`${API}/api/models/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model_name: 'optional' }),
      });
      if (!resp.ok) throw new Error(`Server returned ${resp.status}`);
      const reader = resp.body!.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done: finished, value } = await reader.read();
        if (finished) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          let rec: any;
          try { rec = JSON.parse(line); } catch { continue; }
          if (rec.name) setCurrentDownloadModel(String(rec.name));
          if (rec.status === 'fail') failure = String(rec.message ?? rec.name);
          if (rec.status === 'ok' || rec.status === 'skip') {
            done += 1;
            setDownloadProgress(Math.min(99, Math.round((done / Math.max(missing.length, 1)) * 100)));
          }
        }
      }
      setDownloadProgress(100);
    } catch (e: any) {
      failure = e?.message ?? 'Could not reach the model downloader.';
    }
    setIsDownloading(false);
    setCurrentDownloadModel('');
    if (failure) {
      setDownloadError(failure);
      notify(`Could not download the models. ${failure}`, 'error');
    } else {
      notify('Models installed', 'success');
      fetchEngineHealth();
    }
  }, [engineHealth.missing, fetchEngineHealth, notify]);

  /* fetch grader model status on startup and after each grading run */
  const isDoneForStatus = !loading && photos.length > 0 && photos.some((p:any) => p.grade !== 'Pending');
  useEffect(() => {
    if (!backendReady) return;
    fetch(`${API}/api/models/status`)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setGraderStatus(d); })
      .catch(() => {});
  }, [backendReady, isDoneForStatus, preGradeModal]);

  /* Poll status every 3 s while the pre-grade modal is open — keeps the RAM /
     engine readiness live so the user sees an up-to-date "clear to grade" state. */
  useEffect(() => {
    if (!preGradeModal) return;
    const id = setInterval(() => {
      fetch(`${API}/api/models/status`)
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d) setGraderStatus(d); })
        .catch(() => {});
    }, 3000);
    return () => clearInterval(id);
  }, [preGradeModal]);

  /* fetch excluded-photo count from the server */
  const refreshRotationStatus = useCallback(() => {
    fetch(`${API}/api/creative-direction/used-count`)
      .then(r => r.json())
      .then(d => setUsedCount(d.count ?? 0))
      .catch(() => {});
    fetch(`${API}/api/creative-direction/rotation-status`)
      .then(r => r.json())
      .then(d => setCreativeRotation(prev => ({
        ...(prev ?? {}),
        used_total: d.used_total ?? 0,
        last_sequence: (d.last_paths ?? []).length,
        used_paths: d.used_paths ?? [],
        last_paths: d.last_paths ?? [],
      })))
      .catch(() => {});
  }, []);

  useEffect(() => { refreshRotationStatus(); }, [refreshRotationStatus]);

  const sel = useMemo(() => {
    const base = photos.find(p => p.id === selId) ?? photos[0] ?? null;
    if (!base) return null;
    // Catalog rows are slimmed for render speed (no breakdown / reasoning_log);
    // the selected photo is rehydrated from /api/photo-detail on demand.
    const det = detailById[base.id];
    // The detail row only FILLS what the slim row lacks (breakdown,
    // reasoning_log, full face…). Spread the other way it overwrote id/path
    // (different slash spelling, so handlers that look the photo up by id
    // found nothing) and the live grade/stars with a stale server copy.
    return det ? { ...det, ...base } : base;
  }, [photos, selId, detailById]);

  /* Lazy detail fetch — runs once per selected photo whose catalog row is
   * slim. Bounded LRU (40 entries) so long sessions never accumulate unbounded
   * reasoning_log / breakdown objects in JS heap. */
  const detailByIdRef = useRef(detailById);
  detailByIdRef.current = detailById;
  useEffect(() => {
    if (!sel || sel.breakdown || detailByIdRef.current[sel.id] !== undefined) return;
    let cancelled = false;
    fetch(`${API}/api/photo-detail?path=${encodeURIComponent(sanitizePath(sel.path))}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (cancelled) return;
        setDetailById(prev => lruSetRecord(prev, sel.id, (d && d.photo) || {}, 40));
      })
      .catch(() => {
        if (!cancelled) setDetailById(prev => lruSetRecord(prev, sel.id, {}, 40));
      });
    return () => { cancelled = true; };
  }, [sel?.id, sel?.path, sel?.breakdown]);

  /* Duplicate group stats — the single source for both the Duplicates tab
   * count and the Similar Shots header, so the two numbers always agree.
   * (They used to be computed two different ways and disagreed by ~340.) */
  const dupStats = useMemo(() => {
    // cluster_id restarts at 0 in every graded folder, so it is only unique
    // WITHIN a folder. Keyed on the id alone, JPN 2024's group 2 and
    // OKA202425's group 2 merged into one, and OKA's real best was listed as
    // a duplicate of a JPN photo (2026-10-13: 17 of 153 ids collided).
    const byCluster: Record<string, any[]> = {};
    for (const p of photos) {
      if ((p as any).missing) continue;   // not shown anywhere, so not counted
      if (p.cluster_id == null || p.cluster_id < 0) continue;
      const dir = String(p.path || '').replace(/[\\/][^\\/]*$/, '').toLowerCase();
      (byCluster[`${dir}|${p.cluster_id}`] ??= []).push(p);
    }
    const groups = Object.values(byCluster)
      .filter(g => g.length > 1)          // a lone photo is not a similar-shots group
      .map(g => {
        const best = g.find(p => (p.sim_flag||'').includes('Best')) ?? g[0];
        const rest = g.filter(p => p !== best).sort((a,b) => b.score - a.score);
        return { best, rest, all: [best, ...rest] };
      })
      .sort((a, b) => b.all.length - a.all.length);
    return { groups, totalDups: groups.reduce((s, g) => s + g.rest.length, 0) };
  }, [photos]);

  // Photos whose file is gone (moved, renamed, unplugged drive) are flagged
  // by the server and kept out of the grid, the counts and the selection;
  // one banner offers to find or remove them (UX audit #2).
  const presentPhotos = useMemo(() => photos.filter(p => !(p as any).missing), [photos]);
  const missingCount  = photos.length - presentPhotos.length;
  // Folders that still have photos on disk; the header counts these, not
  // folders whose files are all missing (re-audit #13).
  const presentFolderCount = useMemo(() => new Set(presentPhotos.map(p => parentKey(p.path))).size, [presentPhotos]);
  const palettePhotos = useMemo(() => presentPhotos.map(p => ({
    id: p.id, name: p.path.split(/[\\/]/).pop() ?? p.path,
    hint: p.grade && p.grade !== 'Pending' ? gradeLabel(p.grade) : undefined,
  })), [presentPhotos]);

  useEffect(() => {
    if (presentPhotos.length > 0 && !selId) setSelId(presentPhotos[0].id);
  }, [presentPhotos]);

  /* Lazy EXIF fetch.
   *
   * "Has no EXIF yet" was the wrong test. A catalogue written before the reader
   * was rewritten holds the old sparse shape — often just date and time — and
   * that is non-empty, so the panel would show two rows forever and never ask
   * the server for the other twenty. `file_size` is the marker: it comes from
   * stat() rather than the file's EXIF block, so the current reader emits it for
   * every readable photo and no older record can have it. */
  useEffect(() => {
    if (!sel) return;
    const cached = sel.exif || {};
    if (Object.keys(cached).length > 0 && cached.file_size) return;
    const ctrl = new AbortController();
    axios.get(`${API}/api/exif`, { params: { path: sel.path }, signal: ctrl.signal })
      .then(r => {
        if (Object.keys(r.data).length > 0)
          setPhotos(prev => prev.map(p => p.id === sel.id ? { ...p, exif: r.data } : p));
      })
      .catch(e => { if (!axios.isCancel(e)) console.warn('[exif]', e); });
    return () => ctrl.abort();
  }, [sel?.id]);

  /* auto-scroll filmstrip to selected thumb — moved into <Filmstrip> (index-based,
   * works when the selection sits outside the rendered window) */


  const filteredPhotos = useMemo(() => {
    const carouselPaths = new Set(carousel.map((c: any) => c.path));
    const base = presentPhotos.filter(p => {
      if (searchResults !== null && !searchResults.has(p.path)) return false; // semantic search filter
      if (!showDuplicates && redacted.has(p.path)) return false;   // non-best duplicates hidden unless toggled
      const starsOk = filterStars === null || p.stars === filterStars;
      const facesOk = filterFaces === null
        || (filterFaces === 'any' ? ((p as any).face?.faces_detected ?? 0) > 0
                                  : (p as any).face?.subject_in_focus === false);
      if (filterGrade) return gradeLabel(p.grade) === filterGrade && starsOk && facesOk;
      if (carouselPaths.has(p.path)) return true;                   // sequence photos always visible when no grade filter
      return starsOk && facesOk;
    });
    if (!sortScore) return base;
    return [...base].sort((a, b) => sortScore === 'desc' ? b.score - a.score : a.score - b.score);
  }, [presentPhotos, filterGrade, filterStars, filterFaces, redacted, showDuplicates, sortScore, carousel, searchResults]);

  /* Star rating — declared BEFORE the keyboard effect below: that effect lists
   * handleSetStars in its dependency array, and deps arrays evaluate during
   * render. A const declared later would throw "Cannot access 'handleSetStars'
   * before initialization" (TDZ) the moment this view mounts. */
  const handleSetStars = useCallback((id: string, stars: number) => {
    setPhotos(prev => prev.map(p => p.id === id ? { ...p, stars } : p));
    const path = photos.find(p => p.id === id)?.path;
    if (path) {
      // Stars are for sorting only (2026-12-15): they never change a grade
      // or teach the grader. Teaching is handleTeachGrade below.
      axios.post(`${API}/api/personal/star`, { path, stars }).catch(() => {});
    }
  }, [photos]);

  /* Teach the grader: set THIS photo's grade, or clear your override (null).
   * The server returns the resulting grade (yours, or the machine's again). */
  const handleTeachGrade = useCallback((id: string, grade: 'Strong' | 'Mid' | 'Weak' | null) => {
    const path = photos.find(p => p.id === id)?.path;
    if (!path) return;
    axios.post(`${API}/api/personal/grade`, { path, grade })
      .then(r => {
        const g = r.data?.grade;
        setPhotos(prev => prev.map(p => p.id === id
          ? { ...p, ...(g ? { grade: g } : {}), taught: !!r.data?.taught } : p));
      })
      .catch(() => notify('Could not save that grade. Is the app still running?', 'error'));
  }, [photos, notify]);

  /* keyboard nav — full culling flow, no mouse required.
   *
   *   ←/→ or h/l   move selection          g / e   grid ⇄ loupe
   *   1–5          star (repeat = clear)   0       clear stars
   *   x            toggle "used" (persisted to photo_flags.json)
   *
   * The used-toggle posts to /api/flags/used so the mark survives restarts,
   * matching how the flags are loaded at boot. Deps include handleSetStars and
   * sel: both were previously captured stale by this effect's closure. */
  const handleToggleUsedKb = useCallback((id: string) => {
    const path = photos.find(p => p.id === id)?.path;
    if (!path) return;
    let nextUsed: Set<string> | null = null;
    setUsed(prev => {
      nextUsed = new Set(prev);
      nextUsed.has(path) ? nextUsed.delete(path) : nextUsed.add(path);
      return nextUsed;
    });
    // Persist after the state update resolves; fire-and-forget like the other flags.
    setTimeout(() => {
      axios.post(`${API}/api/flags/used`, { path }).catch(() => {});
    }, 0);
  }, [photos]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (dropPreview) return;   // modal preview: 1-5/0/x must not rate the hidden selection
      // Any open dialog (Rating check's blind re-rate uses 1-5 itself, Export,
      // the pre-grade modal…) owns the keyboard: never star the photo behind it.
      if (document.querySelector('[aria-modal="true"]')) return;
      if (['INPUT','SELECT','TEXTAREA'].includes((document.activeElement as HTMLElement)?.tagName)) return;
      const ids = filteredPhotos.map(p => p.id);
      const i = ids.indexOf(selId ?? '');
      if (e.key === 'ArrowRight' || e.key === 'l') { e.preventDefault(); if (i < ids.length-1) setSelId(ids[i+1]); }
      if (e.key === 'ArrowLeft'  || e.key === 'h') { e.preventDefault(); if (i > 0) setSelId(ids[i-1]); }
      // Home / End jump to the first and last photo (UX audit #10).
      if (e.key === 'Home' && ids.length) { e.preventDefault(); setSelId(ids[0]); }
      if (e.key === 'End'  && ids.length) { e.preventDefault(); setSelId(ids[ids.length - 1]); }
      if (e.key >= '1' && e.key <= '5') {
        const n = parseInt(e.key);
        if (selId) handleSetStars(selId, sel?.stars === n ? 0 : n);
      }
      if (e.key === '0' && selId) handleSetStars(selId, 0);
      if ((e.key === 'x' || e.key === 'X') && selId) handleToggleUsedKb(selId);
      if (e.key === 'g' || e.key === 'G') setLoupeMode('grid');
      if ((e.key === 'e' || e.key === 'E') && isDone) setLoupeMode('loupe');
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [photos, selId, filteredPhotos, sel, handleSetStars, handleToggleUsedKb, dropPreview]);

  /* clear creative state when folder changes */
  useEffect(() => {
    setCreativeResults([]);
    setCreativeResultsB([]);
    setCreativeRuleSet(null);
    setCreativeAnchor(null);
    setCreativePrompt('');
    setCreativeOutDir('');
    setCreativeFallback('');
setCreativeDirectorNote('');
    setCreativeSelection(null);
    setCreativeRotation(null);
    setCreativeShowOriginal(false);
    setCreativeVerdict(null);
    setCreativeJudgeMeta(null);
  }, [folder]);

  /* load photos when folder changes (skipped when resuming from catalog) */
  useEffect(() => {
    if (!folder.trim()) return;
    if (skipFolderLoadRef.current) { skipFolderLoadRef.current = false; return; }
    // A new folder needs a fresh niche pick; detection itself waits for the
    // Grade press (detectNiche), since it sends sample photos to the cloud.
    setNicheRec(null);

    const load = async () => {
      setListLoading(true);
      try {
        const res = await axios.post(`${API}/api/list-folder`, { folder_path: sanitizePath(folder) });
        const rawPhotos: any[] = res.data.photos || res.data.paths?.map((p: string) => ({path:p,exif:{}})) || [];
        if (!rawPhotos.length) notify("That folder has no images in it", "info");
        const ps = rawPhotos.map(fromListing);
        setPhotos(ps);
        setFolders([folder]);
        setSelId(ps[0]?.id ?? null);
        setMainTab('gallery');
        setLoupeMode('grid');
      } catch (err: any) { notify(`${err.response?.data?.detail || "Could not read that folder"}`, "error"); }
      finally { setListLoading(false); }
    };
    load();
  }, [folder]);

  /* load flags */
  useEffect(() => {
    axios.get(`${API}/api/flags/load`)
      .then(r => { setLocked(new Set(r.data.locked||[])); setUsed(new Set(r.data.used||[])); })
      .catch(() => {});
  }, []);

  /* check for saved catalog on first load */
  useEffect(() => {
    axios.get(`${API}/api/catalog?t=` + Date.now())
      .then(r => { if (r.data.exists && r.data.photos?.length) setCatalogBanner(true); })
      .catch(() => {});
  }, []);

  /* auto-save catalog (debounced 2s) whenever graded photos or folder list changes.
   * Failures are NOT silent: the first failure notifies the user and starts a
   * retry loop — a swallowed error here means Resume silently loses the session. */
  useEffect(() => {
    if (folders.length === 0 || !photos.some(p => p.grade !== 'Pending')) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      const photosToSave = photos.map(({ id: _id, ...rest }) => rest);
      axios.post(`${API}/api/catalog/save`, { photos: photosToSave, folders })
        .then(() => setCatalogSaveFailed(false))
        .catch(() => {
          setCatalogSaveFailed(prevFailed => {
            if (!prevFailed) notify('Changes are not being saved — your session will not resume after closing.', 'error');
            return true;
          });
        });
    }, 2000);
  }, [photos, folders, notify]);

  /* While saving is failing, retry every 15 s until it succeeds again. */
  useEffect(() => {
    if (!catalogSaveFailed) return;
    const id = setInterval(() => {
      axios.post(`${API}/api/catalog/save`, { photos: photos.map(({ id: _id, ...rest }) => rest), folders })
        .then(() => { setCatalogSaveFailed(false); notify('Saving resumed', 'success'); })
        .catch(() => {});
    }, 15_000);
    return () => clearInterval(id);
  }, [catalogSaveFailed, photos, folders, notify]);

  // Hide and free heatmap base64 PNG whenever the selected photo changes
  useEffect(() => {
    setShowHeatmap(false);
    setHeatmapB64(null);
    setHeatmapPath(null);
  }, [selId]);

  // Reset jury critique state when selected photo changes
  useEffect(() => {
    setJuryCritique(null);
    setJuryThink(null);
    setJuryCritPath(null);
    setCritTrigger('');
    setIsAuditModeActive(false);
    setShowEyeOverlay(false);
    setPhotoNatDims(null);
    setDeepCritique(null);
    setDeepCritiqueLoading(false);
  }, [selId]);

  // Disable overlay when leaving the analysis tab; user toggles it on manually
  useEffect(() => {
    if (infoTab !== 'analysis') setIsAuditModeActive(false);
  }, [infoTab]);

  // Poll for annotation readiness when a photo is selected but not yet annotated
  useEffect(() => {
    if (!sel || (sel.has_annotations && sel.eye_overlay_url !== undefined)) return;
    let cancelled = false;
    let misses = 0;
    const check = async () => {
      if (cancelled || document.hidden) return;
      try {
        const stem = sel.path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ?? '';
        const r = await fetch(`${API}/api/annotations/${encodeURIComponent(stem)}`);
        if (!r.ok || cancelled) return;
        const d = await r.json();
        const gotAnnotations = d.has_annotations && d.score_factors?.length > 0;
        const gotOverlay     = Boolean(d.eye_overlay_url);
        if (gotAnnotations || gotOverlay) {
          setPhotos(prev => prev.map(p =>
            p.path === sel.path
              ? {
                  ...p,
                  ...(gotAnnotations ? {
                    has_annotations: d.has_annotations,
                    score_factors:   d.score_factors,
                  } : {}),
                  ...(gotOverlay ? { eye_overlay_url: d.eye_overlay_url } : {}),
                }
              : p
          ));
        } else if (++misses >= 15) {
          // 15 misses (~2 min): this photo is never getting annotations — stop
          // polling instead of hammering the endpoint every 8 s forever.
          cancelled = true;
        }
      } catch { /* silent */ }
    };
    const id = setInterval(check, 8000);
    const onVis = () => { if (!document.hidden) check(); };
    document.addEventListener('visibilitychange', onVis);
    check();
    return () => { cancelled = true; clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
  }, [selId, sel?.has_annotations]);

  const toggleHeatmap = useCallback(async () => {
    if (!sel) return;
    if (showHeatmap) { setShowHeatmap(false); return; }
    if (heatmapPath === sel.path && heatmapB64) { setShowHeatmap(true); return; }
    setHeatmapLoading(true);
    try {
      const resp = await axios.get<{b64: string}>(
        `${API}/api/heatmap/technical/${encodeURIComponent(sel.path)}`
      );
      setHeatmapB64(resp.data.b64);
      setHeatmapPath(sel.path);
      setShowHeatmap(true);
    } catch { /* silent fail */ } finally {
      setHeatmapLoading(false);
    }
  }, [sel, showHeatmap, heatmapPath, heatmapB64]);

  /* critique trigger hover — lazy-loads heatmap when blur/heatmap type is hovered */
  const handleTriggerEnter = useCallback(async (type: string) => {
    setCritTrigger(type);
    if ((type === 'blur' || type === 'heatmap') && sel && (heatmapPath !== sel.path || !heatmapB64)) {
      setHeatmapLoading(true);
      try {
        const resp = await axios.get<{b64: string}>(
          `${API}/api/heatmap/technical/${encodeURIComponent(sel.path)}`
        );
        setHeatmapB64(resp.data.b64);
        setHeatmapPath(sel.path);
      } catch { /* silent — overlay just won't show */ } finally {
        setHeatmapLoading(false);
      }
    }
  }, [sel, heatmapPath, heatmapB64]);

  const handleTriggerLeave = useCallback(() => setCritTrigger(''), []);

  const handleRagUpload = useCallback(async (file: File) => {
    setRagUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      await axios.post(`${API}/api/rag/upload`, form, { timeout: 300000 });
      await fetchRagStatus();
      notify(`"${file.name}" ingested as reference`, 'success');
    } catch {
      notify('PDF ingestion failed — check server logs', 'error');
    } finally {
      setRagUploading(false);
    }
  }, [fetchRagStatus]);

  const handleRagClear = useCallback(async () => {
    try {
      await axios.delete(`${API}/api/rag/clear`);
      setRagPdfs([]);
      notify('Reference library cleared', 'info');
    } catch {
      notify('Clear failed', 'error');
    }
  }, []);

  const handlePegUpload = useCallback(async (file: File) => {
    setPegFile(file);
    setPegHash(null);
    setPegLoading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const resp = await axios.post<{status: string, hash: string}>(`${API}/api/upload`, form);
      setPegHash(resp.data.hash);
    } catch {
      notify('Reference upload failed', 'error');
      setPegFile(null);
    } finally {
      setPegLoading(false);
    }
  }, []);

  const handleSemanticSearch = useCallback(async (q: string) => {
    if (!q.trim()) { setSearchResults(null); return; }
    setSearchLoading(true);
    try {
      const resp = await axios.get<{results: {hash: string; path: string; score: number}[]}>(
        `${API}/api/search/semantic`, { params: { q } }
      );
      const paths = new Set(resp.data.results.map(r => r.path));
      setSearchResults(paths);
      if (paths.size === 0) notify(`No results for "${q}"`, 'info');
    } catch {
      notify('Semantic search failed', 'error');
    } finally {
      setSearchLoading(false);
    }
  }, [notify]);

  const handleJuryCritique = useCallback(async (path: string) => {
    if (!path) return;
    // Use the path stem as image_hash (MD5 stem used by the ingestion pipeline)
    const hash = path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ?? '';
    if (!hash) return;
    if (juryCritPath === path && juryCritique) return; // already loaded
    setJuryLoading(true);
    setJuryCritique(null);
    setJuryThink(null);
    try {
      const resp = await axios.get<{critique: string; think?: string; error?: string}>(
        `${API}/api/critique/jury/${encodeURIComponent(hash)}`
      );
      if (resp.data.error) {
        // Backend returned a structured error (GGUF missing, model crash, etc.)
        setJuryCritique(`Critique failed: ${resp.data.error}`);
        console.error('[jury] backend error:', resp.data.error);
      } else {
        setJuryCritique(resp.data.critique);
        setJuryThink(resp.data.think ?? null);
        setJuryCritPath(path);
        if (resp.data.think) console.debug('[jury <think>]', resp.data.think);
      }
    } catch (err: any) {
      // Network-level failure (server offline, timeout, etc.)
      const detail = err?.response?.data?.error ?? err?.response?.data?.detail ?? null;
      setJuryCritique(detail ? `Critique failed: ${detail}` : 'Server unreachable — is the backend running?');
      console.error('[jury] network error:', err);
    } finally {
      setJuryLoading(false);
    }
  }, [juryCritPath, juryCritique]);

  /* folder browser */
  // Sequence guard: rapid folder clicks used to race — a slow response for an
  // earlier folder could land last and paint the WRONG folder's contents.
  // Monotonic sequence: only the newest request may touch state.
  const browserSeqRef = useRef(0);
  const loadBrowser = useCallback(async (path: string) => {
    const seq = ++browserSeqRef.current;
    setBLoading(true);
    try {
      const r = await axios.post(`${API}/api/browse-folder`, { folder_path: path });
      if (seq !== browserSeqRef.current) return;   // superseded by a newer browse
      setBFolders(r.data.folders || []);
      setBImages(r.data.images || []);
    } catch { } finally { if (seq === browserSeqRef.current) setBLoading(false); }
  }, []);

  const goUp = useCallback(() => {
    const parts = bPath.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
    if (parts.length <= 1) { setBPath('C:\\'); loadBrowser('C:\\'); return; }
    parts.pop();
    const p = parts.join('\\') || 'C:\\';
    setBPath(p); loadBrowser(p);
  }, [bPath, loadBrowser]);

  const handleBrowserFolderClick = useCallback((e: React.MouseEvent, path: string, _idx: number) => {
    const isCtrl = (e as any).ctrlKey || (e as any).metaKey;
    if (isCtrl) {
      // Ctrl+click toggles folder selection (for multi-add)
      setBSelFolders(prev => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path); else next.add(path);
        return next;
      });
    } else {
      // Single click navigates into the folder
      setBPath(path);
      loadBrowser(path);
      setBSelFolders(new Set());
      setBSelImages(new Set());
    }
  }, [loadBrowser]);

  const openBrowserAs  = useCallback((m: 'open'|'add'|'relink') => {
    setBrowserMode(m); setShowBrowser(true); if (bPath) loadBrowser(bPath);
  }, [bPath, loadBrowser]);
  const openBrowser    = useCallback(() => openBrowserAs('open'), [openBrowserAs]);

  // Missing photos (UX audit #2): reload the catalog after the server
  // relinks or removes them.
  const reloadCatalog = useCallback(async () => {
    const r = await axios.get(`${API}/api/catalog?t=${Date.now()}`);
    if (r.data?.exists) setPhotos(r.data.photos.map((p: any) => ({ ...p, id: photoId(p.path) })));
  }, []);
  const handleRelink = useCallback(async (dir: string) => {
    try {
      const r = await axios.post(`${API}/api/catalog/relink`, { folder: dir });
      const n = r.data?.relinked ?? 0;
      notify(n ? `Found ${n} photo${n === 1 ? '' : 's'} in ${dir}` : 'None of the missing photos are in that folder', n ? 'success' : 'info');
      if (n) await reloadCatalog();
    } catch { notify('Could not look in that folder', 'error'); }
  }, [notify, reloadCatalog]);
  const handleRemoveMissing = useCallback(async () => {
    if (!window.confirm(`Remove ${missingCount} missing photo${missingCount === 1 ? '' : 's'} from the library? Their grades go too. The files themselves are not touched.`)) return;
    try {
      const r = await axios.post(`${API}/api/catalog/remove-missing`);
      notify(`Removed ${r.data?.removed ?? 0} missing photos from the library`, 'success');
      await reloadCatalog();
    } catch { notify('Could not remove the missing photos', 'error'); }
  }, [missingCount, notify, reloadCatalog]);
  const openAddFolder  = useCallback(() => openBrowserAs('add'),  [openBrowserAs]);

  // Populate the gallery from a /api/catalog payload (graded-photo checkpoint).
  // Shared by Resume and by grade-failure recovery. Returns the photo count.
  const applyCatalog = useCallback((data: any): number => {
    if (!data?.exists || !data?.photos?.length) return 0;
    const ps = data.photos.map((p: any) => ({ ...p, id: photoId(p.path) }));
    // Apply same auto-redact logic as grading so duplicates are hidden in the gallery
    const autoRedacted = new Set<string>(
      ps.filter((p: any) => p.cluster_id >= 0 && !(p.sim_flag || '').includes('Best'))
        .map((p: any) => p.path)
    );
    const firstVisible =
      ps.find((p: any) => !p.missing && !autoRedacted.has(p.path) && !((p.grade as string)?.includes('Weak'))) ??
      ps.find((p: any) => !p.missing && !autoRedacted.has(p.path));
    setPhotos(ps);
    setRedacted(autoRedacted);
    setSelId(firstVisible?.id ?? ps[0]?.id ?? null);
    return ps.length;
  }, []);

  const handleResume = useCallback(async () => {
    try {
      const r = await axios.get(`${API}/api/catalog?t=` + Date.now());
      if (!r.data.exists || !r.data.photos?.length) return;
      const savedFolders: string[] = r.data.folders || [];
      skipFolderLoadRef.current = true;
      setFolder(savedFolders[0] || '');
      setFolders(savedFolders);
      applyCatalog(r.data);
      setLoupeMode('grid');
      setCatalogBanner(false);
      // Same number the grid shows: photos whose files are missing are counted
      // in the banner, not here (UX audit #13).
      const here = r.data.photos.filter((p: any) => !p.missing);
      const nFolders = new Set(here.map((p: any) => parentKey(p.path))).size;
      notify(`Resumed — ${here.length.toLocaleString()} photos from ${nFolders} folder${nFolders !== 1 ? 's' : ''}`, 'success');
    } catch { notify('Failed to resume session', 'error'); }
  }, [notify, applyCatalog]);

  /* ── Backend build handshake (2026-09-14) ────────────────────────────────
   * The UI must never be glued to a stale backend: if the server process is
   * restarted with newer code (or at all), its build stamp changes, and the
   * UI hard-reloads ONCE so state, catalog and SSE all come from the same
   * code generation. Checked on mount, on window focus, and every 60 s. */
  const backendBuildRef = useRef<string | null>(null);
  // A newer backend build seen mid-grade: the reload is deferred to the end of
  // the grade (applyGradeState). This ref was used but never declared, so
  // EVERY grade completion threw a ReferenceError before the catalog refetch.
  const pendingReloadRef = useRef<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    backendBuildRef.current = sessionStorage.getItem('fc_backend_build');
    const check = () => {
      fetch(`${API}/api/version`)
        .then(r => r.ok ? r.json() : null)
        .then((d: any) => {
          if (cancelled || !d?.build) return;
          const prev = backendBuildRef.current;
          if (prev && prev !== d.build) {
            // NEVER reload mid-grade: a hard reload kills the SSE stream and
            // throws the user back to the homepage at 45% (seen live
            // 2026-09-14). If a grade is running, defer — the reattach poll
            // reloads once the grade finishes.
            fetch(`${API}/api/grade/state`)
              .then(r => r.ok ? r.json() : { grading: false })
              .then((gs: any) => {
                if (cancelled) return;
                if (gs?.grading || gs?.foreign_lock) {
                  pendingReloadRef.current = d.build;
                  return;   // reattach effect fires the reload post-grade
                }
                sessionStorage.setItem('fc_backend_build', d.build);
                window.location.reload();
              })
              .catch(() => {});
            return;
          }
          backendBuildRef.current = d.build;
          sessionStorage.setItem('fc_backend_build', d.build);
        })
        .catch(() => {});
    };
    check();
    const onVis = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVis);
    const id = setInterval(check, 60_000);
    return () => { cancelled = true; document.removeEventListener('visibilitychange', onVis); clearInterval(id); };
  }, []);

  /* ── Background-grade reattach + push sync (2026-09-14) ───────────────────
   * A grade outlives its SSE stream (window close / reload / dropped
   * connection) — the runner keeps going and commits the catalog itself.
   * PRIMARY transport: the /api/events push channel — the server volunteers
   * RAM and grade-state changes, so the UI reacts in ~2 s with zero polling.
   * FALLBACK: a slow /api/grade/state poll covers the window where the push
   * channel is reconnecting. Both feed the SAME applyGradeState handler, so
   * neither transport can drive the UI to a different truth. */
  const bgGradeDoneRef = useRef<number>(0);
  const lastRevRef = useRef<number>(0);
  const applyGradeState = useCallback(async (d: any) => {
    // Stale lock ≠ running grade: a lock whose pid has no live process is
    // a leftover file (grade_in_progress sweeps on read, but between sweeps
    // the UI must not show a phantom grade). Only verifiable liveness counts.
    const lockDead = d.foreign_lock && d.lock_alive === false;
    if ((d.grading || d.foreign_lock) && !lockDead) {
      bgGradeDoneRef.current = 0;
      lastRevRef.current = d.catalog_rev || lastRevRef.current;
      setLoading(true);
      if (typeof d.progress === 'number') setGradeProgress(d.progress);
      // Adopt the runner's seq on reattach so live SSE ticks older than this
      // snapshot can't rewind what we just adopted.
      if (typeof d.seq === 'number' && d.seq > lastSeqRef.current) lastSeqRef.current = d.seq;
      // Don't fight the live SSE stream for the status line — the
      // "(reattached)" marker only applies when no foreground stream runs.
      const streaming = gradeBusyRef.current;
      const fcount = (d.folders || []).length;
      if (!streaming) {
        setGradeDesc(
          (d.desc ? String(d.desc) : '') +
          (fcount ? ` — ${fcount} folder${fcount !== 1 ? 's' : ''} (reattached)` : ' (reattached)')
        );
      }
      if (d.started_at) setGradeStartMs(d.started_at * 1000);
    } else if (d.finished_at && d.finished_at > bgGradeDoneRef.current) {
      bgGradeDoneRef.current = d.finished_at;
      setLoading(false);
      setGradeProgress(1);
      // A deferred version-handshake reload (held back because this grade
      // was running) fires now — the grade is done, the reload is safe.
      const pendingBuild = pendingReloadRef.current;
      if (pendingBuild) {
        sessionStorage.setItem('fc_backend_build', pendingBuild);
        window.location.reload();
        return;
      }
      // Only refetch + notify when the catalog actually changed underneath
      // us (rev moved past what we last rendered) — a grade that ended
      // without committing anything new doesn't justify a reload.
      if ((d.catalog_rev || 0) > lastRevRef.current || lastRevRef.current === 0) {
        lastRevRef.current = d.catalog_rev || lastRevRef.current;
        try {
          const cr = await axios.get(`${API}/api/catalog?t=${Date.now()}`);
          if (cr.data?.exists && cr.data?.photos?.length) {
            applyCatalog(cr.data);
            notify(`Background grade finished — ${cr.data.photos.length} photos in the gallery`, 'success');
          }
        } catch { /* catalog refetch is best-effort */ }
      }
    }
  }, [applyCatalog, notify]);

  // ── PRIMARY: the push channel ──────────────────────────────────────────────
  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;
    const connect = () => {
      if (closed) return;
      es = new EventSource(`${API}/api/events`);
      es.onopen = () => { sseConnectedRef.current = true; };
      es.onerror = () => { sseConnectedRef.current = false; };
      es.onmessage = (e) => {
        sseConnectedRef.current = true;
        try {
          const m = JSON.parse(e.data);
          if (m?.events?.grade) { void applyGradeState(m.events.grade); }
          if (m?.events?.ram) {
            setSysRam(prev => {
              const d = m.events.ram;
              const same = prev && prev.ram_free_gb === d.ram_free_gb &&
                           prev.ram_total_gb === d.ram_total_gb &&
                           prev.ram_percent === d.ram_percent &&
                           prev.ram_phys_free_gb === d.ram_phys_free_gb &&
                           prev.ram_commit_free_gb === d.ram_commit_free_gb &&
                       prev.cloud_engine === d.cloud_engine;
              return same ? prev : d;
            });
          }
        } catch { /* malformed frame — server sends the next one */ }
      };
      // EventSource auto-reconnects on drop; nothing to do here.
    };
    connect();
    return () => { closed = true; sseConnectedRef.current = false; es?.close(); };
  }, [applyGradeState]);

  // ── FALLBACK: snapshot poll only when the push channel is down ───────────
  useEffect(() => {
    let stop = false;
    const tick = async (force = false) => {
      if (!force && (sseConnectedRef.current || document.hidden)) return;
      try {
        const r = await fetch(`${API}/api/grade/state`);
        if (!r.ok) return;
        const d = await r.json();
        if (stop) return;
        await applyGradeState(d);
      } catch { /* server briefly down — next tick retries */ }
    };
    void tick(true);
    const id = setInterval(() => { void tick(false); }, 15_000);
    return () => { stop = true; clearInterval(id); };
  }, [applyGradeState]);

  // ── Cull smoothness: debounced, abortable neighbour preload ──────────────
  // Waits 150 ms after selection settles so rapid arrow-key scrubbing never
  // queues dozens of concurrent multi-megapixel decodes, caps at 1600 px to
  // match LoupeStage, and cancels in-flight decodes on cleanup.
  useEffect(() => {
    const i = filteredPhotos.findIndex(p => p.id === selId);
    if (i < 0) return;
    const imgs: HTMLImageElement[] = [];
    const timer = window.setTimeout(() => {
      for (const n of [i - 1, i + 1]) {
        const p = filteredPhotos[n];
        if (!p) continue;
        const img = new Image();
        img.decoding = 'async';
        img.src = photoUrl(p.path) + '&max=1600';
        imgs.push(img);
      }
    }, 150);
    return () => {
      window.clearTimeout(timer);
      for (const img of imgs) img.src = '';
    };
  }, [selId, filteredPhotos]);

  const handleAddFolder = useCallback(async (newFolder: string) => {
    setListLoading(true);
    try {
      const res = await axios.post(`${API}/api/list-folder`, { folder_path: sanitizePath(newFolder) });
      const rawPhotos: any[] = res.data.photos || [];
      setPhotos(prev => {
        const existing = new Set(prev.map(p => p.path));
        const added = rawPhotos
          .filter(p => !existing.has(p.path))
          .map(fromListing);
        return [...prev, ...added];
      });
      setFolders(prev => prev.includes(newFolder) ? prev : [...prev, newFolder]);
      // Whole-folder add always wins over any earlier individual-photo
      // narrowing for this folder — see wholeFolders' declaration.
      setWholeFolders(prev => new Set(prev).add(newFolder));
      notify(`Added ${rawPhotos.length} photos from ${newFolder.split(/[\\/]/).pop()}`, 'success');
    } catch { notify('Failed to add folder', 'error'); }
    finally { setListLoading(false); }
  }, [notify]);

  // Individually-picked photos, added directly from paths already in hand
  // (the folder browser's own listing) — no network round trip needed, since
  // /api/list-folder never carries real EXIF anyway (it's loaded lazily via
  // /api/exif when a photo is selected).
  const addPhotosByPath = useCallback((paths: string[]) => {
    if (!paths.length) return;
    setPhotos(prev => {
      const existing = new Set(prev.map(p => p.path));
      const added = paths
        .filter(p => !existing.has(p))
        .map(p => ({ id:photoId(p), path:p, grade:'Pending', score:0, breakdown:{}, critique:'', reasoning_log:'', is_verified:false, stars:0, exif:{} }));
      return [...prev, ...added];
    });
    setPickedPaths(prev => {
      const next = new Set(prev);
      for (const p of paths) next.add(p);
      return next;
    });
    setFolders(prev => {
      const parents = new Set(paths.map(parentDir));
      const missing = Array.from(parents).filter(f => !prev.includes(f));
      return missing.length ? [...prev, ...missing] : prev;
    });
    notify(`Added ${paths.length} photo${paths.length === 1 ? '' : 's'}`, 'success');
  }, [notify]);

  const pickFolder = useCallback(async () => {
    const pw = (window as any).pywebview;
    if (pw?.api?.pick_folder) {
      const p: string|null = await pw.api.pick_folder();
      if (p) { setFolder(p); setPhotos([]); setSelId(null); }
      return;
    }
    if (isTauri()) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const s = await open({ directory:true, multiple:false, title:"Select Photo Folder" });
      if (typeof s === 'string' && s) { setFolder(s); setPhotos([]); setSelId(null); }
      return;
    }
    try {
      const r = await axios.get(`${API}/api/pick-folder`);
      if (r.data?.path) { setFolder(r.data.path); setPhotos([]); setSelId(null); }
    } catch { notify("Could not open the folder picker. Paste a folder path instead.", "error"); }
  }, [notify]);

  /* grade — uses SSE stream so large folders never time out */
  // Re-entrancy guard: the check here and the set at setLoading(true) both
  // run synchronously before the first await, so a fast double-click's
  // second invocation dies immediately instead of firing a second
  // /api/grade/v2/stream. The backend's 409 single-flight guard is the
  // second layer, not the first.
  const gradeBusyRef = useRef(false);
  // Pre-grade niche recommendation. Runs when the Grade dialog opens, not on
  // folder open (UX audit #8); the dialog is usable while it runs and the
  // picker fills in "(Recommended)" when the answer arrives.
  const detectNiche = useCallback((dir: string) => {
    setNicheDetecting(true);
    axios.post(`${API}/api/recommend-niche`, { folder_path: dir, folder_paths: [dir] })
      .then(r => {
        if (r.data?.detected && r.data?.preset) { setNicheRec(r.data); setPreset(r.data.preset); }
      })
      .catch(() => {})
      .finally(() => setNicheDetecting(false));
  }, []);
  const handleGrade = useCallback(async (forceRescan = false, skipModal = false) => {
    if (gradeBusyRef.current) {
      // Never silent: a swallowed click reads as a broken button (2026-09-16).
      notify('A cull is already running — wait for it to finish or reload the app.', 'info');
      dropCullRef.current = null;   // a refused drop-cull must not leak into the next cull
      return;
    }
    const safePath = sanitizePath(folder);
    if (!safePath && folders.length === 0 && !dropCullRef.current) { notify("Open a folder first, then grade it.", "info"); return; }
    if (!skipModal) {
      // Count what the cull will actually grade (cullScope) — not the raw
      // gallery length, which includes Final_Portfolio/Story copies.
      const photoCount = dropCullRef.current ? dropCullRef.current.count
                       : cullScope(photos.map(p => p.path), safePath).count;
      const gradedCount = dropCullRef.current ? 0
                        : Math.min(photoCount, presentPhotos.filter(p => p.grade && p.grade !== 'Pending').length);
      setPreGradeModal({ photoCount, gradedCount });
      // Niche detection sends sample photos to the cloud, so it runs only
      // once the user has asked to grade (UX audit #8).
      if (!nicheRec && !nicheDetecting && safePath) detectNiche(safePath);
      // Only warm local vision weights when OpenRouter cloud LLM is NOT active.
      if (!cloudStatus?.active && !graderStatus?.qwen_warm && !graderStatus?.qwen_loading) {
        axios.post(`${API}/api/models/preload`).catch(() => {});
      }
      // NOTE: pre-grade niche auto-detection via a scan pass is disabled — the
      // scan runs the full scoring pipeline (seconds-per-image) under gpu_lock,
      // which could not meet the <3s target and blocked previews. If nicheRec is
      // already known (from a prior grade), the picker still pre-selects + labels
      // it; otherwise the user picks manually. See _scan_folder_for_data / the
      // /api/recommend-niche endpoint for the (currently unused) scan path.
      return;
    }
    gradeBusyRef.current = true;
    setLoading(true);
    setGradeProgress(0);
    lastSeqRef.current = 0;   // a new run's seq starts from zero
    setGradeDesc("");
    setGradeStartMs(Date.now());
    setGradeEtaSecs(null);
    // Scope honesty (2026-09-07 SD-card upload): the pre-grade modal shows THIS
    // folder's photo count, so the grade must run on THIS folder. Sending every
    // saved library folder made "Re-grade everything" silently re-grade the
    // whole ~100k library while the modal advertised the 6k folder on screen —
    // and the runner's all-folders accumulation turned that into the OOM.
    // Multi-folder grading stays available by opening a folder and grading it;
    // a folder-less start still falls back to the saved library list.
    // Drop-to-cull override: grade exactly the ticked photos, whatever folder
    // is open and whatever wholeFolders says. Consumed by this one cull.
    const dropTarget = dropCullRef.current;
    dropCullRef.current = null;
    // 2026-10-13: the dialog counts the GALLERY (the whole accumulated
    // library) but this sent only the open folder — 34 of 691 photos graded,
    // the rest stayed Pending silently. Cull exactly what the dialog counts.
    const scope = cullScope(photos.map(p => p.path), safePath);
    const allFolderPaths = dropTarget ? dropTarget.folders.map(sanitizePath)
                         : scope.folders.length ? scope.folders.map(sanitizePath)
                         : folders.map(sanitizePath);
    // Shared by both "stream lost" paths (quiet end + errored end): the runner
    // is durable, so poll its status, then load the committed gallery. Declared
    // here so both the try and catch blocks can reach it.
    const waitAndLoadBackground = async () => {
      for (let poll = 0; poll < 720; poll++) {   // up to 60 min
        await new Promise(r => setTimeout(r, 5000));
        let active = true;
        try {
          // grade/state carries both the grading flag AND the runner's live
          // progress — adopt it (same seq guard as the reconciler) so the bar
          // keeps moving even though the SSE stream is gone.
          const st = await axios.get(`${API}/api/grade/state`);
          const d = st.data;
          active = !!d.grading;
          if (typeof d.seq === 'number' && d.seq > lastSeqRef.current
              && typeof d.progress === 'number') {
            lastSeqRef.current = d.seq;
            setGradeProgress(d.progress);
            if (d.desc) setGradeDesc(`${String(d.desc)} (background)`);
          }
          if (d.encoder_pause) setGradeDesc(`Encoder paused — ${d.encoder_pause}`);
        }
        catch { continue; }   // server hiccup — keep waiting, runner is durable
        if (active) continue;
        try {
          const r = await axios.get(`${API}/api/catalog?t=${Date.now()}`);
          const n = applyCatalog(r.data);
          if (n > 0) {
            setMainTab('gallery');
            setLoupeMode('grid');
            notify(`Cull finished — ${n} graded photos loaded.`, 'success');
          } else {
            notify('The grader finished but wrote no results — check the server log.', 'error');
          }
        } catch {
          notify('The cull finished, but loading its results failed — reopen the gallery.', 'error');
        }
        break;
      }
    };
    // Per-folder narrowing: a folder added WHOLE (wholeFolders) always grades
    // in full; a folder that only ever received individually-checked photos
    // (pickedPaths) grades ONLY those. The server re-validates every path
    // against the folders it actually resolved, so an entry here for a
    // folder outside this run's scope is simply ignored, never trusted blind.
    const explicitPaths: Record<string, string[]> = dropTarget ? { ...dropTarget.explicit }
                                                  : { ...scope.explicit };
    for (const f of dropTarget ? [] : folders) {
      if (wholeFolders.has(f)) { delete explicitPaths[f]; continue; }
      const subset = Array.from(pickedPaths).filter(p => p.replace(/[\\/][^\\/]*$/, '') === f);
      if (subset.length) explicitPaths[f] = [...new Set([...(explicitPaths[f] || []), ...subset])];
    }
    try {
      const resp = await fetch(`${API}/api/grade/v2/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder_path: allFolderPaths[0], folder_paths: allFolderPaths, explicit_paths: explicitPaths, preset, scan_mode: scanMode, deep_grade: deepGrade, force_rescan: forceRescan, mogco_target: mogcoTarget }),
      });
      if (!resp.ok) {
        // The server REFUSED to start (RAM gate 503, already-running 409, bad
        // folder 400). Nothing ran, so this must never fall through to the
        // checkpoint-recovery path below — that reloaded the old catalog and
        // told the user "Grading stopped early", hiding the actual reason.
        let reason = `Server error ${resp.status}`;
        try {
          const d = await resp.json();
          reason = d.error ?? (typeof d.detail === 'string' ? d.detail : reason);
        } catch { /* non-JSON body — keep the status text */ }
        const refusal: any = new Error(reason);
        refusal.refused = true;
        throw refusal;
      }
      const reader = resp.body!.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let sawDone = false;
      // Quiet-finish detector (2026-09-16): heartbeats keep the 45 s read
      // timeout fed, so a stream that never delivers its done event (a lost
      // finish between runner and generator) would sit here forever — the bar
      // froze at 46% exactly like this on 2026-09-15. If no data line arrives
      // for 60 s, ask /api/grade/state: when the runner is done and the
      // catalog is committed, end the stream and take the normal finish path.
      let lastDataAt = Date.now();
      let quietFinished = false;
      let lastProbeRef = 0;
      const _readWithTimeout = (): Promise<ReadableStreamReadResult<Uint8Array>> =>
        // The losing timer used to keep running after a successful read,
        // accumulating one dead 45 s timer per chunk on long grades.
        new Promise((resolve, reject) => {
          const t = setTimeout(
            () => reject(new Error('No response from server for 45 s — the grader may have crashed. Check the server log and click Grade to retry.')),
            45_000,
          );
          reader.read().then(
            v => { clearTimeout(t); resolve(v); },
            e => { clearTimeout(t); reject(e); },
          );
        });
      outer: while (true) {
        const { done, value } = await _readWithTimeout();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        let gotData = false;
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          gotData = true;
          let msg: any;
          try { msg = JSON.parse(line.slice(6)); } catch { continue; }
          // Stale-tick guard: the runner stamps every message with a monotonic
          // seq. Replay/reconnect/buffer-flush duplicates are dropped here so
          // they can never drag progress backwards or double-fire.
          if (typeof msg.seq === 'number') {
            if (msg.seq <= lastSeqRef.current) continue;
            lastSeqRef.current = msg.seq;
          }
          if (msg.progress !== undefined) setGradeProgress(msg.progress);
          if (msg.desc) {
            // "Quality: Pro" is a one-off banner, not a stage — show it in the
            // badge rather than letting it flicker through the stage line.
            const q = /^Quality:\s*(.+)$/.exec(msg.desc);
            if (q) setGradeQuality(q[1].trim()); else setGradeDesc(msg.desc);
          }
          if (msg.quality) setGradeQuality(String(msg.quality));
          if (msg.error) throw Object.assign(new Error(msg.error), { reported: true });
          if (msg.done) {
            sawDone = true;
            const ps = msg.data.map((p: any) => ({ ...p, id: photoId(p.path) }));
            setPhotos(ps);
            setRedacted(new Set<string>(
              ps.filter((p: any) => p.cluster_id >= 0 && !(p.sim_flag || '').includes('Best'))
                .map((p: any) => p.path)
            ));
            // Land on the folder that was just graded, never on another
            // folder's photo or a missing file (UX audit #1).
            const graded = new Set(allFolderPaths.map(folderKey));
            const here = ps.filter((p: any) => !p.missing && graded.has(parentKey(p.path)));
            const pool = here.length ? here : ps.filter((p: any) => !p.missing);
            const firstVisible = pool.find((p: any) => !((p.grade as string)?.includes('Weak')))
              ?? pool[0] ?? ps[0];
            setSelId(firstVisible?.id ?? null);
            // Populate carousel from MOGCO result if present, else clear it
            if (msg.mogco_sequence?.length > 0) {
              setCarousel(msg.mogco_sequence);
              setSubjType('mogco-beam');
            } else {
              setCarousel([]);
            }
            setMainTab('gallery');
            setLoupeMode('loupe');
            setInfoTab('breakdown');
            setLoading(false);
            setGradeProgress(0);
            setGradeDesc("");
            const mogcoNote = msg.mogco_sequence?.length > 0
              ? ` · ${msg.mogco_sequence.length}-slot sequence ready`
              : '';
            const mogcoErr  = msg.mogco_error
              ? ` · Sequence: ${msg.mogco_error}`
              : '';
            if (msg.mogco_error) notify(`${msg.mogco_error}`, 'error');
            if (msg.empty_folders_msg) notify(msg.empty_folders_msg, 'error');
            // Transparency: report which grader actually ran, and warn (don't hide)
            // when Deep Grade was requested but silently fell back to Fast (SigLIP)
            // because there wasn't enough free RAM to load the vision model.
            const _graders = new Set<string>(ps.map((p: any) => p?.breakdown?._grader).filter(Boolean));
            const _usedDeep = _graders.has('qwen') || _graders.has('cloud');
            setGraderUsed(scanMode ? 'scan' : _usedDeep ? 'deep' : 'fast');
            if (deepGrade && !scanMode && !_usedDeep) {
              notify('Deep Grade fell back to Fast — the deep analysis could not run (not enough free memory, or the cloud model did not answer). Check the cloud model with Test connection, or close some apps, then re-grade.', 'error');
            }
            notify(`Graded ${msg.total} images${mogcoNote}${mogcoErr}`, 'success');
            axios.post(`${API}/api/recommend`, { photos: msg.data })
              .then(rec => setNicheRec(rec.data))
              .catch(() => {});
            break outer;
          }
        }
        if (gotData) { lastDataAt = Date.now(); continue; }
        if (Date.now() - lastDataAt > 60_000 && !quietFinished) {
          lastProbeRef = Date.now();
          try {
            const st = await axios.get(`${API}/api/grade/state`);
            const d = st.data;
            if (!d.grading && d.finished_at) {
              quietFinished = true;
              // The runner finished but its done event never reached this
              // stream. Close it and let the post-loop finish path load the
              // committed gallery — no toast, no error, just the results.
              break;
            }
            // Still running (e.g. an encoder respawn): reset the window so
            // the next probe happens after another 60 s of heartbeats only.
            lastDataAt = Date.now() - 30_000;   // next probe in 30 s
            if (d.encoder_pause) setGradeDesc(`Encoder paused — ${d.encoder_pause}`);
          } catch { /* server busy — the read timeout still guards us */ }
        }
      }
      // ── Stream ended WITHOUT a done event ─────────────────────────────────
      // The runner is durable: on a dropped connection it detaches and
      // finishes in the background, then commits the catalog. Silence here
      // read as "grading stopped early" (2026-09-11: a finished 2,754-photo
      // cull looked like a failure because the stream dropped at some point).
      // Say what is happening and WATCH for the finish — poll the runner
      // status, then load the committed gallery automatically.
      if (!sawDone) {
        // quietFinished: the cull is ALREADY done (probe above confirmed it) —
        // don't tell the user it "keeps running"; waitAndLoadBackground's
        // first tick sees grading:false and loads the gallery with the
        // success toast in ~5 s.
        if (!quietFinished) {
          notify('Connection dropped — the cull keeps running in the background. Loading your results when it finishes…', 'info');
        }
        setGradeDesc('Finishing in the background…');
        await waitAndLoadBackground();
      }
    } catch (err: any) {
      // The grade stream failed — either the worker died (server emits an
      // explicit error) or the client read timed out (grader stalled). The
      // runner is durable: a dropped stream does NOT stop it, so FIRST check
      // whether the cull is still running before declaring failure — saying
      // "stopped early" and then watching the cull carry on was the lie users
      // actually saw. Only when the runner is genuinely idle do we fall back
      // to checkpoint recovery.
      const msg = err?.message || 'Failed';
      if (err?.refused) {
        notify(`Grading didn't start: ${msg}`, 'error');
        return;
      }
      if (err?.reported) {
        // The grader said exactly what went wrong — show THAT, not the generic
        // "stopped early — recovered N" line, then load whatever was saved.
        notify(`Grading failed: ${msg}`, 'error');
        try { applyCatalog((await axios.get(`${API}/api/catalog?t=` + Date.now())).data); } catch { /* nothing saved */ }
        return;
      }
      const isStall = /No response from server/i.test(msg);
      let stillRunning = false;
      try { stillRunning = (await axios.get(`${API}/api/grading/status`)).data.grading; } catch { /* assume not */ }
      if (stillRunning) {
        notify('Connection dropped — the cull keeps running in the background. Loading your results when it finishes…', 'info');
        setGradeDesc('Finishing in the background…');
        await waitAndLoadBackground();
        return;
      }
      try {
        const r = await axios.get(`${API}/api/catalog?t=` + Date.now());
        const n = applyCatalog(r.data);
        if (n > 0) {
          setMainTab('gallery');
          setLoupeMode('grid');
          notify(`Grading stopped early — recovered ${n} graded photo${n !== 1 ? 's' : ''} from the last checkpoint.`, 'error');
        } else {
          notify(isStall ? 'No response from the grader — it may be stalled. Check the server log and retry.' : `${msg}`, 'error');
        }
      } catch {
        notify(`${msg}`, 'error');
      }
    } finally {
      // ALWAYS release the re-entrancy guard and the grading UI — including on
      // the early `return` paths above (background reattach after a dropped
      // stream). A `return` used to skip this block, leaving gradeBusyRef
      // stuck true for the whole session, which silently swallowed every
      // later Scan/Re-grade click: "the buttons do nothing" (2026-09-16).
      gradeBusyRef.current = false;
      setLoading(false);
      setGradeProgress(0);
    }
  }, [folder, folders, preset, notify, applyCatalog, photos, graderStatus, wholeFolders, pickedPaths, scanMode, deepGrade, mogcoTarget, presentPhotos, nicheRec, nicheDetecting, detectNiche, cloudStatus]);

  // Drop-to-cull: open the pre-grade dialog once per Cull click, after addPhotosByPath's state has landed.
  useEffect(() => {
    if (cullToken === lastCullToken.current) return;
    lastCullToken.current = cullToken;
    handleGrade(false);
  }, [cullToken, handleGrade]);
  // Dismissing the pre-grade dialog without starting abandons the drop target.
  // (Start consumes it synchronously in handleGrade before this runs.)
  const prevPreGrade = useRef(false);
  useEffect(() => {
    if (prevPreGrade.current && !preGradeModal) dropCullRef.current = null;
    prevPreGrade.current = !!preGradeModal;
  }, [preGradeModal]);

  /* generate sequence */
  const handleGenerate = useCallback(async () => {
    const pool = photos
      .filter(p => p.grade !== 'Pending')
      .filter(p => seqMinStars === 0 || (p.stars ?? 0) >= seqMinStars);
    const filterNote = seqMinStars > 0 ? ` rated ${seqMinStars}★+` : '';
    if (pool.length < 5) { notify(`A sequence needs at least 5 graded photos${filterNote}. Grade more, or clear the filter.`, 'error'); return; }
    setLoading(true);
    try {
      const res = await axios.post(`${API}/api/generate`, { photos: pool, seed: Math.floor(Math.random()*999999), avoid_paths: carousel.map((c: any) => c.path) });
      const d = res.data;
      setCarousel(Array.isArray(d) ? d : d.sequence);
      setSubjType(d.subject_type ?? null);
      setMainTab('gallery');
      notify('Sequence generated', 'success');
    } catch (err: any) { notify(`${err.response?.data?.detail || "Could not build the sequence"}`, "error"); }
    setLoading(false);
  }, [photos, carousel, notify, seqMinStars]);

  const handleExport = async () => {
    if (carousel.length < 5) return;
    try {
      const r = await axios.post(`${API}/api/editorial?fmt=portrait`, {
        photos: carousel.map(c => ({ path:c.path, grade:c.grade, score:c.score, breakdown:c.breakdown||{} })),
        excluded_paths: [],
      });
      const zip = r.data[0]?.zip;
      if (zip) { const a = document.createElement('a'); a.href = `${API}/api/export/zip-file?name=${encodeURIComponent(zip)}`; a.download = 'Editorial_Carousel.zip'; a.click(); }
    } catch { notify('Export failed', 'error'); }
  };

  const handleSave = async () => {
    if (!carousel.length) return;
    const name = `Story ${saved.length + 1}`;
    try {
      await axios.post(`${API}/api/save-sequence`, { name, sequence: carousel });
      setSaved(prev => [...prev, { name, sequence: carousel }]);
      notify(`Saved as "${name}"`, 'success');
    } catch (err: any) { notify(`${err.response?.data?.detail || "Could not save the sequence"}`, 'error'); }
  };

  const handleDeleteSaved = useCallback((idx: number) => {
    setSaved(prev => prev.filter((_, i) => i !== idx));
  }, []);

  const handleRunCreativeDirection = useCallback(async () => {
    if (photos.length === 0) { notify('No photos loaded.', 'error'); return; }
    setCreativeLoading(true);
    setCreativeProgress(0);
    setCreativeStage('Initialising…');
    setCreativeResults([]);
    setCreativeResultsB([]);
    setCreativeRuleSet(null);
    try {
      const resp = await fetch(`${API}/api/creative-direction/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anchor_path:     creativeAnchor ? sanitizePath(creativeAnchor) : '',
          folder_path:     sanitizePath(folders[0] || folder),
          style_prompt:    creativePrompt,
          structure_mode:  creativeMode,
          n_target:        creativeCount,
          peg_image_hash:  pegHash ?? null,
          pinned_paths:    creativePinned,
          mode:            seqMode === 'auto' || seqMode === 'competition' ? seqMode : 'story',
        }),
      });
      if (!resp.ok) throw new Error(`Server error ${resp.status}`);
      const reader  = resp.body!.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      // Stall guard: the server sends ": ping" heartbeat comments every 10s,
      // so a healthy stream always delivers bytes. If nothing arrives within
      // 45s the connection is wedged — surface the error instead of spinning
      // on "Initialising…" forever.
      const CREATIVE_READ_TIMEOUT_MS = 45_000;
      const _readWithTimeout = (): Promise<ReadableStreamReadResult<Uint8Array>> =>
        new Promise((resolve, reject) => {
          const t = setTimeout(
            () => reject(new Error('Connection stalled — the server stopped responding. Try again.')),
            CREATIVE_READ_TIMEOUT_MS,
          );
          reader.read().then(
            v => { clearTimeout(t); resolve(v); },
            e => { clearTimeout(t); reject(e); },
          );
        });
      outer: while (true) {
        const { done, value } = await _readWithTimeout();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          let msg: any;
          try { msg = JSON.parse(line.slice(6)); } catch { continue; }
          if (msg.progress !== undefined) setCreativeProgress(msg.progress);
          if (msg.desc)                   setCreativeStage(msg.desc);
          if (msg.error) throw new Error(msg.error);
          if (msg.done) {
            if (msg.data?.error) throw new Error(msg.data.error);
            const outputs = msg.data?.outputs ?? [];
            setCreativeResults(outputs);
            setCreativeResultsB(msg.data?.alt_outputs ?? []);
            setCreativeOutDir(msg.data?.output_dir ?? '');
            setCreativeFallback(msg.data?.director_fallback ?? '');
            setCreativeDirectorNote(msg.data?.director_note ?? '');
            setCreativeSelection(msg.data?.selection ?? null);
            setCreativeRotation(msg.data?.rotation ?? null);
            setCreativeRuleSet(msg.data?.rule_set
              ? { ...msg.data.rule_set, subject: msg.data?.subject ?? null }
              : null);
            setCreativeTimings(msg.data?.timings ?? null);
            setCreativeVerdict(msg.data?.judges_verdict ?? null);
            setCreativeJudgeMeta(msg.data?.judge_meta ?? null);
            const ok = outputs.filter((r: any) => r.success).length;
            if (ok === 0 && outputs.length === 0) {
              notify('Creative Direction ran but produced no outputs.', 'info');
            } else if (msg.data?.director_fallback) {
              notify(`Picked the ${ok} highest-scoring photos — no art direction ran`, 'info');
            } else {
              notify(`Styled ${ok} of ${outputs.length} photos`, 'success');
            }
            break outer;
          }
        }
      }
    } catch (err: any) {
      // A raw Python error ("name '_p' is not defined") is not a user
      // message. Known-good messages pass through; anything that smells
      // like an interpreter crash gets a readable line instead.
      const msg: string = String(err?.message ?? err ?? '');
      const isDevDetail =
        /NameError|TypeError|KeyError|AttributeError|IndexError|Traceback|is not defined|NoneType/.test(msg);
      notify(isDevDetail
        ? 'Could not style the photos — the styling pipeline crashed. Check the server log for details.'
        : `Could not style the photos. ${msg}`, 'error');
    } finally {
      setCreativeLoading(false);
      setCreativeProgress(0);
      setCreativeStage('');
    }
  }, [creativeAnchor, creativePrompt, creativeMode, creativeCount, photos, folder, folders, notify, creativePinned]);

  const handleSaveSequence = useCallback(async (outputsArg?: any[]) => {
    const successes = (outputsArg ?? creativeResults).filter((r: any) => r.success);
    if (!successes.length) {
      // Never silent: a do-nothing button reads as broken (the Save Sequence
      // "nothing happens" report). Say why nothing was saved.
      notify('Nothing to save — run Creative Direction first (no successful outputs).', 'error');
      return;
    }
    setSequenceSaving(true);
    try {
      const resp = await fetch(`${API}/api/creative-direction/save-sequence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ outputs: successes, base_dir: creativeOutDir }),
      });
      const data = await resp.json();
      if (data.ok) {
        // The Story folder lands NEXT TO THE USER'S PHOTOS (base_dir), and
        // the server zips it straight into Downloads (server-side — the old
        // blob-anchor download silently did nothing in WebView2). Reveal the
        // zip when we have it, else the folder.
        const revealTarget = data.zip_path || data.story_dir;
        notify(
          data.zip_path
            ? `Saved ${data.count} photos — zip in Downloads: ${data.zip_path}`
            : `Saved ${data.count} photos to ${data.story_dir}`,
          'success', 9000);
        setUsedCount(data.used_total ?? 0);
        try {
          const pw = (window as any).pywebview;
          if (pw?.api?.reveal_folder) await pw.api.reveal_folder(revealTarget);
        } catch { /* browser/dev mode — the toast carries the full path */ }
      } else {
        notify(`Could not save. ${data.error}`, 'error');
      }
    } catch (err: any) {
      notify(`Could not save. ${err.message}`, 'error');
    } finally {
      setSequenceSaving(false);
      refreshRotationStatus();   // save marks sources used — refresh the strip
    }
  }, [creativeResults, creativeOutDir, notify, refreshRotationStatus]);

  const handleClearUsed = useCallback(async () => {
    try {
      const resp = await fetch(`${API}/api/creative-direction/clear-used`, { method: 'POST' });
      const data = await resp.json();
      if (data.ok) {
        setUsedCount(0);
        refreshRotationStatus();
        notify('History cleared — all photos eligible again', 'success');
      }
    } catch (err: any) {
      notify(`Could not clear. ${err.message}`, 'error');
    }
  }, [notify, refreshRotationStatus]);

  const handleSortByStars = useCallback((n: number) => {
    setCarousel(prev => [...prev].sort((a, b) => {
      const aS = a.stars ?? 0, bS = b.stars ?? 0;
      // Exact match to chosen star level floats to top, then descending
      const aMatch = aS === n ? 1 : 0, bMatch = bS === n ? 1 : 0;
      return bMatch !== aMatch ? bMatch - aMatch : bS - aS;
    }));
  }, []);

  const toggleFlag = useCallback(async (path: string, type: 'lock'|'used') => {
    try {
      await axios.post(`${API}/api/flags/${type}`, { path });
      const setter = type === 'lock' ? setLocked : setUsed;
      setter(prev => { const n = new Set(prev); n.has(path) ? n.delete(path) : n.add(path); return n; });
    } catch (err: any) { notify(`${err.response?.data?.detail || `Failed to toggle ${type}`}`, 'error'); }
  }, [notify]);

  const handleDragEnd = (e: any) => {
    // `over` is null when the drop lands outside every droppable — dnd-kit
    // still fires onDragEnd. Guard first or the reorder below throws.
    if (!e.over || e.active.id === e.over.id) return;
    setCarousel(prev => {
      const a = [...prev];
      const oi = a.findIndex(i => i.path === e.active.id);
      const ni = a.findIndex(i => i.path === e.over.id);
      if (oi === -1 || ni === -1) return prev;
      const [m] = a.splice(oi, 1); a.splice(ni, 0, m);
      return a;
    });
  };

  const handleCopyPath = useCallback(() => {
    if (!sel?.path) return;
    navigator.clipboard.writeText(sel.path);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, [sel]);

  const jumpToPhoto = useCallback((path: string) => {
    const p = photos.find(ph => ph.path === path);
    if (p) { setSelId(p.id); setMainTab('gallery'); }
  }, [photos]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    // No stopPropagation: pywebview's native drop listener sits on document (bubble phase).
    e.preventDefault();
    dragCounter.current = 0;
    setDragOver(false);
    const item = e.dataTransfer.items?.[0];
    const file = e.dataTransfer.files?.[0];
    // `File.path` is an ELECTRON extension. This app runs in pywebview /
    // WebView2, where a File carries no filesystem path at all — so this was
    // always undefined and the handler returned here, every single time.
    // Dropping a folder never did anything, silently, and looked like the app
    // ignoring the gesture.
    //
    // A webview genuinely cannot resolve a dropped folder to a path: the HTML
    // File API deliberately does not expose one. The honest response is to
    // open the native picker the drop was trying to shortcut, so the gesture
    // still gets the user where they were going — in ADD mode, never Open:
    // a drop is "here are more photos", not "start over", so it must never
    // reset the working set back to the empty/home state (2026-09-23).
    const fullPath = (file as any)?.path as string | undefined;
    if (!fullPath) {
      // The FirstCut window's native handler delivers real paths a moment
      // after this HTML event; only fall back to the picker if it did not.
      const t0 = Date.now();
      window.setTimeout(() => {
        if (shouldOpenPicker(nativeArrivedFor(t0, nativeDropAt.current))) openAddFolder();
      }, NATIVE_DROP_WAIT_MS);
      return;
    }
    const entry = item?.webkitGetAsEntry?.();
    const isDir = entry?.isDirectory || fullPath.endsWith('/') || fullPath.endsWith('\\');
    const fp = isDir ? fullPath : fullPath.split(/[\\/]/).slice(0, -1).join('/') || fullPath;
    if (fp) {
      handleAddFolder(fp);
      setMainTab('gallery');
    }
  }, [openAddFolder, handleAddFolder]);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current++;
    setDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current--;
    if (dragCounter.current === 0) setDragOver(false);
  }, []);

  const handleCreateFromSelection = useCallback(() => {
    if (!selectedIds.size) { notify('Select photos first', 'error'); return; }
    const sel = photos.filter(p => selectedIds.has(p.id));
    // The standalone 'sequence' tab was removed (1b21ebc) but this handler
    // still switched to it, so "Start sequence" blanked the whole main area.
    // Sequencing lives in Creative now; its pinned set is exactly "these
    // frames must be in the sequence", sent with the next build.
    setCreativePinned(sel.map(p => p.path));
    setSelectedIds(new Set());
    setSelectMode(false);
    setMainTab('creative');
    notify(`${sel.length} photo${sel.length !== 1 ? 's' : ''} pinned — build the sequence in Creative`, 'success');
  }, [photos, selectedIds, notify]);

  const onResizeDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const sx = e.clientX, sw = rightW;
    const onMove = (ev: MouseEvent) => setRightW(Math.max(200, Math.min(460, sw - (ev.clientX - sx))));
    const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
  }, [rightW]);

  const isGrading = loading;
  const isDone    = !loading && photos.length > 0 && photos.some(p => p.grade !== 'Pending');
  // Refresh the "Matches you" badge whenever a graded gallery appears.
  useEffect(() => {
    if (!isDone) return;
    axios.get(`${API}/api/accuracy`)
      .then(r => setMatchRate(typeof r.data?.agree === 'number' ? r.data.agree : null))
      .catch(() => {});
  }, [isDone]);
  // Stable handlers for the memoized hot views — without these, inline closures
  // would defeat React.memo on every App render.
  const handleGridSelect = useCallback((id: string) => {
    setSelId(id);
    if (isDone) setLoupeMode('loupe');
  }, [isDone]);
  const handleToggleDupes = useCallback(() => setShowDuplicates(v => !v), []);
  // If grading is reset/cleared, don't stay on a post-grade tab
  useEffect(() => {
    if (!isDone && mainTab !== 'gallery') setMainTab('gallery');
  }, [isDone, mainTab]);
  const picks     = presentPhotos.filter(p => gradeLabel(p.grade) === 'Strong' && !redacted.has(p.path)).length;
  const mids      = presentPhotos.filter(p => gradeLabel(p.grade) === 'Mid'    && !redacted.has(p.path)).length;
  // Paths marked as used: server flags + photos committed to any saved sequence
  const allUsedPaths = useMemo(() =>
    new Set([...Array.from(used), ...saved.flatMap(s => s.sequence.map((p: any) => p.path))]),
  [used, saved]);
  const rejects   = presentPhotos.filter(p => gradeLabel(p.grade) === 'Weak'    && !redacted.has(p.path)).length;
  const dupesShown = presentPhotos.filter(p => redacted.has(p.path)).length;
  // Star counts within the current grade filter (for the filter bar labels)
  // Count what the grid can show: hidden similar shots are left out until
  // "Similar shots" is on, so every count on screen agrees (re-audit #13).
  const countable = showDuplicates ? presentPhotos : presentPhotos.filter(p => !redacted.has(p.path));
  const gradeFiltered = filterGrade ? countable.filter(p => gradeLabel(p.grade) === filterGrade) : countable;
  const starCounts = [0,1,2,3,4,5].map(n =>
    n === 0 ? gradeFiltered.filter(p => !p.stars).length
            : gradeFiltered.filter(p => p.stars === n).length
  );
  const faceCounts = {
    any:  gradeFiltered.filter(p => ((p as any).face?.faces_detected ?? 0) > 0).length,
    soft: gradeFiltered.filter(p => (p as any).face?.subject_in_focus === false).length,
  };
  /* People search — clicking a face crop in the loupe kNN-searches the faces
   * table and filters the gallery to the matching photos via searchResults
   * (the same path-set filter semantic search uses). */
  const handleFindPerson = async (tokens: string[]) => {
    if (!tokens.length) return;
    const [path, idxStr] = tokens[0].split('|');
    notify('Finding similar faces…');
    try {
      const r = await fetch(`${API}/api/people-search?path=${encodeURIComponent(path)}&idx=${idxStr}`);
      const d = await r.json();
      if (!d.indexed) {
        notify("This face isn't indexed yet — run scripts/backfill_face_embeddings.py to build the People index.", 'error');
        return;
      }
      const matches: any[] = d.matches ?? [];
      setSearchResults(new Set(matches.map((m: any) => m.path)));
      setFilterGrade(null); setFilterStars(null); setFilterFaces(null);
      setMainTab('gallery');
      // Honest semantics: SigLIP-2 is an appearance encoder, not a biometric
      // one — the matches are similar-looking faces, best first (measured
      // 2026-09: same-appearance ≈0.70–0.80 L2, everything else 0.80–0.97).
      notify(`Found ${matches.length} frame${matches.length !== 1 ? 's' : ''} with a similar-looking face — best first`, 'success');
    } catch {
      notify('People search failed — check the server log.', 'error');
    }
  };
  const selIdx    = filteredPhotos.findIndex(p => p.id === selId);
  const hasPrev   = selIdx > 0;
  const hasNext   = selIdx < filteredPhotos.length - 1;
  const isGraded  = isDone && sel && sel.grade !== 'Pending';

  const sequenceNarrative = useMemo(() => {
    if (!carousel.length) return null;
    const LMAP: Record<string,string> = {
      "Technical":"tech","News Sharpness":"tech","Cleanliness":"tech","Execution":"tech",
      "Detail Retention":"tech","Exposure":"tech","Sharpness & Detail":"tech",
      "Composition":"comp","Framing":"comp","Context":"comp","Geometry & Balance":"comp",
      "Negative Space":"comp","Framing Instinct":"comp","Layered Depth":"comp",
      "Lighting":"light","Atmosphere":"light","Natural Light":"light","Mood & Tone":"light",
      "Tonal Purity":"light","Contrast Purity":"light","Available Light":"light",
      "Natural Light Quality":"light",
      "Decisive Moment":"auth","Cultural Depth":"auth","Journalistic Integrity":"auth",
      "Narrative Suggestion":"auth","Conceptual Weight":"auth","Reduction":"auth",
      "Authenticity":"auth","Immediacy":"auth","Environmental Truth":"auth",
      "Subject Isolation":"human","Sense of Place":"human","Human Impact":"human",
      "Character Presence":"human","Emotional Resonance":"human","Scale Element":"human",
      "Human/Culture":"human","Presence":"human","Scale & Life":"human",
    };
    const tot: Record<string,number> = {tech:0,comp:0,light:0,auth:0,human:0};
    const cnt: Record<string,number> = {tech:0,comp:0,light:0,auth:0,human:0};
    carousel.forEach(c => {
      Object.entries(c.breakdown || {}).forEach(([lbl, val]) => {
        const k = LMAP[lbl];
        if (k && typeof val === 'number') { tot[k] += val; cnt[k]++; }
      });
    });
    const dimKeys = ['tech','comp','light','auth','human'] as const;
    const avg: Record<string,number> = {};
    dimKeys.forEach(k => { avg[k] = cnt[k] ? tot[k]/cnt[k] : 0; });
    const sorted = [...dimKeys].sort((a,b) => avg[b]-avg[a]);
    const strongest = sorted[0], weakest = sorted[sorted.length-1];
    const dimLabels: Record<string,string> = {
      tech:  'technical precision', comp: 'compositional instinct',
      light: 'atmospheric light',  auth: 'decisive-moment capture',
      human: 'human presence',
    };
    const nicheCtx: Record<string,string> = {
      'Classic Street':       'The sequence carries documentary hallmarks: authentic gesture, layered framing, and a sense of life caught mid-breath.',
      'Travel Editor':         'The sequence reads like a dispatched edit — cultural immersion, sense of place, and subjects genuinely encountered rather than posed.',
      'Photojournalism':       'The sequence holds documentary weight: technically grounded, contextually honest, anchored in authentic human stakes.',
      'Cinematic/Editorial':   'Light is the connective tissue. The sequence moves through moods rather than subjects — each frame builds atmosphere for the next.',
      'Fine Art/Contemporary': 'The sequence operates conceptually — compositional logic over candid impulse, tonal control over spontaneous capture.',
      'Minimalist/Urbex':      'Structure drives the sequence. Negative space and geometric restraint create rhythm without relying on human narrative.',
      'London Street':         'The sequence has the quality of a slow walk through a city at dusk — atmospheric, human, unhurried.',
      'Humanist/Everyday':     'The sequence is rooted in people. Dignity, proximity, and warmth thread through each frame.',
      'Landscape with Elements':'Light and environment carry the weight. The sequence breathes through its landscapes — foreground, depth, and tonal gradation.',
      'Snapshot / Point-and-Shoot': 'The sequence has the energy of unfiltered presence — raw, immediate, unconcerned with perfection.',
    };
    const niche = nicheRec?.preset ?? preset;
    const ctx   = nicheCtx[niche] ?? nicheRec?.reason ?? '';
    const parts: string[] = [];
    parts.push(`${carousel.length}-frame sequence evaluated against ${niche}.`);
    if (ctx) parts.push(ctx);
    if (avg[strongest] > 0) parts.push(`Dominant quality across the edit: ${dimLabels[strongest]}.`);
    if (weakest !== strongest && avg[weakest] > 0) parts.push(`Area with most room to grow: ${dimLabels[weakest]}.`);
    return parts.join(' ');
  }, [carousel, nicheRec, preset]);

  const handleCycleSort = useCallback(() => {
    setSortScore(s => s === null ? 'desc' : s === 'desc' ? 'asc' : null);
  }, []);
  const handleOpenCloudSettings = useCallback(() => setCloudModalOpen(true), []);
  const handleCloseCloudSettings = useCallback(() => setCloudModalOpen(false), []);
  const handleOpenExport = useCallback(() => setExportModal(true), []);
  const handleOpenRatingCheck = useCallback(() => setRatingCheck(true), []);
  const handleStartGradeModal = useCallback(() => { void handleGrade(true, false); }, [handleGrade]);
  const handleSortFiles = useCallback(async () => {
    try {
      const res = await axios.post(`${API}/api/manage/sort-files`, {
        folder_path: folders[0] || folder,
        gallery: photos,
        copy: false,
      });
      notify(`Sorted ${res.data.moved} files into Strong / Mid / Weak`, 'success');
    } catch (err: any) {
      notify(`Could not sort the files. ${err?.response?.data?.detail ?? err.message}`, 'error');
    }
  }, [folders, folder, photos, notify]);
  const handleToggleTeach = useCallback(async () => {
    if (searchResults !== null) { setSearchResults(null); return; }
    try {
      const r = await axios.get(`${API}/api/teach/sample`, { params: { n: 50 } });
      const paths: string[] = r.data.paths || [];
      if (!paths.length) { notify('Nothing left to rate here — every visible photo already has your rating.', 'info'); return; }
      setSearchResults(new Set(paths));
      setMainTab('gallery');
      notify(`${paths.length} photos to rate. Use Strong / Mid / Weak on each.`, 'info');
    } catch { notify('Could not build the rating set — is the server running?', 'error'); }
  }, [searchResults, notify]);
  const creativeMadeCount = useMemo(
    () => creativeResults.filter((r: any) => r.success).length,
    [creativeResults],
  );

  if (!backendReady) {
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center gap-4 bg-ground">
        {backendError ? (
          <>
            {/* An error explains what happened and what to do next. The previous
                version showed a ⚠️ over "Make sure the app is running correctly",
                which tells someone staring at a stopped app precisely nothing. */}
            <p className="t-label !text-alarm-crit">Not connected</p>
            <p className="max-w-[38ch] text-center text-sm text-ink">
              Decisively can't reach its engine, so nothing can be graded yet.
            </p>
            <p className="max-w-[42ch] text-center text-xs text-ink-3">
              It usually means the engine is still starting. Give it a few seconds and retry —
              if it keeps failing, close the app completely and open it again.
            </p>
            <Button className="mt-2" variant="solid"
              onClick={() => { setBackendError(false); window.location.reload(); }}>
              Retry
            </Button>
          </>
        ) : (
          <>
            <div style={{ width:40, height:40, border:`3px solid ${T.raisedHover}`, borderTopColor:T.ink3, borderRadius:'var(--r-round)', animation:'spin .8s linear infinite' }}/>
            <span style={{ fontSize:'var(--text-sm)', color:T.ink2, letterSpacing:'var(--track-body)' }}>Starting Decisively…</span>
          </>
        )}
      </div>
    );
  }

  return (
    <div
      style={{ display:'flex', flexDirection:'column', height:'100vh', background:T.ground, overflow:'hidden',
        fontFamily:"var(--font-sans)", fontSize:'var(--text-md)', color:T.ink }}
      onDrop={handleDrop} onDragOver={e => { e.preventDefault(); e.stopPropagation(); }} onDragEnter={handleDragEnter} onDragLeave={handleDragLeave}
    >

      {/* Drag-and-drop overlay */}
      {dragOver && (
        <div style={{ position:'fixed', inset:8, zIndex:200, pointerEvents:'none', borderRadius:'var(--r-md)',
          display:'flex', alignItems:'center', justifyContent:'center',
          background:T.scrim, backdropFilter:'blur(6px)',
          border:`2px dashed ${T.ink3}`,
        }}>
          <div style={{ display:'flex', flexDirection:'column', alignItems:'center', gap:12 }}>
            <FolderOpen size={48} strokeWidth={1} style={{ color:T.ink2 }}/>
            <span className="text-md text-ink">Drop folder to load</span>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div style={{
          position:'fixed', top:12, left:'50%', transform:'translateX(-50%)', zIndex:300,
          padding:'7px 16px', borderRadius:'var(--r-md)', fontSize:'var(--text-sm)', fontWeight:500, whiteSpace:'nowrap',
          // Success is silence: a completed action needs no green. Only an error
          // takes a hue, and only on the border — "everything is fine" is
          // expressed by the absence of colour, so colour here always means act.
          background: T.raised,
          border:`1px solid ${toast.type==='error' ? T.alarmCrit : T.lineStrong}`,
          color:T.ink, animation:'slideUp .3s cubic-bezier(.2,0,0,1)',
        }}>{toast.msg}</div>
      )}

      {/* Engine health warning banner */}
      {engineHealth.status !== "checking" && (() => {
        // One list. This used to split on !endsWith('.gguf') because in the
        // Ollama era those were Ollama tags; the registry now offers nothing
        // but .gguf, so the "ollama" half was always empty -- and it gated the
        // Download button, which therefore never rendered.
        const missingModels = engineHealth.missing ?? [];
        const isOffline     = engineHealth.status === "offline";

        // Model load state chips — gemma3:4b and qwen2.5vl:3b
        // Empty by design. These chips reported gpu/cpu residency per model,
        // but /api/ollama/status sets size_vram to 0 for every entry -- with
        // llama_cpp the offload level is decided per call, not held as a
        // server-side fact. The chips could only ever show "absent", for models
        // (gemma3:4b, qwen2.5vl:3b) this app stopped shipping when Ollama was
        // removed. The JSX below is kept but never renders.
        const modelChips: {label:string; display:string; state:"gpu"|"cpu"|"absent"; size_vram?:number}[] = [];
        const anyCpu = false, anyAbsent = false;   // no residency signal exists
        const showBanner = isOffline || missingModels.length > 0;
        if (!showBanner) return null;
        if (bannerDismissed && !isOffline) return null;

        return (
          <div style={{
            position:'fixed', top:0, left:0, right:0, zIndex:250,
            padding: isOffline ? '10px 18px' : '7px 16px',
            fontSize:'var(--text-sm)', fontWeight: isOffline ? 600 : 500,
            // Offline is the one banner the user must act on, so it takes the
            // alarm fill. A missing optional model is informational: neutral
            // surface, with the alarm colour reduced to a single hairline.
            background: isOffline ? T.alarmWarn : T.surface,
            borderBottom: isOffline ? `2px solid ${T.alarmCrit}` : `1px solid ${T.alarmWarn}`,
            color: isOffline ? T.well : T.ink2,
            display:'flex', alignItems:'center', gap:10, flexWrap:'wrap',
          }}>
            <span className="h-1 w-1 shrink-0 rounded-full" style={{ background: 'currentColor' }}/>
            {isOffline ? (
              <span style={{ flex:1, minWidth:0 }}>
                <strong>The writing engine isn't running.</strong>{' '}
                Grading still works. Written critiques, the creative director, and photo
                annotations need a local model installed.
              </span>
            ) : (
              <span style={{ flex:1, minWidth:0 }}>
                {missingModels.length > 0 && <>Optional AI writing features need a one-time download — grading works without {missingModels.length > 1 ? "them" : "it"}.</>}
              </span>
            )}
            {/* Download / Retry controls */}
            {true && (
              <>
                {/* Generic error */}
                {downloadError && !isDownloading && (
                  <span style={{ fontSize:'var(--text-xs)', color:T.alarmCrit, fontWeight:600, flex:1, minWidth:0 }}>
                    ✕ {downloadError}
                  </span>
                )}
                {/* Download / Retry button */}
                {missingModels.length > 0 && !isDownloading && (
                  <button
                    onClick={() => { setDownloadError(null); handleDownloadMissing(); }}
                    style={{ flexShrink:0, padding:'4px 12px', fontSize:'var(--text-sm)', fontWeight:600,
                      background: T.raised,
                      color:T.ink, border:`1px solid ${downloadError ? T.alarmCrit : T.lineStrong}`,
                      borderRadius:'var(--r-md)', cursor:'pointer', whiteSpace:'nowrap' }}>
                    {downloadError ? 'Retry Download' : 'Download Missing Models'}
                  </button>
                )}
              </>
            )}
            {/* VLM model load state chips */}
            {!isOffline && (anyCpu || anyAbsent) && (
              <div style={{ display:'flex', alignItems:'center', gap:6, flexShrink:0, flexWrap:'wrap' }}>
                {modelChips.map(chip => {
                  const isGpu = chip.state === "gpu";
                  const isCpu = chip.state === "cpu";
                  return (
                    <span key={chip.label} title={isGpu ? `${chip.display} loaded in VRAM` : isCpu ? `${chip.display} running on CPU — VRAM headroom low` : `${chip.display} not loaded`}
                      style={{
                        padding:'2px 8px', borderRadius:'var(--r-sm)', fontSize:'var(--text-xs)', fontWeight:600, whiteSpace:'nowrap',
                        // A model sitting in VRAM is the expected case, so it is
                        // silent. Only CPU fallback — the case with a real cost
                        // the user can act on — reaches for the alarm token.
                        background: T.raised,
                        border: `1px solid ${isCpu ? T.alarmWarn : T.lineStrong}`,
                        color: isGpu ? T.ink2 : isCpu ? T.alarmWarn : T.ink3,
                      }}>
                      {chip.display} {isGpu ? '✓ GPU' : isCpu ? '⚡ CPU' : '—'}
                    </span>
                  );
                })}
                {anyCpu && <span style={{ fontSize:'var(--text-xs)', color:T.alarmWarn, fontWeight:500 }}>VRAM pressure — inference may be slow</span>}
              </div>
            )}
            {/* Progress indicator while downloading */}
            {isDownloading && (
              <div style={{ flexShrink:0, display:'flex', alignItems:'center', gap:8 }}>
                <div style={{ width:120, height:6, background:T.raised, borderRadius:'var(--r-sm)', overflow:'hidden' }}>
                  <div style={{ width:`${downloadProgress}%`, height:'100%', background:T.ink3, borderRadius:'var(--r-sm)', transition:'width .3s ease' }}/>
                </div>
                <span style={{ fontSize:'var(--text-xs)', whiteSpace:'nowrap', color:T.aiInk, fontWeight:600 }}>
                  {currentDownloadModel.charAt(0).toUpperCase() + currentDownloadModel.slice(1)}: {downloadProgress}% — do not close the app
                </span>
              </div>
            )}
            {/* Dismiss button */}
            {!isOffline && !isDownloading && (
              <button
                onClick={() => setBannerDismissed(true)}
                title="Dismiss"
                style={{ marginLeft:'auto', flexShrink:0, background:'none', border:'none', cursor:'pointer',
                  color: isOffline ? T.well : T.ink3, fontSize:'var(--text-md)', lineHeight:'var(--leading-none)', padding:'2px 4px' }}>
                ✕
              </button>
            )}
          </div>
        );
      })()}

      {dropPreview && (
        <Suspense fallback={null}>
        <DropPreview
          paths={dropPreview.paths}
          skipped={dropPreview.skipped}
          subfolders={dropPreview.subfolders}
          onCancel={() => setDropPreview(null)}
          onCull={(ticked) => {
            // A running cull would refuse after we had already closed the
            // preview and added the photos: keep the selection instead.
            if (gradeBusyRef.current || loading) {
              notify('A cull is already running — wait for it to finish, then press Cull again.', 'info');
              return;
            }
            setDropPreview(null);
            addPhotosByPath(ticked);
            dropCullRef.current = dropCullTarget(ticked);
            setCullToken(t => t + 1);     // the effect opens the pre-grade dialog once
          }}
        />
        </Suspense>
      )}

      {/* Pre-grade info modal */}
      {preGradeModal && (
        <div style={{ position:'fixed', inset:0, zIndex:400, background:T.well, display:'flex', alignItems:'center', justifyContent:'center' }}
          role="presentation"
          onClick={() => setPreGradeModal(null)}>
          <div ref={preGradeDialogRef} style={{ background:T.surface, border:`1px solid ${T.lineStrong}`, borderRadius:'var(--r-md)', padding:'28px 32px', maxWidth:420, width:'90%', maxHeight:'calc(100vh - var(--sp-12))', overflowY:'auto', display:'flex', flexDirection:'column', gap:16 }}
            role="dialog" aria-modal="true" aria-labelledby="pregrade-title"
            onClick={e => e.stopPropagation()}>
            {/* Header: eyebrow + quiet photo count (moved out of the body so it
                doesn't float alone between sections) */}
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'baseline' }}>
              <div className="t-label" id="pregrade-title">Grade this folder</div>
              {preGradeModal.photoCount > 0 && (
                <span className="t-num" style={{ fontSize:'var(--text-xs)', color:T.ink3 }}>
                  {preGradeModal.photoCount.toLocaleString()} photo{preGradeModal.photoCount !== 1 ? 's' : ''}
                  {(preGradeModal.gradedCount ?? 0) > 0 && ` · ${preGradeModal.gradedCount!.toLocaleString()} already graded`}
                </span>
              )}
            </div>

            {/* Readiness — one quiet list instead of stacked cards. Expected
                states are plain rows; only states the user can act on (low
                memory, downloads) carry colour. */}
            <div style={{ display:'flex', flexDirection:'column' }}>

              {/* System-RAM readiness — is it clear to grade? (live, polled every 2 s).
                  clear / tight / critical maps onto quiet / warn / crit: "clear" is
                  the expected state and stays neutral; only the two states the user
                  can act on carry a colour. */}
              {(sysRam || graderStatus) && !sysRam?.cloud_engine && (() => {
                const r = ramReadiness(sysRam ?? graderStatus);
                // Only worth a line when the user can act on it.
                if (r.level === 'clear' || r.level === 'unknown') return null;
                const row = {
                  tight:    { col:T.alarmWarn, text:`System memory tight — ${r.free?.toFixed(1)} GB free. Grading will run, but closing a few apps gives the best results.` },
                  critical: { col:T.alarmWarn, text:`Low system memory — only ${r.free?.toFixed(1)} GB free. Grading still runs safely (Windows pages idle apps out), just a little slower; closing a few apps restores full speed.` },
                }[r.level]!;
                return (
                  <div style={{ display:'flex', gap:10, padding:'10px 0', borderBottom:`1px solid ${T.line}` }}>
                    <div style={{ width:6, height:6, borderRadius:'var(--r-round)', background:row.col, flexShrink:0, marginTop:6 }}/>
                    <div style={{ flex:1, minWidth:0, fontSize:'var(--text-sm)', lineHeight:'var(--leading-body)',
                      color: row.col }}>{row.text}</div>
                  </div>
                );
              })()}

              {/* Estimated cull time — measured per-photo cost, doubled (and
                  said so) when free memory will slow the encode down. */}
              {(() => {
                if (sysRam?.cloud_engine) return null;   // time/RAM estimate is for local grading
                const free = (sysRam ?? graderStatus)?.ram_free_gb ?? null;
                const est = cullEstimate(preGradeModal?.photoCount ?? 0, typeof free === 'number' ? free : null);
                if (!est) return null;
                return (
                  <div style={{ display:'flex', gap:10, padding:'10px 0', borderBottom:`1px solid ${T.line}` }}>
                    <div style={{ width:6, height:6, borderRadius:'var(--r-round)',
                      background: est.slowedByRam ? T.alarmWarn : T.ink3, flexShrink:0, marginTop:6 }}/>
                    <div style={{ flex:1, minWidth:0, fontSize:'var(--text-sm)', lineHeight:'var(--leading-body)',
                      color: est.slowedByRam ? T.alarmWarn : T.ink2 }}>{est.text}</div>
                  </div>
                );
              })()}

              {/* Pipeline calibration warmup status */}
              {graderStatus?.warmup_running && !sysRam?.cloud_engine && (
                <div style={{ display:'flex', gap:10, padding:'10px 0', borderBottom:`1px solid ${T.line}` }}>
                  <div style={{ width:9, height:9, borderRadius:'var(--r-round)', border:`2px solid ${T.ink3}`, borderTopColor:'transparent', animation:'spin .8s linear infinite', flexShrink:0, marginTop:4 }}/>
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ fontSize:'var(--text-sm)', color:T.ink }}>Calibrating pipeline…</div>
                    <div style={{ fontSize:'var(--text-xs)', color:T.ink3, lineHeight:'var(--leading-body)', marginTop:2 }}>Warming CUDA kernels on your best photos — Start Culling unlocks when done.</div>
                  </div>
                </div>
              )}
            </div>

            {/* Options — re-grade scope + niche, one consistent label/value rhythm */}
            <div style={{ display:'flex', flexDirection:'column', gap:16 }}>
              {/* Re-grade scope */}
              <div>
                <div className="t-label" style={{ marginBottom:6 }}>What to grade</div>
                <Segmented
                  value={rescanAll ? 'all' : 'new'}
                  onChange={v => setRescanAll(v === 'all')}
                  options={[
                    { value: 'new', label: 'New photos only' },
                    { value: 'all', label: 'Everything again' },
                  ]}
                />
                <p className="text-xs text-ink-3" style={{ marginTop:6 }}>
                  {(() => {
                    const total = preGradeModal?.photoCount ?? 0;
                    const done = preGradeModal?.gradedCount ?? 0;
                    if (rescanAll) return `All ${total.toLocaleString()} photos are graded again; their current grades are replaced.`;
                    const todo = Math.max(total - done, 0);
                    return todo === 0
                      ? 'Every photo here is already graded — nothing new to grade.'
                      : `${todo.toLocaleString()} new photo${todo === 1 ? '' : 's'} will be graded${done ? `; ${done.toLocaleString()} already graded are kept` : ''}.`;
                  })()}
                </p>
              </div>

              {/* Niche picker */}
              <div>
                <div className="t-label flex items-center" style={{ marginBottom:6 }}>
                  <span>Photography niche</span>
                  {nicheDetecting && (
                    <span className="flex items-center gap-1 normal-case tracking-normal text-ink-3" style={{ marginLeft:'auto' }}>
                      <span style={{ width:9, height:9, borderRadius:'var(--r-round)', border:'2px solid currentColor', borderTopColor:'transparent', animation:'spin .8s linear infinite' }}/>
                      Detecting ideal niche…
                    </span>
                  )}
                  {!nicheDetecting && nicheRec?.detected && nicheRec?.preset === preset && (
                    <span className="normal-case tracking-normal text-ink-3" style={{ marginLeft:'auto' }}>
                      auto-selected
                    </span>
                  )}
                </div>
                <select
                  value={preset}
                  aria-label="Grading niche / preset"
                  onChange={e => setPreset(e.target.value)}
                  className="w-full cursor-pointer rounded-sm border border-line-strong bg-raised px-2 py-1 text-sm text-ink outline-none focus-visible:border-focus">
                  {NICHE_GROUPS.map(g => (
                    <optgroup key={g.category} label={g.category}>
                      {g.niches.map(n => (
                        <option key={n.key} value={n.key}>
                          {n.label}{nicheRec?.preset === n.key ? '  (Recommended)' : ''}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
            </div>

            {/* Deep Grade toggle — default ON when the cloud model is active; OFF = fast SigLIP zero-shot only.
                Unboxed: a plain row separated by a hairline, long detail on hover. */}
            <div style={{ paddingTop:12, borderTop:`1px solid ${T.line}` }}>
              <Switch checked={deepGrade} onChange={onDeepGradeChange}
                disabled={!cloudStatus?.active}
                title="Off by default. On: each photo is also read in detail by the cloud model, charged per photo from your cloud budget."
                label="Deep grade"
                description={cloudStatus?.active
                  ? 'A written read of each photo by the cloud model. Adds a charge per photo; it has not proved more accurate than the standard grade.'
                  : 'Needs the cloud model — set it up in Cloud settings.'} />
            </div>

            <button type="button" onClick={() => { setPreGradeModal(null); setCloudModalOpen(true); }}
              className="cursor-pointer self-start border-0 bg-transparent p-0 text-xs text-ink-3 underline-offset-2 hover:text-ink hover:underline">
              Cloud settings…
            </button>

            {/* Actions — pinned to the bottom so Start is never below the fold */}
            {(() => {
              const _localBusy = !cloudStatus?.active && (graderStatus?.qwen_loading || graderStatus?.qwen_download_pct != null);
              const _notReady = _localBusy || graderStatus?.warmup_running;
              return (
                <div className="mt-1 flex justify-end gap-2"
                  style={{ position:'sticky', bottom:-28, background:T.surface, padding:'12px 0 28px', marginBottom:-28, borderTop:`1px solid ${T.line}` }}>
                  <Button onClick={() => setPreGradeModal(null)}>
                    Cancel
                  </Button>
                  {/* The confirm was the accent-filled "primary" this design does
                      not have: emphasis is luminance, so it is simply the solid
                      variant sitting next to a bordered one. */}
                  <Button
                    variant="solid"
                    disabled={!!_notReady || loading
                      || (!rescanAll && (preGradeModal?.photoCount ?? 0) > 0 && (preGradeModal?.gradedCount ?? 0) >= (preGradeModal?.photoCount ?? 0))}
                    autoFocus
                    onClick={() => { setPreGradeModal(null); handleGrade(rescanAll, true); }}
                    icon={_notReady
                      ? <span style={{ width:10, height:10, borderRadius:'var(--r-round)', border:'2px solid currentColor', borderTopColor:'transparent', animation:'spin .8s linear infinite' }}/>
                      : undefined}>
                    {_localBusy ? 'Loading Engine…' : graderStatus?.warmup_running ? 'Calibrating…'
                      : (!rescanAll && (preGradeModal?.photoCount ?? 0) > 0 && (preGradeModal?.gradedCount ?? 0) >= (preGradeModal?.photoCount ?? 0)) ? 'Nothing new to grade'
                      : 'Start grading'}
                  </Button>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Batch 4: stale-backend banner — the version handshake's UI half.
          Shown when the 10 s health poll reports a backend build that
          disagrees with this UI bundle. A page reload cannot fix it (the
          fix is restarting the backend), so there is no action button. */}
      {staleBackend && (
        <div role="status"
          className="fixed bottom-8 z-[600] flex items-center gap-3 rounded-md
                     border border-line-strong px-3 py-1 text-xs text-ink elev-3"
          style={{ left: '50%', transform: 'translateX(-50%)', maxWidth: 'calc(100vw - var(--sp-8))',
                   background: 'var(--alarm-warn, var(--raised))' }}>
          <span>
            Backend is running v{staleBackend} but this UI is v{APP_VERSION} —
            the server needs a restart to pick up the new build. Some actions
            may misbehave until then.
          </span>
          <Button size="sm" variant="quiet" onClick={() => setStaleBackend(null)}>
            Dismiss
          </Button>
        </div>
      )}

      {/* Bundle-staleness banner — the mirror of the stale-backend banner:
          fresh source in the repo but the app is serving the last built
          dist/. A reload cannot fix it (the fix is `npm run build`, then
          reload), so no action button. */}
      {staleBundle && !staleBackend && (
        <div role="status"
          className="fixed bottom-8 z-[600] flex items-center gap-3 rounded-md
                     border border-line-strong px-3 py-1 text-xs text-ink elev-3"
          style={{ left: '50%', transform: 'translateX(-50%)', maxWidth: 'calc(100vw - var(--sp-8))',
                   background: 'var(--alarm-warn, var(--raised))' }}>
          <span>
            Source changed since the last build — this UI may not match the
            code. Run <code>npm run build</code> in frontend/ and reload.
          </span>
          <Button size="sm" variant="quiet" onClick={() => setStaleBundle(false)}>
            Dismiss
          </Button>
        </div>
      )}

      {ratingCheck && (
        <Suspense fallback={null}>
          <RatingCheck onClose={() => setRatingCheck(false)}/>
        </Suspense>
      )}

      {/* Export modal */}
      {exportModal && (
        <Suspense fallback={null}>
          <ExportModal
            photos={filterGrade ? filteredPhotos : photos}
            filterGrade={filterGrade}
            onClose={() => setExportModal(false)}
          />
        </Suspense>
      )}

      <CloudSettingsModal
        open={cloudModalOpen}
        onClose={handleCloseCloudSettings}
        onStatus={setCloudStatus}
      />

      {/* ── Header — single-row OpenRouter-native toolbar (components/chrome/AppHeader.tsx) ── */}
      <ConnectionBanner lost={connLost} attempts={connAttempts} />
      <AppHeader
        folder={folder}
        foldersCount={presentFolderCount || folders.length}
        photosCount={photos.length}
        isDone={isDone}
        isGrading={isGrading}
        mainTab={mainTab}
        onOpenCloudSettings={handleOpenCloudSettings}
        graderStatus={graderStatus}
        sysRam={sysRam}
        ramPopoverOpen={ramPopoverOpen}
        setRamPopoverOpen={setRamPopoverOpen}
        scanMode={scanMode}
        setScanMode={setScanMode}
        teachActive={searchResults !== null}
        onToggleTeach={handleToggleTeach}
        onOpenRatingCheck={handleOpenRatingCheck}
        onSortFiles={handleSortFiles}
        onOpenExport={handleOpenExport}
        onOpenBrowser={openBrowser}
        onOpenAddFolder={openAddFolder}
        onStartGrade={handleStartGradeModal}
        gradeProgressDisplay={gradeProgressDisplay}
        gradeEtaSecs={gradeEtaSecs}
        matchRate={matchRate}
      >
        {mainTab === 'gallery' && isDone && (
          <GalleryFilterBar
            filterGrade={filterGrade}
            setFilterGrade={setFilterGrade}
            picks={picks}
            mids={mids}
            rejects={rejects}
            sortScore={sortScore}
            onCycleSort={handleCycleSort}
            filterStars={filterStars}
            setFilterStars={setFilterStars}
            starCounts={starCounts}
            filterFaces={filterFaces}
            setFilterFaces={setFilterFaces}
            faceCounts={faceCounts}
            loupeMode={loupeMode}
            setLoupeMode={setLoupeMode}
          />
        )}
      </AppHeader>

      {/* Progress hairline — flush under header, visible only while loading or grading. */}
      {(listLoading || isGrading) && (
      <div className="shrink-0"
        role={isGrading ? "progressbar" : undefined}
        aria-label={isGrading ? "Grading progress" : undefined}
        aria-valuenow={isGrading ? Math.round(gradeProgress * 100) : undefined}
        aria-valuemin={isGrading ? 0 : undefined}
        aria-valuemax={isGrading ? 100 : undefined}
        aria-valuetext={isGrading && gradeDesc ? gradeDesc : undefined}>
        <div className="relative overflow-hidden bg-line" style={{ height: 'var(--rule)' }}>
          {listLoading && (
            <div className="absolute top-0 h-full animate-sweep bg-ink-3"/>
          )}
          {!listLoading && isGrading && (
            <div className="h-full bg-grade-strong transition-[width] duration-slow ease"
                 style={{ width: `${Math.max(4, gradeProgress * 100)}%` }}/>
          )}
        </div>
        {isGrading && gradeDesc && (() => {
          // Surface the live photo counter (e.g. "44/100") that the backend
          // sends in gradeDesc — toSlogan() rewrites the message into a slogan
          // and would otherwise drop it. Keyed by slogan so the slogan fades in
          // on change while the counter updates in place per photo.
          const _count = (gradeDesc.match(/\d+\s*\/\s*\d+/) || [])[0] || '';
          return (
            <div key={toSlogan(gradeDesc)} style={{ padding:'3px 14px 4px', fontSize:'var(--text-xs)', color:T.ink3, fontStyle:'italic', borderBottom:`1px solid ${T.line}`, animation:'fadeIn .4s cubic-bezier(.2,0,0,1)', display:'flex', gap:8, alignItems:'baseline', justifyContent:'space-between' }}>
              <span>{toSlogan(gradeDesc)}</span>
              <span style={{ display:'flex', gap:8, alignItems:'baseline', flexShrink:0 }}>
                {/* Quality tier actually used for this run. The app picks the
                    best encoder that fits available memory, so this can differ
                    run to run — showing it explains why speed/results vary. */}
                {gradeQuality && (
                  <span title={`Analysis quality for this run: ${gradeQuality}`}
                        style={{ fontStyle:'normal', fontSize:'var(--text-xs)', 
                                 color:T.ink2, border:`1px solid ${T.line}`, borderRadius:'var(--r-sm)',
                                 padding:'1px 5px', fontWeight:600 }}>
                    {gradeQuality}
                  </span>
                )}
                {_count && <span style={{ fontStyle:'normal', fontVariantNumeric:'tabular-nums', color:T.ink2 }}>{_count}</span>}
              </span>
            </div>
          );
        })()}
        {/* Warm-up transparency — ambient status while background work initialises
            (thumbnail prewarm, model load, niche detect). Hidden during grading,
            which has its own slogan above. */}
        {!isGrading && (() => {
          const warmMsg =
            listLoading ? 'Generating fast-scroll thumbnails…' :
            (graderStatus?.qwen_loading || graderStatus?.warmup_running) ? 'Waking up models…' :
            null;
          if (!warmMsg) return null;
          return (
            <div style={{ padding:'3px 14px 4px', fontSize:'var(--text-xs)', color:T.ink3, borderBottom:`1px solid ${T.line}`, display:'flex', gap:7, alignItems:'center', animation:'fadeIn .4s cubic-bezier(.2,0,0,1)' }}>
              <div style={{ width:9, height:9, borderRadius:'var(--r-round)', border:'2px solid currentColor', borderTopColor:'transparent', animation:'spin .8s linear infinite' }}/>
              <span>{warmMsg}</span>
            </div>
          );
        })()}
      </div>
      )}

      <div className="flex min-h-0 flex-1">
      {isDone && (
        <AppRail mainTab={mainTab}
          setMainTab={(id) => { setMainTab(id); if (id === 'gallery') setLoupeMode('loupe'); }}
          dupCount={dupStats.totalDups} madeCount={creativeMadeCount} />
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* ── Body ───────────────────────────────────────────────── */}
      {mainTab === 'gallery' ? (
        <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden', minHeight:0 }}>

          {/* Missing photos: a small corner note, not a full-width banner
              (2026 reskin) — it's library housekeeping, not the task at hand. */}
          {missingCount > 0 && !missingNoteHidden && (
            <div role="status" className="elev-2 fixed bottom-8 right-4 z-40 flex max-w-sm items-center gap-2 rounded-lg border border-line bg-surface py-2 pl-3 pr-2 text-sm text-ink-2">
              <ImageOff size={14} className="shrink-0 text-ink-3"/>
              <span className="flex-1" title="Moved, renamed, or on a drive that isn't plugged in. Their grades are kept.">
                <span className="t-num">{missingCount}</span> photo{missingCount === 1 ? '' : 's'} not found
              </span>
              <button onClick={() => openBrowserAs('relink')}
                className="cursor-pointer rounded-md border-0 bg-raised px-2 py-1 text-xs text-ink hover:bg-raised-hover">
                Find…
              </button>
              <button onClick={handleRemoveMissing}
                className="cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs text-ink-3 hover:text-ink">
                Remove
              </button>
              <button onClick={() => setMissingNoteHidden(true)} aria-label="Hide this note"
                className="cursor-pointer rounded-md border-0 bg-transparent p-1 text-ink-3 hover:text-ink">
                <X size={13}/>
              </button>
            </div>
          )}

          {/* Middle row: grid view OR loupe (preview + right panel) */}
          <div style={{ flex:1, display:'flex', minHeight:0, overflow:'hidden' }}>

            {loupeMode === 'grid' && photos.length > 0 && (
              <ErrorBoundary variant="inline" label="Contact sheet">
              <GridView
                photos={filteredPhotos}
                selId={selId}
                onSelect={handleGridSelect}
                usedPaths={allUsedPaths}
                selectMode={selectMode}
                setSelectMode={setSelectMode}
                selectedIds={selectedIds}
                setSelectedIds={setSelectedIds}
                onCreateSequence={handleCreateFromSelection}
                onAutoSequence={handleGenerate}
                nicheDetecting={nicheDetecting}
                dupesCount={dupesShown}
                showDuplicates={showDuplicates}
                onToggleDupes={handleToggleDupes}
                shownCount={filteredPhotos.length}
              />
              </ErrorBoundary>
            )}

            {(loupeMode === 'loupe' || photos.length === 0) && (<>

            {/* Center preview */}
            {/* The stage. `bg-well` is the one place near-black is correct —
                it sits directly behind a photograph, where a lighter surround
                would wash out the image being judged. */}
            <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-well">
              {photos.length === 0 ? (
                <WelcomeStage catalogBanner={catalogBanner} onOpenFolder={openBrowser}
                  onResume={handleResume}
                  onStartFresh={async () => {
                    // Backend: wipe catalog + grade caches (lance.db photos
                    // table, iqa_ckpt, light_scores — see /api/catalog/clear).
                    try { await axios.post(`${API}/api/catalog/clear`); } catch { /* banner still closes */ }
                    // Frontend: drop the stale graded gallery too — otherwise
                    // the old grades stay on screen and Start Fresh looks
                    // like it did nothing.
                    setPhotos([]);
                    setCarousel([]);
                    setSelId(null);
                    setSelectedIds(new Set());
                    setRedacted(new Set());
                    setShowDuplicates(false);
                    setGradeProgress(0);
                    setGradeDesc("");
                    setCatalogBanner(false);
                  }}/>
              ) : sel ? (
                <ErrorBoundary variant="inline" label="Loupe">
                <LoupeStage
                  sel={sel} selId={selId} setSelId={setSelId}
                  loupePreviewFailed={loupePreviewFailed} setLoupePreviewFailed={setLoupePreviewFailed}
                  loupeRetry={loupeRetry} setLoupeRetry={setLoupeRetry}
                  photoNatDims={photoNatDims} setPhotoNatDims={setPhotoNatDims}
                  selectedIds={selectedIds} setSelectedIds={setSelectedIds}
                  showEyeOverlay={showEyeOverlay} setShowEyeOverlay={setShowEyeOverlay}
                  showHeatmap={showHeatmap} critTrigger={critTrigger} heatmapB64={heatmapB64} heatmapLoading={heatmapLoading} toggleHeatmap={toggleHeatmap}
                  isAuditModeActive={isAuditModeActive} isGraded={isGraded}
                  hasPrev={hasPrev} hasNext={hasNext} selIdx={selIdx} filteredPhotos={filteredPhotos}
                  handleCreateFromSelection={handleCreateFromSelection} handleGenerate={handleGenerate}
                />
                </ErrorBoundary>
              ) : null}
            </div>

            {/* Resize handle */}
            {photos.length > 0 && (
            <div
              onMouseDown={onResizeDown}
              style={{ width:3, cursor:'col-resize', flexShrink:0, background:'transparent', transition:'background .25s ease' }}
              onMouseEnter={e => (e.currentTarget.style.background = T.raisedHover)}
              onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
            />
            )}

            {/* Right panel */}
            {photos.length > 0 && <AnalysisPanel
              sel={sel} selId={selId} setSelId={setSelId} photos={photos} rightW={rightW}
              isGraded={isGraded} isDone={isDone}
              isAuditModeActive={isAuditModeActive} setIsAuditModeActive={setIsAuditModeActive}
              critTrigger={critTrigger} setCritTrigger={setCritTrigger}
              juryCritique={juryCritique} juryLoading={juryLoading} handleJuryCritique={handleJuryCritique}
              parseCritique={parseCritique} deepCritique={deepCritique} setDeepCritique={setDeepCritique}
              deepCritiqueLoading={deepCritiqueLoading} setDeepCritiqueLoading={setDeepCritiqueLoading}
              reasoningOverlayUrl={reasoningOverlayUrl} buildReasoningFromBreakdown={buildReasoningFromBreakdown}
              infoTab={infoTab} setInfoTab={(v: string) => setInfoTab(v as typeof infoTab)}
              selectedIds={selectedIds} setSelectedIds={setSelectedIds}
              handleCopyPath={handleCopyPath} handleSetStars={handleSetStars} handleTeachGrade={handleTeachGrade} setMainTab={(v: string) => setMainTab(v as typeof mainTab)} copied={copied}
              onFindPerson={handleFindPerson}
              handleGenerate={handleGenerate} handleCreateFromSelection={handleCreateFromSelection}
              hasPrev={hasPrev} hasNext={hasNext} selIdx={selIdx} filteredPhotos={filteredPhotos}
              hidePreviewThumb={loupeMode === 'loupe'}
            />}

            </>)}
          </div>

          {/* ── Filmstrip (loupe mode only) ─────────────────────── */}
          {loupeMode === 'loupe' && photos.length > 0 && (
          <div style={{ flexShrink:0, background:T.surface, borderTop:`1px solid ${T.line}`, display:'flex', flexDirection:'column' }}>
            <div style={{ height:20, flexShrink:0, display:'flex', alignItems:'center', justifyContent:'space-between', padding:'0 12px', borderBottom:`1px solid ${T.line}` }}>
              <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                <span style={{ fontSize:'var(--text-xs)', color:T.ink3, fontWeight:600 }}>Library</span>
                {/* Tweaks toggle */}
                <button title="Filmstrip settings" onClick={() => setShowTweaks(v => !v)}
                  style={{ display:'flex', alignItems:'center', justifyContent:'center', width:18, height:16, cursor:'pointer', background:showTweaks ? T.raisedHover : 'transparent', color:showTweaks ? T.ink : T.ink3, border:'none', borderRadius:'var(--r-sm)', transition:'all .25s cubic-bezier(.2,0,0,1)' }}>
                  <SlidersHorizontal size={9}/>
                </button>
              </div>
              <span style={{ fontSize:'var(--text-xs)', color:T.ink3, fontVariantNumeric:'tabular-nums', display:'flex', alignItems:'center', gap:5 }}>
                {isGrading && <span style={{ display:'inline-block', width:5, height:5, border:`1.5px solid ${T.ink3}`, borderTopColor:'transparent', borderRadius:'var(--r-round)', animation:'spin .8s linear infinite' }}/>}
                {isDone
                  ? <><span style={{ color:T.gradeStrong }}>{picks} picks</span>{'  ·  '}<span style={{ color:T.gradeWeak }}>{rejects} rejects</span>{'  ·  '}{countable.length} total</>
                  : `${countable.length} photos`}
              </span>
            </div>
            {/* Tweaks panel */}
            {showTweaks && (
              <div style={{ flexShrink:0, display:'flex', alignItems:'center', gap:16, padding:'6px 12px', borderBottom:`1px solid ${T.line}`, background:T.raised }}>
                <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                  <span style={{ fontSize:'var(--text-xs)', color:T.ink3, whiteSpace:'nowrap' }}>Thumb size</span>
                  <input type="range" min={60} max={130} step={4} value={filmThumbH}
                    aria-label="Thumbnail size"
                    onChange={e => setFilmThumbH(Number(e.target.value))}
                    style={{ width:80, accentColor:T.ink, cursor:'pointer' }}/>
                  <span style={{ fontSize:'var(--text-xs)', color:T.ink2, fontVariantNumeric:'tabular-nums', minWidth:22 }}>{filmThumbH}</span>
                </div>
                <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                  <span style={{ fontSize:'var(--text-xs)', color:T.ink3 }}>Filenames</span>
                  <button onClick={() => setShowFilename(v => !v)}
                    style={{ position:'relative', width:28, height:16, borderRadius:'var(--r-md)', border:'none', cursor:'pointer', padding:0, background:showFilename ? T.ink : T.lineStrong, transition:'background .25s ease' }}>
                    <span style={{ position:'absolute', top:2, left:showFilename ? 13 : 2, width:12, height:12, borderRadius:'var(--r-round)', background:T.ink, transition:'left .22s cubic-bezier(.2,0,0,1)', boxShadow:`0 1px 2px ${T.well}` }}/>
                  </button>
                </div>
              </div>
            )}
            <div style={{ height: filmThumbH + (showFilename ? 18 : 0) + 12, flexShrink: 0 }}>
              <Filmstrip photos={filteredPhotos} selId={selId} onSelect={setSelId}
                usedPaths={allUsedPaths} selectedIds={selectedIds}
                h={filmThumbH} showFn={showFilename}/>
            </div>
          </div>
          )}
        </div>

      ) : mainTab === 'duplicates' ? (
        /* ── Duplicates grid view — see components/views/SimilarShots.tsx ── */
        <ErrorBoundary variant="inline" label="Duplicates">
        <Suspense fallback={<div className="flex flex-1 items-center justify-center text-sm text-ink-3">Loading duplicates…</div>}>
        <SimilarShots
          groups={dupStats.groups}
          totalDups={dupStats.totalDups}
          shownCount={dupGroupsShown}
          onRevealMore={revealMoreDupGroups}
          onOpenPhoto={(id) => { setMainTab('gallery'); setSelId(id); setLoupeMode('loupe'); }}
          onExport={() => setExportModal(true)}
        />
        </Suspense>
        </ErrorBoundary>

      ) : mainTab === 'creative' ? (
        /* ── Creative Direction view ───────────────────────────── */
        <ErrorBoundary variant="inline" label="Creative Director">
        <Suspense fallback={<div className="flex flex-1 items-center justify-center text-sm text-ink-3">Loading Creative Director…</div>}>
        <CreativeDirector
          photos={photos} creativeResults={creativeResults} creativeLoading={creativeLoading}
          engineHealth={engineHealth}
          creativePrompt={creativePrompt} setCreativePrompt={setCreativePrompt}
          ragPdfs={ragPdfs} ragUploading={ragUploading} handleRagUpload={handleRagUpload} handleRagClear={handleRagClear}
          creativeAnchor={creativeAnchor} setCreativeAnchor={setCreativeAnchor}
          seqMode={seqMode} setSeqMode={setSeqMode}
          handleRunCreativeDirection={handleRunCreativeDirection} handleSaveSequence={handleSaveSequence}
          creativeResultsB={creativeResultsB}
          creativeRuleSet={creativeRuleSet}
          creativeTimings={creativeTimings}
          sequenceSaving={sequenceSaving}
          creativeSelection={creativeSelection} creativeFallback={creativeFallback} creativeDirectorNote={creativeDirectorNote}
          creativeRotation={creativeRotation}
          creativeVerdict={creativeVerdict} creativeJudgeMeta={creativeJudgeMeta}
          creativeProgress={creativeProgress} creativeStage={creativeStage}
          creativeCount={creativeCount} setCreativeCount={setCreativeCount}
          usedCount={usedCount} handleClearUsed={handleClearUsed}
          pegFile={pegFile} setPegFile={setPegFile} pegHash={pegHash} setPegHash={setPegHash}
          creativePinned={creativePinned} setCreativePinned={setCreativePinned}
          pegLoading={pegLoading} handlePegUpload={handlePegUpload}
          notify={notify}
        />
        </Suspense>
        </ErrorBoundary>
      ) : null}
      </div>
      </div>

      {/* ── Status bar ─────────────────────────────────────────── */}
      <div className="flex h-6 shrink-0 items-center gap-4 border-t border-line bg-surface px-3">
        <span className="t-num flex-1 truncate text-xs text-ink-2">
          {sel ? sel.path.split(/[\\/]/).pop() : 'Open a folder to begin'}
        </span>
        {graderUsed && (
          <span className="shrink-0 text-xs text-ink-3">
            {graderUsed === 'deep' ? 'Deep grade' : graderUsed === 'scan' ? 'Quick grade' : 'Standard grade'}
          </span>
        )}
        <CloudPill cloudStatus={cloudStatus} onOpenCloudSettings={handleOpenCloudSettings} />
        <div className="hidden shrink-0 gap-3 xl:flex">
          {[[`${IS_MAC ? '⌘' : 'Ctrl+'}K`,'Commands'],['← →','Navigate'],['1–5','Rate'],['0','Clear'],['X','Used'],['G','Grid'],['E','Loupe']].map(([k, a]) => (
            <KbdHint key={k} keys={k} label={a}/>
          ))}
        </div>
      </div>

      {/* ── Folder browser modal ────────────────────────────────── */}
      {/* ── Command palette (⌘K / Ctrl-K) — the keyboard's complete control
              surface. Self-registering listener; App only supplies actions. ── */}
      <CommandPalette
        photos={palettePhotos}
        onPhoto={id => { setMainTab('gallery'); setSelId(id); setLoupeMode('loupe'); }}
        actions={[
        { id: 'grade',    label: 'Grade folder',     group: 'Grade', hint: 'run the grader',                 run: () => { void handleGrade(); } },
        { id: 'loupe',    label: 'Open loupe',       group: 'View',  kbd: 'E', hint: 'view current',         run: () => setLoupeMode('loupe') },
        { id: 'grid',     label: 'Back to grid',     group: 'View',  kbd: 'G', hint: 'contact sheet',        run: () => setLoupeMode('grid') },
        { id: 'gallery',  label: 'Gallery view',     group: 'View',                                          run: () => setMainTab('gallery') },
        { id: 'dupes',    label: 'Duplicates view',  group: 'View',  hint: 'similar shots',                  run: () => setMainTab('duplicates') },
        { id: 'creative', label: 'Creative Director', group: 'View', hint: 'sequence builder',               run: () => setMainTab('creative') },
        { id: 'open',     label: 'Open folder…',     group: 'Library', hint: 'browse',                       run: () => openBrowser() },
        { id: 'add',      label: 'Add folder…',      group: 'Library',                                       run: () => openAddFolder() },
        { id: 'clear',    label: 'Clear used marks', group: 'Library',                                       run: () => handleClearUsed() },
        { id: 'ratingcheck', label: 'Rating check…', group: 'Grade', hint: 'accuracy + blind re-rate', run: () => setRatingCheck(true) },
        { id: 'cloud',    label: 'Cloud settings…', group: 'Settings', hint: cloudStatus?.active ? 'connected' : 'configure', run: () => setCloudModalOpen(true) },
        { id: 'export',   label: 'Export sequence…', group: 'Export', hint: `${carousel.length} in sequence`, run: () => setExportModal(true) },
      ]}/>

      {showBrowser && (
        <Suspense fallback={null}>
        <FolderBrowser
          mode={browserMode}
          bPath={bPath}
          setBPath={setBPath}
          bFolders={bFolders}
          bImages={bImages}
          bSelFolders={bSelFolders}
          setBSelFolders={setBSelFolders}
          bSelImages={bSelImages}
          setBSelImages={setBSelImages}
          loading={bLoading}
          onNavigate={loadBrowser}
          onGoUp={goUp}
          onFolderClick={(e, p, i) => handleBrowserFolderClick(e, p, i)}
          onAddFolders={async (fs) => { for (const nf of fs) await handleAddFolder(nf); setMainTab('gallery'); }}
          onAddImages={(paths) => { addPhotosByPath(paths); setMainTab('gallery'); }}
          onUseFolder={() => {
            if (browserMode === 'relink') { handleRelink(bPath); return; }
            setFolder(bPath); setPhotos([]); setSelId(null); setFolders([]);
            setWholeFolders(new Set()); setPickedPaths(new Set());
          }}
          onClose={() => setShowBrowser(false)}
        />
        </Suspense>
      )}
    </div>
  );
}



