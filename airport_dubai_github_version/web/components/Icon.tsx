import React from 'react';

const ICON_PATHS: Record<string, string> = {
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
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  droplet: '<path d="M12 2.8c-3.4 4.3-6 7.6-6 10.9a6 6 0 0 0 12 0c0-3.3-2.6-6.6-6-10.9z"/><path d="M9.6 14.4a2.4 2.4 0 0 0 2.4 2.4"/>',
  thermometer: '<path d="M14 14.8V5.5a2 2 0 1 0-4 0v9.3a4 4 0 1 0 4 0z"/><line x1="12" y1="9.5" x2="12" y2="15"/>',
  battery: '<rect x="2.8" y="7" width="16.4" height="10" rx="2"/><line x1="21.2" y1="10.2" x2="21.2" y2="13.8"/><rect x="5.4" y="9.5" width="6.2" height="5" rx="0.8" fill="currentColor" stroke="none"/>',
  wifi: '<path d="M2.5 9.2a14 14 0 0 1 19 0"/><path d="M5.8 12.8a9.5 9.5 0 0 1 12.4 0"/><path d="M9.2 16.3a5 5 0 0 1 5.6 0"/><circle cx="12" cy="19.3" r="1.1" fill="currentColor" stroke="none"/>',
};

export const ICON_MAP: Record<string, string> = {
  silo_1: 'tank',
  silo_2: 'tank',
  silo_3: 'tank',
  silo_4: 'tank',
  all_tanks: 'tank',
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
  fuel_graph: 'fuel_graph',
  fuel_demo: 'fuel_consumption',
  fuel_graph_1: 'fuel_graph',
  fuel_graph_2: 'fuel_graph',
  fuel_graph_3: 'fuel_graph',
  fuel_graph_4: 'fuel_graph',
  aircraft_movements: 'fuel_graph',
  event_log: 'turnaround',
  unauthorized_alert: 'alert',
  runway_monitor: 'runway',
  runway_map: 'runway',
  aircraft_control: 'aircraft',
};

export function Icon({ name }: { name: string }) {
  const path = ICON_PATHS[name] || ICON_PATHS.signal;
  return (
    <svg
      className="ui-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: path }}
    />
  );
}

export function IconBadge({ name }: { name: string }) {
  return (
    <span className="icon-badge" aria-hidden="true">
      <Icon name={name} />
    </span>
  );
}

