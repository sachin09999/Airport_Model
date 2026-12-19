#pragma once
#include <Arduino.h>
#include "DetectionPolygon.h"

bool initializePolygonEditor();
// Returns true when it took ownership of the socket.
bool dispatchPolygonRequest(int client, const String &requestLine);
// Thread-safe copies of the saved settings.
DetectionZones activeDetectionZones();
bool objectDetectionEnabled();
bool motionDetectionEnabled();
bool zoneOverlayEnabled();
bool boxOverlayEnabled();
// Applies the saved camera image controls. Call once after the camera starts.
void applyIspSettings();
// Motion crash guard: call motionStartAllowed() before starting motion detection
// and motionStartConfirmed() once it has run for a while.
bool motionStartAllowed();
void motionStartConfirmed();
