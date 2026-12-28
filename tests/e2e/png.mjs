/** Reads the pictures Chrome hands over: eight bits a channel, RGB or RGBA, not interlaced. Draws plain ones to hand to it. */
import { crc32, deflateSync, inflateSync } from 'node:zlib';

export function readPng(file) {
  let [width, height, step] = [0, 0, 4];
  const packed = [];
  for (let at = 8; at < file.length;) {
    const size = file.readUInt32BE(at);
    const kind = file.toString('latin1', at + 4, at + 8);
    const body = file.subarray(at + 8, at + 8 + size);
    if (kind === 'IHDR') { [width, height] = [body.readUInt32BE(0), body.readUInt32BE(4)]; step = { 2: 3, 6: 4 }[body[9]]; if (body[8] !== 8 || !step || body[12]) throw new Error('读不了这种 PNG'); }
    if (kind === 'IDAT') packed.push(body);
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(packed));
  const line = width * step;
  const out = new Uint8Array(line * height);
  for (let y = 0; y < height; y += 1) {
    const from = y * (line + 1) + 1;
    const to = y * line;
    const filter = raw[from - 1];
    for (let x = 0; x < line; x += 1) {
      const left = x >= step ? out[to + x - step] : 0;
      const up = y ? out[to + x - line] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) { const corner = y && x >= step ? out[to + x - line - step] : 0; const a = Math.abs(up - corner); const b = Math.abs(left - corner); const c = Math.abs(left + up - 2 * corner); guess = a <= b && a <= c ? left : b <= c ? up : corner; }
      out[to + x] = raw[from + x] + guess;
    }
  }
  return { width, height, at: (x, y) => { const spot = (y * width + x) * step; return [out[spot], out[spot + 1], out[spot + 2]]; } };
}

/** A picture of `width` by `height`, each point coloured by `at(x, y)` as `[r, g, b]`. */
export function drawPng(width, height, at) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) rows.set(at(x, y), y * (width * 3 + 1) + 1 + x * 3);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  const piece = (kind, body) => { const out = Buffer.alloc(body.length + 12); out.writeUInt32BE(body.length, 0); out.write(kind, 4, 'latin1'); body.copy(out, 8); out.writeUInt32BE(crc32(out.subarray(4, body.length + 8)), body.length + 8); return out; };
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), piece('IHDR', head), piece('IDAT', deflateSync(rows)), piece('IEND', Buffer.alloc(0))]);
}
