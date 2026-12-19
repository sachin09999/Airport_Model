#pragma once

static constexpr char objectSettingsPage[] = R"OBJECTS(<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Airport Dubai · Detection switches</title>
<style>
  :root { color-scheme: dark; font: 16px/1.5 Inter, system-ui, sans-serif; }
  body { margin: 0; background: #11161c; color: #edf2f5; }
  main { width: min(56rem, calc(100% - 2rem)); margin: 1.5rem auto; }
  nav.pages { display: flex; flex-wrap: wrap; gap: .5rem; margin-bottom: 1rem; }
  nav.pages a { padding: .4rem .75rem; border-radius: .35rem; border: 1px solid #455761; color: #edf2f5; text-decoration: none; }
  nav.pages a[aria-current] { background: #54e4df; border-color: #54e4df; color: #10262d; font-weight: 650; }
  h1 { font-size: clamp(1.35rem, 5vw, 2rem); margin: 0; }
  p { margin: .35rem 0 .8rem; color: #bac7cf; }
  a { color: #91f4e9; }
  .switch { display: flex; align-items: center; gap: .7rem; padding: .8rem 1rem;
    background: #1b242c; border-radius: .5rem; font-weight: 650; }
  .switch + .switch { margin-top: .5rem; }
  .switch input { width: 1.3rem; height: 1.3rem; flex: none; }
  .switch small { display: block; font-weight: 400; color: #bac7cf; }
  .switch.off { opacity: .45; }
  .controls { display: flex; flex-wrap: wrap; gap: .55rem; margin-top: .85rem; }
  .controls button { font: inherit; padding: .5rem .85rem; color: #10262d;
    background: #91f4e9; border: 1px solid #91f4e9; border-radius: .35rem; font-weight: 650; }
  button:focus-visible { outline: 2px solid #ffcc72; outline-offset: 2px; }
  button:disabled { opacity: .5; }
  #status { min-height: 1.5em; }
</style>
</head>
<body>
<main>
  <nav class="pages"><a href="/">Wi-Fi</a><a href="/camera">Camera (ISP)</a><a href="/detection-area">Detection zones</a><a href="/detection-objects" aria-current="page">Detection switches</a></nav>
  <h1>Airport Dubai · Detection switches</h1>
  <label class="switch"><input id="enabled" type="checkbox" disabled>
    <span>Object detection</span></label>
  <label class="switch"><input id="motion" type="checkbox" disabled>
    <span>Motion detection (applies after restart)</span></label>
  <h2>Video overlay</h2>
  <label class="switch"><input id="showZones" type="checkbox" disabled>
    <span>Show zone outlines</span></label>
  <label class="switch"><input id="showBoxes" type="checkbox" disabled>
    <span>Show detection boxes</span></label>
  <div class="controls"><button id="save" type="button" disabled>Save</button></div>
  <p id="status" role="status">Loading settings…</p>
</main>
<script>
  const byId = (id) => document.getElementById(id);
  const enabled = byId('enabled');
  const motion = byId('motion');
  const showZones = byId('showZones');
  const showBoxes = byId('showBoxes');
  const save = byId('save');
  const status = byId('status');
  let loaded = false;
  let dirty = false;
  let saving = false;

  function render() {
    const ready = loaded && !saving;
    enabled.disabled = motion.disabled = showZones.disabled = showBoxes.disabled = !ready;
    save.disabled = !ready || !dirty;
  }

  function show(data) {
    enabled.checked = data.enabled;
    motion.checked = data.motion;
    showZones.checked = data.showZones;
    showBoxes.checked = data.showBoxes;
    loaded = true;
    dirty = false;
    render();
  }

  function edited() {
    dirty = true;
    status.textContent = 'Unsaved changes.';
    render();
  }

  async function request(options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch('/objects', { ...options, cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error(await response.text() || 'Camera request failed.');
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  for (const box of [enabled, motion, showZones, showBoxes]) box.addEventListener('change', edited);

  save.addEventListener('click', async () => {
    saving = true;
    status.textContent = 'Saving…';
    render();
    try {
      const flags = (enabled.checked ? 1 : 0) | (motion.checked ? 2 : 0) |
        (showZones.checked ? 0 : 8) | (showBoxes.checked ? 0 : 16);
      show(await request({
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'X-Polygon-Edit': '1' },
        body: String(flags),
      }));
      status.textContent = 'Saved. Object detection ' + (enabled.checked ? 'on' : 'off') +
        ', motion detection ' + (motion.checked ? 'on' : 'off') + '.';
    } catch (error) {
      status.textContent = error.name === 'AbortError' ? 'The camera did not answer. Try again.' : error.message;
    } finally {
      saving = false;
      render();
    }
  });

  window.addEventListener('beforeunload', (event) => { if (dirty) event.preventDefault(); });

  request().then((data) => { show(data); status.textContent = 'Current settings.'; })
    .catch((error) => { status.textContent = 'Could not load settings: ' + error.message; });
</script>
</body>
</html>
)OBJECTS";
