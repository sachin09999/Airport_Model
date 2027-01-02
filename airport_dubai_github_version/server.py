"""Airport model API. Run one instance per model."""
import base64
import copy
import json
import math
import secrets
import terminal_monitor
import os
import re
import socket
import sqlite3
import ssl
import threading
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from terminal_monitor import AUTHORISED_TRAILING_SECONDS, CAMERA_FRESH_SECONDS
from urllib.parse import parse_qs, urlsplit

BASE = "/airport_dubai/api/v1"
TOPIC = "airport_dubai/model01/esp32"
CAMERA_TOPIC = "airport_dubai/model01/amb82/runway"
monitor = terminal_monitor.Monitor()
CAMERA_BASE = CAMERA_TOPIC.rsplit("/",1)[0] + "/"
BRIDGE_SOURCES = ("local", "cloud")
TAKEOFF_HOLD_SECONDS = 5
DEPARTURE_FUEL_LITRES = 600
LOW_FUEL_LITRES = 1500
FUEL_TANK_PAUSE_SECONDS = 5
FUEL_HOLD_SECONDS = 10
AIRCRAFT = {"airplane_001": "Airplane 001", "airplane_002": "Airplane 002"}
DB = Path(os.getenv("AIRPORT_DB", Path(__file__).with_name("airport.sqlite3")))
lock = threading.RLock()
mqtt_client = None
local_mqtt_client = None
connected = False
last_device = 0.0
device_broker = None
device = None
identifier = re.compile(r"[A-Za-z0-9_.-]{1,80}\Z")


@dataclass
class FuelDemo:
    auto_refill: bool = False
    refill_locked: bool = False
    mode: str = "off"
    phase: str = "idle"
    due: float = 0
    step_id: str | None = None
    detail: str = ""


fuel_demo = FuelDemo()
AUTO_INTERVAL = 16
# Uncompleted commands: a command with no acknowledgement becomes "unconfirmed"
# after 25 s. The backend then settles it from live ESP32 telemetry on its own:
# as soon as the reported position or tank level matches the target it is marked
# completed, and once UNCONFIRMED_GIVE_UP_SECONDS have passed since dispatch with the
# model still elsewhere it is marked not completed, which releases every lock.
UNCONFIRMED_GIVE_UP_SECONDS = 60
# Servo travel time for a landing or takeoff on the ESP32 (MOVE_TIME_MS).
MOVE_SECONDS = 6
AUTO_MAX_UNCOMPLETED = 3
AUTO_IDLE_SECONDS = 10 * 60
INCIDENT_PERCENT = 20


@dataclass
class AircraftAuto:
    enabled: bool = False
    due: float = 0
    completed: int = 0
    pending: str | None = None
    fault: str = ""
    last_reason: str = ""
    restart_timer: bool = False
    next_incident: bool | None = None
    idle_stop_enabled: bool = True
    last_activity: float = 0
    stopped_for_inactivity: bool = False
    uncompleted: int = 0
    runway_unknown_since: float | None = None


air_auto = AircraftAuto()


# Persist epoch seconds, but advance them from a monotonic source within a run.
def clock():
    return epoch + (time.monotonic() - origin)


epoch, origin = time.time(), time.monotonic()


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


@contextmanager
def database():
    with lock:
        db = sqlite3.connect(DB)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()


def initialize():
    global epoch, origin
    epoch, origin = time.time(), time.monotonic()
    with database() as db:
        terminal_monitor.initialize(db)
        db.executescript("""
        CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY, body TEXT, status TEXT, detail TEXT, created REAL);
        CREATE TABLE IF NOT EXISTS dispatch(
            id TEXT PRIMARY KEY, baseline INTEGER, nonce TEXT, sent REAL, resolved TEXT
        );
        CREATE INDEX IF NOT EXISTS commands_status_created ON commands(status,created);
        CREATE TABLE IF NOT EXISTS departure_fuel(
            departure_id TEXT PRIMARY KEY, remaining INTEGER NOT NULL, step_id TEXT
        );
        CREATE TABLE IF NOT EXISTS flights(id TEXT PRIMARY KEY, name TEXT, landed TEXT, departed TEXT);
        CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, category TEXT, at TEXT, body TEXT);
        CREATE INDEX IF NOT EXISTS events_category ON events(category,id);
        CREATE TABLE IF NOT EXISTS observations(id TEXT PRIMARY KEY, received REAL, status TEXT, stamp REAL);
        CREATE INDEX IF NOT EXISTS observations_received ON observations(received DESC);
        CREATE INDEX IF NOT EXISTS observations_status_received ON observations(status,received DESC);
        """)
        idle_stop = db.execute("SELECT value FROM metadata WHERE key='aircraft_idle_stop'").fetchone()
        air_auto.idle_stop_enabled = idle_stop is None or idle_stop["value"] == "1"
        if db.execute("SELECT 1 FROM metadata WHERE key='refill_incomplete'").fetchone():
            fuel_demo.refill_locked = True
            fuel_demo.phase = "error"
            fuel_demo.detail = "Interrupted refill. Check the tanks and retry."
        cancel_aircraft_queue(db, "Backend restarted. Request the movement again.")
        columns = {row["name"] for row in db.execute("PRAGMA table_info(flights)")}
        if "aircraft_id" not in columns:
            db.execute("ALTER TABLE flights ADD COLUMN aircraft_id TEXT NOT NULL DEFAULT 'airplane_001'")
        db.execute("CREATE INDEX IF NOT EXISTS flights_aircraft ON flights(aircraft_id,departed)")
        db.execute("CREATE UNIQUE INDEX IF NOT EXISTS single_open_flight ON flights(aircraft_id) WHERE departed IS NULL")
        # Legacy history has no dispatch proof. Never apply old cached replies to it.
        db.execute("""INSERT OR IGNORE INTO dispatch(id,sent)
                      SELECT id,created FROM commands WHERE status='pending' OR id IN
                      (SELECT departure_id FROM departure_fuel UNION SELECT step_id FROM departure_fuel)""")
        db.execute("UPDATE commands SET status='unconfirmed',detail='Restart during dispatch' WHERE status='pending'")
        # Unconfirmed commands with no dispatch proof can never be acknowledged. Close them.
        db.execute("""UPDATE commands SET status='error',detail='Closed: no dispatch record'
                      WHERE status='unconfirmed' AND id NOT IN (SELECT id FROM dispatch)""")
        db.execute("DELETE FROM observations WHERE received < ? OR received > ?", (clock()-86400, clock()))
        if not db.execute("SELECT 1 FROM metadata WHERE key='reversed_tanks_v1'").fetchone():
            for row in db.execute("SELECT id,body FROM commands").fetchall():
                body=json.loads(row['body'])
                if body.get('action')=='set_fuel':
                    body['silo']=5-body['silo']
                    db.execute("UPDATE commands SET body=? WHERE id=?",(json.dumps(body,sort_keys=True),row['id']))
            for row in db.execute("SELECT id,body FROM events WHERE category='fuel'").fetchall():
                body=json.loads(row['body']);body['silo']=5-body['silo']
                db.execute("UPDATE events SET body=? WHERE id=?",(json.dumps(body),row['id']))
            db.execute("INSERT INTO metadata VALUES('reversed_tanks_v1','1')")
        if not db.execute("SELECT 1 FROM metadata WHERE key='last_device_snapshot'").fetchone():
            restore_device_history(db)


def save_device_snapshot(db, readings, total):
    snapshot = dict(device=readings, total_litres=total)
    db.execute("""
        INSERT INTO metadata VALUES('last_device_snapshot', ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE metadata.value<>excluded.value
    """, (json.dumps(snapshot, sort_keys=True),))


def restore_device_history(db):
    levels = [None] * 4
    total = None
    for silo in range(1, 5):
        row = db.execute("""
            SELECT body FROM events
            WHERE category='fuel' AND json_extract(body, '$.silo')=?
            ORDER BY id DESC LIMIT 1
        """, (silo,)).fetchone()
        if row:
            levels[silo - 1] = json.loads(row["body"])["after_litres"]
    row = db.execute("""
        SELECT json_extract(body, '$.total_remaining_litres') AS total FROM events
        WHERE category='fuel' AND json_type(body, '$.total_remaining_litres')='integer'
        ORDER BY id DESC LIMIT 1
    """).fetchone()
    if row:
        total = row["total"]
    car = db.execute("""
        SELECT json_extract(body, '$.position') AS position FROM commands
        WHERE status='applied' AND json_extract(body, '$.action')='set_car_position'
        ORDER BY created DESC, rowid DESC LIMIT 1
    """).fetchone()
    positions = {}
    for aircraft_id in AIRCRAFT:
        row = db.execute("""
            SELECT departed FROM flights WHERE aircraft_id=?
            ORDER BY landed DESC, rowid DESC LIMIT 1
        """, (aircraft_id,)).fetchone()
        if row:
            positions[aircraft_id] = "departed" if row["departed"] else "parked"
    auxiliary = {}
    for name in ("car_2", "person"):
        row = db.execute("""SELECT json_extract(body, '$.position') AS position FROM commands
            WHERE status='applied' AND json_extract(body, '$.action')=?
            ORDER BY created DESC, rowid DESC LIMIT 1""", (f"set_{name}_position",)).fetchone()
        auxiliary[f"{name}_position"] = row["position"] if row else None
    if any(level is not None for level in levels) or total is not None or car or positions or any(auxiliary.values()):
        save_device_snapshot(db, dict(silo_litres=levels, car_position=car["position"] if car else None,
                                     aircraft_position=positions.get("airplane_001"),
                                     aircraft_positions=positions, **auxiliary), total)


def event(db, category, body, at):
    db.execute("INSERT INTO events(category,at,body) VALUES(?,?,?)", (category, at, json.dumps(body)))


def check_id(value):
    if not isinstance(value, str) or not identifier.fullmatch(value):
        raise ValueError("Invalid or missing identifier")
    return value


def valid_levels(items):
    return isinstance(items, list) and len(items) == 4 and all(type(v) is int and v in (0,300,600,900) for v in items)


