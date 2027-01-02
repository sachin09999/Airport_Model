export interface ActiveOperation {
  command_id: string;
  resource: string;
  status: string;
  detail?: string;
}

export interface FlightRecord {
  id: string;
  name: string;
  landed: string;
  departed: string | null;
  aircraft_id?: string;
}

export interface TerminalAlert {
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
}

export interface TerminalSlot {
  zone: number;
  camera_zone_id: number | null;
  name: string;
  aircraft: string;
  position: string;
  authorized: boolean;
  moving: boolean;
}

export interface ReviewItem {
  id: string;
  resource: string;
  target: string | number;
  actual: string | number | null;
  detail: string | null;
  action: string;
  sent: number;
}

export interface FuelDemoState {
  mode: 'off' | 'timed' | 'takeoff';
  phase: string;
  detail: string;
  manual_locked: boolean;
  manual_block_reason?: string;
  can_retry: boolean;
  can_clear: boolean;
  can_refill: boolean;
  auto_refill: boolean;
  refill_locked: boolean;
  refill_seconds: number | null;
}

export interface AircraftAutoState {
  enabled: boolean;
  interval_seconds: number;
  idle_stop_enabled: boolean;
  idle_timeout_seconds: number;
  stopped_for_inactivity: boolean;
  completed: number;
  pause_reason: string;
  next_seconds: number | null;
}

export interface SiloMeta {
  fuel_type?: string;
  temperature_c?: number | null;
  battery_pct?: number | null;
  online?: boolean;
}

export interface DeviceReading {
  car_position?: 'on_runway' | 'off_runway';
  car_2_position?: 'on_runway' | 'off_runway';
  person_position?: 'on_runway' | 'off_runway';
  aircraft_position?: 'parked' | 'departed';
  aircraft_positions?: Record<string, 'parked' | 'departed'>;
  silo_litres?: number[];
  silo_meta?: SiloMeta[];
  boot_id?: string;
  seq?: number;
  uptime_ms?: number;
  concurrent_operations?: boolean;
  active_operations?: ActiveOperation[];
}

export interface AirportState {
  esp32_online: boolean;
  esp32_broker: string | null;
  mqtt_connected: boolean;
  device: DeviceReading | null;
  total_litres: number | null;
  low_fuel: boolean | null;
  runway: 'clear' | 'obstructed' | 'unknown';
  runway_block_reason: string;
  landing_allowed: boolean;
  takeoff_allowed: boolean;
  takeoff_block_reason: string;
  takeoff_wait_ms: number;
  flight: FlightRecord | null;
  flights: FlightRecord[];
  active_operations: ActiveOperation[];
  concurrent_operations: boolean;
  reviews: ReviewItem[];
  aircraft_auto: AircraftAutoState;
  fuel_demo: FuelDemoState;
  terminal_monitor: {
    camera: string;
    online: boolean;
    motion_enabled: boolean;
    motion_fresh: boolean;
    terminals: TerminalSlot[];
    alerts: TerminalAlert[];
  };
  server_time_ms: number;
}

export interface HistoryEvent {
  id: number;
  timestamp: string;
  category: 'flight' | 'fuel' | 'runway' | 'review';
  type: string;
  aircraft_id?: string;
  aircraft_name?: string;
  flight_id?: string;
  turnaround_ms?: number | null;
  silo?: number;
  before_litres?: number;
  after_litres?: number;
  amount_litres?: number;
  total_remaining_litres?: number;
}

export const API_BASE = '/airport_dubai/api/v1';
export const LITRES_PER_LEVEL = 300;
export const LOW_FUEL_LIMIT = 1500;
export const LEVELS = ['Empty', 'Low', 'Medium', 'Full'] as const;

export const AIRCRAFT_NAMES: Record<string, string> = {
  airplane_001: 'Airplane 001',
  airplane_002: 'Airplane 002',
};

