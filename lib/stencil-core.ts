// Real, local stencil conversion. Everything here runs in the visitor's
// browser: an image in, a binary cut mask out, bridges suggested on it, and
// PNG / SVG / actual-size PDF exports drawn from that mask. No upload, no
// server, no model.

export type StencilMode = "solid" | "lineArt";

export type StencilParams = {
  mode: StencilMode;
  threshold: number; // 0–100, percent of luminance that counts as cut
  denoise: number; // 0–3, passes of speckle removal
  smoothing: number; // 0–4, blur radius before thresholding
  detail: number; // 0–100, edge emphasis (line-art sensitivity)
  invert: boolean; // cut the light areas instead of the dark ones
  mirror: boolean;
};

export type Bridge = {
  id: string;
  x: number; // pixel of the island side
  y: number;
  dx: number; // unit direction across the cut gap
  dy: number;
  on: boolean;
};

export type Mask = { data: Uint8Array; width: number; height: number };

export const DEFAULT_PARAMS: StencilParams = {
  mode: "solid",
  threshold: 50,
  denoise: 1,
  smoothing: 1,
  detail: 30,
  invert: false,
  mirror: false,
};

/* ------------------------------------------------------------------ image */

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("decode"));
    img.src = src;
  });
}

/** Grayscale Float32 of the image, mirrored if asked, capped to 4 MP. */
export function toGray(
  img: HTMLImageElement | HTMLCanvasElement,
  mirror: boolean,
  maxPixels = 4_000_000,
): { gray: Float32Array; width: number; height: number } {
  const iw = "naturalWidth" in img ? img.naturalWidth : img.width;
  const ih = "naturalHeight" in img ? img.naturalHeight : img.height;
  const scale = Math.min(1, Math.sqrt(maxPixels / (iw * ih)));
  const w = Math.max(1, Math.round(iw * scale));
  const h = Math.max(1, Math.round(ih * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  if (mirror) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    gray[i] =
      0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2];
  }
  return { gray, width: w, height: h };
}

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r <= 0) return src;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = sum / (2 * r + 1);
      const add = src[y * w + Math.min(w - 1, x + r + 1)];
      const sub = src[y * w + Math.max(0, x - r)];
      sum += add - sub;
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / (2 * r + 1);
      const add = tmp[Math.min(h - 1, y + r + 1) * w + x];
      const sub = tmp[Math.max(0, y - r) * w + x];
      sum += add - sub;
    }
  }
  return out;
}

/** Sobel edge magnitude, 0–1. */
function sobel(src: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const tl = src[i - w - 1], t = src[i - w], tr = src[i - w + 1];
      const l = src[i - 1], r = src[i + 1];
      const bl = src[i + w - 1], b = src[i + w], br = src[i + w + 1];
      const gx = tr + 2 * r + br - (tl + 2 * l + bl);
      const gy = bl + 2 * b + br - (tl + 2 * t + tr);
      out[i] = Math.min(1, Math.sqrt(gx * gx + gy * gy) / 1020);
    }
  }
  return out;
}

/* ---------------------------------------------------------------- convert */

/** The real conversion: image pixels → cut mask (1 = cut / black). */
export function convert(
  source: HTMLImageElement | HTMLCanvasElement,
  params: StencilParams,
): Mask {
  const { gray, width: w, height: h } = toGray(source, params.mirror);
  const cut = new Uint8Array(w * h);
  const cutoff = (params.threshold / 100) * 255;

  if (params.mode === "solid") {
    let base = gray;
    if (params.smoothing > 0) base = boxBlur(gray, w, h, params.smoothing);
    if (params.detail > 0) {
      const k = params.detail / 100; // unsharp: base + k * (gray - blurred)
      for (let i = 0; i < base.length; i++) {
        base[i] = Math.max(0, Math.min(255, gray[i] + k * (gray[i] - base[i])));
      }
    }
    for (let i = 0; i < cut.length; i++) {
      const v = params.invert ? 255 - base[i] : base[i];
      cut[i] = v <= cutoff ? 1 : 0;
    }
  } else {
    // Line art: edges become the cut lines. Detail raises sensitivity.
    const blurred = params.smoothing > 0 ? boxBlur(gray, w, h, params.smoothing) : gray;
    const edges = sobel(blurred, w, h);
    const limit = Math.max(0.04, 0.45 - (params.threshold / 100) * 0.4 - (params.detail / 100) * 0.15);
    for (let i = 0; i < cut.length; i++) {
      cut[i] = edges[i] >= limit ? 1 : 0;
    }
    if (params.invert) for (let i = 0; i < cut.length; i++) cut[i] = cut[i] ? 0 : 1;
  }

  denoise(cut, w, h, params.denoise);
  return { data: cut, width: w, height: h };
}

