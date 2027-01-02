"""Camera state is shared by the MQTT callbacks under the server database lock."""
import re
import time

# Oldest camera frame accepted, in ms. The AMB82 firmware uses the same limit.
MAX_FRAME_AGE_MS = 5000
# An accepted frame stays current for this long after capture. The camera repeats an
# unchanged runway frame about once a second, so allow 2 s beyond the frame-age limit;
# otherwise a frame that arrives 4-5 s old goes stale before the next one arrives.
CAMERA_FRESH_SECONDS = MAX_FRAME_AGE_MS / 1000 + 2
# Motion captured during an authorised move can arrive up to MAX_FRAME_AGE_MS late.
AUTHORISED_TRAILING_SECONDS = 1.5 + MAX_FRAME_AGE_MS / 1000
# Tolerated clock-rate difference between the camera and this PC (500 ppm).
CLOCK_DRIFT_ALLOWANCE = 0.0005
# Camera motion must last this long before it raises an unauthorised-movement alert.
# Hands, shadows and flicker last under a few seconds; a servo move lasts about six.
MOTION_CONFIRM_SECONDS = 3
TERMINALS = {1: ("Terminal 1", "airplane_001"), 2: ("Terminal 4", "airplane_002")}


def normalized(value):
    return " ".join(value.casefold().split()) if isinstance(value, str) else ""