export const FUEL_PHASES: Record<string, string> = {
  idle: 'Manual fuel controls available',
  ready: 'Waiting for a confirmed takeoff',
  refill_wait: 'Waiting to refill',
  draining: 'Draining tanks',
  filling: 'Refilling tanks',
  refilling: 'Refilling tanks',
  hold_empty: 'Tanks empty · refill cycle starts shortly',
  hold_full: 'Tanks full · drain cycle starts shortly',
  awaiting_takeoff: 'Waiting for departure confirmation',
  deducting: 'Applying the 667 gal departure charge',
  offline: 'Paused · waiting for live ESP32 telemetry',
  review: 'Fuel operation needs review',
  error: 'Fuel operation paused',
};

export const MONITORS: Record<string, string> = {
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
  connection_status: 'ESP32 connection status',
};

export const CONTROLS: Record<string, string> = {
  aircraft: 'Aircraft takeoff and landing',
  car: 'Vehicle movement',
  car_2: 'Car 2 movement',
  person: 'Person movement',
  silo_1: 'Silo 1 fuel control',
  silo_2: 'Silo 2 fuel control',
  silo_3: 'Silo 3 fuel control',
  silo_4: 'Silo 4 fuel control',
  refuel: 'Aircraft refuelling (unavailable)',
};

export const WIDGETS: Record<string, string> = {
  silo_1: 'Tank 1',
  silo_2: 'Tank 2',
  silo_3: 'Tank 3',
  silo_4: 'Tank 4',
  all_tanks: 'All Fuel Tanks',
  airplane_001: 'Airplane 1',
  airplane_002: 'Airplane 2',
  car: 'Runway car',
  car_2: 'Car 2',
  person: 'Person',
  turnaround_time: 'Aircraft turnaround',
  fuel_graph: 'Fuel remaining history',
  fuel_demo: 'Fuel Simulator',
  fuel_graph_1: 'Tank 1 · Fuel History',
  fuel_graph_2: 'Tank 2 · Fuel History',
  fuel_graph_3: 'Tank 3 · Fuel History',
  fuel_graph_4: 'Tank 4 · Fuel History',
  aircraft_movements: 'Aircraft Movements',
  event_log: 'Event Log',
  unauthorized_alert: 'Unauthorized Flight Detection',
  runway_monitor: 'Runway Obstruction',
  runway_map: 'Runway Monitor',
  aircraft_control: 'Aircraft Control',
};

export const TANK_CAPACITY_GAL = 1000;
export const DEFAULT_FUEL_TYPE = 'Biodiesel B20 (20%)';
export const DEFAULT_TANK_TEMP_C = 10;
export const DEFAULT_TANK_BATTERY_PCT = 50;

export function toGallons(litres: number): number {
  // Scales 0..900 L hardware range cleanly to 0..1000 gal tank capacity
  return Math.round((litres / 900) * TANK_CAPACITY_GAL);
}

export function formatGal(litres: number): string {
  return `${toGallons(litres).toLocaleString('en-US')} gal`;
}

export function uid(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function apiCall<T = unknown>(
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET',
  body?: unknown
): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    cache: 'no-store',
    signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(5000) : undefined,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new Error(`Unexpected response from backend (HTTP ${res.status})`);
  }
  if (!res.ok) {
    const err = (data as { error?: string })?.error || res.statusText;
    throw new Error(err);
  }
  return data as T;
}

export function formatStamp(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
}

export function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`;
}

export function shownBlockReason(reason?: string | null): string {
  return /^Runway vehicle must be off the runway/i.test(reason || '') ? 'Runway obstructed' : reason || '';
}

export function shownTakeoffReason(state?: AirportState | null): string {
  const reason = state?.takeoff_block_reason || '';
  return /^Waiting for the previous departure and its fuel deduction/i.test(reason) ? '' : shownBlockReason(reason);
}

export function mapPosition(state: AirportState | null, id: string): string {
  const model = state?.device;
  return model?.aircraft_positions?.[id] || (id === 'airplane_001' ? model?.aircraft_position : null) || 'unknown';
}

export function flightFor(state: AirportState | null, id: string): FlightRecord | undefined {
  const flights = state?.flights || (state?.flight ? [state.flight] : []);
  return flights.find((f) => (f.aircraft_id || 'airplane_001') === id);
}