def receive_state(data, broker="cloud"):
    global device, last_device, device_broker
    if not valid_levels(data.get("silo_litres")) or data.get("car_position") not in ("on_runway","off_runway") or data.get("aircraft_position") not in ("parked","departed"):
        return
    with lock:
        if broker == "cloud" and device_broker == "local" and time.monotonic() - last_device <= 5:
            return
        boot=data.get("boot_id")
        if boot is not None:
            if (not isinstance(boot,str) or not identifier.fullmatch(boot) or
                    any(type(data.get(k)) is not int or not 0<=data[k]<=0xffffffff for k in ("seq","uptime_ms"))):
                return
            if device and device.get("boot_id")==boot and not 0 < (data["seq"]-device["seq"])%2**32 < 2**31:
                return
            if device and boot in device.get("retired",[]):
                return
        elif device and device.get("boot_id"):
            return
        positions = data.get("aircraft_positions", {"airplane_001": data["aircraft_position"]})
        if not isinstance(positions, dict) or set(positions) not in ({"airplane_001"}, set(AIRCRAFT)) or any(p not in ("parked","departed") for p in positions.values()):
            return
        if positions.get("airplane_001")!=data["aircraft_position"]:
            return
        operations=[]
        if data.get("concurrent_operations") is True:
            raw=data.get("active_operations")
            if not isinstance(raw,list) or len(raw)>9:return
            seen=set()
            for op in raw:
                if not isinstance(op,dict):return
                resource=op.get("resource")
                if resource not in RESOURCES or resource in seen:return
                seen.add(resource)
                try: cid=check_id(op.get("command_id"))
                except ValueError:return
                operations.append(dict(resource=reverse_resource(resource),command_id=cid,status="running"))
        readings = {k:data[k] for k in ("car_position","aircraft_position")}
        for name in ("car_2", "person"):
            key=f"{name}_position"
            if key in data:
                if data[key] not in ("on_runway", "off_runway"):return
                readings[key]=data[key]
        readings["silo_litres"] = list(reversed(data["silo_litres"]))
        readings["aircraft_positions"] = dict(positions)
        with database() as db:
            save_device_snapshot(db, readings, sum(readings["silo_litres"]))

        retired=list((device or {}).get("retired",[]))
        if device and device.get("boot_id") and boot!=device["boot_id"]:
            retired.append(device["boot_id"])
        device = dict(readings, boot_id=boot, seq=data.get("seq",0), uptime_ms=data.get("uptime_ms"),
                      retired=retired[-32:], concurrent_operations=data.get("concurrent_operations") is True,
                      active_operations=operations)
        last_device = time.monotonic()
        device_broker = broker
        with database() as db:
            check_refill_threshold(db)
            advance_aircraft_queue(db)


def acknowledge(data):
    with database() as db:
        apply_ack(db,data)


def apply_ack(db,data,at=None):
    row = db.execute("SELECT * FROM commands WHERE id=?", (check_id(data.get("command_id")),)).fetchone()
    if not row or row["status"] not in ("pending","unconfirmed"):
        return
    proof=db.execute("SELECT * FROM dispatch WHERE id=?", (row["id"],)).fetchone()
    if not proof or (proof["nonce"] and data.get("nonce")!=proof["nonce"]):
        return
    cmd = json.loads(row["body"])
    at = at or now()
    newer_state=bool(device and device.get("boot_id") and device["boot_id"]==data.get("boot_id")
                     and type(data.get("seq")) is int and 0<(device["seq"]-data["seq"])%2**32<2**31)
    if (proof["nonce"] and device and data.get("boot_id") and
            data["boot_id"]!=device.get("boot_id") and data.get("status")=="applied"):
        db.execute("UPDATE commands SET status='unconfirmed',detail='Controller restarted. Verify position.' WHERE id=?", (row["id"],))
        return
    if data.get("status") == "error":
        reason=str(data.get("reason","Device error"))[:160]
        uncertain=data.get("uncertain") or reason.startswith("Movement completed")
        db.execute("UPDATE commands SET status=?,detail=? WHERE id=?", ("unconfirmed" if uncertain else "error",reason,row["id"]))
        if air_auto.pending == row["id"]:
            air_auto.pending = None
            monitor.expected_incident = None
            air_auto.fault = "Movement failed. Check the model and restart Auto."
        if cmd["action"] in ("land","takeoff"):
            cancel_aircraft_queue(db, "Previous aircraft command failed. Check model position.")
        return
    if data.get("status") != "applied":
        return
    action = cmd["action"]
    if action == "set_fuel":
        before = data.get("before_litres")
        raw_levels = data.get("silo_litres")
        levels = list(reversed(raw_levels)) if valid_levels(raw_levels) else None
        if not valid_levels(levels) or type(before) is not int or before not in (0,300,600,900) or levels[cmd["silo"]-1]!=cmd["litres"]:
            return
        change = cmd["litres"]-before
        deduction = db.execute("SELECT remaining FROM departure_fuel WHERE step_id=?", (row["id"],)).fetchone()
        if deduction and (proof["baseline"] != before or not 0 < -change <= deduction["remaining"]):
            db.execute("UPDATE commands SET status='error',detail='Unexpected fuel delta. Check readings before retry.' WHERE id=?", (row["id"],))
            return
        if device and not newer_state:
            device["silo_litres"][cmd["silo"]-1]=cmd["litres"]
        if change:
            event(db,"fuel",dict(type="filled" if change>0 else "used",silo=cmd["silo"],before_litres=before,after_litres=cmd["litres"],amount_litres=abs(change),total_remaining_litres=sum(levels),low_fuel=sum(levels)<=LOW_FUEL_LITRES),at)
    elif action in ("land","takeoff"):
        fid = cmd["flight_id"]
        duration = None
        aircraft=cmd.get("aircraft_id","airplane_001")
        if action=="land":
            if db.execute("SELECT 1 FROM flights WHERE id=? OR (aircraft_id=? AND departed IS NULL)",(fid,aircraft)).fetchone():
                db.execute("UPDATE commands SET status='error',detail='Superseded landing' WHERE id=?",(row["id"],))
                return
            db.execute("INSERT INTO flights(id,name,landed,departed,aircraft_id) VALUES(?,?,?,NULL,?)",(fid,AIRCRAFT[cmd.get("aircraft_id","airplane_001")],at,cmd.get("aircraft_id","airplane_001")))
        else:
            flight = db.execute("SELECT landed FROM flights WHERE id=? AND departed IS NULL",(fid,)).fetchone()
            if not flight:
                return
            duration = max(0,round((datetime.fromisoformat(at)-datetime.fromisoformat(flight["landed"])).total_seconds()*1000))
            db.execute("UPDATE flights SET departed=? WHERE id=?",(at,fid))
        monitor.trailing[aircraft]=time.monotonic()+AUTHORISED_TRAILING_SECONDS
        if device and not newer_state:
            device["aircraft_positions"][aircraft]="parked" if action=="land" else "departed"
            if aircraft=="airplane_001":
                device["aircraft_position"]=device["aircraft_positions"][aircraft]
        if row["id"] == air_auto.pending:
            air_auto.completed += 1
            air_auto.pending = None
            if monitor.expected_incident:
                monitor.expected_incident["until"] = time.monotonic() + 3
        if cmd.get("movement_demo"):
            monitor.confirm_simulation(db, cmd["aircraft_id"], action)
        event(db,"flight",dict(type=action,flight_id=fid,aircraft_id=cmd.get("aircraft_id","airplane_001"),turnaround_ms=duration),at)
    elif action=="set_car_position" and device and not newer_state:
        device["car_position"]=cmd["position"]
    elif action in ("set_car_2_position", "set_person_position") and device and not newer_state:
        device[action[4:]]=cmd["position"]
    if device and not newer_state:
        device.setdefault("awaiting_state",{})[command_resource(cmd)] = row["id"]
        if data.get("boot_id")==device.get("boot_id") and type(data.get("seq")) is int:
            if 0<(data["seq"]-device.get("seq",0))%2**32<2**31:
                device["seq"]=data["seq"]
    db.execute("UPDATE commands SET status='applied' WHERE id=?",(row["id"],))
    if action in ("land","takeoff"):
        advance_aircraft_queue(db)


def terminal_context(db):
    positions = device.get("aircraft_positions", {}) if device_online() else {}
    authorized = {op["resource"] for op in active_operations(db) if op["resource"] in AIRCRAFT and op["status"] in ("pending","running")}
    authorized.update(a for a,t in monitor.trailing.items() if t > time.monotonic())
    return positions, authorized


def record_runway(db, body, *, age=0):
    oid=check_id(body.get("observation_id",uuid.uuid4().hex))
    status=body.get("status")
    if status not in ("clear","obstructed") or terminal_monitor.normalized(body.get("zone_name","Runway")) != "runway":
        raise ValueError("Expected zone Runway and clear or obstructed")
    t=clock()
    stamp=t-age
    if "observed_at" in body:
        instant=datetime.fromisoformat(str(body["observed_at"]).replace("Z","+00:00"))
        if instant.tzinfo is None:
            raise ValueError("observed_at requires timezone")
        stamp=instant.timestamp() + t - time.time()
        if stamp>t+5 or stamp<t-15:
            return 200,{"accepted":False,"reason":"stale or future observation"}
    old=db.execute("SELECT * FROM observations ORDER BY received DESC, rowid DESC LIMIT 1").fetchone()
    if old and stamp<old["stamp"] and (status!="obstructed" or "observed_at" in body):
        return 200,{"accepted":False,"reason":"older observation"}
    inserted=db.execute("INSERT OR IGNORE INTO observations VALUES(?,?,?,?)",(oid,t,status,stamp)).rowcount
    if inserted and db.execute("SELECT last_insert_rowid()").fetchone()[0] % 512 == 0:
        db.execute("DELETE FROM observations WHERE received<?", (t-86400,))
    if inserted and (not old or old["status"]!=status or t-old["received"]>=CAMERA_FRESH_SECONDS):
        event(db,"runway",dict(type=status,zone_name="Runway"),now())
    return 200,{"accepted":bool(inserted)}


def camera_message(topic, data, source, retained):
    channel, _, stream = topic[len(CAMERA_BASE):].partition("/")
    if not channel or stream not in terminal_monitor.STREAMS:
        return
    with database() as db:
        expire_commands(db)
        report = monitor.receive(db, channel, stream, data, source, retained, *terminal_context(db))
        if report:
            status, age, feed, frame = report
            event_key = uuid.uuid5(uuid.NAMESPACE_URL, topic + "/" + data["event_id"])
            oid = "amb82-" + event_key.hex
            _, reply = record_runway(db, dict(zone_name="Runway", status=status,
                                             observation_id=oid), age=age)
            if reply["accepted"]:
                monitor.last_runway = (oid, feed, frame)


