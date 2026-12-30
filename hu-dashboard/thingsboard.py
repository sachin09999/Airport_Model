"""Optional independent export. Enable with TB_DEVICE_TOKEN."""
import json
import os
import time
from urllib.request import Request, urlopen
from urllib.parse import quote


def forward(snapshot):
    token=os.getenv("TB_DEVICE_TOKEN")
    if not token:
        return
    base=os.getenv("TB_HTTP_BASE","").rstrip("/")
    if not base.startswith("https://"):
        print("Set an HTTPS TB_HTTP_BASE to enable telemetry export.",flush=True)
        return
    url=base+"/api/v1/"+quote(token,safe="")+"/telemetry"
    while True:
        try:
            state=snapshot()
        except Exception as exc:
            print("Telemetry snapshot unavailable",type(exc).__name__,flush=True)
            time.sleep(2)
            continue
        if state["esp32_online"]:
            data={f"silo_{i}_litres":n for i,n in enumerate(state["device"]["silo_litres"],1)}
            data.update(total_litres=state["total_litres"],low_fuel=state["low_fuel"],runway=state["runway"])
            try:
                with urlopen(Request(url,json.dumps(data).encode(),{"Content-Type":"application/json"}),timeout=2) as response:
                    response.read(256)
            except (OSError,ValueError):
                time.sleep(2)
        time.sleep(0.5)

