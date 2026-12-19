#pragma once
#include "DetectionPolygon.h"
const char *cameraDeviceName();
struct CameraBox { int type, score; float left, top, right, bottom; };
void reportZones(const DetectionZones &zones, bool objects, bool motion);
void reportBoxes(const DetectionZones &zones, bool motion, const CameraBox *boxes, size_t count, unsigned long captured = 0);
void setRunwayTelemetry(bool enabled);
void beginRunwayReports();
void reportRunwayFrame(bool carInside, unsigned long captured);

