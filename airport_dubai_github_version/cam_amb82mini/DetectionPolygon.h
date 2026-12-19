#pragma once

#include <stddef.h>
#include <stdint.h>

constexpr size_t maxPolygonVertices = 16;
constexpr uint16_t polygonCoordinateLimit = 10000;

struct PolygonVertex {
    uint16_t x;
    uint16_t y;
};

struct DetectionPolygon {
    uint8_t count;
    PolygonVertex vertices[maxPolygonVertices];
};

inline float normalizedCoordinate(uint16_t value)
{
    return float(value) / polygonCoordinateLimit;
}

bool isValidDetectionPolygon(const DetectionPolygon &polygon);
bool isBoxInsideDetectionPolygon(const DetectionPolygon &polygon, double left, double top,
                                 double right, double bottom);

// Detection zones: each zone is a polygon with its own object items and motion flag.
constexpr size_t maxDetectionZones = 8;
constexpr size_t detectionClassLimit = 80;
constexpr size_t zoneMaskWords = (detectionClassLimit + 31) / 32;
constexpr uint8_t zoneObjects = 1u << 0;    // detect the selected object items here (always set)
constexpr uint8_t zoneMotionOnly = 1u << 1; // objects count only while motion is seen anywhere in the frame

struct DetectionZone {
    char name[32];
    uint8_t flags;
    uint32_t mask[zoneMaskWords]; // bit n = object item n
    DetectionPolygon polygon;
};

struct DetectionZones {
    uint8_t count;
    DetectionZone zones[maxDetectionZones];
};

inline bool zoneHasClass(const DetectionZone &zone, int type)
{
    return type >= 0 && size_t(type) < detectionClassLimit &&
           ((zone.mask[type / 32] >> (type % 32)) & 1u) != 0;
}