TERMINAL_BY_NAME = {normalized(name): slot for slot, (name, _) in TERMINALS.items()}
STREAMS = ("config", "motion", "detections", "status")


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS terminal_alerts(
        id INTEGER PRIMARY KEY AUTOINCREMENT, camera TEXT, zone INTEGER,
        terminal TEXT, aircraft TEXT, kind TEXT, simulated INTEGER,
        started REAL, ended REAL, acknowledged REAL)""")
    db.execute("UPDATE terminal_alerts SET ended=? WHERE ended IS NULL", (time.time(),))


class Feed:
    def __init__(self):
        self.config = {}
        self.objects_enabled = True
        self.motion_enabled = None
        self.sources = {}
        self.frames = {}
        self.sequence = {}
        self.boot = None
        self.config_boot = None
        self.capture_anchor = None
        self.runway_status = None
        self.frame_age = 0
        self.retired = set()
    def zone_id(self, name):
        return next((i for i, z in self.config.items()
                     if normalized(z["zone_name"]) == normalized(name)), None)

    def box_names(self, box, ids):
        # Firmware names the first match and sends IDs for all overlapping polygons.
        primary = normalized(box.get("zone_name"))
        remaining = ids[1:] if primary else ids
        names = {normalized(self.config[i]["zone_name"]) for i in remaining if i in self.config}
        if primary:
            names.add(primary)
        return names

    def receive(self, stream, data, source, retained):
        if stream not in STREAMS:
            return
        now = time.monotonic()
        if stream == "config":
            config_boot=data.get("boot_id")
            if config_boot is not None and (not isinstance(config_boot,str) or
                    not re.fullmatch(r"[a-zA-Z0-9_]{1,32}",config_boot)):
                return
            if config_boot in self.retired:
                return
            zones = data.get("zones")
            if not isinstance(zones, list) or not 1 <= len(zones) <= 8:
                return
            config = {}
            for i, z in enumerate(zones, 1):
                if not isinstance(z, dict) or z.get("zone_id") != i or not isinstance(z.get("zone_name"), str):
                    return
                vertices = z.get("boundary")
                if not isinstance(vertices, list) or not 3 <= len(vertices) <= 16 or not all(
                    isinstance(p, list) and len(p)==2 and all(type(v) is int and 0<=v<=10000 for v in p)
                    for p in vertices):
                    return
                config[i] = dict(zone_name=z["zone_name"][:31], boundary=vertices)
            if not retained or not self.config or (config_boot and
                    (config_boot==self.boot or not any(now-t<12 for t in self.sources.values()))):
                self.config_boot=config_boot
                if config != self.config or (config_boot and config_boot!=self.boot):
                    self.frames.clear()
                self.config = config
                self.objects_enabled = data.get("objects_enabled", True) is True
                self.motion_enabled = data.get("motion_enabled", True) is True
                if not self.objects_enabled:self.frames.pop("detections",None)
                if not self.motion_enabled:self.frames.pop("motion",None)
            return
        if retained:
            return
        if stream == "status":
            if data.get("online") is True:
                self.sources[source] = now
            else:
                self.sources.pop(source, None)
            return
        key = "boxes" if stream == "motion" else "objects"
        boxes = data.get(key)
        event = data.get("event_id")
        if not isinstance(event, str) or not re.fullmatch(r"[a-zA-Z0-9_]{1,32}-[0-9]{1,12}", event):
            return
        if not isinstance(boxes, list) or len(boxes)>64:
            return
        if stream == "detections" and (not self.objects_enabled or data.get("object_count",len(boxes)) != len(boxes)):
            return
        if stream=="motion" and data.get("motion_count",len(boxes))!=len(boxes):
            return
        if stream == "motion" and (self.motion_enabled is False or (data.get("motion") is False and boxes)):
            return
        hits = set()
        obstructed = False
        mapped = []
        for b in boxes:
            if not isinstance(b, dict) or not isinstance(b.get("bbox"), dict):
                return
            rect = b["bbox"]
            if not all(type(rect.get(k)) is int and 0<=rect[k]<=10000 for k in ("xmin","ymin","xmax","ymax")):
                return
            if rect["xmin"]>rect["xmax"] or rect["ymin"]>rect["ymax"]:
                return
            ids = b.get("zone_ids", [] if b.get("zone_id") is None else [b["zone_id"]])
            if not isinstance(ids, list) or not all(type(i) is int and 1<=i<=8 for i in ids):
                return
            names = self.box_names(b, ids)
            terminals = sorted(TERMINAL_BY_NAME[name] for name in names if name in TERMINAL_BY_NAME)
            mapped.append(dict(b, terminal_slots=terminals))
            hits.update(terminals)
            if stream == "detections":
                label = normalized(b.get("object"))
                if not label and type(b.get("class_id")) is not int:
                    return
                if "runway" in names and (label in ("car","truck") or b.get("class_id") in (2,7)):
                    obstructed = True
        boot, seq = event.split("-")
        if boot in self.retired or (self.config_boot and boot!=self.config_boot):
            return
        age=data.get("age_ms",0)
        if type(age) is not int or not 0 <= age <= MAX_FRAME_AGE_MS:
            return
        captured=data.get("captured_ms")
        if captured is not None and (type(captured) is not int or not 0<=captured<2**32):
            return
        if boot!=self.boot:
            if self.boot:
                self.retired.add(self.boot)
                self.frames.clear()
            self.boot=boot
            self.capture_anchor=None
        token = (stream, boot)
        if int(seq) <= self.sequence.get(token, -1):
            return
        if captured is not None:
            # Estimate transport delay relative to the fastest packet from this boot.
            if self.capture_anchor:
                prior, local = self.capture_anchor
                delta=((captured-prior+2**31)%2**32-2**31)/1000
                elapsed=now-local
                # Let the anchor creep forward slowly so clock drift never accumulates
                # into a permanent rejection, while real delay spikes still count.
                age=max(age,(elapsed-delta-max(0,elapsed)*CLOCK_DRIFT_ALLOWANCE)*1000)
            if age>MAX_FRAME_AGE_MS:
                return
            self.capture_anchor=captured,now-age/1000
        self.frame_age=age/1000
        self.sources[source] = now
        self.sequence[token] = int(seq)
        if len(self.sequence)>32:
            del self.sequence[next(iter(self.sequence))]
        self.frames[stream] = (now-age/1000, mapped)
        if stream == "detections":
            if self.zone_id("Runway") is None:
                return
            if obstructed:
                return "obstructed"
            return "clear"
        return hits

    def online(self, now):
        return any(now-t < 12 for t in self.sources.values())

    def fresh_motion(self, now):
        return (self.motion_enabled and "motion" in self.frames
                and 0 <= now - self.frames["motion"][0] < CAMERA_FRESH_SECONDS)


class Monitor:
    def __init__(self):
        self.feeds = {}
        self.last_runway = None
        self.trailing = {}
        self.episodes = {}
        self.unconfirmed = {}
        # Only a fresh, matching motion message can confirm an automatic incident.
        self.expected_incident = None

    def terminal(self, zone):
        return TERMINALS[zone][0]

    def expire(self, db, now):
        for zone, (last, alert) in list(self.episodes.items()):
            if now-last >= 3:
                if alert:
                    db.execute("UPDATE terminal_alerts SET ended=? WHERE id=?", (time.time()-(now-last-3), alert))
                del self.episodes[zone]
                self.unconfirmed.pop(zone, None)

    def movement(self, db, zone, position, authorized, now, simulated=False):
        if not simulated and zone in self.episodes:
            last, previous = self.episodes[zone]
            if previous or authorized:
                self.episodes[zone] = (now, previous)
                if authorized:
                    # Unauthorised motion that started before this move does not count
                    # towards an alert once authorisation ends.
                    self.unconfirmed.pop(zone, None)
                return
        began = now
        if not simulated and not authorized:
            began = self.unconfirmed.setdefault(zone, now)
            if now - began < MOTION_CONFIRM_SECONDS:
                self.episodes[zone] = (now, None)
                return
        alert = None
        if not authorized:
            kind = ({"parked": "takeoff", "departed": "landing"}.get(position, "movement") if simulated else "movement")
            alert = db.execute("""INSERT INTO terminal_alerts
                (camera,zone,terminal,aircraft,kind,simulated,started,ended)
                VALUES(?,?,?,?,?,?,?,?)""", (self.terminal(zone), zone, self.terminal(zone),
                TERMINALS[zone][1], kind, int(simulated), time.time()-(now-began), time.time() if simulated else None)).lastrowid
        if not simulated:
            self.episodes[zone] = (now, alert)

    def by_zone(self, name):
        return [feed for feed in self.feeds.values() if feed.zone_id(name) is not None]

    def motion_ready(self, slot, now):
        return any(f.fresh_motion(now) for f in self.by_zone(self.terminal(slot)))

    def camera_ready(self, slot, now):
        # Parked aircraft make no motion, so routine Auto needs only a live camera
        # (status heartbeat or any accepted frame). Incidents still need fresh motion.
        return any(f.online(now) for f in self.by_zone(self.terminal(slot)))

    def receive(self, db, channel, stream, data, source, retained, positions, authorized):
        # The topic separates sequence numbers and polygon IDs. Only zone names assign roles.
        feed = self.feeds.get(channel)
        if feed is None:
            if stream != "config":
                return
            feed = Feed()
        result = feed.receive(stream, data, source, retained)
        if feed.config:
            self.feeds[channel] = feed
        if result is None:
            return
        if stream == "detections":
            frame = feed.frames[stream]
            feed.runway_status = result
            return result, feed.frame_age, feed, frame
        now = time.monotonic()
        hits = result
        if stream == "motion":
            self.expire(db, now)
            for zone in hits.intersection(TERMINALS):
                aircraft = TERMINALS[zone][1]
                expected = self.expected_incident
                if expected and expected["aircraft"] == aircraft and time.monotonic() <= expected["until"]:
                    self.confirm_simulation(db, aircraft, expected["action"])
                    self.expected_incident = None
                else:
                    self.movement(db, zone, positions.get(aircraft), aircraft in authorized, now)

    def confirm_simulation(self, db, aircraft, action):
        zone = next(slot for slot, (_, assigned) in TERMINALS.items() if assigned == aircraft)
        now = time.monotonic()
        position = "parked" if action == "takeoff" else "departed"
        self.movement(db, zone, position, False, now, simulated=True)
        # Treat camera motion trailing the servo acknowledgement as the same movement.
        _, alert = self.episodes.get(zone, (now, None))
        self.episodes[zone] = (now, alert)
        self.trailing[aircraft] = now + AUTHORISED_TRAILING_SECONDS

    def action(self, db, body):
        now = time.time()
        act = body.get("action")
        if act == "acknowledge" and type(body.get("id")) is int and 0 < body["id"] < 2**63:
            if not db.execute("UPDATE terminal_alerts SET acknowledged=COALESCE(acknowledged,?) WHERE id=?",
                              (now, body["id"])).rowcount:
                raise ValueError("Unknown alert")
            return {"ok": True}
        if act == "simulate_unauthorized":
            last = db.execute("SELECT zone FROM terminal_alerts ORDER BY id DESC LIMIT 1").fetchone()
            slot = 2 if (last and last["zone"] == 1) else 1
            terminal_name, aircraft_id = TERMINALS[slot]
            cur = db.execute(
                "INSERT INTO terminal_alerts(camera,zone,terminal,aircraft,kind,simulated,started,ended,acknowledged) "
                "VALUES(?,?,?,?,?,?,?,?,NULL)",
                ("demo-sim", slot, terminal_name, aircraft_id, "unauthorized", 1, now, now),
            )
            return {"ok": True, "id": cur.lastrowid, "terminal": terminal_name, "aircraft": aircraft_id}
        raise ValueError("Invalid terminal action")

    def runway_status(self, observation_id, max_age):
        now = time.monotonic()
        if not self.last_runway or self.last_runway[0] != observation_id:
            return "unknown"
        _, owner, frame = self.last_runway
        if owner.frames.get("detections") is not frame:
            return "unknown"
        for feed in self.by_zone("Runway"):
            current = feed.frames.get("detections")
            if current and now-current[0] < max_age and feed.runway_status == "obstructed":
                return "obstructed"
        return owner.runway_status

    def state(self, db, positions, authorized):
        now = time.monotonic()
        self.expire(db, now)
        live = [f for f in self.feeds.values() if f.online(now)]
        def latest(stream):
            return [box for f in live if stream in f.frames and now-f.frames[stream][0] < 3
                    for box in f.frames[stream][1]]
        terminals = []
        for zone, (name, aircraft) in TERMINALS.items():
            feeds = self.by_zone(name)
            feed = max(feeds, key=lambda f: (bool(f.fresh_motion(now)), f.online(now),
                       f.frames.get("motion", (0,))[0]), default=None)
            camera_zone = feed.zone_id(name) if feed else None
            terminals.append(dict(zone=zone, camera_zone_id=camera_zone, name=name, aircraft=aircraft,
                position=positions.get(aircraft, "unknown"), authorized=aircraft in authorized,
                boundary=feed.config[camera_zone]["boundary"] if feed else [],
                moving=zone in self.episodes and any(f in live for f in feeds)))
        alerts = [dict(r) for r in db.execute("""SELECT * FROM terminal_alerts
                  ORDER BY acknowledged IS NULL DESC, id DESC LIMIT 30""")]
        return dict(camera="Zones", online=bool(live), terminals=terminals,
                    motion_enabled=any(f.motion_enabled for f in live),
                    motion_fresh=any(self.motion_ready(slot, now) for slot in TERMINALS),
                    objects=latest("detections"), boxes=latest("motion"), alerts=alerts)