def mqtt_start():
    global mqtt_client, local_mqtt_client
    transport = os.getenv("AIRPORT_MQTT_TRANSPORT", "dual")
    if transport not in ("dual", "cloud", "bridge", "local"):
        raise ValueError("AIRPORT_MQTT_TRANSPORT must be dual, cloud, bridge or local")
    if transport == "bridge":
        mqtt_client = mqtt_subscriber(
            "bridge", "127.0.0.1", int(os.getenv("AIRPORT_MOSQUITTO_PORT", "1884")),
            {f"{source}/": source for source in BRIDGE_SOURCES},
        )
    elif transport == "local":
        local_mqtt_client = mqtt_subscriber(
            "local", os.getenv("AIRPORT_MOSQUITTO_HOST", "127.0.0.1"),
            int(os.getenv("AIRPORT_MOSQUITTO_PORT", "1883")), {"": "local"},
        )
        mqtt_client = local_mqtt_client
    else:
        if transport == "dual" and not os.getenv("AIRPORT_LOCAL_PASSWORD"):
            print("AIRPORT_LOCAL_PASSWORD is not set. Continuing with cloud MQTT only.", flush=True)
        elif transport == "dual":
            local_mqtt_client = mqtt_subscriber(
                "local", os.getenv("AIRPORT_MOSQUITTO_HOST", "127.0.0.1"),
                int(os.getenv("AIRPORT_MOSQUITTO_PORT", "1883")), {"": "local"},
            )
        mqtt_client = mqtt_subscriber(
            "cloud", os.environ["MQTT_HOST"],
            8883, {"": "cloud"},
        )
    mqtt_client.loop_start()
    if local_mqtt_client is not None and local_mqtt_client is not mqtt_client:
        local_mqtt_client.loop_start()


def mqtt_subscriber(source, host, port, prefixes):
    import paho.mqtt.client as mqtt
    bridged = source == "bridge"
    client_id = "airport_dubai-backend" if source == "cloud" else f"airport_dubai-backend-{source}"
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=client_id)
    if source == "cloud":
        if not (os.getenv("MQTT_USER") and os.getenv("MQTT_PASSWORD")):
            raise SystemExit("Set MQTT_USER and MQTT_PASSWORD for the cloud broker.")
        client.username_pw_set(os.environ["MQTT_USER"],os.environ["MQTT_PASSWORD"])
        client.tls_set_context(ssl.create_default_context())
    else:
        client.username_pw_set("airport",os.environ["AIRPORT_LOCAL_PASSWORD"])
    client.reconnect_delay_set(2,30)
    # A callback exception must be logged, not end the network loop for good.
    client.suppress_exceptions = True
    def on_connect(c, userdata, flags, reason, props):
        global connected
        if reason.is_failure:
            return
        with lock:
            connected = True
            c.subscribe([
                (prefix + topic, qos)
                for prefix in prefixes
                for topic, qos in ((TOPIC + "/ack", 1), (TOPIC + "/state", 0), (CAMERA_BASE + "+/+", 0))
            ])
    def on_disconnect(*args):
        global connected, last_device, device_broker
        with lock:
            peer = mqtt_client if source == "local" else local_mqtt_client
            connected = peer is not None and peer is not client and peer.is_connected()
            if device_broker in prefixes.values():
                last_device = 0
                device_broker = None
    def on_message(c, userdata, msg):
        try:
            data=json.loads(msg.payload)
            if not isinstance(data,dict):
                return
            prefix = msg.topic.partition("/")[0] + "/" if bridged else ""
            if prefix not in prefixes:
                return
            topic = msg.topic[len(prefix):]
            if topic.startswith(CAMERA_BASE):
                camera_message(topic, data, prefixes[prefix], msg.retain)
            elif msg.retain:
                return
            elif topic == TOPIC+"/ack":
                acknowledge(data)
            elif topic == TOPIC+"/state":
                receive_state(data, prefixes[prefix])
        except (ValueError,sqlite3.Error,TypeError) as exc:
            print("MQTT message rejected:",exc,flush=True)
        except Exception as exc:
            # Never let an unexpected error end paho's network thread.
            print("MQTT message error:",type(exc).__name__,exc,flush=True)
    client.on_connect=on_connect
    client.on_disconnect=on_disconnect
    client.on_message=on_message
    client.connect_async(host, port, keepalive=30)
    return client


class Problem(Exception):
    def __init__(self,status,message):
        self.status=status
        super().__init__(message)


def runway_gate(db):
    t = clock()
    cam = db.execute("SELECT * FROM observations ORDER BY received DESC, rowid DESC LIMIT 1").fetchone()
    obstruction = db.execute("SELECT received FROM observations WHERE status='obstructed' ORDER BY received DESC LIMIT 1").fetchone()
    wait = max(0, math.ceil((obstruction["received"] + TAKEOFF_HOLD_SECONDS - t) * 1000)) if obstruction else 0
    fresh = cam and 0 <= t-cam["received"] < CAMERA_FRESH_SECONDS and -5 <= t-cam["stamp"] < CAMERA_FRESH_SECONDS
    runway = cam["status"] if fresh else "unknown"
    if fresh and cam["id"].startswith("amb82-"):
        runway = monitor.runway_status(cam["id"], CAMERA_FRESH_SECONDS)
    reason = ""
    if device_online() and os.getenv("AIRPORT_REQUIRE_REVISION")=="1" and not device.get("boot_id"):
        reason="Update the ESP32 firmware before moving aircraft"
    elif not device_online():
        reason = "Waiting for live ESP32 telemetry"
    elif device.get("car_position") != "off_runway" or any(
            op["resource"] == "car" for op in active_operations(db)):
        reason = "Runway vehicle must be off the runway and idle"
    elif wait:
        reason = f"Car or truck detected on Runway recently — takeoff available in {math.ceil(wait/1000)} seconds"
    elif runway != "clear":
        reason = "Runway clearance unavailable. Waiting for a fresh clear frame."
    fuel_reason = ""
    if device_online() and sum(device["silo_litres"]) <= DEPARTURE_FUEL_LITRES:
        fuel_reason = "Takeoff blocked · 600 L or less remaining. Refill tanks."
    elif fuel_departure(db):
        fuel_reason = "Waiting for the previous departure and its fuel deduction"
    elif fuel_demo.refill_locked:
        fuel_reason = "Waiting for all four tanks to reach 900 L"
    elif fuel_demo.step_id or any(op["resource"].startswith("tank_") for op in active_operations(db)):
        fuel_reason = "Waiting for the current fuel change"
    return dict(runway=runway, runway_block_reason=reason, landing_allowed=not reason,
                takeoff_allowed=not (reason or fuel_reason),
                takeoff_block_reason=fuel_reason or reason, takeoff_wait_ms=wait)


def device_online():
    return bool(device and connected and last_device and time.monotonic() - last_device <= 5)


def cancel_aircraft_queue(db, reason):
    db.execute("UPDATE commands SET status='error',detail=? WHERE status='queued'", (reason,))


def expire_commands(db):
    cutoff = clock()-25
    if db.execute("""SELECT 1 FROM commands WHERE status IN ('pending','queued') AND created<?
                     AND json_extract(body,'$.action') IN ('land','takeoff')""", (cutoff,)).fetchone():
        cancel_aircraft_queue(db, "Aircraft movement timed out. Check model position.")
    db.execute("UPDATE commands SET status='unconfirmed' WHERE status='pending' AND created<?", (cutoff,))


def fuel_departure(db):
    return db.execute("SELECT * FROM departure_fuel").fetchone()


def reviews(db):
    results=[]
    for row in db.execute("""SELECT c.id,c.body,c.detail,d.baseline,d.sent FROM commands c
                              JOIN dispatch d ON d.id=c.id WHERE c.status='unconfirmed' ORDER BY d.sent"""):
        cmd=json.loads(row["body"])
        resource=command_resource(cmd)
        target=cmd.get("litres",cmd.get("position","parked" if cmd["action"]=="land" else "departed"))
        actual=live_reading(row["id"],resource)
        results.append(dict(id=row["id"],resource=resource,target=target,actual=actual,
                            detail=row["detail"],action=cmd["action"],sent=row["sent"]))
    return results


def live_reading(command_id, resource):
    """The live reading for a resource, or None while the ESP32 may still be moving it."""
    if not device_online():
        return None
    if device.get("concurrent_operations"):
        if any(op["resource"]==resource or op["command_id"]==command_id
               for op in device.get("active_operations",[])):
            return None
    elif device.get("active_operations"):
        return None
    if resource in AIRCRAFT:
        return device["aircraft_positions"].get(resource)
    if resource=="car":
        return device.get("car_position")
    if resource in ("car_2", "person"):
        return device.get(f"{resource}_position")
    return device["silo_litres"][int(resource[-1])-1]


def reconcile(db,body):
    cid=check_id(body.get("command_id"))
    item=next((r for r in reviews(db) if r["id"]==cid),None)
    if not item or item["actual"] is None or body.get("verified") is not True or body.get("actual")!=item["actual"]:
        raise Problem(409,"Verify the current idle controller reading before resolving")
    proof=db.execute("SELECT * FROM dispatch WHERE id=?", (cid,)).fetchone()
    applied=item["actual"]==item["target"]
    if applied and item["action"]=="set_fuel" and proof["baseline"] is None:
        raise Problem(409,"Missing original fuel reading. Review the ledger before proceeding.")
    status=settle_review(db,item,proof,applied,"Operator verified target was not reached")
    if status=="unconfirmed":
        raise Problem(409,"Flight record needs reconciliation")
    event(db,"review",dict(type="reconciled",command_id=cid,result=status),now())
    return 200,dict(status=status)


def estimated_completion(proof):
    """When a move without an acknowledgement most likely finished: dispatch plus travel time."""
    if not proof["sent"]:
        return None
    wall = proof["sent"] + MOVE_SECONDS + (time.time() - clock())
    return datetime.fromtimestamp(min(wall, time.time()), timezone.utc).isoformat(timespec="milliseconds")


def settle_review(db,item,proof,applied,reason):
    ack=dict(command_id=item["id"],nonce=proof["nonce"],status="applied" if applied else "error",
             reason=reason,before_litres=proof["baseline"],silo_litres=device["silo_litres"][::-1])
    # A settled landing or takeoff keeps its likely movement time, not the settle time.
    at=estimated_completion(proof) if applied and item["action"] in ("land","takeoff") else None
    apply_ack(db,ack,at)
    status=fuel_command_result(db,item["id"])["status"]
    if status!="unconfirmed":
        db.execute("UPDATE dispatch SET resolved=? WHERE id=?",
                   (json.dumps(dict(item,at=now(),status=status)),item["id"]))
    return status


