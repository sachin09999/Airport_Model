import type { AirportState, HistoryEvent } from './airport';

interface SimStore {
  enabled: boolean;
  seq: number;
  silos: number[]; // litres [0..900] x 4
  carOnRunway: boolean;
  car2OnRunway: boolean;
  personOnRunway: boolean;
  positions: Record<string, 'parked' | 'departed'>;
  flights: Array<{ id: string; name: string; landed: string; departed: string | null; aircraft_id: string }>;
  alerts: Array<{
    id: number;
    camera: string;
    zone: number;
    terminal: string;
    aircraft: string;
    kind: string;
    simulated: number;
    started: number;
    ended: number | null;
    acknowledged: number | null;
  }>;
  events: HistoryEvent[];
  autoEnabled: boolean;
  idleStopEnabled: boolean;
  fuelMode: 'off' | 'timed' | 'takeoff';
  autoRefill: boolean;
  nextEventId: number;
  nextAlertId: number;
  commands: Map<string, { status: string; detail?: string }>;
}

const g = globalThis as unknown as { __airportSimStore?: SimStore };

function seedStore(): SimStore {
  const now = Date.now();
  const min = 60_000;
  const landedAt = new Date(now - 4 * min - 18_000).toISOString();

  const events: HistoryEvent[] = [
    {
      id: 1,
      timestamp: new Date(now - 24 * min).toISOString(),
      category: 'fuel',
      type: 'filled',
      silo: 1,
      before_litres: 600,
      after_litres: 900,
      amount_litres: 300,
      total_remaining_litres: 3300,
    },
    {
      id: 2,
      timestamp: new Date(now - 20 * min).toISOString(),
      category: 'flight',
      type: 'land',
      aircraft_id: 'airplane_002',
      aircraft_name: 'Airplane 002',
      flight_id: 'sim-flt-002',
    },
    {
      id: 3,
      timestamp: new Date(now - 15 * min).toISOString(),
      category: 'flight',
      type: 'takeoff',
      aircraft_id: 'airplane_002',
      aircraft_name: 'Airplane 002',
      flight_id: 'sim-flt-002',
      turnaround_ms: 5 * min,
    },
    {
      id: 4,
      timestamp: new Date(now - 14 * min).toISOString(),
      category: 'fuel',
      type: 'used',
      silo: 4,
      before_litres: 900,
      after_litres: 300,
      amount_litres: 600,
      total_remaining_litres: 2700,
    },
    {
      id: 5,
      timestamp: new Date(now - 9 * min).toISOString(),
      category: 'fuel',
      type: 'used',
      silo: 3,
      before_litres: 900,
      after_litres: 600,
      amount_litres: 300,
      total_remaining_litres: 2400,
    },
    {
      id: 6,
      timestamp: landedAt,
      category: 'flight',
      type: 'land',
      aircraft_id: 'airplane_001',
      aircraft_name: 'Airplane 001',
      flight_id: 'sim-flt-001',
    },
    {
      id: 7,
      timestamp: new Date(now - 2 * min).toISOString(),
      category: 'runway',
      type: 'clear',
    },
  ];

  return {
    enabled: false,
    seq: 1,
    silos: [900, 600, 600, 300],
    carOnRunway: false,
    car2OnRunway: false,
    personOnRunway: false,
    positions: {
      airplane_001: 'parked',
      airplane_002: 'departed',
    },
    flights: [
      {
        id: 'sim-flt-001',
        name: 'Airplane 001',
        landed: landedAt,
        departed: null,
        aircraft_id: 'airplane_001',
      },
    ],
    alerts: [
      {
        id: 5,
        camera: 'Terminal 4',
        zone: 2,
        terminal: 'Terminal 4',
        aircraft: 'airplane_002',
        kind: 'movement',
        simulated: 1,
        started: Math.floor((now - 90_000) / 1000),
        ended: null,
        acknowledged: null,
      },
      {
        id: 4,
        camera: 'Terminal 1',
        zone: 1,
        terminal: 'Terminal 1',
        aircraft: 'airplane_001',
        kind: 'movement',
        simulated: 1,
        started: Math.floor((now - 420_000) / 1000),
        ended: Math.floor((now - 390_000) / 1000),
        acknowledged: Math.floor((now - 380_000) / 1000),
      },
      {
        id: 3,
        camera: 'Terminal 4',
        zone: 2,
        terminal: 'Terminal 4',
        aircraft: 'airplane_002',
        kind: 'movement',
        simulated: 1,
        started: Math.floor((now - 960_000) / 1000),
        ended: Math.floor((now - 920_000) / 1000),
        acknowledged: Math.floor((now - 900_000) / 1000),
      },
      {
        id: 2,
        camera: 'Terminal 1',
        zone: 1,
        terminal: 'Terminal 1',
        aircraft: 'airplane_001',
        kind: 'movement',
        simulated: 1,
        started: Math.floor((now - 1_560_000) / 1000),
        ended: Math.floor((now - 1_500_000) / 1000),
        acknowledged: Math.floor((now - 1_480_000) / 1000),
      },
      {
        id: 1,
        camera: 'Terminal 4',
        zone: 2,
        terminal: 'Terminal 4',
        aircraft: 'airplane_002',
        kind: 'movement',
        simulated: 1,
        started: Math.floor((now - 2_400_000) / 1000),
        ended: Math.floor((now - 2_350_000) / 1000),
        acknowledged: Math.floor((now - 2_340_000) / 1000),
      },
    ],
    events,
    autoEnabled: false,
    idleStopEnabled: true,
    fuelMode: 'takeoff',
    autoRefill: false,
    nextEventId: 8,
    nextAlertId: 6,
    commands: new Map(),
  };
}

