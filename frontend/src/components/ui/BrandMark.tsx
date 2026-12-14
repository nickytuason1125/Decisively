/* BrandMark — the FirstCut mark inside the app: a viewfinder (two crop
 * corners) holding the photographer's pick. Same drawing as
 * public/favicon.svg, minus the tile, and coloured from tokens so the corners
 * are ink and the pick is --mark — the one place the brand may wear the warm
 * colour, because the mark IS "the photographer chose this". */

export function BrandMark({ size = 16, title }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="8 8 48 48" role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true} aria-label={title} style={{ flexShrink: 0 }}>
      <path d="M15 29V15h14" fill="none" stroke="var(--ink)" strokeWidth={6}
        strokeLinecap="round" strokeLinejoin="round" />
      <path d="M49 35v14H35" fill="none" stroke="var(--ink)" strokeWidth={6}
        strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={32} cy={32} r={6.5} fill="var(--mark)" />
    </svg>
  );
}