def resolve_uncompleted(db):
    """Settle unconfirmed commands from live telemetry so they never block forever."""
    if not device_online():
        return
    for item in reviews(db):
        if item["actual"] is None:
            continue
        proof=db.execute("SELECT * FROM dispatch WHERE id=?", (item["id"],)).fetchone()
        reached=item["actual"]==item["target"]
        if reached and item["action"]=="set_fuel" and proof["baseline"] is None:
            reached=False
        if not reached and clock()-(proof["sent"] or 0)<UNCONFIRMED_GIVE_UP_SECONDS:
            continue
        auto_owned=item["id"]==air_auto.pending
        if auto_owned and not reached:
            # Auto handles a missed movement below instead of stopping on the first one.
            air_auto.pending=None
        reason=f"No acknowledgement. Live reading is {item['actual']}, not {item['target']}."
        status=settle_review(db,item,proof,reached,reason)
        if status=="unconfirmed":
            # The ledger rejected the reading, for example a takeoff with no open flight.
            db.execute("UPDATE commands SET status='error',detail=? WHERE id=?",
                       ("Closed without acknowledgement. Check the model.",item["id"]))
            status="error"
            db.execute("UPDATE dispatch SET resolved=? WHERE id=?",
                       (json.dumps(dict(item,at=now(),status=status)),item["id"]))
        if auto_owned:
            if status=="applied":
                air_auto.uncompleted=0
            elif air_auto.pending==item["id"]:
                air_auto.pending=None
                air_auto.fault="Movement record needs review. Check the model and restart Auto."
            else:
                monitor.expected_incident=None
                air_auto.uncompleted+=1
                if air_auto.uncompleted>=AUTO_MAX_UNCOMPLETED:
                    air_auto.fault=("Aircraft did not move after several commands. "
                                    "Check the model and restart Auto.")
                else:
                    air_auto.due=time.monotonic()+AUTO_INTERVAL
        event(db,"review",dict(type="auto_resolved",command_id=item["id"],resource=item["resource"],
                               action=item["action"],result=status),now())


def fuel_command_result(db, command_id):
    return db.execute("SELECT body,status,detail FROM commands WHERE id=?", (command_id,)).fetchone()


def start_refill(db, delay):
    # Latch across every step, including the gaps between acknowledgements.
    db.execute("INSERT OR REPLACE INTO metadata VALUES('refill_incomplete','1')")
    fuel_demo.refill_locked = True
    fuel_demo.phase = "refill_wait" if delay else "refilling"
    fuel_demo.due = time.monotonic() + delay
    fuel_demo.detail = ""


def check_refill_threshold(db):
    if (fuel_demo.auto_refill and not fuel_demo.refill_locked and device_online()
            and sum(device["silo_litres"]) <= DEPARTURE_FUEL_LITRES):
        start_refill(db, FUEL_HOLD_SECONDS)


def use_takeoff_fuel(db):
    if fuel_demo.mode == "timed" or (fuel_demo.mode != "takeoff" and
            (fuel_demo.step_id or fuel_demo.refill_locked or fuel_departure(db)
             or any(op["resource"].startswith("tank_") or op["resource"] in AIRCRAFT
                    for op in active_operations(db)))):
        raise Problem(409, "Stop timed fuel mode and wait for active operations to finish")
    if fuel_demo.mode != "takeoff":
        fuel_demo.mode = "takeoff"
        fuel_demo.phase = "ready"
        fuel_demo.detail = ""
        fuel_demo.due = 0


def fuel_demo_state(db):
    state = fuel_progress(db)
    waiting = fuel_demo.phase == "refill_wait"
    state.update(auto_refill=fuel_demo.auto_refill, refill_locked=fuel_demo.refill_locked,
                 refill_seconds=max(0, math.ceil(fuel_demo.due-time.monotonic())) if waiting else None)
    if fuel_demo.refill_locked:
        state.update(manual_locked=True, can_refill=False)
        if fuel_demo.phase == "error" and not fuel_departure(db):
            state["can_retry"] = device_online()
    state["manual_block_reason"] = fuel_manual_block_reason(state)
    return state


def fuel_manual_block_reason(state):
    if not state["manual_locked"]:
        return ""
    if air_auto.enabled:
        stop = "Stop Auto and turn off Auto Refill" if state["auto_refill"] else "Stop Auto"
        return f"Aircraft Auto Simulation is using Takeoff fuel mode. {stop}, then set Fuel simulation to Off."
    if state["refill_locked"]:
        return "Wait for the refill to finish before changing tank levels."
    if state["auto_refill"]:
        return "Turn off Auto Refill, then set Fuel simulation to Off to change tank levels."
    if state["mode"] == "timed":
        return "Timed fuel mode is controlling the tanks. Set Fuel simulation to Off to change tank levels."
    if state["mode"] == "takeoff":
        return "Takeoff fuel mode manages fuel deductions. Set Fuel simulation to Off after any deduction finishes."
    return state["detail"] or "Wait for the current fuel operation to finish before changing tank levels."


def fuel_progress(db):
    departure = fuel_departure(db)
    phase, detail = fuel_demo.phase, fuel_demo.detail
    retry = False
    if departure:
        takeoff = fuel_command_result(db, departure["departure_id"])
        step = fuel_command_result(db, departure["step_id"])
        phase = "deducting" if takeoff["status"] == "applied" else "awaiting_takeoff"
        if takeoff["status"] == "unconfirmed" or (step and step["status"] == "unconfirmed"):
            phase = "review"
            detail = "Command unconfirmed. Checking it against live ESP32 telemetry; it settles on its own within a minute."
        elif step and step["status"] == "error":
            phase = "error"
            detail = step["detail"] or "Fuel deduction failed."
            retry = True
    elif fuel_demo.step_id:
        step = fuel_command_result(db, fuel_demo.step_id)
        if step and step["status"] == "unconfirmed":
            return dict(mode=fuel_demo.mode, phase="review",
                        detail="Fuel change unconfirmed. Checking the live tank reading; it settles on its own within a minute.",
                        manual_locked=True, can_retry=False, can_clear=True, can_refill=False)
    busy = bool(departure or fuel_demo.step_id or fuel_demo.phase == "refilling")
    if not device_online() and (busy or fuel_demo.mode != "off") and phase not in ("review", "error"):
        phase = "offline"
    return dict(mode=fuel_demo.mode, phase=phase, detail=detail,
                manual_locked=busy or fuel_demo.mode != "off", can_retry=retry,
                can_clear=False, can_refill=device_online() and not busy and fuel_demo.mode != "timed")


def change_fuel_demo(db, body):
    action = body.get("action")
    departure = fuel_departure(db)
    if action == "auto_refill":
        enabled = body.get("enabled")
        if type(enabled) is not bool:
            raise ValueError("Choose whether to enable auto refill")
        if enabled:
            use_takeoff_fuel(db)
        fuel_demo.auto_refill = enabled
        check_refill_threshold(db)
    elif action == "mode":
        mode = body.get("mode")
        if fuel_demo.refill_locked or (mode != "takeoff" and (air_auto.enabled or fuel_demo.auto_refill)):
            raise Problem(409, "Finish the refill and stop automation before switching fuel modes")
        if mode not in ("off", "timed", "takeoff"):
            raise ValueError("Choose off, timed or takeoff")
        if departure and mode != fuel_demo.mode:
            raise Problem(409, "Wait for the departure and its fuel deduction to settle")
        if mode != fuel_demo.mode or (mode == "off" and fuel_demo.phase == "refilling"):
            fuel_demo.mode = mode
            fuel_demo.phase = {"off": "idle", "timed": "draining", "takeoff": "ready"}[mode]
            fuel_demo.due = 0
            fuel_demo.detail = ""
    elif action == "refill":
        if not fuel_demo_state(db)["can_refill"]:
            raise Problem(409, "Refill is available when the ESP32 is online and fuel automation is idle")
        if any(op["resource"].startswith("tank_") or op["resource"] in AIRCRAFT
               for op in active_operations(db)):
            raise Problem(409, "Wait for the current movement or fuel change before refilling")
        start_refill(db, 0)
    elif action == "retry":
        if not fuel_demo_state(db)["can_retry"]:
            raise Problem(409, "There is no failed fuel deduction to retry")
        if departure:
            db.execute("UPDATE departure_fuel SET step_id=NULL WHERE departure_id=?", (departure["departure_id"],))
        else:
            start_refill(db, 0)
    elif action == "clear":
        if not (device_online() and fuel_demo_state(db)["can_clear"] and
                not any(op["resource"].startswith("tank_") for op in active_operations(db))):
            raise Problem(409, "Wait for live, idle fuel telemetry before clearing the operation")
        fuel_demo.step_id = None
        if fuel_demo.refill_locked:
            fuel_demo.phase = "error"
            fuel_demo.detail = "Check tank readings and retry the refill"
        else:
            fuel_demo.mode = "off"
            fuel_demo.phase = "idle"
            fuel_demo.detail = ""
    else:
        raise ValueError("Unknown fuel demo action")
    return 200, fuel_demo_state(db)


def next_fuel_target(levels, refill, deduction_remaining=None):
    for silo, litres in enumerate(levels, 1):
        if refill and litres < 900:
            return silo, 900
        if not refill and litres > 0:
            return silo, 0 if deduction_remaining is None else max(0, litres - deduction_remaining)
    return None


def matching_fuel_telemetry(step):
    if not device_online():
        return False
    body = json.loads(step["body"])
    return (command_resource(body) not in device.get("awaiting_state",{}) and
            device["silo_litres"][body["silo"] - 1] == body["litres"])


def send_fuel_target(db, target, departure_id=None):
    silo, litres = target
    if any(op["resource"] in AIRCRAFT and op["status"]!="queued" for op in active_operations(db)):
        return False
    if any(not device.get("concurrent_operations") or op["resource"] == f"tank_{silo}"
           for op in active_operations(db)):
        return False
    command_id = uuid.uuid4().hex
    try:
        command(db, dict(command_id=command_id, action="set_fuel", silo=silo, litres=litres),
                automatic=True, departure_id=departure_id)
    except (Problem, OSError) as error:
        if departure_id is None:
            fuel_demo.detail = str(error)
            if not fuel_demo.refill_locked:
                fuel_demo.mode = "off"
            fuel_demo.phase = "error"
        return False
    if departure_id is None:
        fuel_demo.detail = ""
        fuel_demo.step_id = command_id
    return True


