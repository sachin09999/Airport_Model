# Arduino library inventory

These are the sketchbook sources resolved by the two Airport Dubai builds. The copies include runtime code, package metadata, installed license files and source notices. Examples, test suites and development tooling are omitted. Each component retains its own terms.

| Library folder | Version | Used by |
| --- | --- | --- |
| PubSubClient | 2.8 | ESP32 and AMB82-MINI MQTT |
| ArduinoJson | 7.4.3 | ESP32 command and telemetry JSON |
| ESP32Servo | 3.2.1 | ESP32 aircraft and car outputs |
| Adafruit_PWM_Servo_Driver_Library | 3.0.3 | ESP32 tank LED controller |
| Adafruit_BusIO | 1.17.4 | Adafruit PWM driver dependency |

For Arduino IDE, close the editor and copy the five directories directly into the libraries directory under the sketchbook path shown in Preferences. Reopen the IDE. Keep only one active version of each dependency. Back up a differing local version outside the sketchbook before replacing it. For Arduino CLI, pass the absolute path of this lib directory with --libraries.

Install board packages separately with Boards Manager. Their platform-specific libraries must stay with the corresponding core. Both platforms supply a different WiFi implementation.

| Platform | Libraries supplied by the board package |
| --- | --- |
| esp32:esp32 4.0.0 | Network, NetworkClientSecure, Preferences, SPI, WiFi, Wire |
| realtek:AmebaPro2 4.1.0 | FileSystem, FlashMemory, Multimedia, NeuralNetwork, OTA, WiFi |

See the [deployment guide](../README.md) for board profiles and build commands. ESP32Servo includes license notices in its sources. The [LGPL 2.1 text](LGPL-2.1.txt) accompanies those notices. Review the component terms before public redistribution.

