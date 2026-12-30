/**
 * scan.mjs: reads a QR code with the camera, or from a picture, on this device.
 * Nothing is sent anywhere and no picture is kept.
 *
 * What a code says is only ever read as data. It is never opened as an address,
 * so a cheat's code cannot bring its own page that always says "signed".
 */
let reader;
const load = () => (reader ??= import('./jsqr.mjs').then(m => m.default).catch(e => { reader = null; throw e; }));

/** The middle square of the camera's picture, which is what the box on screen shows, at a size the reader can manage. */
export function cutOut(width, height, most = 1080) {
  const side = Math.min(width, height);
  return { x: (width - side) / 2, y: (height - side) / 2, side, size: Math.round(Math.min(side, most)) };
}
/** The sizes to try a picture at. Codes with few squares can read better smaller. */
export function sizes(width, height) {
  const big = Math.max(width, height), all = [2000, 1000, 500].map(m => Math.min(1, m / big));
  return [...new Set(all)].map(s => [Math.max(1, Math.round(width * s)), Math.max(1, Math.round(height * s))]);
}
export const cameraProblem = name => ({
  NotAllowedError: 'The camera is not allowed here. Allow it in your browser’s settings, or choose a picture of the code.',
  NotFoundError: 'No camera was found. You can choose a picture of the code instead.',
  NotReadableError: 'Another app may be using the camera. Close it and try again, or choose a picture of the code.',
}[name] ?? 'The camera could not be used here. You can choose a picture of the code instead.');

/** The text of a code in this picture, or null. */
export function textIn(jsQR, { data, width, height }) {
  try { return jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data || null; } catch { return null; }
}

/**
 * Opens the scanner. `read(text)` says what a code holds: { value } if it is wanted, or
 * { no: 'why not' }, and scanning goes on. Resolves to the value, or null if the person stops.
 */
export function scan(ask, read) {
  return new Promise(resolve => {
    const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
    const canvas = document.createElement('canvas'), paper = canvas.getContext('2d', { willReadFrequently: true });
    const video = make('video', { muted: true, playsInline: true, hidden: true }), status = make('p', { textContent: 'Turning the camera on…' });
    status.setAttribute('role', 'status');
    const file = make('input', { type: 'file', accept: 'image/*', hidden: true }), before = document.activeElement;
    const title = make('h2', { textContent: ask, id: 'scanTitle' });
    const box = make('dialog', {}, title, video, status, make('p', {},
      make('button', { type: 'button', textContent: 'Choose a picture', onclick: () => file.click() }), ' ', make('button', { type: 'button', textContent: 'Stop', autofocus: true, onclick: () => finish(null) })), file);
    box.setAttribute('aria-labelledby', 'scanTitle');
    Object.assign(box.style, { width: 'min(94vw, 560px)', maxWidth: 'none', margin: 'auto', padding: '1rem', border: '0', borderRadius: '12px' });
    Object.assign(video.style, { width: '100%', maxHeight: '62vh', aspectRatio: '1', objectFit: 'cover', borderRadius: '8px', background: '#000' });
    let over = false, stream = null, seen = null;

    const cameraOff = () => { for (const t of stream?.getTracks() ?? []) t.stop(); stream = null; };
    const hidden = () => { if (document.hidden && stream) finish(null); };
    function finish(value) {
      if (over) return;
      over = true;
      cameraOff();
      document.removeEventListener('visibilitychange', hidden);
      box.close(); box.remove();
      before?.focus?.();
      resolve(value);
    }
    /** True once the code is one that was wanted. */
    async function heard(text) {
      let got;
      try { got = await read(text); } catch { got = { no: 'That code could not be read.' }; }
      if (over) return true;
      if (got.value === undefined) { status.textContent = got.no; return false; }
      finish(got.value);
      return true;
    }
    function look(source, x, y, w, h, toW, toH, jsQR) {
      canvas.width = toW; canvas.height = toH;
      paper.fillStyle = '#fff'; paper.fillRect(0, 0, toW, toH); // see-through pictures are meant for a white page
      paper.drawImage(source, x, y, w, h, 0, 0, toW, toH);
      return textIn(jsQR, paper.getImageData(0, 0, toW, toH));
    }
    async function watch(jsQR) {
      while (!over && stream) {
        if (video.readyState >= 2 && video.videoWidth) {
          const c = cutOut(video.videoWidth, video.videoHeight), text = look(video, c.x, c.y, c.side, c.side, c.size, c.size, jsQR);
          // The same wrong code stays in view for many pictures: say so once.
          if (text && text !== seen) { seen = text; if (await heard(text)) return; }
        }
        await new Promise(r => setTimeout(r, 100));
      }
    }
    file.onchange = async () => {
      const f = file.files[0];
      file.value = '';
      if (!f) return;
      status.textContent = 'Looking for a code in that picture…';
      try {
        const jsQR = await load(), picture = await createImageBitmap(f);
        for (const [w, h] of sizes(picture.width, picture.height)) {
          const text = look(picture, 0, 0, picture.width, picture.height, w, h, jsQR);
          if (text) { await heard(text); return; }
        }
        status.textContent = 'No code was found in that picture. Try one where the code is bigger and sharp.';
      } catch { status.textContent = 'That picture could not be opened.'; }
    };
    async function cameraOn() {
      let got;
      try {
        got = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
      } catch (e) { if (!over) status.textContent = cameraProblem(e?.name); return; }
      // Stopped while the browser was still asking: the camera must not stay on.
      if (over) { for (const t of got.getTracks()) t.stop(); return; }
      stream = got;
      try {
        video.srcObject = stream;
        video.hidden = false;
        await video.play();
        const jsQR = await load();
        if (over) return;
        status.textContent = 'Fill the box with the code, and hold still.';
        await watch(jsQR);
      } catch { if (!over) { cameraOff(); video.hidden = true; status.textContent = cameraProblem(); } }
    }
    box.addEventListener('close', () => finish(null)); // Escape, or a phone's back button
    document.addEventListener('visibilitychange', hidden);
    document.body.append(box);
    box.showModal();
    cameraOn();
  });
}