def settle_departure_fuel(db, departure):
    departure_id = departure["departure_id"]
    takeoff = fuel_command_result(db, departure_id)
    if takeoff["status"] == "error":
        db.execute("DELETE FROM departure_fuel WHERE departure_id=?", (departure_id,))
        return
    if takeoff["status"] != "applied":
        return
    if departure["step_id"]:
        step = fuel_command_result(db, departure["step_id"])
        if step["status"] != "applied" or not matching_fuel_telemetry(step):
            return
        baseline = db.execute("SELECT baseline FROM dispatch WHERE id=?", (departure["step_id"],)).fetchone()["baseline"]
        target = json.loads(step["body"])["litres"]
        remaining = departure["remaining"] - (baseline - target)
        if remaining:
            db.execute("UPDATE departure_fuel SET remaining=?,step_id=NULL WHERE departure_id=?",
                       (remaining, departure_id))
        else:
            db.execute("DELETE FROM departure_fuel WHERE departure_id=?", (departure_id,))
        return
    if device_online():
        target = next_fuel_target(device["silo_litres"], refill=False, deduction_remaining=departure["remaining"])
        if target:
            send_fuel_target(db, target, departure_id=departure_id)


def finish_fuel_phase(db, clock):
    if fuel_demo.phase == "refilling":
        if not device_online() or device["silo_litres"] != [900]*4 or fuel_demo.step_id:
            return
        db.execute("DELETE FROM metadata WHERE key='refill_incomplete'")
        fuel_demo.refill_locked = False
        if air_auto.enabled:
            air_auto.due = clock + AUTO_INTERVAL
        fuel_demo.phase = "ready" if fuel_demo.mode == "takeoff" else "idle"
    elif fuel_demo.phase in ("draining", "filling"):
        fuel_demo.phase = "hold_empty" if fuel_demo.phase == "draining" else "hold_full"
        fuel_demo.due = clock + FUEL_HOLD_SECONDS


def tick_fuel_demo(db):
    check_refill_threshold(db)
    if fuel_demo.mode == "off" and not fuel_demo.step_id and fuel_demo.phase != "refilling" and not fuel_departure(db):
        return
    expire_commands(db)
    departure = fuel_departure(db)
    if departure:
        settle_departure_fuel(db, departure)
        return
    clock = time.monotonic()
    if fuel_demo.step_id:
        step = fuel_command_result(db, fuel_demo.step_id)
        if step["status"] == "error":
            fuel_demo.detail = step["detail"] or "Fuel change failed."
            fuel_demo.step_id = None
            fuel_demo.phase = "error"
            if not fuel_demo.refill_locked:
                fuel_demo.mode = "off"
        elif step["status"] == "applied" and matching_fuel_telemetry(step):
            fuel_demo.step_id = None
            fuel_demo.due = clock + FUEL_TANK_PAUSE_SECONDS
            if not next_fuel_target(device["silo_litres"], fuel_demo.phase != "draining"):
                finish_fuel_phase(db, clock)
        return
    if not device_online() or clock < fuel_demo.due:
        return
    levels = device["silo_litres"]
    if fuel_demo.phase == "refill_wait":
        fuel_demo.phase = "refilling"
    if fuel_demo.phase in ("hold_empty", "hold_full"):
        fuel_demo.phase = "filling" if fuel_demo.phase == "hold_empty" else "draining"
    if fuel_demo.phase not in ("refilling", "filling", "draining"):
        return
    refill = fuel_demo.phase != "draining"
    target = next_fuel_target(levels, refill)
    if target:
        send_fuel_target(db, target)
    else:
        finish_fuel_phase(db, clock)


def run_fuel_demo():
    while True:
        try:
            with database() as db:
                expire_commands(db)
                resolve_uncompleted(db)
                tick_fuel_demo(db)
                tick_aircraft_auto(db)
        except Exception as error:
            print("Automation worker error:", error, flush=True)
        time.sleep(0.25)


RESOURCES = {"car", "car_2", "person", *AIRCRAFT, *(f"tank_{i}" for i in range(1,5))}


def reverse_resource(resource):
    return f"tank_{5-int(resource[-1])}" if resource.startswith("tank_") else resource


def command_resource(body):
    if body["action"]=="set_fuel":return f"tank_{body['silo']}"
    if body["action"]=="set_car_position":return "car"
    if body["action"]=="set_car_2_position":return "car_2"
    if body["action"]=="set_person_position":return "person"
    return body.get("aircraft_id","airplane_001")


def active_operations(db):
    active={}
    for row in db.execute("""SELECT id,body,status,detail FROM commands WHERE status IN ('pending','queued')
            OR (status='unconfirmed' AND id IN (SELECT id FROM dispatch))"""):
        op = dict(command_id=row["id"], resource=command_resource(json.loads(row["body"])), status=row["status"])
        if row["status"] == "queued":
            op["detail"] = row["detail"]
        active[row["id"]] = op
    if device and connected and last_device and time.monotonic()-last_device<=5:
        for op in device.get("active_operations",[]):
            row=db.execute("SELECT status FROM commands WHERE id=?",(op["command_id"],)).fetchone()
            if not row or row["status"] in ("pending","unconfirmed"):
                active[op["command_id"]]=dict(op,status="running")
    return list(active.values())


def advance_aircraft_queue(db):
    # Called under the shared database lock on a device acknowledgement or fresh telemetry.
    row = db.execute("SELECT * FROM commands WHERE status='queued' ORDER BY created,rowid LIMIT 1").fetchone()
    if not row:
        return
    expire_commands(db)
    if not db.execute("SELECT 1 FROM commands WHERE id=? AND status='queued'", (row["id"],)).fetchone():
        return
    if not device_online():
        cancel_aircraft_queue(db, "ESP32 offline. Request the movement again.")
        return
    if any(op["resource"] in AIRCRAFT and op["status"] != "queued" for op in active_operations(db)):
        return
    body = json.loads(row["body"])
    expected = "parked" if body["action"] == "takeoff" else "departed"
    if device.get("aircraft_positions", {}).get(body["aircraft_id"]) != expected:
        cancel_aircraft_queue(db, "Aircraft position changed while waiting. Check model position.")
        return
    # Reuse normal validation, including current flight, fuel and runway checks.
    db.execute("DELETE FROM commands WHERE id=?", (row["id"],))
    try:
        command(db, body, movement_demo=body.get("movement_demo",False),
                scheduled=body.get("scheduled",False))
    except (Problem, ValueError, OSError) as error:
        db.execute("INSERT OR REPLACE INTO commands VALUES(?,?,'error',?,?)",
                   (row["id"], row["body"], str(error), row["created"]))


def simulate_unauthorized_flight(db):
    now_ts = time.time()
    moved = False
    move_action = None
    move_reason = ""
    chosen_ac = None
    chosen_slot = None
    if device_online() and not air_auto.enabled:
        running = active_operations(db)
        busy = {op["resource"] for op in running}
        try:
            chosen_ac, move_action, fid = choose_aircraft(db, busy, incident=False)
            command(db, dict(command_id=uuid.uuid4().hex, action=move_action,
                             aircraft_id=chosen_ac, flight_id=fid), movement_demo=True)
            moved = True
        except (Problem, OSError) as exc:
            move_reason = str(exc)
    elif not device_online():
        move_reason = "ESP32 offline"
    elif air_auto.enabled:
        move_reason = "Aircraft Auto is running"
    if chosen_ac:
        chosen_slot = next(
            (z for z, (_, aid) in terminal_monitor.TERMINALS.items() if aid == chosen_ac), 1
        )
    else:
        last = db.execute("SELECT zone FROM terminal_alerts ORDER BY id DESC LIMIT 1").fetchone()
        chosen_slot = 2 if (last and last["zone"] == 1) else 1
        chosen_ac = terminal_monitor.TERMINALS[chosen_slot][1]
    terminal_name = terminal_monitor.TERMINALS[chosen_slot][0]
    kind = "takeoff" if move_action == "takeoff" else ("landing" if move_action == "land" else "unauthorized")
    cur = db.execute(
        "INSERT INTO terminal_alerts(camera,zone,terminal,aircraft,kind,simulated,started,ended,acknowledged) "
        "VALUES(?,?,?,?,?,?,?,?,NULL)",
        ("demo-sim", chosen_slot, terminal_name, chosen_ac, kind, 1, now_ts, now_ts),
    )
    return 200, {
        "ok": True,
        "id": cur.lastrowid,
        "terminal": terminal_name,
        "aircraft": chosen_ac,
        "action": move_action,
        "moved": moved,
        "reason": move_reason,
    }


def simulate_movement(db, body):
    cid = check_id(body.get("command_id"))
    old = db.execute("SELECT body,status,detail FROM commands WHERE id=?", (cid,)).fetchone()
    if old:
        saved = json.loads(old["body"])
        if not saved.get("movement_demo"):
            raise Problem(409, "Command ID already used for another request")
        result = dict(command_id=cid, status=old["status"], aircraft_id=saved["aircraft_id"],
                      action=saved["action"])
        if old["status"] == "queued":
            result["detail"] = old["detail"]
        return 200, result
    if not device_online():
        raise Problem(503, "Waiting for live ESP32 telemetry")
    if air_auto.enabled:
        raise Problem(409, "Aircraft Auto Simulation is on. Stop Auto to use manual controls.")
    running = active_operations(db)
    busy = {op["resource"] for op in running}
    if running and not device.get("concurrent_operations"):
        raise Problem(409, "Wait for the current operation to finish")
    aircraft, action, fid = choose_aircraft(db, busy)
    status, result = command(db, dict(command_id=cid, action=action, aircraft_id=aircraft,
                                      flight_id=fid), movement_demo=True)
    return status, dict(result, aircraft_id=aircraft, action=action)