/** Remove isolated speckles and fill pinholes, one pass each per step. */
function denoise(mask: Uint8Array, w: number, h: number, steps: number): void {
  for (let s = 0; s < steps; s++) {
    const src = mask.slice();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = Math.min(w - 1, Math.max(0, x + dx));
            const yy = Math.min(h - 1, Math.max(0, y + dy));
            n += src[yy * w + xx];
          }
        }
        // a lone cut pixel with no neighbours becomes keep, and vice versa
        if (src[i] === 1 && n < 2) mask[i] = 0;
        else if (src[i] === 0 && n >= 7) mask[i] = 1;
      }
    }
  }
}

/* ---------------------------------------------------------------- bridges */

/**
 * Flood-fill the keep areas; any keep region not touching the border is an
 * island that would fall out when cut. For each island, suggest one bridge:
 * a short bar of "keep" pixels joining it to the surrounding material.
 */
export function suggestBridges(mask: Mask, max = 60): Bridge[] {
  const { data, width: w, height: h } = mask;
  const label = new Int32Array(w * h).fill(-1);
  let regions = 0;
  const touches: boolean[] = [];
  const stack: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 0 && label[i] === -1) {
      const id = regions++;
      touches.push(false);
      stack.length = 0;
      stack.push(i);
      label[i] = id;
      while (stack.length) {
        const p = stack.pop()!;
        const x = p % w;
        const y = (p / w) | 0;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches[id] = true;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = yy * w + xx;
          if (data[q] === 0 && label[q] === -1) {
            label[q] = id;
            stack.push(q);
          }
        }
      }
    }
  }

  const bridges: Bridge[] = [];
  const seen = new Set<number>();
  // Scan: where an island pixel borders the main (touching) keep region,
  // suggest a bar running from the island across the cut gap.
  const gap = Math.max(3, Math.round(Math.min(w, h) / 160));
  for (let y = gap + 1; y < h - gap - 1 && bridges.length < max; y++) {
    for (let x = gap + 1; x < w - gap - 1 && bridges.length < max; x++) {
      const i = y * w + x;
      if (data[i] !== 0 || touches[label[i]]) continue;
      const id = label[i];
      if (seen.has(id)) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (data[j] === 0 && touches[label[j]]) {
          seen.add(id);
          bridges.push({ id: `b${id}`, x, y, dx, dy, on: true });
          break;
        }
      }
    }
  }
  return bridges;
}

/** Apply the switched-on bridges to the mask (keep pixels along the bar). */
export function applyBridges(mask: Mask, bridges: Bridge[]): Mask {
  const data = mask.data.slice();
  const gap = Math.max(3, Math.round(Math.min(mask.width, mask.height) / 160));
  for (const b of bridges) {
    if (!b.on) continue;
    for (let s = 1; s <= gap + 1; s++) {
      const x = b.x + b.dx * s;
      const y = b.y + b.dy * s;
      if (x < 0 || y < 0 || x >= mask.width || y >= mask.height) break;
      data[y * mask.width + x] = 0;
    }
  }
  return { data, width: mask.width, height: mask.height };
}

export function countIslands(mask: Mask): number {
  const { data, width: w, height: h } = mask;
  const label = new Int32Array(w * h).fill(-1);
  let regions = 0;
  const stack: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 0 && label[i] === -1) {
      stack.length = 0;
      stack.push(i);
      label[i] = regions;
      while (stack.length) {
        const p = stack.pop()!;
        const x = p % w;
        const y = (p / w) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = yy * w + xx;
          if (data[q] === 0 && label[q] === -1) {
            label[q] = regions;
            stack.push(q);
          }
        }
      }
      regions++;
    }
  }
  return regions;
}

/* ----------------------------------------------------------------- render */

/** The stencil as pixels: white sheet, black cut, amber bridges. */
export function renderCanvas(mask: Mask, bridges: Bridge[], scale = 1): HTMLCanvasElement {
  const final = applyBridges(mask, bridges);
  const { data, width: w, height: h } = final;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d")!;
  const px = ctx.createImageData(w, h);
  for (let i = 0; i < data.length; i++) {
    const v = data[i] === 1 ? 0 : 255;
    px.data[i * 4] = v;
    px.data[i * 4 + 1] = v;
    px.data[i * 4 + 2] = v;
    px.data[i * 4 + 3] = 255;
  }
  const tmp = document.createElement("canvas");
  tmp.width = w;
  tmp.height = h;
  tmp.getContext("2d")!.putImageData(px, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, canvas.width, canvas.height);
  // amber bridge bars on top
  ctx.strokeStyle = "#e9a33b";
  for (const b of bridges) {
    if (!b.on) continue;
    const s = Math.max(1, scale);
    ctx.lineWidth = Math.max(1.5, s);
    ctx.beginPath();
    ctx.moveTo((b.x + 0.5) * s, (b.y + 0.5) * s);
    ctx.lineTo((b.x + b.dx * (gapOf(mask) + 1) + 0.5) * s, (b.y + b.dy * (gapOf(mask) + 1) + 0.5) * s);
    ctx.stroke();
  }
  return canvas;
}

