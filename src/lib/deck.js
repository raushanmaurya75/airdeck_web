// Turns a PDF (or a set of images) into JPEG pages that can be pushed to every TV once,
// so slide changes afterwards are just tiny events.
const TARGET_W = 1600;

function canvasToBlob(canvas, q = 0.82) {
  return new Promise((res) => canvas.toBlob((b) => res(b), 'image/jpeg', q));
}

async function blobSize(blob) {
  const bmp = await createImageBitmap(blob);
  const s = { w: bmp.width, h: bmp.height };
  bmp.close?.();
  return s;
}

// Older browsers lack Map.getOrInsertComputed (used by some pdf.js versions).
for (const C of [Map, WeakMap]) {
  if (!C.prototype.getOrInsertComputed) {
    C.prototype.getOrInsertComputed = function (k, f) {
      if (!this.has(k)) this.set(k, f(k));
      return this.get(k);
    };
  }
  if (!C.prototype.getOrInsert) {
    C.prototype.getOrInsert = function (k, v) {
      if (!this.has(k)) this.set(k, v);
      return this.get(k);
    };
  }
}

/** @returns {Promise<{id:string,name:string,pages:{blob:Blob,w:number,h:number}[]}>} */
export async function buildDeck(files, onProgress = () => {}) {
  const id = Math.random().toString(36).slice(2, 10);
  const list = Array.from(files);
  const pages = [];
  const first = list[0];
  if (!first) throw new Error('No file');

  if (first.type === 'application/pdf' || /\.pdf$/i.test(first.name)) {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.min.mjs');
    const worker = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
    pdfjs.GlobalWorkerOptions.workerSrc = worker;
    const data = new Uint8Array(await first.arrayBuffer());
    const pdf = await pdfjs.getDocument({ data }).promise;
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const scale = TARGET_W / base.width;
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
      const blob = await canvasToBlob(canvas);
      pages.push({ blob, w: canvas.width, h: canvas.height });
      onProgress(i, pdf.numPages);
      page.cleanup();
    }
    return { id, name: first.name, pages };
  }

  const imgs = list.filter((f) => f.type.startsWith('image/')).sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true })
  );
  if (!imgs.length) throw new Error('Use a PDF or image files. For PowerPoint: File > Export > PDF.');
  for (let i = 0; i < imgs.length; i++) {
    const bmp = await createImageBitmap(imgs[i]);
    const scale = Math.min(1, TARGET_W / bmp.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(bmp.width * scale);
    canvas.height = Math.floor(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const blob = await canvasToBlob(canvas);
    pages.push({ blob, w: canvas.width, h: canvas.height });
    onProgress(i + 1, imgs.length);
  }
  return { id, name: imgs.length === 1 ? imgs[0].name : `${imgs.length} images`, pages };
}

export { blobSize };