def choose_aircraft(db, busy, incident=False):
    gate = runway_gate(db)
    if gate["runway_block_reason"]:
        raise Problem(409,gate["runway_block_reason"])
    choices = []
    blocked = None
    for aircraft in AIRCRAFT:
        if aircraft in busy:
            continue
        if incident:
            slot = next(z for z, (_, aid) in terminal_monitor.TERMINALS.items() if aid == aircraft)
            if slot in monitor.episodes or not monitor.by_zone(monitor.terminal(slot)) or (
                    air_auto.enabled and not monitor.motion_ready(slot, time.monotonic())):
                continue
        position = device.get("aircraft_positions", {}).get(aircraft)
        flight = db.execute("SELECT id FROM flights WHERE departed IS NULL AND aircraft_id=?",
                            (aircraft,)).fetchone()
        if position == "parked" and flight:
            if not gate["takeoff_allowed"]:
                blocked = gate["takeoff_block_reason"]
                continue
            choices.append((aircraft, "takeoff", flight["id"]))
        elif position == "departed" and not flight:
            choices.append((aircraft, "land", uuid.uuid4().hex))
    if not choices:
        raise Problem(409, blocked or "No idle aircraft with matching live position and flight record")
    return secrets.choice(choices)


def aircraft_pause(db):
    # Short, expected command/deduction pauses preserve the 16 s start-to-start cadence.
    # Longer interruptions restart the countdown so missed starts never pile up.
    reason = automation_interruption(db)
    if reason == RUNWAY_WAIT:
        # A brief gap between runway frames must not restart the 16 s countdown.
        at = time.monotonic()
        if air_auto.runway_unknown_since is None:
            air_auto.runway_unknown_since = at
        return reason, at - air_auto.runway_unknown_since >= RUNWAY_GAP_SECONDS
    air_auto.runway_unknown_since = None
    if reason:
        return reason, True
    if fuel_departure(db):
        return "Waiting for takeoff and fuel deduction", False
    if any(op["resource"] in AIRCRAFT and op["status"] == "unconfirmed" for op in active_operations(db)):
        return "Checking an unacknowledged movement against live telemetry", False
    if air_auto.pending or any(op["resource"] in AIRCRAFT for op in active_operations(db)):
        return "Aircraft movement in progress", False
    return "", False


RUNWAY_WAIT = "Waiting for Runway detection telemetry"
RUNWAY_GAP_SECONDS = 2


def automation_interruption(db):
    if air_auto.fault:
        return air_auto.fault
    if not device_online():
        return "Waiting for ESP32 telemetry"
    if db.execute("SELECT 1 FROM terminal_alerts WHERE acknowledged IS NULL LIMIT 1").fetchone():
        return "Acknowledge the movement alert on Demo"
    if monitor.expected_incident and not air_auto.pending:
        return "Waiting for AMB82 motion confirmation"
    if fuel_demo.refill_locked:
        return {"refill_wait":"Waiting for auto refill", "error":"Refill needs attention"}.get(
            fuel_demo.phase, "Refilling to 3,600 L")
    if sum(device["silo_litres"]) <= DEPARTURE_FUEL_LITRES:
        return "Fuel at or below 600 L. Refill the tanks."
    if fuel_demo.step_id or fuel_demo.phase == "error" or fuel_demo.mode != "takeoff":
        return "Waiting for takeoff fuel mode"
    now = time.monotonic()
    if not any(monitor.camera_ready(slot, now) for slot in terminal_monitor.TERMINALS):
        return "Waiting for live AMB82 camera telemetry"
    gate = runway_gate(db)
    if gate["runway"] == "unknown":
        return RUNWAY_WAIT
    return gate["runway_block_reason"]


def aircraft_auto_state(db):
    reason = (aircraft_pause(db)[0] or air_auto.last_reason) if air_auto.enabled else ""
    return dict(enabled=air_auto.enabled, interval_seconds=AUTO_INTERVAL,
                idle_stop_enabled=air_auto.idle_stop_enabled, idle_timeout_seconds=AUTO_IDLE_SECONDS,
                stopped_for_inactivity=air_auto.stopped_for_inactivity,
                completed=air_auto.completed, pause_reason=reason,
                next_seconds=max(0, math.ceil(air_auto.due-time.monotonic()))
                if air_auto.enabled and not reason else None)


def stop_idle_aircraft_auto(at):
    if (air_auto.enabled and air_auto.idle_stop_enabled
            and at - air_auto.last_activity >= AUTO_IDLE_SECONDS):
        air_auto.enabled = False
        air_auto.stopped_for_inactivity = True


def record_dashboard_activity(body):
    elapsed = body.get("idle_ms")
    if type(elapsed) is not int or not 0 <= elapsed < AUTO_IDLE_SECONDS * 1000:
        raise ValueError("Expected the elapsed milliseconds since the latest dashboard interaction")
    at = time.monotonic()
    stop_idle_aircraft_auto(at)
    if air_auto.enabled and air_auto.idle_stop_enabled:
        air_auto.last_activity = max(air_auto.last_activity, at - elapsed / 1000)
    return 200, {"ok": True}


def change_aircraft_auto(db, body):
    at = time.monotonic()
    stop_idle_aircraft_auto(at)
    if "idle_stop_enabled" in body:
        idle_stop = body["idle_stop_enabled"]
        if type(idle_stop) is not bool or "enabled" in body:
            raise ValueError("Choose whether to stop Auto when the dashboard is idle")
        if idle_stop and not air_auto.idle_stop_enabled:
            air_auto.last_activity = at
        air_auto.idle_stop_enabled = idle_stop
        db.execute("INSERT OR REPLACE INTO metadata VALUES('aircraft_idle_stop',?)", ("1" if idle_stop else "0",))
        return 200, aircraft_auto_state(db)
    enabled = body.get("enabled")
    if type(enabled) is not bool:
        raise ValueError("Choose whether to start or stop Auto")
    if enabled and not air_auto.enabled:
        if not device_online():
            raise Problem(503, "Waiting for live ESP32 telemetry")
        if air_auto.pending or monitor.expected_incident:
            raise Problem(409, "Wait for the previous movement to settle")
        if any(op["resource"] in AIRCRAFT and op["status"] == "queued" for op in active_operations(db)):
            raise Problem(409, "Wait for the queued aircraft movement to finish before starting Auto.")
        use_takeoff_fuel(db)
        air_auto.due = at + AUTO_INTERVAL
        air_auto.last_activity = at
        air_auto.stopped_for_inactivity = False
        air_auto.fault = air_auto.last_reason = ""
        air_auto.completed = 0
        air_auto.uncompleted = 0
        air_auto.next_incident = None
        air_auto.restart_timer = False
    air_auto.enabled = enabled
    if not enabled:
        air_auto.stopped_for_inactivity = False
    return 200, aircraft_auto_state(db)


def tick_aircraft_auto(db):
    clock = time.monotonic()
    stop_idle_aircraft_auto(clock)
    if air_auto.pending:
        expire_commands(db)
        result = fuel_command_result(db, air_auto.pending)
        # An unconfirmed movement is settled from live telemetry by resolve_uncompleted.
        if not result or result["status"] == "error":
            air_auto.fault = "Movement unconfirmed. Check model position and restart Auto."
            air_auto.pending = None
            monitor.expected_incident = None
    if monitor.expected_incident and clock > monitor.expected_incident["until"]:
        monitor.expected_incident = None
        air_auto.fault = "No matching AMB82 motion. Check the terminal zones and restart Auto."
    if not air_auto.enabled:
        return
    reason, reset_timer = aircraft_pause(db)
    if reason:
        air_auto.last_reason = reason
        air_auto.restart_timer |= reset_timer
        return
    if air_auto.restart_timer:
        air_auto.due = clock + AUTO_INTERVAL
        air_auto.restart_timer = False
    air_auto.last_reason = ""
    if clock < air_auto.due:
        return
    # Keep the same draw if eligibility checks postpone this movement.
    if air_auto.next_incident is None:
        air_auto.next_incident = secrets.randbelow(100) < INCIDENT_PERCENT
    # Without fresh motion an incident cannot be confirmed, so move normally instead.
    incident = air_auto.next_incident and any(
        monitor.motion_ready(slot, time.monotonic()) for slot in terminal_monitor.TERMINALS)
    monitor.expire(db, time.monotonic())
    try:
        try:
            aircraft, action, fid = choose_aircraft(db, set(), incident)
        except Problem:
            if not incident:
                raise
            # No aircraft can stage an incident now. Move normally instead of retrying
            # the same draw, which could leave the other aircraft idle indefinitely.
            incident = False
            aircraft, action, fid = choose_aircraft(db, set(), False)
    except Problem as exc:
        air_auto.last_reason = str(exc)
        air_auto.due = clock + AUTO_INTERVAL
        return
    cid = uuid.uuid4().hex
    try:
        command(db, dict(command_id=cid, action=action, aircraft_id=aircraft, flight_id=fid),
                scheduled=True)
    except (Problem, OSError) as exc:
        air_auto.fault = str(exc) + ". Check the model and restart Auto."
        return
    air_auto.next_incident = None
    air_auto.pending = cid
    if incident:
        monitor.expected_incident = dict(aircraft=aircraft, action=action, until=clock+25)


