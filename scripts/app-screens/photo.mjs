/**
 * Placeholder photos for the app screenshots: a dusk or daylight skyline drawn
 * into a PNG. They exist because half of what a reviewer has to judge (text
 * over an image, a scrim, a card's crop) only shows with a picture behind it,
 * and a remote photo would make a run depend on somebody else's server.
 */
import { deflateSync, crc32 } from 'node:zlib';

const WIDTH = 900;
const HEIGHT = 600;

/** [sky top, sky bottom, far buildings, near buildings], light and dark skies both. */
const PALETTES = [
  [[24, 42, 84], [236, 142, 96], [74, 62, 96], [28, 26, 46]],
  [[118, 178, 220], [236, 240, 236], [150, 166, 172], [78, 98, 104]],
  [[56, 30, 74], [214, 98, 104], [96, 52, 88], [36, 22, 44]],
  [[92, 150, 128], [240, 228, 188], [112, 140, 116], [52, 78, 66]],
  [[14, 22, 44], [66, 96, 138], [38, 54, 86], [12, 16, 28]],
  [[232, 186, 120], [250, 234, 206], [190, 140, 96], [120, 78, 54]],
];

function random(seed) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

function skyline(next, base, spread) {
  const tops = new Array(WIDTH);
  let x = 0;
  while (x < WIDTH) {
    const width = 36 + Math.floor(next() * 70);
    const top = Math.floor(HEIGHT * (base - next() * spread));
    for (let i = x; i < Math.min(WIDTH, x + width); i++) tops[i] = top;
    x += width;
  }
  return tops;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

const cache = new Map();

export function photo(seed) {
  const hit = cache.get(seed);
  if (hit) return hit;
  const next = random(seed + 7);
  const [top, bottom, far, near] = PALETTES[seed % PALETTES.length];
  const farTops = skyline(next, 0.62, 0.3);
  const nearTops = skyline(next, 0.82, 0.24);
  const sun = { x: WIDTH * (0.2 + next() * 0.6), y: HEIGHT * 0.38, r: 46 };
  const raw = Buffer.alloc((WIDTH * 3 + 1) * HEIGHT);
  let o = 0;
  for (let y = 0; y < HEIGHT; y++) {
    raw[o++] = 0;
    const t = y / HEIGHT;
    for (let x = 0; x < WIDTH; x++) {
      let c;
      if (y > nearTops[x]) {
        // Lit windows, so the dark half of the picture is not one flat block.
        const lit = y % 22 < 9 && x % 18 < 8 && ((x / 18 | 0) * 31 + (y / 22 | 0) * 17 + seed) % 5 < 2;
        c = lit ? [244, 208, 132] : near;
      } else if (y > farTops[x]) {
        c = far;
      } else if ((x - sun.x) ** 2 + (y - sun.y) ** 2 < sun.r ** 2) {
        c = [255, 244, 214];
      } else {
        c = [0, 1, 2].map((i) => top[i] + (bottom[i] - top[i]) * t);
      }
      raw[o++] = c[0]; raw[o++] = c[1]; raw[o++] = c[2];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header[8] = 8; header[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  cache.set(seed, png);
  return png;
}