export function getSimStore(): SimStore {
  if (!g.__airportSimStore) {
    g.__airportSimStore = seedStore();
  }
  return g.__airportSimStore;
}

export function setTestMode(enabled: boolean): { enabled: boolean } {
  const s = getSimStore();
  s.enabled = enabled;
  if (enabled && s.events.length === 0) {
    const fresh = seedStore();
    fresh.enabled = true;
    g.__airportSimStore = fresh;
  }
  return { enabled: getSimStore().enabled };
}

export function getSimState(): AirportState {
  const s = getSimStore();
  s.seq += 1;
  const total = s.silos.reduce((sum, v) => sum + v, 0);
  const lowFuel = total <= 1500;
  const runway = s.carOnRunway ? 'obstructed' : 'clear';
  const runwayBlock = s.carOnRunway ? 'Runway vehicle must be off the runway and idle' : '';
  const takeoffBlock = runwayBlock || (total <= 600 ? 'Takeoff blocked · 600 L or less remaining. Refill tanks.' : '');

  return {
    esp32_online: true,
    esp32_broker: 'test-mode',
    mqtt_connected: true,
    device: {
      car_position: s.carOnRunway ? 'on_runway' : 'off_runway',
      car_2_position: s.car2OnRunway ? 'on_runway' : 'off_runway',
      person_position: s.personOnRunway ? 'on_runway' : 'off_runway',
      aircraft_position: s.positions.airplane_001,
      aircraft_positions: { ...s.positions },
      silo_litres: [...s.silos],
      silo_meta: [
        { fuel_type: 'Biodiesel B20 (20%)', temperature_c: 10, battery_pct: 50, online: true },
        { fuel_type: 'Biodiesel B20 (20%)', temperature_c: 11, battery_pct: 72, online: true },
        { fuel_type: 'Biodiesel B20 (20%)', temperature_c: 10, battery_pct: 64, online: true },
        { fuel_type: 'Biodiesel B20 (20%)', temperature_c: 12, battery_pct: 88, online: true },
      ],
      boot_id: 'TEST_SIM_BOOT',
      seq: s.seq,
      uptime_ms: Math.floor(process.uptime() * 1000),
      concurrent_operations: true,
      active_operations: [],
    },
    total_litres: total,
    low_fuel: lowFuel,
    runway,
    runway_block_reason: runwayBlock,
    landing_allowed: !runwayBlock,
    takeoff_allowed: !takeoffBlock,
    takeoff_block_reason: takeoffBlock,
    takeoff_wait_ms: 0,
    flight: s.flights.find((f) => f.aircraft_id === 'airplane_001') || null,
    flights: [...s.flights],
    active_operations: [],
    concurrent_operations: true,
    reviews: [],
    aircraft_auto: {
      enabled: s.autoEnabled,
      interval_seconds: 16,
      idle_stop_enabled: s.idleStopEnabled,
      idle_timeout_seconds: 600,
      stopped_for_inactivity: false,
      completed: s.events.filter((e) => e.category === 'flight').length,
      pause_reason: s.carOnRunway ? 'Runway is obstructed' : '',
      next_seconds: s.autoEnabled ? 12 : null,
    },
    fuel_demo: {
      mode: s.fuelMode,
      phase: s.fuelMode === 'off' ? 'idle' : 'ready',
      detail: 'Test Mode active · simulated telemetry',
      manual_locked: false,
      manual_block_reason: '',
      can_retry: false,
      can_clear: false,
      can_refill: total < 3600,
      auto_refill: s.autoRefill,
      refill_locked: false,
      refill_seconds: null,
    },
    terminal_monitor: {
      camera: 'Test Camera',
      online: true,
      motion_enabled: true,
      motion_fresh: true,
      terminals: [
        {
          zone: 1,
          camera_zone_id: 1,
          name: 'Terminal 1',
          aircraft: 'airplane_001',
          position: s.positions.airplane_001,
          authorized: true,
          moving: false,
        },
        {
          zone: 2,
          camera_zone_id: 2,
          name: 'Terminal 4',
          aircraft: 'airplane_002',
          position: s.positions.airplane_002,
          authorized: true,
          moving: false,
        },
      ],
      alerts: [...s.alerts],
    },
    server_time_ms: Date.now(),
  };
}

