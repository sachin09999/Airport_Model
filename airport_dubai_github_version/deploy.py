"""Provision one Airport Dubai installation. No hardware or network commands."""
import argparse
import getpass
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
PRIVATE = ROOT / ".private"
SETTINGS = PRIVATE / "settings.json"
PASSWORDS = PRIVATE / "mosquitto.passwd"


def validate(data):
    for key, minimum, maximum in (
        ("AIRPORT_LAN_IP", 7, 15), ("MQTT_HOST", 3, 253), ("MQTT_USER", 1, 128),
        ("MQTT_PASSWORD", 1, 128), ("AIRPORT_LOCAL_PASSWORD", 16, 63),
        ("AIRPORT_CONTROL_TOKEN", 24, 128), ("WIFI_SSID", 1, 32),
        ("WIFI_PASSWORD", 8, 63), ("AP_PASSWORD", 8, 63),
    ):
        value = data.get(key)
        if not isinstance(value, str) or not minimum <= len(value.encode()) <= maximum or not value.isprintable():
            raise ValueError(f"Check {key} (expected {minimum}–{maximum} printable UTF-8 bytes).")
    ip = ipaddress.IPv4Address(data["AIRPORT_LAN_IP"])
    if ip.is_loopback or ip.is_multicast or ip.is_unspecified or ip.is_reserved or not ip.is_private:
        raise ValueError("Use the broker PC's private LAN IPv4 address.")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]*[a-zA-Z0-9]", data["MQTT_HOST"]):
        raise ValueError("Use a bare MQTT hostname without a scheme, path or port.")
    for key in ("AIRPORT_LOCAL_PASSWORD", "AIRPORT_CONTROL_TOKEN"):
        if not re.fullmatch("[A-Za-z0-9_-]+", data[key]):
            raise ValueError(f"Use letters, numbers, hyphens and underscores in {key}.")


def generated(data):
    def literal(key):
        return json.dumps(data[key], ensure_ascii=False)

    ip = data["AIRPORT_LAN_IP"]
    common = '#pragma once\n'
    for key in ("MQTT_HOST", "MQTT_USER", "MQTT_PASSWORD"):
        common += f"constexpr char {key}[] = {literal(key)};\n"
    common += f'constexpr char LOCAL_PASSWORD[] = {literal("AIRPORT_LOCAL_PASSWORD")};\n'
    esp = common + f'constexpr char LOCAL_MQTT_HOST[] = "{ip}";\n'
    esp += f'constexpr char WIFI_SSID[] = {literal("WIFI_SSID")};\n'
    esp += f'constexpr char WIFI_PASSWORD[] = {literal("WIFI_PASSWORD")};\n'
    cam = common + f'#define LOCAL_MQTT_OCTETS {ip.replace(".", ", ")}\n'
    cam += '#ifdef AIRPORT_SETUP_NETWORK\n'
    cam += f'static char DEFAULT_SSID[] = {literal("WIFI_SSID")};\n'
    cam += f'static char DEFAULT_PASS[] = {literal("WIFI_PASSWORD")};\n'
    cam += f'#define AP_PASSWORD {literal("AP_PASSWORD")}\n#endif\n'
    return {
        ROOT / "airport_esp32/PrivateSettings.h": esp,
        ROOT / "cam_amb82mini/PrivateSettings.h": cam,
        PRIVATE / "mosquitto-windows.conf": (
            "password_file .private/mosquitto.passwd\nallow_anonymous false\n"
            f"listener 1883 127.0.0.1\nlistener 1883 {ip}\n"
        ),
    }


def write_private(path, body):
    with tempfile.NamedTemporaryFile(dir=PRIVATE, mode="w", encoding="utf-8", delete=False) as f:
        f.write(body)
    os.replace(f.name, path)


def configure():
    if SETTINGS.exists():
        raise SystemExit("Configuration already exists. Edit .private/settings.json and run sync.")
    data = {
        "AIRPORT_LAN_IP": input("Broker PC LAN IPv4: ").strip(),
        "MQTT_HOST": input("HiveMQ Cloud hostname: ").strip(),
        "MQTT_USER": input("Cloud MQTT username: ").strip(),
        "MQTT_PASSWORD": getpass.getpass("Cloud MQTT password: "),
        "WIFI_SSID": input("Model Wi-Fi SSID: "),
        "WIFI_PASSWORD": getpass.getpass("Model Wi-Fi password: "),
        "AP_PASSWORD": getpass.getpass("New camera setup AP password: "),
        "AIRPORT_LOCAL_PASSWORD": secrets.token_urlsafe(24),
        "AIRPORT_CONTROL_TOKEN": secrets.token_urlsafe(32),
    }
    validate(data)
    PRIVATE.mkdir(mode=0o700, exist_ok=True)
    write_private(SETTINGS, json.dumps(data, indent=2) + "\n")


def sync(data):
    tool = shutil.which("mosquitto_passwd")
    if not tool and os.name == "nt":
        tool = Path(os.environ["ProgramFiles"]) / "mosquitto/mosquitto_passwd.exe"
    if not tool or not Path(tool).is_file():
        raise SystemExit("Install Mosquitto with mosquitto_passwd, then run sync.")
    with tempfile.TemporaryDirectory(dir=PRIVATE) as temp:
        target = Path(temp) / "mosquitto.passwd"
        write_private(target, "airport:" + data["AIRPORT_LOCAL_PASSWORD"] + "\n")
        subprocess.run([str(tool), "-U", str(target)], check=True)
        if not target.read_text().startswith("airport:$"):
            raise SystemExit("Password hashing failed.")
        os.replace(target, PASSWORDS)
    for path, content in generated(data).items():
        write_private(path, content)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("configure", "sync", "check"))
    action = parser.parse_args().action
    if action == "configure":
        configure()
    if not SETTINGS.exists():
        raise SystemExit("Run python deploy.py configure first.")
    data = json.loads(SETTINGS.read_text(encoding="utf-8-sig"))
    validate(data)
    if action != "check":
        sync(data)
    for path, content in generated(data).items():
        if not path.exists() or path.read_text(encoding="utf-8") != content:
            raise SystemExit(f"Missing or stale {path.name}. Run python deploy.py sync.")
    if not PASSWORDS.exists() or not PASSWORDS.read_text().startswith("airport:$"):
        raise SystemExit("Missing broker password hash. Run python deploy.py sync.")
    print("Local configuration files ready. Broker and device connectivity require a live check.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        raise SystemExit(f"Configuration failed: {exc}")