def command(db, body, *, automatic=False, departure_id=None, movement_demo=False, scheduled=False):
    cid=check_id(body.get("command_id"))
    action=body.get("action")
    cmd=dict(command_id=cid,action=action)
    if action=="set_fuel":
        if type(body.get("silo")) is not int or body["silo"] not in range(1,5) or type(body.get("litres")) is not int or body["litres"] not in (0,300,600,900):
            raise ValueError("Use silo 1–4 and litres 0/300/600/900")
        cmd.update(silo=body["silo"],litres=body["litres"])
    elif action in ("land","takeoff"):
        cmd["flight_id"]=check_id(body.get("flight_id"))
        aircraft_id=body.get("aircraft_id","airplane_001")
        if aircraft_id not in AIRCRAFT:
            raise ValueError("Select Airplane 001 or Airplane 002")
        cmd["aircraft_id"]=aircraft_id
        if action=="land":
            cmd["aircraft_name"]=AIRCRAFT[aircraft_id]
    elif action=="set_car_position" and body.get("position") in ("on_runway","off_runway"):
        cmd["position"]=body["position"]
    elif action in ("set_car_2_position", "set_person_position") and body.get("position") in ("on_runway", "off_runway"):
        cmd["position"]=body["position"]
    else:
        raise ValueError("Unknown action or invalid position")
    if scheduled:
        cmd["scheduled"] = True
    if movement_demo:
        cmd["movement_demo"] = True
    encoded=json.dumps(cmd,sort_keys=True)
    row=db.execute("SELECT body,status,detail FROM commands WHERE id=?",(cid,)).fetchone()
    if row:
        if row["body"]!=encoded:
            raise Problem(409,"Command ID already used for another request")
        result = dict(command_id=cid, status=row["status"])
        if row["status"] == "queued":
            result["detail"] = row["detail"]
        return 200, result
    if not device_online():
        raise Problem(503,"Waiting for live ESP32 telemetry")
    if mqtt_client is not None and os.getenv("AIRPORT_REQUIRE_REVISION")=="1" and not device.get("boot_id"):
        raise Problem(503,"Update ESP32 firmware before enabling movement")
    if action == "set_fuel" and not automatic:
        if reason := fuel_demo_state(db)["manual_block_reason"]:
            raise Problem(409, reason)
    if action in ("land", "takeoff") and air_auto.enabled and not scheduled:
        raise Problem(409, "Aircraft Auto Simulation is on. Stop Auto to use manual controls.")
    resource=command_resource(cmd)
    if resource in ("car_2", "person") and f"{resource}_position" not in device:
        raise Problem(503,"Update ESP32 firmware for " + ("Car 2" if resource=="car_2" else "Person"))
    running=active_operations(db)
    concurrent=bool(device and device.get("concurrent_operations"))
    if any(op["status"]=="unconfirmed" and (op["resource"]==resource or
            (resource in AIRCRAFT and op["resource"] in AIRCRAFT)) for op in running):
        raise Problem(409,"Review the unconfirmed command before moving again")
    if resource=="car" and any(op["resource"] in AIRCRAFT for op in running):
        raise Problem(409,"Wait for aircraft movement to finish")
    if action=="set_fuel" and any(op["resource"] in AIRCRAFT and
            op["status"]!="queued" and db.execute(
            "SELECT 1 FROM commands WHERE id=? AND json_extract(body,'$.action')='takeoff'",
            (op["command_id"],)).fetchone() for op in running):
        raise Problem(409,"Wait for departure to finish")
    # Even a controller with a global lock can accept a second aircraft *request*.
    # It will not see that command until the first aircraft has finished.
    if any(op["resource"] == resource or
           (not concurrent and (resource not in AIRCRAFT or op["resource"] not in AIRCRAFT))
           for op in running):
        raise Problem(409,"This device is busy" if concurrent else "Wait for the pending command to finish (firmware update enables independent controls)")
    if action=="land":
        for row in db.execute("SELECT body FROM commands WHERE status IN ('pending','queued','unconfirmed')"):
            pending=json.loads(row["body"])
            if pending.get("action")=="land" and pending.get("flight_id")==cmd["flight_id"]:
                raise Problem(409,"Flight ID is already in use by a pending landing")
    if action in ("land","takeoff") and cmd["aircraft_id"]=="airplane_002" and (not device or "airplane_002" not in device.get("aircraft_positions",{})):
        raise Problem(503,"Update ESP32 firmware for Airplane 002")
    active=db.execute("SELECT id FROM flights WHERE departed IS NULL AND aircraft_id=?",(cmd.get("aircraft_id","airplane_001"),)).fetchone()
    if action=="land" and (active or db.execute("SELECT 1 FROM flights WHERE id=?",(cmd["flight_id"],)).fetchone()):
        raise Problem(409,"Use a new flight ID after the previous flight departs")
    if action=="takeoff" and (not active or active["id"]!=cmd["flight_id"]):
        raise Problem(409,"No matching landed flight")
    if action=="takeoff":
        gate=runway_gate(db)
        if not gate["takeoff_allowed"]:
            raise Problem(409,gate["takeoff_block_reason"])
    if resource in AIRCRAFT:
        if action=="land" and (reason:=runway_gate(db)["runway_block_reason"]):
            raise Problem(409,reason)
        expected="parked" if action=="takeoff" else "departed"
        if device["aircraft_positions"].get(resource)!=expected:
            raise Problem(409,"Aircraft position does not match the requested movement")
        other = next((op for op in running if op["resource"] in AIRCRAFT), None)
        if other:
            if other["status"] == "queued":
                raise Problem(409, "Another aircraft is already waiting")
            detail = "Waiting for " + AIRCRAFT[other["resource"]] + " to finish moving"
            db.execute("INSERT INTO commands VALUES(?,?,'queued',?,?)", (cid,encoded,detail,clock()))
            return 202,dict(command_id=cid,status="queued",detail=detail)
    wire=dict(cmd)
    wire.pop("movement_demo", None)
    wire.pop("scheduled", None)
    if action=="set_fuel":wire["silo"]=5-cmd["silo"]
    prefix = f"{device_broker}/" if os.getenv("AIRPORT_MQTT_TRANSPORT") == "bridge" else ""
    client = local_mqtt_client if device_broker == "local" and not prefix else mqtt_client
    reserve_fuel = action == "takeoff" and fuel_demo.mode == "takeoff"
    # Commit the intent and reservation together before any external effect.
    baseline = device["silo_litres"][cmd["silo"]-1] if action=="set_fuel" else None
    nonce = uuid.uuid4().hex if device.get("boot_id") else None
    if nonce:
        wire.update(nonce=nonce, boot_id=device["boot_id"], issued_ms=device["uptime_ms"])
        if baseline is not None:
            wire["expected_litres"] = baseline
    db.execute("INSERT INTO commands VALUES(?,?,'pending',NULL,?)", (cid,encoded,clock()))
    db.execute("INSERT INTO dispatch(id,baseline,nonce,sent) VALUES(?,?,?,?)",(cid,baseline,nonce,clock()))
    if reserve_fuel:
        db.execute("INSERT INTO departure_fuel VALUES(?,?,NULL)", (cid, DEPARTURE_FUEL_LITRES))
    elif departure_id is not None:
        db.execute("UPDATE departure_fuel SET step_id=? WHERE departure_id=?", (cid, departure_id))
    db.commit()
    try:
        info=client.publish(prefix+TOPIC+"/command",json.dumps(wire,sort_keys=True),qos=0,retain=False)
    except OSError:
        db.execute("UPDATE commands SET status='unconfirmed',detail='Delivery uncertain' WHERE id=?", (cid,))
        db.commit()
        return 202,dict(command_id=cid,status="unconfirmed")
    if info.rc:
        db.execute("UPDATE commands SET status='error',detail=? WHERE id=?", ("MQTT publish unavailable", cid))
        db.commit()
        raise Problem(503,"MQTT publish unavailable")
    if action in ("takeoff", "land") and air_auto.enabled:
        air_auto.due = time.monotonic() + AUTO_INTERVAL
    return 202,dict(command_id=cid,status="pending")


def route(method,path,query,body):
    with database() as db:
        expire_commands(db)
        if method=="DELETE" and path=="/history":
            if not db.execute("SELECT 1 FROM metadata WHERE key='last_device_snapshot'").fetchone():
                restore_device_history(db)
            db.execute("DELETE FROM events")
            db.execute("DELETE FROM flights WHERE departed IS NOT NULL")
            # The command ledger is independent of visible history. Never recycle IDs.
            db.execute("DELETE FROM observations WHERE received<=?",
                       (clock() - max(CAMERA_FRESH_SECONDS, TAKEOFF_HOLD_SECONDS),))
            return 200, {"cleared": True}
        if method=="POST" and path=="/reconcile":
            return reconcile(db,body)
        if method=="POST" and path=="/aircraft-auto":
            return change_aircraft_auto(db, body)
        if method=="POST" and path=="/aircraft-auto/activity":
            return record_dashboard_activity(body)
        if method=="POST" and path=="/simulate-movement":
            return simulate_movement(db,body)
        if method=="POST" and path=="/terminal-alerts":
            if body.get("action") == "simulate_unauthorized":
                return simulate_unauthorized_flight(db)
            return 200, monitor.action(db,body)
        if method=="POST" and path=="/fuel-demo":
            return change_fuel_demo(db, body)
        if method=="POST" and path=="/commands":
            return command(db,body)
        if method=="POST" and path=="/detections/runway":
            if monitor.by_zone("Runway"):
                raise Problem(409,"The AMB82 camera reports the Runway. Manual runway reports are disabled.")
            return record_runway(db,body)
        if method=="GET" and path=="/state":
            flights=[dict(row) for row in db.execute("SELECT * FROM flights WHERE departed IS NULL ORDER BY aircraft_id")]
            flight=next((row for row in flights if row["aircraft_id"]=="airplane_001"),None)
            online = device_online()
            if online:
                # A copy: the MQTT thread may update the live reading while this response is sent.
                readings = {k: copy.deepcopy(v) for k, v in device.items()
                            if k in ("car_position","car_2_position","person_position","aircraft_position","silo_litres","aircraft_positions",
                                     "boot_id","seq","uptime_ms","concurrent_operations","active_operations")}
                total = sum(readings["silo_litres"])
            else:
                row = db.execute("SELECT value FROM metadata WHERE key='last_device_snapshot'").fetchone()
                saved = json.loads(row["value"]) if row else {}
                readings, total = saved.get("device"), saved.get("total_litres")
            return 200,dict(reviews=reviews(db),aircraft_auto=aircraft_auto_state(db),terminal_monitor=monitor.state(db,*terminal_context(db)),mqtt_connected=connected,esp32_broker=device_broker,esp32_online=online,device=readings,total_litres=total,low_fuel=None if total is None else total<=LOW_FUEL_LITRES,flight=flight,flights=flights,active_operations=active_operations(db),concurrent_operations=bool(online and device.get("concurrent_operations")),aircraft=[dict(id=key,name=value) for key,value in AIRCRAFT.items()],fuel_demo=fuel_demo_state(db),server_time_ms=round(time.time()*1000),**runway_gate(db))
        if method=="GET" and path.startswith("/commands/"):
            row=db.execute("SELECT id AS command_id,status,detail FROM commands WHERE id=?",(path.split("/")[-1],)).fetchone()
            if row:
                return 200,dict(row)
        if method=="PATCH" and path.startswith("/flights/"):
            raise Problem(409,"Airplane names are fixed: Airplane 001 and Airplane 002")
        if method=="GET" and path=="/events":
            cat=query.get("category",[None])[0]
            limit=max(1,min(2000,int(query.get("limit",[100])[0])))
            rows=db.execute("SELECT e.*,f.name FROM events e LEFT JOIN flights f ON f.id=json_extract(e.body,'$.flight_id') WHERE (? IS NULL OR category=?) ORDER BY e.id DESC LIMIT ?",(cat,cat,limit))
            return 200,[dict(json.loads(r["body"]),id=r["id"],timestamp=r["at"],category=r["category"],**({"aircraft_name":r["name"]} if r["name"] else {})) for r in rows]
        raise Problem(404,"Unknown route or record")


