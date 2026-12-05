// -----------------------------------------------------------------------------
// Generates cover.png (800×534, the store size): a deep blue gradient, an
// open book whose lines carry one yellow highlight, and beside it a reading
// list with a count badge. No logo: the terms of Readwise reserve its marks
// (an unofficial integration, see TODO.md "Decisions").
// Plain Node (zlib), no dependency. Run: npm run cover
// -----------------------------------------------------------------------------

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const WIDTH = 800;
const HEIGHT = 534;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * Math.min(1, Math.max(0, t))));

const DARK = [18, 28, 52];
const BLUE = [36, 62, 110];
const PAGE = [246, 241, 228];
const INK = [120, 116, 108];
const YELLOW = [250, 214, 72];
const SPINE = [196, 186, 162];
const CARD = [44, 72, 124];
const LIGHT = [210, 222, 240];
const ACCENT = [240, 120, 80];

function roundedBox(x, y, cx, cy, halfW, halfH, radius) {
  const dx = Math.max(Math.abs(x - cx) - halfW + radius, 0);
  const dy = Math.max(Math.abs(y - cy) - halfH + radius, 0);
  return Math.hypot(dx, dy) - radius;
}

function pixel(x, y) {
  let color = mix(DARK, BLUE, (x + y) / (WIDTH + HEIGHT));
  // The open book: two pages and a spine.
  const left = roundedBox(x, y, 190, 280, 140, 180, 14);
  const right = roundedBox(x, y, 470, 280, 140, 180, 14);
  if (left < 0 || right < 0) color = PAGE;
  if (Math.abs(x - 330) < 4 && y > 100 && y < 460) color = SPINE;
  // Lines of text, one highlighted.
  for (let i = 0; i < 9; i += 1) {
    const cy = 140 + i * 34;
    for (const [cx, half] of [
      [190, i % 3 === 2 ? 80 : 105],
      [470, i % 4 === 3 ? 70 : 105],
    ]) {
      const highlighted = cx === 470 && (i === 3 || i === 4);
      if (highlighted && roundedBox(x, y, cx, cy, half + 10, 13, 6) < 0) color = YELLOW;
      if (roundedBox(x, y, cx, cy, half, 4, 4) < 0) color = INK;
    }
  }
  // The reading list: three cards and a badge.
  for (let i = 0; i < 3; i += 1) {
    const cy = 190 + i * 80;
    if (roundedBox(x, y, 700, cy, 70, 30, 10) < 0) {
      color = CARD;
      if (roundedBox(x, y, 712, cy - 8, 42, 4, 4) < 0) color = LIGHT;
      if (roundedBox(x, y, 700, cy + 10, 30, 4, 4) < 0) color = mix(LIGHT, CARD, 0.4);
      if (Math.hypot(x - 652, y - cy) < 9) color = i === 0 ? YELLOW : LIGHT;
    }
  }
  if (Math.hypot(x - 762, y - 150) < 20) color = ACCENT;
  if (roundedBox(x, y, 762, 150, 3, 10, 2) < 0 || roundedBox(x, y, 762, 150, 10, 3, 2) < 0) {
    color = PAGE;
  }
  return color;
}
const raw = Buffer.alloc((WIDTH * 3 + 1) * HEIGHT);
for (let y = 0; y < HEIGHT; y += 1) {
  const row = y * (WIDTH * 3 + 1);
  raw[row] = 0;
  for (let x = 0; x < WIDTH; x += 1) {
    const [r, g, b] = pixel(x, y);
    raw.set([r, g, b], row + 1 + x * 3);
  }
}

const header = Buffer.alloc(13);
header.writeUInt32BE(WIDTH, 0);
header.writeUInt32BE(HEIGHT, 4);
header[8] = 8; // bit depth
header[9] = 2; // RGB
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(new URL('../cover.png', import.meta.url), png);
console.log(`cover.png: ${WIDTH}×${HEIGHT}, ${png.length} bytes`);
