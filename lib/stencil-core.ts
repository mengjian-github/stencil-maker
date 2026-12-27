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
  lineWidth: number;
};

export type Bridge = {
  id: string;
  x: number; // pixel of the island side
  y: number;
  dx: number; // unit direction across the cut gap
  dy: number;
  length: number;
  thickness: number;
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
  lineWidth: 1,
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
  const scale = Math.min(1, 8192 / Math.max(iw, ih), Math.sqrt(maxPixels / (iw * ih)));
  const w = Math.max(1, Math.round(iw * scale));
  const h = Math.max(1, Math.round(ih * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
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
  printCm?: [number, number],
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
        base[i] = Math.max(0, Math.min(255, base[i] + k * (gray[i] - base[i])));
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
    // Convert the requested stroke in points to the selected print size.
    // Use sliding windows so even a wide stroke still takes two linear passes.
    if (printCm && params.lineWidth > 0) {
      const grow = (span: number, rows: number, stride: number, step: number, cm: number) => {
        const size = Math.min(span, Math.max(1, Math.round(params.lineWidth * 2.54 * span / (72 * cm))));
        if (size < 2) return;
        const before = Math.floor(size / 2), after = size - 1 - before;
        const src = cut.slice();
        for (let row = 0; row < rows; row++) {
          const base = row * stride;
          let count = 0;
          for (let u = 0; u < after; u++) count += src[base + u * step];
          for (let x = 0; x < span; x++) {
            if (x + after < span) count += src[base + (x + after) * step];
            if (x > before) count -= src[base + (x - before - 1) * step];
            cut[base + x * step] = count > 0 ? 1 : 0;
          }
        }
      };
      grow(w, h, w, 1, printCm[0]);
      grow(h, w, 1, w, printCm[1]);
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

// All paper touching a sheet edge belongs to region 1. Other four-way
// connected components need support. Zero is ink, not another region.
function paperRegions({ data, width: w, height: h }: Mask) {
  const ids = new Int32Array(data.length);
  const queue = new Int32Array(data.length);
  let n = 0, regions = 1;
  const add = (i: number) => {
    if (!data[i] && !ids[i]) {
      ids[i] = regions;
      queue[n++] = i;
    }
  };
  const flood = () => {
    for (let j = 0; j < n; j++) {
      const i = queue[j];
      if (i % w) add(i - 1);
      if (i % w < w - 1) add(i + 1);
      if (i >= w) add(i - w);
      if (i + w < data.length) add(i + w);
    }
    n = 0;
  };
  for (let x = 0; x < w; x++) { add(x); add((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { add(y * w); add(y * w + w - 1); }
  flood();
  for (let i = 0; i < data.length; i++) {
    if (data[i] || ids[i]) continue;
    regions++;
    add(i);
    flood();
  }
  return { ids, regions };
}

export function countIslands(mask: Mask) {
  return paperRegions(mask).regions - 1;
}

function bar(x: number, y: number, dx: number, length: number, thickness: number): Bridge {
  return { id: [x, y, dx].join("-"), x, y, dx, dy: 1 - dx, length, thickness, on: true };
}

// Find the shortest complete cut between each pair of paper regions.
// Connect a spanning forest so nested islands can reach the border too.
export function suggestBridges(mask: Mask, max = 60): Bridge[] {
  const { width: w, height: h } = mask;
  const { ids, regions } = paperRegions(mask);
  if (regions === 1) return [];
  const limit = Math.min(regions, max + 1);
  const choices = new Map<number, { a: number; b: number; span: Bridge }>();
  const thickness = Math.max(1, Math.round(Math.min(w, h) / 100));
  function scan(horizontal: boolean) {
    const rows = horizontal ? h : w, cols = horizontal ? w : h;
    for (let row = 0; row < rows; row++) {
      let left = 1, start = 0;
      for (let col = 0; col <= cols; col++) {
        const right = col === cols ? 1 : ids[horizontal ? row * w + col : col * w + row];
        if (!right) continue;
        const length = col - start;
        if (length && right !== left && left <= limit && right <= limit) {
          const key = Math.min(left, right) * (limit + 1) + Math.max(left, right);
          const old = choices.get(key)?.span;
          const mid = (rows - 1) / 2;
          if (!old || length < old.length ||
              (length === old.length && Math.abs(row - mid) < Math.abs((old.dx ? old.y : old.x) - mid))) {
            const span = horizontal ? bar(start, row, 1, length, thickness) : bar(row, start, 0, length, thickness);
            choices.set(key, { a: left, b: right, span });
          }
        }
        start = col + 1;
        left = right;
      }
    }
  }
  scan(true);
  scan(false);
  const parent = Array.from({ length: limit + 1 }, (_, i) => i);
  const root = (i: number) => {
    while (parent[i] !== i) i = parent[i];
    return i;
  };
  const result: Bridge[] = [];
  for (const { a, b, span } of [...choices.values()].sort((p, q) => p.span.length - q.span.length)) {
    const first = root(a), second = root(b);
    if (first === second) continue;
    parent[second] = first;
    result.push(span);
  }
  return result;
}

// A click on the cut selects a complete run, never a short fixed dab.
export function bridgeAt(mask: Mask, x: number, y: number): Bridge | null {
  const { width: w, height: h, data } = mask;
  if (x < 0 || x >= w || y < 0 || y >= h || !data[y * w + x]) return null;
  let l = x, r = x, t = y, b = y;
  while (l > 0 && data[y * w + l - 1]) l--;
  while (r + 1 < w && data[y * w + r + 1]) r++;
  while (t > 0 && data[(t - 1) * w + x]) t--;
  while (b + 1 < h && data[(b + 1) * w + x]) b++;
  const thickness = Math.max(1, Math.round(Math.min(w, h) / 100));
  return r - l <= b - t ? bar(l, y, 1, r - l + 1, thickness) : bar(x, t, 0, b - t + 1, thickness);
}

function bounds(b: Bridge): [number, number, number, number] {
  const shift = Math.floor(b.thickness / 2);
  return [b.x - b.dy * shift, b.y - b.dx * shift, b.dx ? b.length : b.thickness, b.dy ? b.length : b.thickness];
}

export function applyBridges(mask: Mask, bridges: Bridge[]): Mask {
  const { width: w, height: h } = mask;
  if (!bridges.some((b) => b.on)) return mask;
  const data = mask.data.slice();
  for (const b of bridges) {
    if (!b.on) continue;
    const [x, y, width, height] = bounds(b);
    for (let row = Math.max(0, y); row < Math.min(h, y + height); row++) {
      data.fill(0, row * w + Math.max(0, x), row * w + Math.min(w, x + width));
    }
  }
  return { data, width: w, height: h };
}

export function renderCanvas(mask: Mask, bridges: Bridge[], scale = 1, highlight = false): HTMLCanvasElement {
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
  if (highlight) {
    ctx.fillStyle = "#e9a33b";
    for (const b of bridges) {
      if (!b.on) continue;
      const [x, y, width, height] = bounds(b);
      ctx.fillRect(x * scale, y * scale, width * scale, height * scale);
    }
  }
  return canvas;
}

// Directed edges have ink on the right. At a diagonal contact, turn
// right first to close each boundary. Keep holes in one compound path.
// One byte per grid vertex, even for a highly detailed photograph.
function outline({ data, width: w, height: h }: Mask): string {
  const stride = w + 1;
  const edges = new Uint8Array(stride * (h + 1));
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = i % w, j = i + Math.floor(i / w);
    if (!data[i - w]) edges[j] |= 1;
    if (x === w - 1 || !data[i + 1]) edges[j + 1] |= 2;
    if (!data[i + w]) edges[j + stride + 1] |= 4;
    if (!x || !data[i - 1]) edges[j + stride] |= 8;
  }
  const delta = [1, stride, -1, -stride];
  const path: string[] = [];
  let chunk = "";
  for (let start = 0; start < edges.length; start++) {
    while (edges[start]) {
      let index = start, direction = 0;
      while (!(edges[start] & (1 << direction))) direction++;
      chunk += "M" + (start % stride) + " " + Math.floor(start / stride);
      for (;;) {
        edges[index] &= ~(1 << direction);
        index += delta[direction];
        if (index === start) break;
        const options = edges[index];
        if (!options) throw new Error("Unclosed boundary");
        let next = (direction + 1) % 4;
        while (!(options & (1 << next))) next = (next + 3) % 4;
        if (direction !== next) {
          chunk += direction % 2 ? "V" + Math.floor(index / stride) : "H" + (index % stride);
        }
        direction = next;
      }
      chunk += "Z";
      if (chunk.length > 16384) { path.push(chunk); chunk = ""; }
    }
  }
  path.push(chunk);
  return path.join("");
}

export function toSvg(mask: Mask, bridges: Bridge[]): string {
  const path = outline(applyBridges(mask, bridges));
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + mask.width + '" height="' + mask.height +
    '" viewBox="0 0 ' + mask.width + ' ' + mask.height + '"><rect width="100%" height="100%" fill="white"/>' +
    '<path fill="black" fill-rule="evenodd" d="' + path + '"/></svg>';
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
  push("5 0 obj\n" + imgHead);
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