# A local browser can open the UI without an operator prompt. Never grant
# this session to a LAN listener, forwarded request or arbitrary Host header.
local_session=secrets.token_urlsafe(32)


# Only this origin may embed pages unless the operator explicitly opts in.
def frame_ancestors():
    default="'self'"
    return " ".join(os.getenv("AIRPORT_FRAME_ANCESTORS",default).split())


class Handler(BaseHTTPRequestHandler):
    timeout=10
    def log_request(self, code="-", size="-"):
        # Dashboards poll several times a second; log only failed requests.
        if str(code)[:1] in ("4","5") and str(code)!="404":
            super().log_request(code, size)

    def end_headers(self):
        if getattr(self,"start_session",False):
            self.send_header("Set-Cookie",f"airport_session={local_session}; Path=/; HttpOnly; SameSite=Strict")
        super().end_headers()

    def handle_api(self):
        url=urlsplit(self.path)
        token=os.getenv("AIRPORT_CONTROL_TOKEN")
        if not token:
            self.send_error(503,"Operator credentials unavailable")
            return
        basic="Basic "+base64.b64encode(("operator:"+token).encode()).decode()
        supplied=self.headers.get("Authorization","").encode()
        address,port=self.server.server_address[:2]
        local=(address=="127.0.0.1" and self.client_address[0]=="127.0.0.1"
               and self.headers.get("Host") in (f"127.0.0.1:{port}",f"localhost:{port}")
               and not any(h.lower()=="forwarded" or h.lower().startswith("x-forwarded-") for h in self.headers)
               and self.headers.get("Sec-Fetch-Site","none") in ("none","same-origin")
               and os.getenv("AIRPORT_REQUIRE_LOGIN")!="1")
        page=url.path in ("/airport_dubai","/airport_dubai/") or url.path in {
            prefix+name for prefix in ("/","/airport_dubai/")
            for name in ("widget.html","control.html","widgets.html")}
        # An open tab may keep polling after a server restart. Re-establish
        # the same local page session on its read requests, never on commands.
        referer=urlsplit(self.headers.get("Referer",""))
        refresh=(self.headers.get("Sec-Fetch-Site")=="same-origin"
                 and referer.netloc==self.headers.get("Host")
                 and referer.scheme==("https" if isinstance(self.connection,ssl.SSLSocket) else "http")
                 and (referer.path in ("/airport_dubai","/airport_dubai/")
                      or referer.path in {prefix+name for prefix in ("/","/airport_dubai/")
                                           for name in ("widget.html","control.html","widgets.html")})
                 and url.path in (BASE+"/state",BASE+"/events"))
        self.start_session=local and self.command=="GET" and page
        cookie="airport_session="+local_session
        session=local and any(secrets.compare_digest(part.strip().encode(),cookie.encode())
                              for part in self.headers.get("Cookie","").split(";"))
        if local and self.command=="GET" and refresh and not session:
            self.start_session=True
        # AIRPORT_OPEN_ACCESS=1 (trusted demo LAN only) serves pages, API and controls without a login.
        open_access=os.getenv("AIRPORT_OPEN_ACCESS")=="1"
        if not (open_access or self.start_session or session or any(secrets.compare_digest(supplied,v.encode()) for v in (basic,"Bearer "+token))):
            self.send_response(401)
            # Only explicit login mode and network listeners should open
            # the browser's native Basic authentication dialog.
            if address!="127.0.0.1" or os.getenv("AIRPORT_REQUIRE_LOGIN")=="1":
                self.send_header("WWW-Authenticate",'Basic realm="Airport model"')
            self.send_header("Content-Length","0")
            self.end_headers()
            return
        if self.command!="GET":
            origin=self.headers.get("Origin")
            if (origin and urlsplit(origin).netloc!=self.headers.get("Host")) or (
                    self.command!="DELETE" and self.headers.get_content_type()!="application/json"):
                self.send_error(403)
                return
        assets={name:kind for name,kind in (("widget.html","text/html"),("control.html","text/html"),("widgets.html","text/html"),("widgets.js","text/javascript"),("widgets.css","text/css"))}
        asset=url.path.removeprefix("/airport_dubai").lstrip("/")
        if self.command=="GET" and asset in assets:
            payload=Path(__file__).with_name(asset).read_bytes()
            ancestors=frame_ancestors()
            if not ancestors or (ancestors!="*" and any(x!="'self'" and not re.fullmatch(r"https?://[A-Za-z0-9.-]+(?::[0-9]+)?",x) for x in ancestors.split())):
                ancestors="'self'"
            self.send_response(200)
            self.send_header("Content-Type",assets[asset]+"; charset=utf-8")
            self.send_header("Content-Length",str(len(payload)))
            self.send_header("Cache-Control","no-store")
            self.send_header("X-Content-Type-Options","nosniff")
            self.send_header("Referrer-Policy","no-referrer")
            self.send_header("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors "+ancestors)
            self.end_headers()
            self.wfile.write(payload)
            return
        if self.command=="GET" and url.path in ("/airport_dubai","/airport_dubai/"):
            html=Path(__file__).with_name("dashboard.html").read_bytes()
            self.send_response(200)
            self.send_header("Content-Type","text/html; charset=utf-8")
            self.send_header("Content-Security-Policy","frame-ancestors "+frame_ancestors())
            self.send_header("Cache-Control","no-store")
            self.send_header("Content-Length",str(len(html)))
            self.end_headers()
            self.wfile.write(html)
            return
        payload=None
        try:
            if not url.path.startswith(BASE+"/"):
                raise Problem(404,"Use "+BASE)
            length=int(self.headers.get("Content-Length","0"))
            if not 0<=length<=8192:
                raise Problem(413,"Payload too large")
            body=json.loads(self.rfile.read(length)) if length else {}
            if not isinstance(body,dict):
                raise ValueError("Expected JSON object")
            path=url.path[len(BASE):]
            if self.command=="POST" and path in ("/embed/commands","/commands"):
                path="/commands"
            status,result=route(self.command,path,parse_qs(url.query),body)
            payload=json.dumps(result).encode()
        except Problem as e:
            status,result=e.status,{"error":str(e)}
        except (ValueError,TypeError) as e:
            status,result=400,{"error":str(e)}
        except Exception as e:
            print("API error:",e,flush=True)
            status,result=500,{"error":"Internal error"}
        if payload is None:
            payload=json.dumps(result).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(payload)))
        self.send_header("Cache-Control","no-store")
        self.end_headers()
        self.wfile.write(payload)
    do_GET=do_POST=do_PATCH=do_DELETE=handle_api


if __name__=="__main__":
    settings=Path(__file__).with_name(".private")/"settings.json"
    if settings.exists():
        for key,value in json.loads(settings.read_text(encoding="utf-8-sig")).items():
            if key in ("MQTT_HOST","MQTT_USER","MQTT_PASSWORD","AIRPORT_LOCAL_PASSWORD","AIRPORT_CONTROL_TOKEN",
                       "AIRPORT_HTTP_HOST","AIRPORT_ALLOW_LAN_HTTP","AIRPORT_OPEN_ACCESS"):
                os.environ.setdefault(key,value)
    if not os.getenv("AIRPORT_CONTROL_TOKEN"):
        raise SystemExit("Configure AIRPORT_CONTROL_TOKEN before starting.")
    if os.getenv("AIRPORT_MQTT_TRANSPORT","dual") not in ("bridge", "local") and not os.getenv("MQTT_HOST"):
        raise SystemExit("Missing MQTT_HOST. Run python deploy.py configure.")
    os.environ.setdefault("AIRPORT_REQUIRE_REVISION","1")
    http_port = 7000
    host=os.getenv("AIRPORT_HTTP_HOST","127.0.0.1")
    tls=None
    # LAN listeners use HTTPS by default. AIRPORT_ALLOW_LAN_HTTP=1 is an explicit opt-in for plain
    # HTTP on a trusted demo LAN; every LAN request still needs the operator login.
    lan_http=os.getenv("AIRPORT_ALLOW_LAN_HTTP")=="1" and not os.getenv("AIRPORT_CERT")
    if (host!="127.0.0.1" and not lan_http) or os.getenv("AIRPORT_CERT"):
        if not (os.getenv("AIRPORT_CERT") and os.getenv("AIRPORT_KEY")):
            raise SystemExit("LAN access needs AIRPORT_CERT and AIRPORT_KEY, or AIRPORT_ALLOW_LAN_HTTP=1 "
                             "for plain HTTP on a trusted LAN.")
        tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(os.environ["AIRPORT_CERT"],os.environ["AIRPORT_KEY"])
    elif host!="127.0.0.1":
        print(f"WARNING: plain HTTP on {host}:{http_port}"
              + (" with NO login: anyone on this network can view and control the model."
                 if os.getenv("AIRPORT_OPEN_ACCESS")=="1" else ". Sign in as operator with AIRPORT_CONTROL_TOKEN.")
              + " Use only on a trusted LAN.", flush=True)
    with ThreadingHTTPServer((host, http_port), Handler, bind_and_activate=False) as http_server:
        # Reserve the HTTP port before connecting with the model's shared MQTT client IDs.
        http_server.allow_reuse_port = False
        try:
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                http_server.allow_reuse_address = False
                http_server.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            http_server.server_bind()
            http_server.server_activate()
            if tls:
                http_server.socket=tls.wrap_socket(http_server.socket,server_side=True,do_handshake_on_connect=False)
        except OSError as exc:
            raise SystemExit(f"Cannot start the website on port {http_port}: {exc}")

        if os.name == "nt" and os.getenv("AIRPORT_MQTT_TRANSPORT", "dual") == "dual":
            from start_mosquitto import main as start_local_broker
            try:
                start_local_broker(managed=True)
            except (SystemExit, OSError, ValueError) as exc:
                print(f"Local MQTT unavailable: {exc}. Continuing with cloud fallback.", flush=True)
        initialize()
        mqtt_start()
        threading.Thread(target=run_fuel_demo, daemon=True).start()
        from thingsboard import forward
        threading.Thread(target=forward,args=(lambda:route("GET","/state",{}, {})[1],),daemon=True).start()
        print(f"Listening on port {http_port} at {BASE}", flush=True)
        print(f"Embedding allowed from: {frame_ancestors()}", flush=True)
        http_server.serve_forever()

