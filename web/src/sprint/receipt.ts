// The shareable receipt: a 1080×1350 PNG drawn on a canvas.
import { AFTERSHOOT_MONTHLY_CENTS, BRAND } from '../lib/config.ts';
import { formatUsd } from '../lib/savings.ts';

export interface ReceiptData { photos: number; keepers: number; costCents: number; date: Date }

export async function drawReceipt(r: ReceiptData): Promise<Blob> {
  const W = 1080, H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  await document.fonts?.ready;
  const font = (w: number, px: number) => `${w} ${px}px 'Geist Variable', system-ui, sans-serif`;

  ctx.fillStyle = '#eceeeb';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#23262a';
  ctx.font = font(700, 44);
  ctx.fillText(BRAND, 96, 140);

  ctx.font = font(650, 150);
  ctx.fillText(r.photos.toLocaleString('en-US'), 96, 420);
  ctx.font = font(500, 54);
  ctx.fillText(r.photos === 1 ? 'photo graded' : 'photos graded', 96, 500);

  // The circled number: the one mark in the brand's red.
  ctx.font = font(650, 150);
  const costText = formatUsd(r.costCents);
  ctx.fillText(costText, 96, 760);
  const cw = ctx.measureText(costText).width;
  ctx.strokeStyle = '#d21f1b';
  ctx.lineWidth = 9;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.ellipse(96 + cw / 2, 712, cw / 2 + 60, 110, -0.05, -2.6, -2.6 + Math.PI * 2.1);
  ctx.stroke();
  ctx.font = font(500, 54);
  ctx.fillText(`for ${r.keepers.toLocaleString('en-US')} ${r.keepers === 1 ? 'keeper' : 'keepers'}`, 96, 900);

  ctx.fillStyle = '#5f656d';
  ctx.font = font(400, 40);
  const lines = [`A ${formatUsd(AFTERSHOOT_MONTHLY_CENTS)}-a-month subscription`, 'bills whether you shoot or not.'];
  lines.forEach((l, i) => ctx.fillText(l, 96, 1080 + i * 56));
  ctx.font = font(400, 34);
  ctx.fillText(`${r.date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}  decisively.studio`, 96, 1250);

  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not draw the receipt'))), 'image/png'));
}

export async function shareReceipt(blob: Blob): Promise<'shared' | 'downloaded'> {
  const file = new File([blob], 'firstcut-receipt.png', { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Decisively receipt' });
      return 'shared';
    } catch { /* cancelled: fall through to download */ }
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: file.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return 'downloaded';
}