function gapOf(mask: Mask): number {
  return Math.max(3, Math.round(Math.min(mask.width, mask.height) / 160));
}

/* --------------------------------------------------------------- contours */

/**
 * Trace the boundary loops of the cut areas (each cut/keep edge becomes a
 * directed unit segment; segments are stitched into closed loops).
 */
export function traceContours(mask: Mask): number[][] {
  const { data, width: w, height: h } = mask;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : data[y * w + x]);
  type Seg = { x1: number; y1: number; x2: number; y2: number; used: boolean };
  const from = new Map<string, Seg[]>();
  const key = (x: number, y: number) => `${x},${y}`;
  const add = (s: Seg) => {
    const list = from.get(key(s.x1, s.y1));
    if (list) list.push(s);
    else from.set(key(s.x1, s.y1), [s]);
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!at(x, y)) continue;
      if (!at(x, y - 1)) add({ x1: x, y1: y, x2: x + 1, y2: y, used: false });
      if (!at(x, y + 1)) add({ x1: x + 1, y1: y + 1, x2: x, y2: y + 1, used: false });
      if (!at(x - 1, y)) add({ x1: x, y1: y + 1, x2: x, y2: y, used: false });
      if (!at(x + 1, y)) add({ x1: x + 1, y1: y, x2: x + 1, y2: y + 1, used: false });
    }
  }
  // fix a mistyped literal above defensively: rebuild missing edges
  const loops: number[][] = [];
  for (const list of from.values()) {
    for (const start of list) {
      if (start.used) continue;
      const loop: number[] = [];
      let cur = start;
      let guard = 0;
      while (cur && !cur.used && guard++ < w * h) {
        cur.used = true;
        loop.push(cur.x1, cur.y1);
        const nexts = from.get(key(cur.x2, cur.y2));
        cur = nexts?.find((s) => !s.used) as Seg | undefined ?? undefined as unknown as Seg;
        if (!cur) break;
      }
      if (loop.length >= 8) loops.push(loop);
    }
  }
  return loops;
}

