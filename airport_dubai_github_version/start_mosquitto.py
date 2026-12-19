"""Start the native Windows broker and verify both configured MQTT listeners."""
import os
import json
from pathlib import Path
import socket
import subprocess
import time

ROOT = Path(__file__).resolve().parent
CONFIG = ROOT / ".private" / "mosquitto-windows.conf"
EXE = Path(os.environ["ProgramFiles"]) / "mosquitto" / "mosquitto.exe"
LOG = ROOT / "mosquitto-startup.log"


def ready(address):
    password=os.getenv("AIRPORT_LOCAL_PASSWORD")
    if not password:
        password=json.loads((ROOT/".private"/"settings.json").read_text(encoding="utf-8-sig"))["AIRPORT_LOCAL_PASSWORD"]
    def field(value):
        data=value.encode()
        return len(data).to_bytes(2,"big")+data
    packet=field("MQTT")+bytes([4,194,0,10])+field("")+field("airport")+field(password)
    if len(packet)>127:
        raise ValueError("Local password too long")
    try:
        with socket.create_connection(address, timeout=0.8) as sock:
            sock.sendall(bytes([16,len(packet)])+packet)
            with sock.makefile("rb") as stream:
                if stream.read(4) != b"\x20\x02\x00\x00":
                    return False
            sock.sendall(b"\xe0\x00")
            return True
    except OSError:
        return False


def own_broker_lifetime():
    """Let Windows terminate child processes when this backend exits."""
    import ctypes
    from ctypes import wintypes

    size_t = ctypes.c_size_t

    class BasicLimits(ctypes.Structure):
        _fields_ = [
            ("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64),
            ("flags", wintypes.DWORD), ("min_working_set", size_t),
            ("max_working_set", size_t), ("process_limit", wintypes.DWORD),
            ("affinity", size_t), ("priority", wintypes.DWORD),
            ("scheduling", wintypes.DWORD),
        ]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [
            ("basic", BasicLimits), ("io_counters", ctypes.c_uint64 * 6),
            ("memory_limits_and_peaks", size_t * 4),
        ]

    api = ctypes.WinDLL("kernel32", use_last_error=True)
    api.CreateJobObjectW.argtypes = (wintypes.LPVOID, wintypes.LPCWSTR)
    api.CreateJobObjectW.restype = wintypes.HANDLE
    api.SetInformationJobObject.argtypes = (
        wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD)
    api.AssignProcessToJobObject.argtypes = (wintypes.HANDLE, wintypes.HANDLE)
    api.GetCurrentProcess.restype = wintypes.HANDLE
    api.CloseHandle.argtypes = (wintypes.HANDLE,)
    limits = ExtendedLimits()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    job = api.CreateJobObjectW(None, None)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    if not (api.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits))
            and api.AssignProcessToJobObject(job, api.GetCurrentProcess())):
        error = ctypes.get_last_error()
        api.CloseHandle(job)
        raise ctypes.WinError(error)
    # The raw non-inheritable handle stays open until Windows closes the
    # backend's handles, including on console close or forced termination.


def main(managed=False):
    listeners = []
    for line in CONFIG.read_text(encoding="utf-8-sig").splitlines():
        fields = line.split("#", 1)[0].split()
        if fields[:1] == ["listener"]:
            _, port, host = fields
            listeners.append((host, int(port)))
    if not listeners:
        raise SystemExit(f"No listeners in {CONFIG}")
    for host, port in listeners:
        print(f"Checking MQTT at {host}:{port}", flush=True)
        # Never probe a different machine if DHCP changed this PC's address.
        with socket.socket() as probe:
            try:
                probe.bind((host, 0))
            except OSError as exc:
                raise SystemExit(f"{host} is unavailable on this PC. Check Wi-Fi and the configured device IP. {exc}")

    active = [addr for addr in listeners if ready(addr)]
    if len(active) == len(listeners):
        print("Local MQTT ready (already running).")
        return
    if active:
        raise SystemExit(f"MQTT only responds on {active}. Check for a conflicting Windows service or Docker broker.")
    if not EXE.is_file():
        raise SystemExit(f"Mosquitto not found at {EXE}")
    if managed:
        own_broker_lifetime()
    print("Starting Mosquitto...", flush=True)
    with LOG.open("wb") as log:
        broker = subprocess.Popen(
            [str(EXE), "-c", str(CONFIG)], cwd=ROOT, stdin=subprocess.DEVNULL,
            stdout=log, stderr=subprocess.STDOUT,
            creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP,
        )
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and broker.poll() is None:
        if all(ready(addr) for addr in listeners):
            print(f"Local MQTT ready (Mosquitto PID {broker.pid}).")
            return
        time.sleep(0.25)
    if broker.poll() is not None:
        print(LOG.read_text(errors="replace")[-1500:])
    raise SystemExit(f"Mosquitto did not become ready. Check port 1883 and {LOG}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as exc:
        raise SystemExit(f"Local MQTT startup failed: {exc}")