export function getSimEvents(category?: string | null, limit = 100): HistoryEvent[] {
  const s = getSimStore();
  const filtered = category ? s.events.filter((e) => e.category === category) : s.events;
  return filtered.slice().reverse().slice(0, limit);
}

export function handleSimRequest(path: string, method: string, body: Record<string, unknown>) {
  const s = getSimStore();
  const nowIso = new Date().toISOString();

  if (method === 'DELETE' && path === 'history') {
    s.events = [];
    return { status: 200, data: { cleared: true } };
  }

  if (method === 'POST' && path === 'terminal-alerts') {
    const id = Number(body.id);
    const alert = s.alerts.find((a) => a.id === id);
    if (alert) alert.acknowledged = Math.floor(Date.now() / 1000);
    return { status: 200, data: { ok: true } };
  }

  if (method === 'POST' && path === 'aircraft-auto') {
    if (typeof body.enabled === 'boolean') s.autoEnabled = body.enabled;
    if (typeof body.idle_stop_enabled === 'boolean') s.idleStopEnabled = body.idle_stop_enabled;
    return { status: 200, data: getSimState().aircraft_auto };
  }

  if (method === 'POST' && path === 'aircraft-auto/activity') {
    return { status: 200, data: { ok: true } };
  }

  if (method === 'POST' && path === 'fuel-demo') {
    if (body.action === 'mode' && (body.mode === 'off' || body.mode === 'timed' || body.mode === 'takeoff')) {
      s.fuelMode = body.mode;
    } else if (body.action === 'auto_refill' && typeof body.enabled === 'boolean') {
      s.autoRefill = body.enabled;
    } else if (body.action === 'refill') {
      s.silos = [900, 900, 900, 900];
      s.events.push({
        id: s.nextEventId++,
        timestamp: nowIso,
        category: 'fuel',
        type: 'filled',
        silo: 4,
        before_litres: 300,
        after_litres: 900,
        amount_litres: 600,
        total_remaining_litres: 3600,
      });
    }
    return { status: 200, data: getSimState().fuel_demo };
  }

  if (method === 'POST' && path === 'simulate-movement') {
    const aircraft = Math.random() < 0.5 ? 'airplane_001' : 'airplane_002';
    const isParked = s.positions[aircraft] === 'parked';
    s.positions[aircraft] = isParked ? 'departed' : 'parked';
    const cid = String(body.command_id || `sim-${Date.now()}`);
    if (isParked) {
      s.flights = s.flights.filter((f) => f.aircraft_id !== aircraft);
    } else {
      s.flights.push({
        id: `sim-${cid.slice(0, 6)}`,
        name: aircraft === 'airplane_001' ? 'Airplane 001' : 'Airplane 002',
        landed: nowIso,
        departed: null,
        aircraft_id: aircraft,
      });
    }
    s.alerts.unshift({
      id: s.nextAlertId++,
      camera: aircraft === 'airplane_001' ? 'Terminal 1' : 'Terminal 4',
      zone: aircraft === 'airplane_001' ? 1 : 2,
      terminal: aircraft === 'airplane_001' ? 'Terminal 1' : 'Terminal 4',
      aircraft,
      kind: isParked ? 'takeoff' : 'landing',
      simulated: 1,
      started: Math.floor(Date.now() / 1000),
      ended: null,
      acknowledged: null,
    });
    s.events.push({
      id: s.nextEventId++,
      timestamp: nowIso,
      category: 'flight',
      type: isParked ? 'takeoff' : 'land',
      aircraft_id: aircraft,
      aircraft_name: aircraft === 'airplane_001' ? 'Airplane 001' : 'Airplane 002',
      turnaround_ms: isParked ? 180_000 : undefined,
    });
    s.commands.set(cid, { status: 'applied' });
    return {
      status: 200,
      data: { command_id: cid, status: 'applied', aircraft_id: aircraft, action: isParked ? 'takeoff' : 'land' },
    };
  }

  if (method === 'POST' && path === 'commands') {
    const cid = String(body.command_id || `sim-${Date.now()}`);
    const action = String(body.action || '');
    if (action === 'set_fuel') {
      const silo = Number(body.silo);
      const litres = Number(body.litres);
      const before = s.silos[silo - 1] ?? 0;
      s.silos[silo - 1] = litres;
      const total = s.silos.reduce((sum, v) => sum + v, 0);
      if (litres !== before) {
        s.events.push({
          id: s.nextEventId++,
          timestamp: nowIso,
          category: 'fuel',
          type: litres > before ? 'filled' : 'used',
          silo,
          before_litres: before,
          after_litres: litres,
          amount_litres: Math.abs(litres - before),
          total_remaining_litres: total,
        });
      }
    } else if (action === 'set_car_position') {
      s.carOnRunway = body.position === 'on_runway';
      s.events.push({
        id: s.nextEventId++,
        timestamp: nowIso,
        category: 'runway',
        type: s.carOnRunway ? 'obstructed' : 'clear',
      });
    } else if (action === 'set_car_2_position') {
      s.car2OnRunway = body.position === 'on_runway';
    } else if (action === 'set_person_position') {
      s.personOnRunway = body.position === 'on_runway';
    } else if (action === 'land') {
      const aid = String(body.aircraft_id || 'airplane_001');
      s.positions[aid] = 'parked';
      s.flights = s.flights.filter((f) => f.aircraft_id !== aid);
      s.flights.push({
        id: String(body.flight_id || `sim-${Date.now()}`),
        name: aid === 'airplane_001' ? 'Airplane 001' : 'Airplane 002',
        landed: nowIso,
        departed: null,
        aircraft_id: aid,
      });
      s.events.push({
        id: s.nextEventId++,
        timestamp: nowIso,
        category: 'flight',
        type: 'land',
        aircraft_id: aid,
        aircraft_name: aid === 'airplane_001' ? 'Airplane 001' : 'Airplane 002',
      });
    } else if (action === 'takeoff') {
      const aid = String(body.aircraft_id || 'airplane_001');
      const flt = s.flights.find((f) => f.aircraft_id === aid);
      const turnaround = flt ? Math.max(1000, Date.now() - Date.parse(flt.landed)) : 120_000;
      s.positions[aid] = 'departed';
      s.flights = s.flights.filter((f) => f.aircraft_id !== aid);
      s.events.push({
        id: s.nextEventId++,
        timestamp: nowIso,
        category: 'flight',
        type: 'takeoff',
        aircraft_id: aid,
        aircraft_name: aid === 'airplane_001' ? 'Airplane 001' : 'Airplane 002',
        turnaround_ms: turnaround,
      });
    }
    s.commands.set(cid, { status: 'applied' });
    return { status: 202, data: { command_id: cid, status: 'applied' } };
  }

  if (method === 'GET' && path.startsWith('commands/')) {
    const cid = path.slice('commands/'.length);
    return { status: 200, data: { command_id: cid, ...(s.commands.get(cid) || { status: 'applied' }) } };
  }

  return { status: 200, data: { ok: true } };
}

