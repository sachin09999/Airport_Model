# Airport Dubai model

Run the airport tabletop model from a Windows PC. The Python backend serves the dashboard and widgets, stores events in SQLite and exchanges MQTT messages with an ESP32 controller and AMB82-MINI cameras. This project operates physical servos. Use it only for a supervised model.

**[Airport model SOP](docs/Airport_Model_SOP.docx)** · **[Camera configuration SOP](docs/Camera_Configuration_SOP.docx)** · [Arduino library versions](lib/README.md)

## First deployment on Windows

Use a fresh local folder. Stop any previous backend for this model before launching this one. The original and the release share MQTT client IDs and the `airport_dubai/model01` topic tree. This copy starts with an empty database. The boards can retain previous positions, networks and zones.

1. Install Python 3.11 or later with the `python` command, Eclipse Mosquitto for Windows including `mosquitto_passwd.exe`, and Arduino IDE. The launcher expects native Mosquitto in `C:\Program Files\mosquitto`. Use a single broker on port 1883. Check for an existing Mosquitto service if the port is already in use.
2. Reserve a LAN IPv4 address for the PC. Use an isolated model network. Allow the boards to reach this host on TCP 1883. Local MQTT uses password authentication without transport encryption. The cloud link uses TLS on 8883.
3. Have a HiveMQ Cloud hostname, MQTT username and password available. The account needs publish and subscribe access for this model. Use a bare hostname without a URL scheme or port. Use a dedicated model Wi-Fi network and a separate setup password for the camera.
4. Open PowerShell in this folder. Run these commands once.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe deploy.py configure
.\.venv\Scripts\python.exe deploy.py check
```

Enter the **PC's LAN address**, cloud credentials, Wi-Fi details and camera setup password when prompted. Keep the private files on the host. Configuration generates a random local password for MQTT user `airport` and an operator token. The check compares local configuration files and checks the password file format. Verify live connectivity after startup.

| Generated file | Purpose |
| --- | --- |
| `.private/settings.json` | Source for site settings and credentials |
| `.private/mosquitto.passwd` | Hashed local broker password |
| `.private/mosquitto-windows.conf` | Loopback and LAN listeners |
| `airport_esp32/PrivateSettings.h` and `cam_amb82mini/PrivateSettings.h` | Board-specific settings for compilation |
| `airport.sqlite3` | Runtime history created on first start |

If provisioning stops after saving settings, fix the reported problem and run `python deploy.py sync`. To change networks, stop the backend, edit `.private/settings.json` in a private editor and run the following commands. Restart the broker, rebuild and upload both boards when their settings change. Update any saved camera network profiles through the Wi-Fi page.

```powershell
python deploy.py sync
python deploy.py check
```

## Build and upload the firmware

In Arduino IDE Preferences, add the [Espressif index](https://espressif.github.io/arduino-esp32/package_esp32_index.json) and [Realtek index](https://github.com/ambiot/ambpro2_arduino/raw/main/Arduino_package/package_realtek_amebapro2_index.json) to Additional Boards Manager URLs. Use the versions below. Install [the five bundled libraries](lib/README.md) for IDE builds. The CLI commands can use the repository copies directly.

| Sketch | Boards Manager package | Selection |
| --- | --- | --- |
| `airport_esp32/airport_esp32.ino` | Espressif ESP32 4.0.0 | ESP32 Dev Module, 4 MB flash, default partition |
| `cam_amb82mini/cam_amb82mini.ino` | Realtek AmebaPro2 4.1.0 | AMB82-MINI, F37 sensor, NN model from Flash, erase disabled |

Set a unique `DEVICE_NAME` in the camera sketch for each unit. The name identifies its setup Wi-Fi and telemetry feed. Keep the entire sketch folder together. **Erase then Upload clears stored camera profiles and detection zones.** Verify in the IDE or compile with the IDE's bundled CLI after installing the board packages.

```powershell
$cli = "$HOME\AppData\Local\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe"
$env:LANG = 'C'
$env:LC_ALL = 'C'
$libs = (Resolve-Path .\lib).Path
& $cli compile --libraries $libs --fqbn 'esp32:esp32:esp32' .\airport_esp32
& $cli compile --libraries $libs --fqbn 'realtek:AmebaPro2:Ameba_AMB82-MINI:03_EraseFlash=Disable,04_CameraOption=f37,06_LoadNNModelSource=flash' .\cam_amb82mini
```

Use the appropriate Arduino CLI path if the IDE is installed elsewhere. Select the correct serial port for each board and use **Upload** in the IDE. Keep the model clear during startup. Both boards log at 115200 baud. Follow the [camera configuration SOP](docs/Camera_Configuration_SOP.docx) to connect each camera and draw detection zones.

For the airport model, name the zones **Runway**, **Terminal 1** (Airplane 001) and **Terminal 4** (Airplane 002) across the camera feeds. Enable object detection for the runway and motion detection for the terminals. In Runway, select car and truck and leave **Only when motion is detected** unchecked. Save all zones, restart after changing motion detection and check **Wi-Fi → Camera telemetry** is ON.

### Controller wiring

| Output | Connection |
| --- | --- |
| Car | GPIO 25, 1000–2500 µs |
| Airplane 001 and 002 | GPIO 26 and 33 respectively, 1000–2000 µs |
| PCA9685 tank LEDs | Address 0x40, SDA 21, SCL 22 |
| Tanks 1 through 4 | Bottom to top channels 11/10/9, 8/7/6, 5/4/3, 2/1/0 |

Check the linkage range before coupling servos, particularly the extended car travel. On startup the controller restores stored endpoints or initializes from an assumed center. The model has no physical position feedback.

## Start and verify

```powershell
.\Start_Windows.cmd
```

The launcher checks the configuration, prepares the Python environment if needed and runs `server.py`. The backend starts native Mosquitto when needed. Check its console for a local broker failure, since cloud fallback can keep the dashboard available.

- Open the [dashboard](http://127.0.0.1:7000/airport_dubai/) and [widget directory](http://127.0.0.1:7000/airport_dubai/widgets.html) on the same PC. Local browser sessions start automatically. The default listener is loopback only.
- Check the ESP32, positions, tank levels and fresh camera telemetry. Follow the [airport model SOP](docs/Airport_Model_SOP.docx) before starting automation. **Stop Auto** prevents new scheduled operations. It does not interrupt active movement.
- In a second PowerShell window use this read-only check. An HTTP response confirms the server is reachable. Confirm the actual device and runway fields separately.

```powershell
$site = Get-Content -Raw .\.private\settings.json | ConvertFrom-Json
$headers = @{ Authorization = "Bearer $($site.AIRPORT_CONTROL_TOKEN)" }
Invoke-RestMethod -Uri 'http://127.0.0.1:7000/airport_dubai/api/v1/state' -Headers $headers |
    Select-Object esp32_online, esp32_broker, runway, landing_allowed, takeoff_allowed, takeoff_block_reason
