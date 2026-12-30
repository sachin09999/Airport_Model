'use strict';
// All widgets use HTTP; only the existing backend owns MQTT connections and secrets.
const MONITORS = {
  silo_1: 'Silo 1 fuel level',
  silo_2: 'Silo 2 fuel level',
  silo_3: 'Silo 3 fuel level',
  silo_4: 'Silo 4 fuel level',
  total_fuel: 'Total remaining fuel',
  fuel_consumption: 'Fuel consumption',
  fuel_alert: 'Fuel alert',
  aircraft_position: 'Aircraft status',
  turnaround_time: 'Aircraft turnaround time',
  car_position: 'Vehicle position',
  runway_obstruction: 'Runway obstruction',
  connection_status: 'ESP32 connection status'
};
const CONTROLS = {
  aircraft: 'Aircraft takeoff and landing',
  car: 'Vehicle movement',
  car_2: 'Car 2 movement',
  person: 'Person movement',
  silo_1: 'Silo 1 fuel control',
  silo_2: 'Silo 2 fuel control',
  silo_3: 'Silo 3 fuel control',
  silo_4: 'Silo 4 fuel control',
  refuel: 'Aircraft refuelling (unavailable)'
};
const WIDGETS = {
  silo_1: 'Tank 1',
  silo_2: 'Tank 2',
  silo_3: 'Tank 3',
  silo_4: 'Tank 4',
  airplane_001: 'Airplane 1',
  airplane_002: 'Airplane 2',
  car: 'Runway car',
  car_2: 'Car 2',
  person: 'Person',
  turnaround_time: 'Aircraft turnaround',
  fuel_graph: 'Fuel remaining history'
};

// Custom geometric SVG icon paths (24x24 viewBox, uniform 1.65px stroke, zero emojis).
const ICON_PATHS = {
  tank: '<ellipse cx="12" cy="5.5" rx="6.5" ry="2.2"/><path d="M5.5 5.5v13c0 1.2 2.9 2.2 6.5 2.2s6.5-1 6.5-2.2v-13"/><path d="M5.5 10.5c2.2 1 10.8 1 13 0"/><path d="M5.5 15c2.2 1 10.8 1 13 0"/>',
  fuel_total: '<path d="M12 3.2c-3.2 4.1-5.8 7.3-5.8 10.6a5.8 5.8 0 0 0 11.6 0c0-3.3-2.6-6.5-5.8-10.6z"/><path d="M9.6 14.2a2.4 2.4 0 0 0 2.4 2.4"/>',
  fuel_consumption: '<path d="M4 7.5h4.5l3 5.5h4l4.5 4.5"/><path d="M16.5 17.5H20V14"/><path d="M4 19.5h16" stroke-opacity="0.4"/>',
  fuel_graph: '<path d="M3.5 19.5h17"/><path d="M4.5 15.5h4v-5h5v-4h5.5"/><path d="M4.5 12.5h15" stroke-dasharray="2.5 2.5" stroke-opacity="0.5"/>',
  alert: '<path d="M12 3.8 2.8 19.2h18.4L12 3.8z"/><path d="M12 9.5v4.2"/><circle cx="12" cy="16.4" r="0.6" fill="currentColor" stroke="none"/>',
  aircraft: '<path d="M12 2.8v6.2l7.5 4.2v2.1L12 13.2v5l2.6 1.8v1.4L12 20.5l-2.6.9V20l2.6-1.8v-5L4.5 15.3v-2.1L12 9V2.8z"/>',
  land: '<path d="M3 19.5h18"/><path d="M4.5 8.8l3.2 1.2 1.8-3.6 1.7.6-.8 4 6.1 2.2c1 .4 1.6 1.2 1.3 2-.2.7-1.1 1-2.1.6L4.2 11.6l.3-2.8z"/>',
  takeoff: '<path d="M3 19.5h18"/><path d="M4.2 14.8l11.5-4.2c1-.4 1.9-.1 2.1.6.3.8-.3 1.6-1.3 2l-6.1 2.2.8 4-1.7.6-1.8-3.6-3.2 1.2-.3-2.8z"/>',
  car: '<path d="M4.5 14.5v-2.2l2.1-4.3c.4-.8 1.1-1.2 2-1.2h6.8c.9 0 1.6.4 2 1.2l2.1 4.3v2.2"/><path d="M3.5 14.5h17v3.2c0 .6-.4 1-1 1h-1.2v-1.2H5.7v1.2H4.5c-.6 0-1-.4-1-1v-3.2z"/><circle cx="7.2" cy="14.5" r="0.6" fill="currentColor" stroke="none"/><circle cx="16.8" cy="14.5" r="0.6" fill="currentColor" stroke="none"/>',
  person: '<circle cx="12" cy="5" r="2.2"/><path d="M7 20v-6.5c0-2.8 2-4.5 5-4.5s5 1.7 5 4.5V20M9 20v-6m6 6v-6"/>',
  car_on: '<path d="M4 19.5V4.5"/><path d="M20 19.5V4.5"/><path d="M12 19v-3m0-4V9m0-4V4.5" stroke-opacity="0.45"/><path d="M6.5 12h8.5"/><path d="M11.8 8.8 15 12l-3.2 3.2"/>',
  car_off: '<path d="M4 19.5V4.5"/><path d="M20 19.5V4.5"/><path d="M12 19v-3m0-4V9m0-4V4.5" stroke-opacity="0.45"/><path d="M17.5 12H9"/><path d="M12.2 8.8 9 12l3.2 3.2"/>',
  turnaround: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9.2V13l2.6 1.8"/><path d="M9.5 3h5"/><path d="M12 3v2.5"/>',
  runway: '<path d="M7.5 3.5 4 20.5"/><path d="M16.5 3.5 20 20.5"/><path d="M12 5.5v2.5m0 3.5v3m0 3.5v2.5"/>',
  signal: '<circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><path d="M8.5 8.5a5 5 0 0 0 0 7"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M5.5 5.5a9.2 9.2 0 0 0 0 13"/><path d="M18.5 5.5a9.2 9.2 0 0 1 0 13"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/>',
  check: '<path d="M5 12.5 9.5 17 19 7.5"/>',
  code: '<path d="M8.5 7 3.5 12l5 5"/><path d="M15.5 7l5 5-5 5"/><path d="M13.5 5.5 10.5 18.5"/>',
  external: '<path d="M14 4.5h5.5V10"/><path d="M10.5 13.5 19.5 4.5"/><path d="M18 14v4.5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1H10"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>'
};

