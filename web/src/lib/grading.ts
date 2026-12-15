// Grade buckets and contest compliance, shared by /sprint and tests.

export type Bucket = 'Strong' | 'Mid' | 'Weak';

/** Same absolute thresholds as the desktop app: the photo, not its rank. */
export function bucketFor(score: number): Bucket {
  return score >= 0.6 ? 'Strong' : score >= 0.41 ? 'Mid' : 'Weak';
}

export interface ComplianceRules {
  min_px: number | null;
  max_mb: number | null;
  require_exif: boolean;
}

export interface FrameFacts {
  width: number;
  height: number;
  bytes: number;
  hasExif: boolean;
}

/** Problems a juror would bounce the entry for. Empty means it passes. */
export function complianceIssues(rules: ComplianceRules, f: FrameFacts): string[] {
  const issues: string[] = [];
  const longEdge = Math.max(f.width, f.height);
  if (rules.min_px && longEdge < rules.min_px) issues.push(`Long edge is ${longEdge}px; the contest needs ${rules.min_px}px`);
  if (rules.max_mb && f.bytes > rules.max_mb * 1024 * 1024) {
    issues.push(`File is ${(f.bytes / 1048576).toFixed(1)} MB; the limit is ${rules.max_mb} MB`);
  }
  if (rules.require_exif && !f.hasExif) issues.push('No camera data (EXIF); the contest requires it');
  return issues;
}

/** True when a JPEG carries an EXIF block in its first segments. */
export function jpegHasExif(head: Uint8Array): boolean {
  if (head[0] !== 0xff || head[1] !== 0xd8) return false;
  let i = 2;
  while (i + 4 < head.length && head[i] === 0xff) {
    const marker = head[i + 1];
    const len = (head[i + 2] << 8) | head[i + 3];
    if (marker === 0xe1 && head[i + 4] === 0x45 && head[i + 5] === 0x78 && head[i + 6] === 0x69 && head[i + 7] === 0x66) return true;
    if (marker === 0xda) break;          // start of scan: no more metadata
    i += 2 + len;
  }
  return false;
}