```

Stop automation, allow operations to finish, then press Ctrl+C in the server window. A broker launched by the backend exits with it. Stop any independently managed broker separately. Back up the database while the server is stopped. Store site files separately from the repository.

## Optional deployment settings

- **Docker broker on Windows.** Instead of starting native Mosquitto, use the commands below after provisioning. Keep the Mosquitto password utility installed. Stop the backend before bringing down the container.

```powershell
$env:AIRPORT_LAN_IP = (Get-Content -Raw .\.private\settings.json | ConvertFrom-Json).AIRPORT_LAN_IP
docker compose -f compose.local.yaml up -d
.\Start_Windows.cmd
docker compose -f compose.local.yaml down
```

- **Remote dashboard.** Set `AIRPORT_HTTP_HOST` to the PC's LAN address and `AIRPORT_CERT` and `AIRPORT_KEY` to trusted TLS files outside this folder. Restart and use HTTPS on port 7000 with username `operator` and the generated control token. Keep open access and plain LAN HTTP disabled. Set `AIRPORT_REQUIRE_LOGIN=1` to require login on loopback too.
- **Embedding.** The default is same-origin only. Set `AIRPORT_FRAME_ANCESTORS` to a space-separated list of trusted origins including `'self'` if needed. Restart the server after changes.
- **ThingsBoard.** Set `TB_HTTP_BASE` to the HTTPS base URL and supply `TB_DEVICE_TOKEN` privately to enable export. Leave these unset to keep export off.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Local MQTT unavailable | Check the assigned PC address, port 1883, password sync and `mosquitto-startup.log`. Restart the broker after a password change. |
| Camera video works but runway is unknown | Check Wi-Fi → Camera telemetry, unique names, object detection, zone names and broker status. Motion changes require a camera restart. |
| Movement blocked | Read the dashboard reason. Confirm fresh telemetry, clear runway, idle car off the runway and sufficient fuel. Inspect uncertain physical state before any retry. |
| Address already in use on 7000 | Close the previous model backend first. Only one instance should operate a model. |

## Sharing

Commit only the release sources and documentation. Private settings, credentials, compiled firmware, runtime databases, logs and virtual environments are ignored. A folder copied or zipped after configuration can still contain these files. Use a clean checkout for distribution and review third-party license terms in [lib](lib/README.md).