const ICON_MAP = {
  silo_1: 'tank',
  silo_2: 'tank',
  silo_3: 'tank',
  silo_4: 'tank',
  total_fuel: 'fuel_total',
  fuel_consumption: 'fuel_consumption',
  fuel_alert: 'alert',
  aircraft_position: 'aircraft',
  turnaround_time: 'turnaround',
  car_position: 'car',
  runway_obstruction: 'runway',
  connection_status: 'signal',
  aircraft: 'aircraft',
  airplane_001: 'aircraft',
  airplane_002: 'aircraft',
  car: 'car',
  car_2: 'car',
  person: 'person',
  refuel: 'fuel_total',
  fuel_graph: 'fuel_graph'
};

const params = new URLSearchParams(location.search);
const app = document.getElementById('app');
// widget.html with no id opens the widget directory, the same as widgets.html.
const mode = location.pathname.endsWith('/widgets.html') ||
  (location.pathname.endsWith('/widget.html') && !params.get('id'))
  ? 'directory'
  : location.pathname.endsWith('/control.html')
    ? 'control'
    : 'monitor';
const id = params.get('id');
const api = '/airport_dubai/api/v1';
const inline = mode !== 'directory' && params.get('layout') !== 'card';
const showIcon = params.get('showIcon') !== 'false';

let state = null;
let history = null;
let historyAt = 0;
let receivedAt = 0;
let liveError = '';
let pending = null;
let outcome = '';
// Server clock minus this browser's clock, so elapsed times are right on any device.
let serverOffset = 0;
const serverNow = () => Date.now() + serverOffset;

// Airplane 1 / Airplane 2 widgets are status-only. The legacy control.html?id=aircraft route keeps its controls.
const isStatusPlane = id === 'airplane_001' || id === 'airplane_002';
const isPlane = id === 'aircraft' || isStatusPlane;
const isAuxServo = id === 'car_2' || id === 'person';
const isSingleServo = id === 'car' || isAuxServo;
const isTankMonitor = mode === 'monitor' && /^silo_[1-4]$/.test(id);
const hasControls = mode !== 'directory' && !isTankMonitor && !isStatusPlane &&
  (id?.startsWith('silo_') || isPlane || isSingleServo);
let aircraft = id === 'airplane_001' || id === 'airplane_002'
  ? id
  : params.get('aircraft') || 'airplane_001';

const nodes = {};
const buttons = [];

function element(tag, text, parent, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  if (parent) parent.append(e);
  return e;
}

function createIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ui-icon');
  svg.innerHTML = ICON_PATHS[name] || ICON_PATHS.signal;
  return svg;
}

function createIconBadge(name) {
  const wrap = element('span', undefined, undefined, 'icon-badge');
  wrap.setAttribute('aria-hidden', 'true');
  wrap.append(createIcon(name));
  return wrap;
}

function uid() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

function flight(selected = aircraft) {
  return (state?.flights || [state?.flight].filter(Boolean))
    .find(f => (f.aircraft_id || 'airplane_001') === selected);
}

function servoPosition() {
  const value = state?.device?.[id + '_position'];
  return value === 'on_runway' || value === 'off_runway' ? value : null;
}

function servoTargetPosition() {
  const current = servoPosition();
  return current === 'on_runway' ? 'off_runway' : current === 'off_runway' ? 'on_runway' : null;
}

function resource() {
  return id.startsWith('silo_') ? 'tank_' + id.slice(5) : isPlane ? aircraft : id;
}

function busy() {
  const ops = state?.active_operations || [];
  return !!pending || ops.some(op => op.resource === resource() ||
    (!state?.concurrent_operations && !(isPlane && op.resource.startsWith('airplane_'))));
}

function fresh() {
  return !!state?.esp32_online && Date.now() - receivedAt < 6000 && !liveError;
}

function offlineReadingStatus(hasReading) {
  return hasReading ? '' : 'Offline';
}

function duration(ms) {
  return [
    Math.floor(ms / 3600000),
    Math.floor(ms / 60000) % 60,
    Math.floor(ms / 1000) % 60
  ].map(n => String(n).padStart(2, '0')).join(':');
}

