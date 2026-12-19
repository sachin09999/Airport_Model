#pragma once

static constexpr char polygonEditorPage[] = R"EDITOR(<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Airport Dubai · Camera detection zones</title>
<style>
  :root { color-scheme: dark; font: 16px/1.5 Inter, system-ui, sans-serif; }
  body { margin: 0; background: #11161c; color: #edf2f5; }
  main { width: min(56rem, calc(100% - 2rem)); margin: 1.5rem auto; }
  nav.pages { display: flex; flex-wrap: wrap; gap: .5rem; margin-bottom: 1rem; }
  nav.pages a { padding: .4rem .75rem; border-radius: .35rem; border: 1px solid #455761; color: #edf2f5; text-decoration: none; }
  nav.pages a[aria-current] { background: #54e4df; border-color: #54e4df; color: #10262d; font-weight: 650; }
  h1 { font-size: clamp(1.35rem, 5vw, 2rem); margin: 0; }
  h2 { font-size: 1.1rem; margin: 1rem 0 .4rem; }
  p { margin: .35rem 0 .8rem; color: #bac7cf; }
  a { color: #91f4e9; }
  #preview { position: relative; overflow: hidden; background: #1b242c; border-radius: .5rem; }
  #preview.loading { aspect-ratio: 16 / 9; }
  #snapshot { display: block; width: 100%; height: auto; }
  #snapshot[hidden] { display: none; }
  #overlay { position: absolute; inset: 0; touch-action: none; cursor: crosshair; }
  svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  svg polygon, svg polyline { fill: none; stroke: #54e4df; stroke-width: 2; stroke-opacity: .45; }
  svg .current { stroke-opacity: 1; fill: #54e4df; fill-opacity: .17; }
  svg polyline.current { fill: none; }
  svg text { fill: #edf2f5; font-size: 360px; font-weight: 700; paint-order: stroke;
    stroke: #11161c; stroke-width: 60px; }
  .corner { position: absolute; transform: translate(-50%, -50%); cursor: grab;
    border: 0; padding: 0; width: 2rem; height: 2rem; background: transparent; }
  .corner::before { content: ""; display: block; margin: auto; width: .65rem; height: .65rem;
    border: 2px solid #10262d; border-radius: 50%; background: #8ffbf5; }
  .controls { display: flex; flex-wrap: wrap; gap: .55rem; margin-top: .85rem; }
  button { font: inherit; padding: .5rem .85rem; color: inherit;
    background: #242f39; border: 1px solid #455761; border-radius: .35rem; }
  #tabs button[aria-pressed="true"] { background: #54e4df; color: #10262d; border-color: #54e4df; font-weight: 650; }
  #save { background: #91f4e9; color: #10262d; border-color: #91f4e9; font-weight: 650; }
  button:focus-visible { outline: 2px solid #ffcc72; outline-offset: 2px; }
  button:disabled { opacity: .5; }
  .panel { padding: .8rem 1rem; background: #1b242c; border-radius: .5rem; margin-top: .85rem; }
  .panel > label { display: flex; align-items: center; gap: .55rem; font-weight: 650; margin: .2rem 0; }
  #items { display: grid; grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr)); gap: .3rem .8rem; margin-top: .5rem; }
  #items label { display: flex; align-items: center; gap: .45rem; }
  #itemBlock[hidden] { display: none; }
  #status { min-height: 1.5em; }
</style>
</head>
<body>
<main>
  <nav class="pages"><a href="/">Wi-Fi</a><a href="/camera">Camera (ISP)</a><a href="/detection-area" aria-current="page">Detection zones</a><a href="/detection-objects">Detection switches</a></nav>
  <h1>Airport Dubai · Camera detection zones</h1>
  <p>Tap the image to add corners. Drag to move them.</p>
  <div id="tabs" class="controls" role="group" aria-label="Zones"></div>
  <div class="controls">
    <button id="add" type="button" disabled>Add zone</button>
    <button id="remove" type="button" disabled>Delete this zone</button>
  </div>
  <div id="preview" class="loading">
    <img id="snapshot" alt="Camera snapshot" hidden draggable="false">
    <div id="overlay" role="group" aria-label="Zone corners">
      <svg id="shapes" aria-hidden="true" viewBox="0 0 10000 10000" preserveAspectRatio="none"></svg>
    </div>
  </div>
  <div class="controls">
    <button id="undo" type="button" disabled>Undo last corner</button>
    <button id="clear" type="button" disabled>Clear this zone's corners</button>
    <button id="refresh" type="button">Refresh snapshot</button>
  </div>
  <div class="panel">
    <label>Zone name <input id="zoneName" maxlength="31" disabled></label>
    <label><input id="motion" type="checkbox" disabled> Only when motion is detected</label>
    <div id="itemBlock">
      <h2>Objects to detect in this zone</h2>
      <div class="controls">
        <button id="all" type="button" disabled>Select all</button>
        <button id="none" type="button" disabled>Select none</button>
      </div>
      <div id="items" role="group" aria-label="Objects to detect in this zone"></div>
    </div>
  </div>
  <div class="controls">
    <button id="save" type="button" disabled>Save all zones</button>
  </div>
  <p id="status" role="status">Loading zones…</p>
</main>
<script>
  const byId = (id) => document.getElementById(id);
  const preview = byId('preview');
  const overlay = byId('overlay');
  const shapes = byId('shapes');
  const snapshot = byId('snapshot');
  const tabs = byId('tabs');
  const motion = byId('motion');
  const itemBlock = byId('itemBlock');
  const items = byId('items');
  const save = byId('save');
  const status = byId('status');
  const limit = 10000;
  const maxCorners = 16;
  const maxZones = 8;
  const svgNs = 'http://www.w3.org/2000/svg';
  const handles = [];
  let names = [];
  let boxes = [];
  let zones = [];
  let current = 0;
  let loaded = false;
  let dirty = false;
  let saving = false;
  let refreshing = false;
  let imageUrl = '';
  let pointer = null;

  const zone = () => zones[current];
  const canEdit = () => loaded && !saving;
  const canDraw = () => canEdit() && imageUrl !== '';

  function decodeMask(hex) {
    const on = [];
    for (let k = 0; k < 20; ++k) {
      const nibble = parseInt(hex[k] || '0', 16);
      for (let bit = 0; bit < 4; ++bit) on.push(((nibble >> bit) & 1) === 1);
    }
    return on;
  }

  function encodeMask(on) {
    let hex = '';
    for (let k = 0; k < 20; ++k) {
      let nibble = 0;
      for (let bit = 0; bit < 4; ++bit) if (on[k * 4 + bit]) nibble |= 1 << bit;
      hex += nibble.toString(16);
    }
    return hex;
  }

  function renderShapes() {
    shapes.replaceChildren();
    if (!imageUrl) return;
    zones.forEach((z, index) => {
      const coordinates = z.points.map(([x, y]) => x + ',' + y).join(' ');
      const shape = document.createElementNS(svgNs, z.points.length >= 3 ? 'polygon' : 'polyline');
      shape.setAttribute('points', coordinates);
      shape.setAttribute('vector-effect', 'non-scaling-stroke');
      if (index === current) shape.classList.add('current');
      shapes.append(shape);
      if (z.points.length) {
        const label = document.createElementNS(svgNs, 'text');
        const cx = z.points.reduce((sum, p) => sum + p[0], 0) / z.points.length;
        const cy = z.points.reduce((sum, p) => sum + p[1], 0) / z.points.length;
        label.setAttribute('x', cx);
        label.setAttribute('y', cy);
        label.setAttribute('text-anchor', 'middle');
        label.textContent = String(index + 1);
        shapes.append(label);
      }
    });
  }

  function render() {
    tabs.replaceChildren(...zones.map((z, index) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.textContent = (index + 1) + ' · ' + zones[index].name;
      tab.setAttribute('aria-pressed', index === current ? 'true' : 'false');
      tab.disabled = !canEdit();
      tab.addEventListener('click', () => { current = index; render(); });
      return tab;
    }));
    renderShapes();
    const points = zone() ? zone().points : [];
    const count = imageUrl ? points.length : 0;
    while (handles.length > count) handles.pop().remove();
    while (handles.length < count) {
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = 'corner';
      handle.dataset.index = handles.length;
      handle.setAttribute('aria-label', 'Corner ' + (handles.length + 1));
      overlay.append(handle);
      handles.push(handle);
    }
    for (const [index, handle] of handles.entries()) {
      handle.style.left = (points[index][0] / 100) + '%';
      handle.style.top = (points[index][1] / 100) + '%';
      handle.disabled = !canDraw();
    }
    const z = zone();
    byId('zoneName').disabled = !canEdit() || !z;
    if (document.activeElement !== byId('zoneName')) byId('zoneName').value = z?.name || '';
    motion.disabled = !canEdit() || !z;
    motion.checked = !!z && z.motion;
    itemBlock.hidden = !z;
    boxes.forEach((box, index) => { box.checked = !!z && z.items[index]; box.disabled = !canEdit(); });
    byId('all').disabled = byId('none').disabled = !canEdit() || !z;
    byId('add').disabled = !canEdit() || zones.length >= maxZones;
    byId('remove').disabled = !canEdit() || zones.length <= 1;
    byId('undo').disabled = byId('clear').disabled = !canDraw() || !points.length;
    save.disabled = !canEdit() || refreshing || !dirty;
  }

  function edited(message) {
    dirty = true;
    status.textContent = message || 'Unsaved changes.';
    render();
  }

  function clamp(value) {
    return Math.max(0, Math.min(limit, Math.round(value)));
  }

  function pointAt(event) {
    const rect = overlay.getBoundingClientRect();
    return [
      clamp((event.clientX - rect.left) / rect.width * limit),
      clamp((event.clientY - rect.top) / rect.height * limit),
    ];
  }

  overlay.addEventListener('pointerdown', (event) => {
    if (!canDraw() || !zone() || pointer || event.button !== 0) return;
    const handle = event.target.closest('.corner');
    pointer = { id: event.pointerId, index: handle ? Number(handle.dataset.index) : null };
    overlay.setPointerCapture(event.pointerId);
  });

  overlay.addEventListener('pointermove', (event) => {
    if (!pointer || pointer.id !== event.pointerId || pointer.index === null) return;
    zone().points[pointer.index] = pointAt(event);
    edited();
  });

  overlay.addEventListener('pointerup', (event) => {
    if (!pointer || pointer.id !== event.pointerId) return;
    if (pointer.index === null) {
      if (zone().points.length < maxCorners) {
        zone().points.push(pointAt(event));
        edited(zone().points.length < 3 ? 'Add at least three corners to this zone.' : '');
      } else {
        status.textContent = 'A zone can have at most 16 corners.';
      }
    }
    pointer = null;
  });
  overlay.addEventListener('lostpointercapture', () => { pointer = null; });

  overlay.addEventListener('keydown', (event) => {
    const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const direction = moves[event.key];
    const handle = event.target.closest('.corner');
    if (!canDraw() || !direction || !handle) return;
    event.preventDefault();
    const index = Number(handle.dataset.index);
    const step = event.shiftKey ? 100 : 25;
    zone().points[index] = zone().points[index].map((c, axis) => clamp(c + direction[axis] * step));
    edited();
  });

  byId('undo').addEventListener('click', () => { zone().points.pop(); edited(); });
  byId('clear').addEventListener('click', () => { zone().points = []; edited(); });
  byId('add').addEventListener('click', () => {
    zones.push({ name: ['Terminal 1','Terminal 4'][zones.length] || 'Zone ' + (zones.length + 1), motion: false, items: names.map(() => true), points: [] });
    current = zones.length - 1;
    edited('Zone ' + zones.length + ' added. Tap the image to add its corners.');
  });
  byId('remove').addEventListener('click', () => {
    if (current < 2 && current < zones.length-1) {
      status.textContent = 'Remove zones from the end first to keep aircraft assignments in place.';
      return;
    }
    zones.splice(current, 1);
    current = Math.min(current, zones.length - 1);
    edited('Zone deleted. Save to apply.');
  });
  byId('zoneName').addEventListener('input', e => { zone().name = e.target.value; edited(); });
  motion.addEventListener('change', () => { zone().motion = motion.checked; edited(); });
  byId('all').addEventListener('click', () => { zone().items = names.map(() => true); edited(); });
  byId('none').addEventListener('click', () => { zone().items = names.map(() => false); edited(); });

  function buildItems() {
    items.replaceChildren();
    boxes = names.map((name, index) => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.addEventListener('change', () => { zone().items[index] = box.checked; edited(); });
      label.append(box, ' ' + name);
      items.append(label);
      return box;
    });
  }

  function show(data) {
    if (names.length !== data.items.length) {
      names = data.items;
      buildItems();
    }
    zones = data.zones.map((z) => ({
      name: z.name,
      motion: (z.f & 2) === 2,
      items: decodeMask(z.m).slice(0, names.length),
      points: z.p.map(([x, y]) => [x, y]),
    }));
    current = Math.min(current, zones.length - 1);
    dirty = false;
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

  async function refreshSnapshot() {
    refreshing = true;
    byId('refresh').disabled = true;
    status.textContent = 'Loading snapshot…';
    render();
    let nextUrl = '';
    try {
      nextUrl = URL.createObjectURL(await request('/snapshot.jpg'));
      const image = new Image();
      image.src = nextUrl;
      await image.decode();
      snapshot.src = nextUrl;
      snapshot.hidden = false;
      preview.classList.remove('loading');
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      imageUrl = nextUrl;
      status.textContent = dirty ? 'Unsaved changes.' : 'Current detection zones.';
    } catch {
      if (nextUrl) URL.revokeObjectURL(nextUrl);
      status.textContent = 'No preview yet. Connect to a router, then refresh.';
    } finally {
      refreshing = false;
      byId('refresh').disabled = false;
      render();
    }
  }

  save.addEventListener('click', async () => {
    if (zones.some(z => !z.name.trim() || /[^\x20-\x7e]|[,"\\]/.test(z.name))) {
      status.textContent = 'Enter a printable ASCII name without commas, double quotes or backslashes.';
      return;
    }
    const short = zones.findIndex((z) => z.points.length < 3);
    if (short >= 0) {
      current = short;
      status.textContent = 'Zone ' + (short + 1) + ' needs at least three corners.';
      render();
      return;
    }
    saving = true;
    pointer = null;
    status.textContent = 'Saving zones…';
    render();
    try {
      const body = zones.map((z) => ['@' + z.name.trim(), 1 | (z.motion ? 2 : 0), encodeMask(z.items)]
        .concat(z.points.flat()).join(',')).join('\n');
      show(await request('/zones', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'X-Polygon-Edit': '1' },
        body,
      }));
      status.textContent = 'Zones saved.';
    } catch (error) {
      status.textContent = error.name === 'AbortError' ? 'Save timed out. Try again.' : error.message;
    } finally {
      saving = false;
      render();
    }
  });

  window.addEventListener('beforeunload', (event) => { if (dirty) event.preventDefault(); });
  byId('refresh').addEventListener('click', refreshSnapshot);
  (async () => {
    try {
      show(await request('/zones'));
      loaded = true;
      await refreshSnapshot();
    } catch {
      status.textContent = 'Could not load zones. Reload the page.';
    } finally {
      render();
    }
  })();
</script>
</body>
</html>
)EDITOR";
