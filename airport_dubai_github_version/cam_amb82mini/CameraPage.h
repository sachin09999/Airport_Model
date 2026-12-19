#pragma once

static constexpr char cameraPage[] = R"CAMERA(<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Airport Dubai · Camera (ISP)</title>
<style>
  :root { color-scheme: dark; font: 16px/1.5 Inter, system-ui, sans-serif; }
  body { margin: 0; background: #11161c; color: #edf2f5; }
  main { width: min(56rem, calc(100% - 2rem)); margin: 1.5rem auto; }
  nav.pages { display: flex; flex-wrap: wrap; gap: .5rem; margin-bottom: 1rem; }
  nav.pages a { padding: .4rem .75rem; border-radius: .35rem; border: 1px solid #455761; color: #edf2f5; text-decoration: none; }
  nav.pages a[aria-current] { background: #54e4df; border-color: #54e4df; color: #10262d; font-weight: 650; }
  h1 { font-size: clamp(1.35rem, 5vw, 2rem); margin: 0; }
  h2 { font-size: 1.1rem; margin: 0 0 .5rem; }
  p { margin: .35rem 0 .8rem; color: #bac7cf; }
  #preview { background: #1b242c; border-radius: .5rem; aspect-ratio: 16 / 9; overflow: hidden; }
  #preview img { display: block; width: 100%; height: 100%; object-fit: contain; }
  .controls { display: flex; flex-wrap: wrap; gap: .55rem; align-items: center; margin-top: .85rem; }
  button { font: inherit; padding: .5rem .85rem; color: inherit; background: #242f39;
    border: 1px solid #455761; border-radius: .35rem; }
  button.primary { background: #91f4e9; color: #10262d; border-color: #91f4e9; font-weight: 650; }
  button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid #ffcc72; outline-offset: 2px; }
  button:disabled { opacity: .5; }
  .panel { padding: .9rem 1rem; background: #1b242c; border-radius: .5rem; margin-top: 1rem; }
  .row { display: grid; grid-template-columns: 11rem 1fr 5.5rem; gap: .7rem; align-items: center; margin: .45rem 0; }
  .row.off { opacity: .45; }
  .row span[data-saved="1"]::after { content: " •"; color: #91f4e9; }
  .row small { grid-column: 1 / -1; color: #bac7cf; margin-top: -.35rem; }
  input[type=range] { width: 100%; }
  input[type=number], select { font: inherit; color: inherit; background: #11161c; border: 1px solid #455761;
    border-radius: .35rem; padding: .35rem .5rem; width: 100%; box-sizing: border-box; }
  .row select { grid-column: 2 / -1; }
  #status, #videoStatus { min-height: 1.5em; }
  @media (max-width: 34rem) { .row { grid-template-columns: 1fr 5rem; } .row > span { grid-column: 1 / -1; } .row select { grid-column: 1 / -1; } }
</style>
</head>
<body>
<main>
  <nav class="pages"><a href="/">Wi-Fi</a><a href="/camera" aria-current="page">Camera (ISP)</a><a href="/detection-area">Detection zones</a><a href="/detection-objects">Detection switches</a></nav>
  <h1>Airport Dubai · Camera (ISP)</h1>
  <div id="preview"><img id="snapshot" alt="Camera snapshot"></div>
  <div class="controls">
    <button id="refresh" type="button" class="primary">Refresh snapshot</button>
    <label><input id="auto" type="checkbox" checked> Refresh after each change</label>
  </div>
  <p id="status" role="status">Loading camera controls…</p>

  <div id="groups"></div>

  <div class="panel">
    <h2>Defaults</h2>
    <button id="reset" type="button" disabled>Reset image controls</button>
  </div>

  <form class="panel" method="POST" action="/">
    <h2>H.264 video</h2>
    <input type="hidden" name="operation" value="settings">
    <input type="hidden" name="from" value="camera">
    <div class="row"><span>Resolution</span><select name="resolution" id="resolution"></select></div>
    <div class="row"><span>Frame rate (1-30)</span><input name="fps" id="fps" type="number" min="1" max="30" required style="grid-column: 2 / -1"></div>
    <div class="row"><span>Video quality</span><select name="bitrate" id="bitrate" style="grid-column: 2 / -1">
      <option value="1000">Low (1 Mbps)</option>
      <option value="2000">Mid (2 Mbps)</option>
      <option value="4000">High (4 Mbps)</option>
      <option value="6000">Very high (6 Mbps)</option>
    </select></div>
    <div class="controls">
      <button type="submit" class="primary">Save video settings</button>
      <button type="submit" name="then" value="restart">Save &amp; restart</button>
    </div>
    <p id="videoStatus" role="status"></p>
  </form>
</main>
<script>
  const byId = (id) => document.getElementById(id);
  const status = byId('status');
  const snapshot = byId('snapshot');
  // [key, label, kind, extra]. kind: range | select. Order matches the firmware.
  const groups = [
    ['Image', [
      ['brightness', 'Brightness', 'range'],
      ['contrast', 'Contrast', 'range'],
      ['saturation', 'Saturation', 'range'],
      ['sharpness', 'Sharpness', 'range'],
    ]],
    ['Exposure', [
      ['ae', 'Exposure mode', 'select', [[1, 'Auto'], [0, 'Manual']]],
      ['exptime', 'Exposure time (µs)', 'range', 'Manual exposure only.'],
      ['gain', 'Gain', 'range', 'Manual exposure only. 256 = 1x.'],
      ['plf', 'Anti-flicker', 'select', [[0, 'Off'], [1, '50 Hz'], [2, '60 Hz'], [3, 'Auto']]],
    ]],
    ['White balance', [
      ['awb', 'White balance', 'select', [[1, 'Auto'], [0, 'Manual']]],
      ['red', 'Red gain', 'range', 'Manual white balance only.'],
      ['blue', 'Blue gain', 'range', 'Manual white balance only.'],
    ]],
    ['Wide dynamic range', [
      ['wdr', 'WDR', 'select', [[0, 'Off'], [1, 'Manual'], [2, 'Auto']]],
      ['wdrlevel', 'WDR level', 'range', 'Manual WDR only.'],
    ]],
    ['Other', [
      ['daynight', 'Day / night', 'select', [[0, 'Day'], [1, 'Night']]],
      ['gray', 'Colour', 'select', [[0, 'Colour'], [1, 'Black and white']]],
      ['ldc', 'Lens distortion correction', 'select', [[0, 'Off'], [1, 'On']]],
    ]],
  ];
  const inputs = {};
  let busy = false;
  let refreshing = false;
  let imageUrl = '';

  function build() {
    const root = byId('groups');
    for (const [title, controls] of groups) {
      const panel = document.createElement('div');
      panel.className = 'panel';
      const heading = document.createElement('h2');
      heading.textContent = title;
      panel.append(heading);
      for (const [key, label, kind, extra] of controls) {
        const row = document.createElement('div');
        row.className = 'row';
        const name = document.createElement('span');
        name.textContent = label;
        row.append(name);
        if (kind === 'select') {
          const select = document.createElement('select');
          select.setAttribute('aria-label', label);
          for (const [value, text] of extra) select.add(new Option(text, value));
          select.addEventListener('change', () => send(key, select.value));
          row.append(select);
          inputs[key] = { row, controls: [select] };
        } else {
          const slider = document.createElement('input');
          slider.type = 'range';
          slider.setAttribute('aria-label', label);
          const number = document.createElement('input');
          number.type = 'number';
          number.setAttribute('aria-label', label + ' value');
          slider.addEventListener('input', () => { number.value = slider.value; });
          slider.addEventListener('change', () => send(key, slider.value));
          number.addEventListener('change', () => { slider.value = number.value; send(key, number.value); });
          row.append(slider, number);
          if (extra) {
            const note = document.createElement('small');
            note.textContent = extra;
            row.append(note);
          }
          inputs[key] = { row, controls: [slider, number] };
        }
        panel.append(row);
      }
      root.append(panel);
    }
  }

  function dependents() {
    const value = (key) => Number(inputs[key].controls[0].value);
    const off = { exptime: value('ae') === 1, gain: value('ae') === 1,
                  red: value('awb') === 1, blue: value('awb') === 1, wdrlevel: value('wdr') !== 1 };
    for (const [key, input] of Object.entries(inputs)) {
      input.row.classList.toggle('off', !!off[key]);
      for (const control of input.controls) control.disabled = busy;
    }
    byId('reset').disabled = busy;
  }

  function show(data) {
    for (const [key, [value, min, max, saved]] of Object.entries(data.controls)) {
      const input = inputs[key];
      if (!input) continue;
      input.row.title = saved ? 'Saved value' : 'Not changed yet: the camera uses its own default';
      input.row.querySelector('span').dataset.saved = saved ? '1' : '0';
      for (const control of input.controls) {
        if (control.type === 'range' || control.type === 'number') { control.min = min; control.max = max; }
        control.value = value;
      }
    }
    const resolution = byId('resolution');
    if (!resolution.options.length) {
      for (const [value, text] of data.video.options) resolution.add(new Option(text, value));
    }
    resolution.value = data.video.resolution;
    byId('fps').value = data.video.fps;
    const presets = [1000, 2000, 4000, 6000];
    byId('bitrate').value = presets.reduce((best, p) => Math.abs(p - data.video.kbps) < Math.abs(best - data.video.kbps) ? p : best);
    if (data.video.pending && !byId('videoStatus').textContent) {
      byId('videoStatus').textContent = 'Restart to apply saved video settings.';
    }
    if (!data.running) status.textContent = 'Camera not started. Connect to a router first.';
    dependents();
  }

  async function request(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url, { ...options, cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error(await response.text() || 'Camera request failed.');
      return await (url === '/snapshot.jpg' ? response.blob() : response.json());
    } finally {
      clearTimeout(timer);
    }
  }

  async function send(key, value) {
    busy = true;
    dependents();
    status.textContent = 'Applying…';
    try {
      const data = await request('/isp', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'X-Polygon-Edit': '1' },
        body: key + '=' + value,
      });
      show(data);
      status.textContent = data.message;
      if (data.running && byId('auto').checked) setTimeout(refreshSnapshot, 600);
    } catch (error) {
      status.textContent = error.name === 'AbortError' ? 'The camera did not answer. Try again.' : error.message;
    } finally {
      busy = false;
      dependents();
    }
  }

  async function refreshSnapshot() {
    if (refreshing) return;
    refreshing = true;
    byId('refresh').disabled = true;
    try {
      const url = URL.createObjectURL(await request('/snapshot.jpg'));
      const image = new Image();
      image.src = url;
      await image.decode();
      snapshot.src = url;
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      imageUrl = url;
    } catch {
      status.textContent = 'No snapshot yet. Connect to a router first.';
    } finally {
      refreshing = false;
      byId('refresh').disabled = false;
    }
  }

  byId('refresh').addEventListener('click', refreshSnapshot);
  byId('reset').addEventListener('click', () => send('reset', 1));

  const notes = { saved: 'Saved. Restart to apply.',
                  restart: 'Saved. Restarting…',
                  rejected: 'Not saved. Frame rate must be 1-30.' };
  const video = new URLSearchParams(location.search).get('video');
  if (notes[video]) byId('videoStatus').textContent = notes[video];

  build();
  request('/isp').then((data) => {
    show(data);
    if (data.running) {
      status.textContent = 'Current camera controls.';
      refreshSnapshot();
    }
  }).catch((error) => { status.textContent = 'Could not load camera controls: ' + error.message; });
</script>
</body>
</html>
)CAMERA";