async function call(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const r = await fetch(api + path, {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      signal: controller.signal,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    let data = {};
    try {
      data = await r.json();
    } catch (parseError) {
      // An error status with an empty body is still a definite answer, not a lost request.
      if (r.ok) throw parseError;
    }
    if (!r.ok) {
      const error = Error(data.error || 'HTTP ' + r.status);
      error.status = r.status;
      throw error;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function reading() {
  const d = state?.device;
  const unknown = 'Unknown';
  if (id.startsWith('silo_')) {
    const litres = d?.silo_litres?.[Number(id.slice(5)) - 1];
    return [litres == null ? unknown : litres + ' L', 'Capacity 900 L'];
  }
  if (id === 'total_fuel' || id === 'fuel_graph') {
    return [state?.total_litres == null ? unknown : state.total_litres + ' L', 'Combined capacity 3,600 L'];
  }
  if (id === 'fuel_alert') {
    return [
      state?.low_fuel == null ? unknown : state.low_fuel ? 'Low fuel' : 'Fuel sufficient',
      'Low fuel threshold: 1,500 L or below'
    ];
  }
  if (id === 'fuel_consumption') {
    return [
      history === null
        ? 'Unavailable'
        : history.filter(e => e.type === 'used').reduce((n, e) => n + e.amount_litres, 0) + ' L',
      'Recorded tank decreases · latest 2,000 fuel events (not a flow sensor)'
    ];
  }
  if (isStatusPlane) {
    const status = planeStatus();
    return [status.label, status.detail];
  }
  if (id === 'aircraft_position' || isPlane) {
    return [
      d?.aircraft_positions?.[aircraft] || (aircraft === 'airplane_001' ? d?.aircraft_position : null) || unknown,
      aircraft === 'airplane_001' ? 'Airplane 001' : 'Airplane 002'
    ];
  }
  if (id === 'car_position' || isSingleServo) {
    const key = id === 'car_position' ? 'car_position' : id + '_position';
    const raw = isSingleServo ? servoPosition() : d?.[key];
    return [typeof raw === 'string' ? raw.replaceAll('_', ' ') : unknown,
      isAuxServo ? 'Manual servo position · no runway rule effect' : 'Last reported controller position'];
  }
  if (id === 'runway_obstruction') {
    return [
      state?.runway || unknown,
      state?.takeoff_block_reason || (state?.runway === 'unknown' ? 'Camera offline / stale' : 'Camera observation')
    ];
  }
  if (id === 'connection_status') {
    return [fresh() ? 'Online' : 'Offline', state?.mqtt_connected ? 'MQTT connected' : 'MQTT disconnected / unavailable'];
  }
  if (id === 'turnaround_time') {
    const f = flight();
    const last = history?.find(e => e.type === 'takeoff' && (e.aircraft_id || 'airplane_001') === aircraft);
    return [
      f
        ? duration(Math.max(0, serverNow() - Date.parse(f.landed)))
        : last?.turnaround_ms != null
          ? duration(last.turnaround_ms)
          : 'Unavailable',
      f ? 'Elapsed since confirmed landing' : 'Last recorded turnaround'
    ];
  }
  return ['Unavailable', 'No aircraft refuelling command or flow telemetry exists in this project.'];
}

// Current airplane status: Departed or Landed, with the in-between movement while the model is moving.
function planeStatus(selected = aircraft) {
  const d = state?.device;
  const position = d?.aircraft_positions?.[selected] || (selected === 'airplane_001' ? d?.aircraft_position : null);
  const moving = (state?.active_operations || []).some(op => op.resource === selected && op.status !== 'queued');
  if (position === 'departed') {
    return moving
      ? { label: 'Landing', tone: 'moving', icon: 'land', detail: 'Landing in progress' }
      : { label: 'Departed', tone: 'departed', icon: 'takeoff', detail: 'Off stand · airborne' };
  }
  if (position === 'parked') {
    return moving
      ? { label: 'Taking off', tone: 'moving', icon: 'takeoff', detail: 'Takeoff in progress' }
      : { label: 'Landed', tone: 'landed', icon: 'land', detail: 'On stand' };
  }
  return { label: 'Unknown', tone: 'unknown', icon: 'aircraft', detail: 'No position reported' };
}

const PLANE_NAMES = { airplane_001: 'Airplane 1', airplane_002: 'Airplane 2' };
const acknowledging = new Set();

function unacknowledgedAlerts() {
  return (state?.terminal_monitor?.alerts || []).filter(a => a.acknowledged == null);
}

function alertTitle(a) {
  return a.kind === 'takeoff'
    ? 'Unauthorised takeoff'
    : a.kind === 'landing'
      ? 'Unauthorised landing'
      : 'Unauthorised movement';
}

function alertDetail(a) {
  const time = Number.isFinite(a.started)
    ? new Date(a.started * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })
    : '';
  return [PLANE_NAMES[a.aircraft] || a.aircraft || 'Unknown aircraft', a.terminal, a.simulated ? 'Simulated' : 'Camera detected', time]
    .filter(Boolean).join(' · ');
}

async function acknowledgeAlert(alertId) {
  if (acknowledging.has(alertId)) return;
  acknowledging.add(alertId);
  nodes.alertError = '';
  renderAlerts();
  try {
    await call('/terminal-alerts', { action: 'acknowledge', id: alertId });
    await refreshSnapshot();
  } catch (e) {
    nodes.alertError = 'Acknowledgement failed: ' + e.message + '. Try again.';
  } finally {
    acknowledging.delete(alertId);
    renderAlerts(true);
  }
}

function renderAlerts(force = false) {
  if (!nodes.alerts) return;
  const alerts = unacknowledgedAlerts();
  const key = alerts.map(a => a.id + (acknowledging.has(a.id) ? '*' : '')).join(',') + '|' + (nodes.alertError || '');
  if (!force && nodes.alerts.dataset.key === key) return;
  nodes.alerts.dataset.key = key;
  nodes.alerts.replaceChildren();
  nodes.alerts.hidden = alerts.length === 0 && !nodes.alertError;
  for (const a of alerts) {
    const row = element('div', undefined, nodes.alerts, 'alert-row');
    row.setAttribute('role', 'alert');
    const icon = element('span', undefined, row, 'alert-icon');
    icon.append(createIcon('alert'));
    const text = element('div', undefined, row, 'alert-copy');
    element('strong', alertTitle(a), text, 'alert-title');
    element('span', alertDetail(a), text, 'alert-meta');
    const ack = element('button', acknowledging.has(a.id) ? 'Acknowledging…' : 'Acknowledge', row, 'ack-button');
    ack.type = 'button';
    ack.disabled = acknowledging.has(a.id);
    ack.setAttribute('aria-label', 'Acknowledge ' + alertTitle(a).toLowerCase() + ', ' + alertDetail(a));
    ack.onclick = () => acknowledgeAlert(a.id);
  }
  if (nodes.alertError) element('p', nodes.alertError, nodes.alerts, 'status alert-error');
}

function fuelPoints() {
  return (history || [])
    .filter(e => e.category === 'fuel' && Number.isFinite(e.total_remaining_litres) && Number.isFinite(Date.parse(e.timestamp)))
    .slice()
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp) || a.id - b.id);
}

function graphMarkup(points) {
  if (!points.length) return '';
  const start = Date.parse(points[0].timestamp);
  const end = Math.max(start + 1000, Date.parse(points.at(-1).timestamp));
  const x = t => 54 + 406 * (t - start) / (end - start);
  const y = v => 148 - 120 * v / 3600;
  let path = 'M ' + x(start) + ' ' + y(points[0].total_remaining_litres);
  for (const e of points.slice(1)) {
    path += ' H ' + x(Date.parse(e.timestamp)) + ' V ' + y(e.total_remaining_litres);
  }
  const areaPath = path + ' L ' + x(Date.parse(points.at(-1).timestamp)) + ' 148 L ' + x(start) + ' 148 Z';
  const stamp = t => new Date(t).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
  return (
    '<svg viewBox="0 0 480 186" role="img" aria-label="Total remaining fuel history, with 1500 litre threshold">' +
    '<defs><linearGradient id="fuelAreaGrad" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="#34d399" stop-opacity="0.22"/>' +
    '<stop offset="100%" stop-color="#34d399" stop-opacity="0"/>' +
    '</linearGradient></defs>' +
    '<line x1="54" y1="148" x2="460" y2="148" class="grid"/>' +
    '<line x1="54" y1="28" x2="460" y2="28" class="grid"/>' +
    '<line x1="54" y1="98" x2="460" y2="98" class="threshold"/>' +
    '<text x="4" y="32">3600 L</text>' +
    '<text x="4" y="102" class="threshold-label">1500 L</text>' +
    '<text x="20" y="152">0 L</text>' +
    '<path d="' + areaPath + '" class="fuel-area"/>' +
    '<path d="' + path + '" class="fuel-line"/>' +
    points.map(e =>
      '<circle cx="' + x(Date.parse(e.timestamp)) + '" cy="' + y(e.total_remaining_litres) + '" r="3">' +
      '<title>' + stamp(Date.parse(e.timestamp)) + ' · ' + e.total_remaining_litres + ' L</title></circle>'
    ).join('') +
    '<text x="54" y="174">' + stamp(start) + '</text>' +
    '<text x="460" y="174" text-anchor="end">' + stamp(end) + '</text>' +
    '</svg>'
  );
}

function renderCombined() {
  if (nodes.totalText) {
    nodes.totalText.textContent = 'Total fuel: ' + (state?.total_litres == null ? 'Unknown' : state.total_litres + ' / 3600 L');
  }
  if (nodes.timerRows) {
    for (const key of ['airplane_001', 'airplane_002']) {
      const f = flight(key);
      const last = history?.find(e => e.type === 'takeoff' && (e.aircraft_id || 'airplane_001') === key);
      const ms = f ? Math.max(0, (liveError ? receivedAt + serverOffset : serverNow()) - Date.parse(f.landed)) : last?.turnaround_ms;
      const row = nodes.timerRows[key];
      row.el.classList.toggle('is-active', !!f);
      row.el.classList.toggle('is-alert', unacknowledgedAlerts().some(a => a.aircraft === key));
      row.state.textContent = f ? 'Elapsed since landing' : 'Last completed';
      row.val.textContent = Number.isFinite(ms) ? duration(ms) : 'Unavailable';
    }
  }
  if (nodes.graph) {
    const points = fuelPoints();
    const version = JSON.stringify(points);
    if (nodes.graph.dataset.version !== version) {
      nodes.graph.dataset.version = version;
      nodes.graph.innerHTML = graphMarkup(points);
    }
    nodes.graph.hidden = !points.length;
    nodes.graphNote.textContent = history === null
      ? 'Fuel history unavailable'
      : points.length
        ? ''
        : 'No recorded fuel history';
  }
}

function renderTankMonitor() {
  const online = fresh();
  const litres = state?.device?.silo_litres?.[Number(id.slice(5)) - 1];
  const hasReading = Number.isFinite(litres);
  const totalLitres = state?.total_litres;
  nodes.value.textContent = hasReading ? litres + ' L' : 'Unknown';
  nodes.tankIndicator.hidden = !hasReading;
  nodes.tankSegments.forEach((segment, index) => {
    segment.classList.toggle('lit', hasReading && litres >= (index + 1) * 300);
  });
  nodes.connection.hidden = online;
  nodes.connection.textContent = online ? '' : offlineReadingStatus(hasReading);
  nodes.lowFuelWarning.hidden = state?.low_fuel !== true;
  nodes.takeoffFuelWarning.hidden = !Number.isFinite(totalLitres) || totalLitres > 600;
}

function mountTankMonitor(card, title) {
  if (params.get('showTitle') !== 'false') element('h1', title, card);
  const row = element('div', undefined, card, 'tank-reading');
  nodes.tankIndicator = element('div', undefined, row, 'tank-indicator');
  nodes.tankIndicator.setAttribute('aria-hidden', 'true');
  nodes.tankSegments = Array.from({ length: 3 }, () => element('span', undefined, nodes.tankIndicator));
  nodes.value = element('div', '', row, 'value');
  nodes.lowFuelWarning = element('p', 'Low fuel · Refill tanks', card, 'status');
  nodes.takeoffFuelWarning = element('p', 'Takeoff blocked · 600 L or less remaining', card, 'status');
  nodes.connection = element('p', '', card, 'status');
  renderTankMonitor();
}

function manualControlBlockReason() {
  if (isPlane && state?.aircraft_auto?.enabled) {
    return 'Aircraft Auto Simulation is on. Stop Auto to use manual controls.';
  }
  if (id.startsWith('silo_') && state?.fuel_demo?.manual_locked) {
    const demo = state.fuel_demo;
    if (demo.manual_block_reason) return demo.manual_block_reason;
    if (state.aircraft_auto?.enabled) {
      const stop = demo.auto_refill ? 'Stop Auto and turn off Auto Refill' : 'Stop Auto';
      return 'Aircraft Auto Simulation is using Takeoff fuel mode. ' + stop + ', then set Fuel simulation to Off.';
    }
    if (demo.mode === 'timed' || demo.mode === 'takeoff') {
      const mode = demo.mode === 'timed' ? 'Timed' : 'Takeoff';
      return mode + ' fuel mode is active. Set Fuel simulation to Off to change tank levels.';
    }
    return 'Wait for the current fuel operation to finish before changing tank levels.';
  }
  return '';
}

function render() {
  if (isTankMonitor) {
    renderTankMonitor();
    return;
  }
  const [value, detail] = reading();
  nodes.value.textContent = value;
  nodes.detail.textContent = detail;
  nodes.value.title = detail;
  nodes.detail.hidden = id === 'turnaround_time' ||
    (inline && !isStatusPlane && !['refuel', 'fuel_consumption'].includes(id) && !id.startsWith('silo_'));
  if (isStatusPlane) {
    const status = planeStatus();
    if (nodes.planeStatus.dataset.tone !== status.tone) {
      nodes.planeStatus.dataset.tone = status.tone;
      nodes.planeStatus.className = 'plane-status is-' + status.tone;
      nodes.planeIcon.replaceChildren(createIcon(status.icon));
    }
    nodes.planeStatus.classList.toggle('is-stale', !fresh());
  }
  renderCombined();
  renderAlerts();

  if (nodes.titleText) {
    const identity = ['aircraft', 'aircraft_position'].includes(id)
      ? ' · ' + (aircraft === 'airplane_001' ? '001' : '002')
      : '';
    nodes.titleText.textContent = (WIDGETS[id] || (mode === 'control' ? CONTROLS : MONITORS)[id]) + identity;
  }

  if (nodes.liveDot) {
    nodes.liveDot.classList.toggle('online', fresh());
    nodes.liveDot.title = fresh() ? 'Live · ESP32 online' : id === 'turnaround_time' ? '' : 'Offline / stale';
  }

  nodes.connection.textContent = liveError
    ? 'Backend offline / stale · reconnecting'
    : fresh()
      ? 'Live · ESP32 online'
      : state?.mqtt_connected
        ? 'Controller disconnected · data stale'
        : 'Broker disconnected · data stale';
  nodes.connection.hidden = fresh() ? inline : id === 'turnaround_time';
  if (!fresh() && isStatusPlane) {
    nodes.connection.textContent = value === 'Unknown' ? 'Offline' : 'Offline · last known status';
  } else if (!fresh() && (hasControls || ['total_fuel', 'fuel_graph', 'fuel_alert', 'fuel_consumption'].includes(id))) {
    nodes.connection.textContent = offlineReadingStatus(value !== 'Unknown' && value !== 'Unavailable');
  } else if (inline && !fresh()) {
    nodes.connection.textContent = liveError ? 'Offline · reconnecting' : 'Offline / stale';
  }

  if (nodes.progress) {
    const n = state?.device?.silo_litres?.[Number(id.slice(5)) - 1];
    nodes.progress.hidden = n == null;
    if (n != null) nodes.progress.value = n;
  }

  if (nodes.result) {
    const waiting = state?.active_operations?.find(op => op.resource === resource() && op.status === 'queued');
    nodes.result.textContent = waiting ? waiting.detail : pending
      ? (state?.active_operations?.some(op => op.command_id === pending && op.status === 'running')
        ? 'Operation in progress · waiting for device acknowledgement'
        : 'Command pending · waiting for device acknowledgement')
      : busy()
        ? 'Operation in progress'
        : manualControlBlockReason() || outcome;
  }

  if (nodes.gate) {
    const warnings = [];
    if (!liveError && Date.now() - receivedAt < 6000) {
      if (state?.runway === 'obstructed') {
        warnings.push('Runway occupied');
      } else if (state?.takeoff_wait_ms > 0) {
        const seconds = Math.ceil(state.takeoff_wait_ms / 1000);
        warnings.push('Runway recently occupied · Takeoff available in ' + seconds + (seconds === 1 ? ' second' : ' seconds'));
      }
      if (state?.esp32_online && Number.isFinite(state.total_litres) && state.total_litres <= 600) {
        warnings.push('Takeoff blocked · 600 L or less remaining. Refill tanks.');
      }
    }
    nodes.gate.textContent = warnings.join('\n');
    nodes.gate.hidden = warnings.length === 0;
  }

  for (const b of buttons) {
    if (isSingleServo) {
      const current = servoPosition();
      const target = servoTargetPosition();
      const label = target === 'off_runway' ? 'Move off runway' : 'Move onto runway';
      const iconName = target === 'off_runway' ? 'car_off' : 'car_on';
      if (b.dataset.icon !== iconName) {
        b.dataset.icon = iconName;
        const nextIcon = createIcon(iconName);
        b.iconEl.replaceWith(nextIcon);
        b.iconEl = nextIcon;
      }
      b.labelEl.textContent = label;
      b.title = label;
      b.setAttribute('aria-label', label);
      b.className = 'action-button ' + (target === 'off_runway' ? 'negative' : 'positive');
      b.disabled = !fresh() || busy() || !current;
      continue;
    }
    const command = b.dataset.action === 'land' ? { action: 'land' } : b.commandBody();
    const actual = state?.device;
    const position = actual?.aircraft_positions?.[aircraft] || (aircraft === 'airplane_001' ? actual?.aircraft_position : null);
    const active = fresh() && (
      command.action === 'set_fuel'
        ? actual?.silo_litres?.[command.silo - 1] === command.litres
        : command.action === 'land'
          ? position === 'parked'
          : position === 'departed'
    );
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
    const unsupported = isPlane && aircraft === 'airplane_002' && !state?.device?.aircraft_positions?.airplane_002;
    b.disabled = !fresh() || busy() || unsupported || !!manualControlBlockReason() ||
      (b.dataset.action === 'takeoff' && (!flight() || !state?.takeoff_allowed)) ||
      (b.dataset.action === 'land' && (!!flight() || state?.landing_allowed === false));
  }

  if (nodes.selector) nodes.selector.disabled = !!pending;
}

async function send(body) {
  if (!fresh() || busy() || manualControlBlockReason()) return;
  if (body.action === 'land' && state?.landing_allowed === false) return;
  if (body.action === 'takeoff' && (!flight() || !state?.takeoff_allowed)) return;
  const commandId = uid();
  pending = commandId;
  outcome = '';
  render();
  // Preserve the ID through reload; an ambiguous transport failure must never replay a command.
  try { sessionStorage.setItem('airport-widget:' + id, commandId); } catch {}
  try {
    await call('/embed/commands', { ...body, command_id: commandId });
  } catch (e) {
    if (e.status) {
      outcome = 'Failed: ' + e.message;
      pending = null;
      try { sessionStorage.removeItem('airport-widget:' + id); } catch {}
      render();
      return;
    }
    outcome = 'Submission uncertain: ' + e.message + '. Checking command record; do not repeat.';
  }
  await settle(commandId);
}

let snapshotRequest = 0;
async function refreshSnapshot() {
  const ticket = ++snapshotRequest;
  try {
    const next = await call('/state');
    if (ticket !== snapshotRequest) return;
    state = next; receivedAt = Date.now(); liveError = '';
    if (Number.isFinite(next.server_time_ms)) serverOffset = next.server_time_ms - receivedAt;
  } catch (e) {
    if (ticket === snapshotRequest) liveError = e.message;
  }
}
async function settle(commandId) {
  let until = Date.now() + 32000;
  const deadline = until + 32000;
  while (Date.now() < until) {
    try {
      const r = await call('/commands/' + commandId);
      if (r.status === 'queued') {
        until = Math.min(deadline, Date.now() + 32000);
      } else if (r.status !== 'pending') {
        outcome = r.status === 'applied'
          ? 'Successful execution · device acknowledged'
          : r.status === 'error'
            ? 'Failed: ' + (r.detail || 'Device rejected command')
            : 'Timeout / unconfirmed · check actual device state';
        break;
      }
    } catch (e) {
      outcome = 'Command status unavailable: ' + e.message;
    }
    await new Promise(resolve => setTimeout(resolve, 850));
  }
  if (!outcome) outcome = 'Timeout / unconfirmed · check actual device state';
  await refreshSnapshot();
  pending = null;
  try { sessionStorage.removeItem('airport-widget:' + id); } catch {}
  render();
}

async function poll() {
  await refreshSnapshot();
  render();
  if ((id === 'fuel_consumption' || id === 'fuel_graph' || id === 'turnaround_time') && Date.now() - historyAt >= 5000) {
    historyAt = Date.now();
    try {
      history = await call('/events?category=' + (id === 'turnaround_time' ? 'flight' : 'fuel') + '&limit=2000');
    } catch {
      // Keep the last successful history while the API is unreachable.
    }
    render();
  }
  setTimeout(poll, 1000);
}

function button(label, action, body, parent) {
  const command = action === 'land' ? { action } : body();
  const b = element('button', undefined, parent);
  b.type = 'button';
  b.dataset.action = action;
  b.commandBody = body;
  b.title = label;
  b.setAttribute('aria-label', label);
  b.className = 'action-button ' + (
    action === 'takeoff' || command.position === 'off_runway' || command.litres === 0
      ? 'negative'
      : 'positive'
  );

  if (action === 'set_fuel') {
    element('span', String(command.litres), b, 'btn-num');
    element('span', 'L', b, 'btn-unit');
  } else {
    const iconName = action === 'land'
      ? 'land'
      : action === 'takeoff'
        ? 'takeoff'
        : command.position === 'on_runway'
          ? 'car_on'
          : 'car_off';
    const shortLabel = action === 'land'
      ? 'Land'
      : action === 'takeoff'
        ? 'Take off'
        : command.position === 'on_runway'
          ? 'On runway'
          : 'Off runway';
    b.append(createIcon(iconName));
    element('span', shortLabel, b, 'btn-label');
  }

  b.onclick = () => send(body());
  buttons.push(b);
}

async function copy(text, b) {
  const labelNode = b.querySelector('.dir-btn-label');
  const iconNode = b.querySelector('.ui-icon');
  try {
    await navigator.clipboard.writeText(text);
    if (labelNode) labelNode.textContent = 'Copied';
    if (iconNode) iconNode.replaceWith(createIcon('check'));
  } catch {
    const t = element('textarea', text, b.parentElement);
    t.value = text;
    t.select();
    if (labelNode) labelNode.textContent = 'Select and copy text';
  }
}

function directory() {
  app.className = 'directory';
  const hero = element('header', undefined, app, 'directory-hero');
  const h1 = element('h1', undefined, hero);
  h1.append(createIconBadge('grid'));
  element('span', 'Airport Dubai · 11 widgets', h1);
  element('p', 'Fuel tank and vehicle controls, airplane status, turnaround with movement alerts, and fuel history.', hero);

  for (const [key, title] of Object.entries(WIDGETS)) {
    const tank = key.startsWith('silo_');
    const readOnly = tank || ['turnaround_time', 'fuel_graph', 'airplane_001', 'airplane_002'].includes(key);
    const height = tank ? 230 : key === 'fuel_graph' ? 420 : key === 'turnaround_time' ? 300 : readOnly ? 180 : 390;
    const card = element('section', undefined, app, 'entry');
    const head = element('div', undefined, card, 'entry-head');
    const h2 = element('h2', undefined, head);
    h2.append(createIconBadge(ICON_MAP[key] || 'signal'));
    element('span', title, h2);
    element('span', readOnly ? 'Monitoring' : 'Control', head, 'entry-tag');

    const url = new URL('/airport_dubai/widget.html', location.origin);
    url.searchParams.set('id', key);
    const preview = element('iframe', undefined, card);
    preview.src = url.href;
    preview.title = title;
    preview.loading = 'lazy';
    preview.width = tank ? 256 : key === 'fuel_graph' ? 416 : 352;
    preview.height = height;
    let widgetWidth = preview.width;
    let observer;
    preview.addEventListener('load', () => {
      observer?.disconnect();
      const widget = preview.contentDocument?.querySelector('.card');
      if (!widget) return;
      const measure = () => {
        const bounds = widget.getBoundingClientRect();
        widgetWidth = Math.ceil(bounds.width);
        preview.height = Math.ceil(bounds.height);
      };
      observer = new ResizeObserver(measure);
      observer.observe(widget);
      measure();
    });

    element('code', url.href, card);
    const actions = element('div', undefined, card, 'controls');
    const snippets = [
      ['Copy URL', 'copy', () => url.href],
      ['Copy iframe', 'code', () => '<iframe src="' + url.href + '" width="' + widgetWidth + '" height="' + preview.height + '" style="border:none;max-width:100%" title="' + title + '"></iframe>']
    ];
    for (const [label, iconName, text] of snippets) {
      const b = element('button', undefined, actions, 'dir-btn');
      b.type = 'button';
      b.append(createIcon(iconName));
      element('span', label, b, 'dir-btn-label');
      b.onclick = () => copy(text(), b);
    }
    const a = element('a', undefined, actions, 'dir-link');
    a.href = url.href;
    a.target = '_blank';
    a.rel = 'noopener';
    a.append(createIcon('external'));
    element('span', 'Open', a);
    if (tank) {
      const control = element('a', 'Tank controls', actions, 'dir-link');
      control.href = '/airport_dubai/control.html?id=' + key;
    }
  }
}

function init() {
  document.body.classList.toggle('inline', inline);
  document.body.classList.toggle('inline-control', inline && hasControls);
  document.body.classList.toggle('light', params.get('theme') === 'light');
  document.body.classList.toggle('transparent', params.get('transparent') === 'true');
  document.body.classList.toggle('compact', params.get('compact') === 'true');

  if (!['dubai', 'airport_dubai'].includes(params.get('site') || 'dubai') || !['airplane_001', 'airplane_002'].includes(aircraft)) {
    element('p', 'Unsupported site or aircraft. This server controls Airport Dubai only.', app, 'card');
    return;
  }
  if (mode === 'directory') {
    directory();
    return;
  }

  const catalog = { ...(mode === 'control' ? CONTROLS : MONITORS), ...WIDGETS };
  const title = Object.hasOwn(catalog, id) ? catalog[id] : null;
  if (!title) {
    element('p', 'Unknown ' + mode + ' ID. Open /airport_dubai/widgets.html for available widgets.', app, 'card');
    return;
  }

  document.title = 'Airport Dubai · ' + title;
  const card = element('section', undefined, app, 'card');
  if (isTankMonitor) {
    mountTankMonitor(card, title);
    poll();
    setInterval(render, 1000);
    return;
  }

  const line = element('div', undefined, card, 'reading-line');
  if (params.get('showTitle') !== 'false') {
    const header = element('div', undefined, line, 'card-header');
    nodes.heading = element('h1', undefined, header);
    if (showIcon) nodes.heading.append(createIconBadge(ICON_MAP[id] || 'signal'));
    nodes.titleText = element('span', title, nodes.heading, 'title-text');
    nodes.liveDot = element('span', undefined, header, 'live-dot');
    nodes.liveDot.setAttribute('aria-hidden', 'true');
  }

  if (['aircraft', 'aircraft_position'].includes(id) && (!inline || mode === 'control')) {
    const label = element('label', 'Aircraft', card);
    nodes.selector = element('select', undefined, label);
    for (const [key, name] of [['airplane_001', 'Airplane 001'], ['airplane_002', 'Airplane 002']]) {
      const o = element('option', name, nodes.selector);
      o.value = key;
    }
    nodes.selector.value = aircraft;
    nodes.selector.onchange = () => {
      aircraft = nodes.selector.value;
      outcome = '';
      render();
    };
  }

  if (isStatusPlane) {
    nodes.planeStatus = element('div', undefined, line, 'plane-status');
    nodes.planeIcon = element('span', undefined, nodes.planeStatus, 'plane-status-icon');
    nodes.planeIcon.setAttribute('aria-hidden', 'true');
    nodes.value = element('div', 'Unknown', nodes.planeStatus, 'value');
    nodes.value.setAttribute('role', 'status');
  } else {
    nodes.value = element('div', 'Unknown', line, 'value');
  }
  nodes.detail = element('p', '', card, 'sub');

  if (id.startsWith('silo_')) {
    nodes.progress = element('progress', undefined, card);
    nodes.progress.max = 900;
    nodes.progress.setAttribute('aria-label', 'Fuel level in litres');
  }

  nodes.connection = element('p', 'Connecting…', card, 'status');

  if (id.startsWith('silo_') || id === 'fuel_graph') {
    const totalRow = element('p', undefined, card, 'meta-row');
    totalRow.append(createIcon('fuel_total'));
    nodes.totalText = element('span', '', totalRow);

  }

  if (id === 'turnaround_time') {
    nodes.value.hidden = true;
    nodes.alerts = element('div', undefined, card, 'alerts');
    nodes.alerts.hidden = true;
    nodes.timers = element('div', undefined, card, 'timers');
    nodes.timerRows = {};
    for (const [key, name] of [['airplane_001', 'Airplane 1'], ['airplane_002', 'Airplane 2']]) {
      const row = element('div', undefined, nodes.timers, 'timer-row');
      const meta = element('div', undefined, row, 'timer-meta');
      meta.append(createIcon('aircraft'));
      const copyBox = element('div', undefined, meta, 'timer-copy');
      element('span', name, copyBox, 'timer-name');
      const stateEl = element('span', 'Last completed', copyBox, 'timer-state');
      const valEl = element('span', 'Unavailable', row, 'timer-value');
      nodes.timerRows[key] = { el: row, state: stateEl, val: valEl };
    }
  }

  if (id === 'fuel_graph') {
    nodes.graph = element('div', undefined, card, 'fuel-graph');
    nodes.graphNote = element('p', '', card, 'sub');
  }

  if (hasControls) {
    const actionsCls = 'controls ' + (id.startsWith('silo_') ? 'controls-fuel' : isSingleServo ? 'controls-single' : 'controls-binary');
    const actions = element('div', undefined, card, actionsCls);
    if (id.startsWith('silo_')) {
      for (const litres of [0, 300, 600, 900]) {
        button(litres + ' L', 'set_fuel', () => ({ action: 'set_fuel', silo: Number(id.slice(5)), litres }), actions);
      }
    }
    if (isSingleServo) {
      const action = 'set_' + id + '_position';
      const b = element('button', undefined, actions, 'action-button positive');
      b.type = 'button';
      b.dataset.action = action;
      b.dataset.icon = 'car_on';
      b.commandBody = () => {
        const position = servoTargetPosition();
        return position ? { action, position } : null;
      };
      const iconEl = createIcon('car_on');
      const labelEl = element('span', 'Move onto runway', b, 'btn-label');
      b.iconEl = iconEl;
      b.labelEl = labelEl;
      b.title = 'Move onto runway';
      b.setAttribute('aria-label', 'Move onto runway');
      b.append(iconEl, labelEl);
      b.onclick = () => {
        const body = b.commandBody();
        if (!body || !servoPosition()) return;
        return send(body);
      };
      buttons.push(b);
    }
    if (isPlane) {
      button('Land', 'land', () => ({ action: 'land', aircraft_id: aircraft, flight_id: uid() }), actions);
      button('Take off', 'takeoff', () => ({ action: 'takeoff', aircraft_id: aircraft, flight_id: flight()?.id }), actions);
    }
    nodes.result = element('p', '', card, 'status');
    if (isPlane) {
      nodes.gate = element('p', '', card, 'status takeoff-warnings');
      nodes.gate.hidden = true;
    }
    try { pending = sessionStorage.getItem('airport-widget:' + id); } catch {}
    if (pending) settle(pending);
  }

  poll();
  setInterval(render, 1000);
}

init();