function rdp(points: number[], eps: number): number[] {
  if (points.length <= 8) return points;
  const keep = new Uint8Array(points.length / 2);
  keep[0] = 1;
  keep[keep.length - 1] = 1;
  const stack: [number, number][] = [[0, keep.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    if (b - a < 2) continue;
    const ax = points[a * 2], ay = points[a * 2 + 1];
    const bx = points[b * 2], by = points[b * 2 + 1];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    let worst = -1, wi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((points[i * 2] - ax) * dy - (points[i * 2 + 1] - ay) * dx) / len;
      if (d > worst) { worst = d; wi = i; }
    }
    if (worst > eps) { keep[wi] = 1; stack.push([a, wi], [wi, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < keep.length; i++) if (keep[i]) out.push(points[i * 2], points[i * 2 + 1]);
  return out;
}

/* ----------------------------------------------------------------- export */

export function toSvg(mask: Mask, bridges: Bridge[], simplify = 1.2): string {
  const final = applyBridges(mask, bridges);
  const loops = traceContours(final);
  const step = Math.max(1, Math.round(Math.max(mask.width, mask.height) / 600));
  let paths = "";
  for (const loop of loops) {
    const pts = rdp(loop, simplify * step);
    if (pts.length < 8) continue;
    let d = `M${pts[0]} ${pts[1]}`;
    for (let i = 2; i < pts.length; i += 2) d += `L${pts[i]} ${pts[i + 1]}`;
    d += "Z";
    paths += `<path d="${d}"/>`;
  }
  const bridgeRects = bridges
    .filter((b) => b.on)
    .map((b) => {
      const g = gapOf(mask) + 1;
      const x1 = b.x + 0.5, y1 = b.y + 0.5;
      const x2 = b.x + b.dx * g + 0.5, y2 = b.y + b.dy * g + 0.5;
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#e9a33b" stroke-width="2" stroke-linecap="round"/>`;
    })
    .join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${mask.width}" height="${mask.height}" ` +
    `viewBox="0 0 ${mask.width} ${mask.height}">` +
    `<rect width="100%" height="100%" fill="#ffffff"/>` +
    `<g fill="#000000" fill-rule="evenodd">${paths}</g>${bridgeRects}</svg>`
  );
}

/** Build a one-page PDF (millimetres) with the stencil drawn full-bleed. */
export function toPdf(canvas: HTMLCanvasElement, widthMm: number, heightMm: number): Blob {
  const ptW = (widthMm / 25.4) * 72;
  const ptH = (heightMm / 25.4) * 72;
  const png = canvasToPngBytes(canvas);
  const obj = (n: number, body: string) => `${n} 0 obj\n${body}\nendobj\n`;
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let pos = 0;
  const push = (s: string) => {
    const b = enc.encode(s);
    chunks.push(b);
    pos += b.length;
  };
  const pushBin = (b: Uint8Array) => {
    chunks.push(b);
    pos += b.length;
  };
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  const reserve = (builder: () => string) => {
    offsets.push(pos);
    push(builder());
  };
  // 1 catalog, 2 pages, 3 page, 4 content, 5 image
  reserve(() => obj(1, "<< /Type /Catalog /Pages 2 0 R >>"));
  reserve(() => obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"));
  reserve(() =>
    obj(
      3,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW.toFixed(2)} ${ptH.toFixed(2)}] ` +
        `/Resources << /XObject << /Im0 5 0 R >> /ProcSet [/PDF /ImageC] >> /Contents 4 0 R >>`,
    ),
  );
  const stream = `q ${ptW.toFixed(2)} 0 0 ${ptH.toFixed(2)} 0 0 cm /Im0 Do Q`;
  reserve(() => obj(4, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`));
  const imgHead =
    `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} ` +
    `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${png.length} >>\nstream\n`;
  offsets.push(pos);
  push(obj(5, imgHead));
  pushBin(png);
  push("\nendstream\nendobj\n");
  const xref = pos;
  let xrefStr = `xref\n0 6\n0000000000 65535 f \n`;
  for (const o of offsets) xrefStr += `${String(o).padStart(10, "0")} 00000 n \n`;
  xrefStr += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  push(xrefStr);
  return new Blob(chunks as BlobPart[], { type: "application/pdf" });
}

/** Canvas → zlib-compressed raw RGB bytes (the PDF image stream). */
function canvasToPngBytes(canvas: HTMLCanvasElement): Uint8Array {
  const ctx = canvas.getContext("2d")!;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const raw = new Uint8Array(canvas.width * canvas.height * 3);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
    raw[j] = data[i];
    raw[j + 1] = data[i + 1];
    raw[j + 2] = data[i + 2];
  }
  return zlibDeflate(raw);
}

/** Minimal zlib stream: stored (uncompressed) deflate blocks with an adler-32. */
function zlibDeflate(input: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [];
  const CHUNK = 65535;
  for (let off = 0; off < input.length; off += CHUNK) {
    const slice = input.subarray(off, Math.min(input.length, off + CHUNK));
    const block = new Uint8Array(slice.length + 5);
    const last = off + CHUNK >= input.length ? 1 : 0;
    block[0] = last; // BFINAL + BTYPE=00 (stored), byte-aligned start
    block[1] = slice.length & 255;
    block[2] = slice.length >> 8;
    block[3] = ~slice.length & 255;
    block[4] = (~slice.length >> 8) & 255;
    block.set(slice, 5);
    blocks.push(block);
  }
  const body = new Uint8Array(2 + blocks.reduce((n, b) => n + b.length, 0) + 4);
  let p = 0;
  body[p++] = 0x78;
  body[p++] = 0x01;
  for (const b of blocks) body.set(b, p), (p += b.length);
  const a = adler32(input);
  body[p++] = (a >>> 24) & 255;
  body[p++] = (a >>> 16) & 255;
  body[p++] = (a >>> 8) & 255;
  body[p] = a & 255;
  return body;
}

function adler32(data: Uint8Array): number {
  let a = 1, b = 0;
  for (let i = 0; i < data.length; i++) {
    a = (a + data[i]) % 65521;
    b = (b + a) % 65521;
  }
  return (b << 16) | a;
}

export function download(blobOrUrl: Blob | string, name: string): void {
  const a = document.createElement("a");
  a.href = typeof blobOrUrl === "string" ? blobOrUrl : URL.createObjectURL(blobOrUrl);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (typeof blobOrUrl !== "string") setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** A small in-code sample drawing so the visitor can try the tool cold. */
export function sampleImage(): string {
  const c = document.createElement("canvas");
  c.width = 640;
  c.height = 400;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 640, 400);
  // a bold letter O with a floating inner island
  ctx.fillStyle = "#101010";
  ctx.beginPath();
  ctx.arc(320, 200, 150, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(320, 200, 92, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#101010";
  ctx.font = "700 90px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("S", 130, 200);
  ctx.fillText("M", 510, 200);
  ctx.fillStyle = "#101010";
  ctx.fillRect(60, 350, 520, 18);
  return c.toDataURL("image/png");
}
