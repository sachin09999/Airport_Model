#include "PolygonEditor.h"
#include "PolygonEditorPage.h"
#include "ObjectSettingsPage.h"
#include "CameraPage.h"

#include <Arduino.h>
#include "WiFi.h"
#include "FlashMemory.h"
#include <errno.h>
#include <lwip/sockets.h>
#include <semphr.h>
#include <strings.h>
#include <string.h>
#include <task.h>
#include "VideoStream.h"
#include "DetectionIntegration.h"
#include <queue.h>

extern "C" {
#include <flash_api.h>
}

// Defined in cam_amb82mini.ino.
void videoSettingsForPage(uint8_t &resolution, uint8_t &fps, uint32_t &kbps, bool &pending);

namespace {

constexpr size_t maxHeaders = 4096;
// Eight zones of 16 corners each, plus item masks, fit in about 1.8 KB.
constexpr size_t maxBody = 2560;
constexpr uint32_t requestTimeout = 3000;
constexpr uint32_t responseTimeout = 8000;
constexpr uint32_t sectorSize = 4096;
// Sectors 0/1 belong to the Wi-Fi networks and video settings.
// Sectors 2/3 hold two alternating zone records; sector 4 holds the switches.
constexpr uint32_t zoneFlashBase = FLASH_MEMORY_APP_BASE + 2 * sectorSize;
constexpr uint32_t objectFlashAddress = FLASH_MEMORY_APP_BASE + 4 * sectorSize;
// Sector 5 holds the camera ISP controls.
constexpr uint32_t ispFlashAddress = FLASH_MEMORY_APP_BASE + 5 * sectorSize;
static_assert(MAX_FLASH_MEMORY_APP_SIZE >= 6 * sectorSize, "Detection and ISP settings exceed application flash");
// Sector 6 holds the motion crash guard: armed before motion detection starts,
// cleared once it has run for a while. Still armed at boot means it crashed.
constexpr uint32_t motionGuardAddress = FLASH_MEMORY_APP_BASE + 6 * sectorSize;
static_assert(MAX_FLASH_MEMORY_APP_SIZE >= 7 * sectorSize, "Motion guard exceeds application flash");
constexpr uint32_t motionGuardArmed = 0x4d4f5452; // MOTR
constexpr uint32_t ispMagic = 0x31505349; // ISP1
constexpr uint32_t legacyPolygonMagic = 0x31475044; // DPG1: single area from older firmware
constexpr uint32_t zoneMagic = 0x324e5a44;          // DZN2
constexpr uint32_t objectMagic = 0x314a424f;        // OBJ1

// Older firmware stored one polygon. Read only, to migrate it into zone 1.
struct LegacyPolygon {
    uint32_t sequence;
    uint32_t count;
    uint32_t vertices[maxPolygonVertices];
    uint32_t checksum;
};

struct StoredZone {
    uint32_t flags;
    uint32_t mask[zoneMaskWords];
    uint32_t count;
    uint32_t vertices[maxPolygonVertices]; // x | y << 16
};
constexpr uint32_t namedMagic = 0x334e5a44; // DZN3
void defaultName(char *out, size_t index) {
    if (index < 2) strcpy(out, index ? "Terminal 4" : "Terminal 1");
    else snprintf(out, 32, "Zone %u", unsigned(index + 1));
}
struct StoredZones {
    uint32_t sequence;
    uint32_t count;
    StoredZone zones[maxDetectionZones];
    char names[maxDetectionZones][32];
    uint32_t checksum;
};
static_assert(sizeof(StoredZones) + sizeof(zoneMagic) <= sectorSize, "Zone record must fit in one sector");

// Flag bits in ObjectSettings::enabled. Bit 2 is unused (accepted from older
// saves). The overlay bits mean "hidden" so older saves show both overlays.
constexpr uint32_t flagObjects = 1u << 0;
constexpr uint32_t flagMotion = 1u << 1;
constexpr uint32_t flagUnused = 1u << 2;
constexpr uint32_t flagHideZones = 1u << 3;
constexpr uint32_t flagHideBoxes = 1u << 4;
constexpr uint32_t flagMask = flagObjects | flagMotion | flagUnused | flagHideZones | flagHideBoxes;
struct ObjectSettings {
    uint32_t enabled; // flag bits above
    uint32_t mask[zoneMaskWords]; // item choice from older firmware; used to migrate zone 1
    uint32_t checksum;
};

flash_t detectionFlash;
SemaphoreHandle_t zoneMutex = nullptr;
SemaphoreHandle_t objectMutex = nullptr;
DetectionZones activeZones;
ObjectSettings activeObjects;
int activeSlot = -1;
uint32_t activeSequence = 0;
struct EditorJob { int client; char requestLine[513]; };
QueueHandle_t editorJobs = nullptr;

void respond(int client, const char *status, const char *type, const void *data, size_t size);
void respondText(int client, const char *status, const char *message);
bool readUnsigned(const char *&cursor, const char *end, unsigned limit, unsigned &value);

uint32_t crc32(const void *data, size_t size)
{
    const auto *bytes = static_cast<const uint8_t *>(data);
    uint32_t crc = 0xffffffffu;
    for (size_t i = 0; i < size; ++i) {
        crc ^= bytes[i];
        for (int bit = 0; bit < 8; ++bit) {
            crc = (crc >> 1) ^ ((crc & 1u) ? 0xedb88320u : 0u);
        }
    }
    return ~crc;
}

uint32_t slotAddress(int slot)
{
    return zoneFlashBase + slot * sectorSize;
}

size_t classCount()
{
    return objectClassCount() < detectionClassLimit ? objectClassCount() : detectionClassLimit;
}

void setAllClasses(uint32_t *mask)
{
    memset(mask, 0, zoneMaskWords * sizeof(uint32_t));
    for (size_t i = 0; i < classCount(); ++i) mask[i / 32] |= 1u << (i % 32);
}

PolygonVertex unpackVertex(uint32_t value)
{
    return {uint16_t(value & 0xffffu), uint16_t(value >> 16)};
}

// ---------- Master switches (sector 4) ----------

ObjectSettings copyObjects()
{
    if (!objectMutex) return activeObjects;
    xSemaphoreTake(objectMutex, portMAX_DELAY);
    const ObjectSettings copy = activeObjects;
    xSemaphoreGive(objectMutex);
    return copy;
}

void logObjects(const char *prefix, const ObjectSettings &settings)
{
    Serial.print(prefix);
    Serial.print(settings.enabled & flagObjects ? "ON" : "OFF");
    Serial.print(", motion detection ");
    Serial.print(settings.enabled & flagMotion ? "ON" : "OFF");
    Serial.print(", zone outlines ");
    Serial.print(settings.enabled & flagHideZones ? "hidden" : "shown");
    Serial.print(", detection boxes ");
    Serial.println(settings.enabled & flagHideBoxes ? "hidden" : "shown");
}

void loadObjects()
{
    activeObjects = {};
    activeObjects.enabled = flagObjects;
    setAllClasses(activeObjects.mask);
    uint32_t magic = 0;
    ObjectSettings saved;
    if (flash_read_word(&detectionFlash, objectFlashAddress, &magic) == 1 && magic == objectMagic &&
        flash_stream_read(&detectionFlash, objectFlashAddress + sizeof(magic), sizeof(saved),
                          reinterpret_cast<uint8_t *>(&saved)) == 1 &&
        (saved.enabled & ~flagMask) == 0 && saved.checksum == crc32(&saved, offsetof(ObjectSettings, checksum))) {
        activeObjects = saved;
        Serial.println("[OBJECTS] Detection switches loaded from flash");
    } else {
        Serial.println("[OBJECTS] No saved detection switches; object detection on");
    }
    logObjects("[OBJECTS] Object detection ", activeObjects);
}

// Erases one sector, writes the payload after the magic word, verifies it, and
// commits by writing the magic word last.
bool writeRecord(uint32_t address, uint32_t magic, const void *data, size_t size)
{
    static uint8_t readback[sizeof(StoredZones)];
    if (size > sizeof(readback)) return false;
    const uint32_t payload = address + sizeof(magic);
    uint32_t erasedMagic = 0;
    flash_erase_sector(&detectionFlash, address);
    return flash_read_word(&detectionFlash, address, &erasedMagic) == 1 && erasedMagic == 0xffffffffu &&
           flash_stream_write(&detectionFlash, payload, size, const_cast<uint8_t *>(static_cast<const uint8_t *>(data))) == 1 &&
           flash_stream_read(&detectionFlash, payload, size, readback) == 1 &&
           memcmp(data, readback, size) == 0 &&
           flash_write_word(&detectionFlash, address, magic) == 1;
}

bool saveObjects(ObjectSettings settings)
{
    settings.checksum = crc32(&settings, offsetof(ObjectSettings, checksum));
    if (!writeRecord(objectFlashAddress, objectMagic, &settings, sizeof(settings))) return false;
    xSemaphoreTake(objectMutex, portMAX_DELAY);
    activeObjects = settings;
    xSemaphoreGive(objectMutex);
    return true;
}

// ---------- Zones (sectors 2/3) ----------

// The original checksum immediately followed the fixed array of zones.
bool legacyChecksumInvalid(const StoredZones &record) {
    uint32_t saved;
    memcpy(&saved, record.names, sizeof(saved));
    return saved != crc32(&record, offsetof(StoredZones, names));
}
bool readZoneSlot(int slot, StoredZones &record, DetectionZones &zones)
{
    const uint32_t address = slotAddress(slot);
    uint32_t magic = 0;
    if (flash_read_word(&detectionFlash, address, &magic) != 1 || (magic != zoneMagic && magic != namedMagic) ||
        flash_stream_read(&detectionFlash, address + sizeof(magic), sizeof(record),
                          reinterpret_cast<uint8_t *>(&record)) != 1 ||
        record.count < 1 || record.count > maxDetectionZones ||
        (magic == namedMagic ? record.checksum != crc32(&record, offsetof(StoredZones, checksum))
                             : legacyChecksumInvalid(record))) {
        return false;
    }
    zones = {};
    zones.count = record.count;
    for (size_t z = 0; z < zones.count; ++z) {
        const StoredZone &stored = record.zones[z];
        DetectionZone &zone = zones.zones[z];
        if (magic == zoneMagic) defaultName(zone.name, z);
        else {
            if (!memchr(record.names[z], 0, sizeof(zone.name))) return false;
            strcpy(zone.name, record.names[z]);
        }
        if (stored.flags > (zoneObjects | zoneMotionOnly) || stored.count < 3 || stored.count > maxPolygonVertices) {
            return false;
        }
        // Every zone detects objects; bit 1 means "only while there is motion".
        zone.flags = uint8_t(stored.flags | zoneObjects);
        memcpy(zone.mask, stored.mask, sizeof(zone.mask));
        zone.polygon.count = stored.count;
        for (size_t i = 0; i < stored.count; ++i) zone.polygon.vertices[i] = unpackVertex(stored.vertices[i]);
        if (!isValidDetectionPolygon(zone.polygon)) return false;
    }
    return true;
}

bool readLegacySlot(int slot, LegacyPolygon &record, DetectionPolygon &polygon)
{
    const uint32_t address = slotAddress(slot);
    uint32_t magic = 0;
    if (flash_read_word(&detectionFlash, address, &magic) != 1 || magic != legacyPolygonMagic ||
        flash_stream_read(&detectionFlash, address + sizeof(magic), sizeof(record),
                          reinterpret_cast<uint8_t *>(&record)) != 1 ||
        record.count < 3 || record.count > maxPolygonVertices ||
        record.checksum != crc32(&record, offsetof(LegacyPolygon, checksum))) {
        return false;
    }
    polygon = {};
    polygon.count = record.count;
    for (size_t i = 0; i < polygon.count; ++i) polygon.vertices[i] = unpackVertex(record.vertices[i]);
    return isValidDetectionPolygon(polygon);
}

// Unsigned subtraction also orders two consecutive generations across rollover.
bool newer(uint32_t sequence)
{
    return activeSlot < 0 || uint32_t(sequence - activeSequence) < 0x80000000u;
}

void loadZones()
{
    for (int slot = 0; slot < 2; ++slot) {
        static StoredZones record;
        DetectionZones zones;
        if (readZoneSlot(slot, record, zones) && newer(record.sequence)) {
            activeZones = zones;
            activeSlot = slot;
            activeSequence = record.sequence;
        }
    }
    if (activeSlot >= 0) {
        Serial.print("[ZONES] Loaded from flash: ");
        Serial.println(activeZones.count);
        return;
    }
    // No zone record yet: migrate the single area from older firmware into zone 1,
    // keeping the item choice that firmware stored with the switches.
    for (int slot = 0; slot < 2; ++slot) {
        LegacyPolygon record;
        DetectionPolygon polygon;
        if (readLegacySlot(slot, record, polygon) && newer(record.sequence)) {
            activeZones.zones[0].polygon = polygon;
            activeSlot = slot;
            activeSequence = record.sequence;
        }
    }
    memcpy(activeZones.zones[0].mask, activeObjects.mask, sizeof(activeObjects.mask));
    Serial.println(activeSlot >= 0 ? "[ZONES] Using the saved area from older firmware as zone 1"
                                   : "[ZONES] No saved zones; using the default zone 1");
}

bool saveZones(const DetectionZones &zones)
{
    static StoredZones record;
    record = {};
    record.sequence = activeSequence + 1;
    record.count = zones.count;
    for (size_t z = 0; z < zones.count; ++z) {
        const DetectionZone &zone = zones.zones[z];
        StoredZone &stored = record.zones[z];
        strcpy(record.names[z], zone.name);
        stored.flags = zone.flags;
        memcpy(stored.mask, zone.mask, sizeof(stored.mask));
        stored.count = zone.polygon.count;
        for (size_t i = 0; i < zone.polygon.count; ++i) {
            stored.vertices[i] = uint32_t(zone.polygon.vertices[i].x) | (uint32_t(zone.polygon.vertices[i].y) << 16);
        }
    }
    record.checksum = crc32(&record, offsetof(StoredZones, checksum));

    // Only erase the inactive sector, so a failed write keeps the previous zones.
    const int slot = activeSlot == 0 ? 1 : 0;
    if (!writeRecord(slotAddress(slot), namedMagic, &record, sizeof(record))) return false;
    static StoredZones readback;
    DetectionZones verified;
    if (!readZoneSlot(slot, readback, verified) || memcmp(&record, &readback, sizeof(record)) != 0) {
        return false;
    }
    activeSlot = slot;
    activeSequence = readback.sequence;
    xSemaphoreTake(zoneMutex, portMAX_DELAY);
    activeZones = verified;
    xSemaphoreGive(zoneMutex);
    return true;
}

// ---------- Camera ISP controls (sector 5) ----------

struct IspControl {
    const char *key;
    int minimum;
    int maximum;
    int shown; // value the page shows until the user changes it
    void (*set)(CameraSetting &, int);
};
// SDK 4.1.0 getters print to Serial and return nothing, so the camera cannot be
// read back. The page shows saved values, or a typical default for unchanged ones.
#define ISP_CONTROL(key, minimum, maximum, shown, name) \
    {key, minimum, maximum, shown, [](CameraSetting &c, int v) { c.set##name(v); }}
// Applied in this order: modes come before the values that depend on them.
const IspControl ispControls[] = {
    ISP_CONTROL("brightness", -64, 64, 0, Brightness),
    ISP_CONTROL("contrast", 0, 100, 50, Contrast),
    ISP_CONTROL("saturation", 0, 100, 50, Saturation),
    ISP_CONTROL("sharpness", 0, 100, 50, Sharpness),
    ISP_CONTROL("ae", 0, 1, 1, ExposureMode),
    ISP_CONTROL("exptime", 1, 33333, 33333, ExposureTime),
    ISP_CONTROL("gain", 256, 32768, 256, AEGain),
    ISP_CONTROL("plf", 0, 3, 3, PowerLineFreq),
    ISP_CONTROL("awb", 0, 1, 1, AWB),
    ISP_CONTROL("red", 256, 2047, 1024, RedBalance),
    ISP_CONTROL("blue", 256, 2047, 1024, BlueBalance),
    ISP_CONTROL("wdr", 0, 2, 0, WDR),
    ISP_CONTROL("wdrlevel", 50, 100, 50, WDRLevel),
    ISP_CONTROL("daynight", 0, 1, 0, DayNightMode),
    ISP_CONTROL("gray", 0, 1, 0, GrayMode),
    ISP_CONTROL("ldc", 0, 1, 0, LDC),
};
constexpr size_t ispControlCount = sizeof(ispControls) / sizeof(ispControls[0]);

// Only controls the user changed are stored and re-applied; the rest keep the
// sensor's own defaults.
struct IspSettings {
    uint32_t setMask;
    int32_t values[ispControlCount];
    uint32_t checksum;
};
IspSettings activeIsp;
CameraSetting isp;
volatile bool cameraRunning = false;
SemaphoreHandle_t ispMutex = nullptr;

void loadIsp()
{
    activeIsp = {};
    uint32_t magic = 0;
    IspSettings saved;
    if (flash_read_word(&detectionFlash, ispFlashAddress, &magic) == 1 && magic == ispMagic &&
        flash_stream_read(&detectionFlash, ispFlashAddress + sizeof(magic), sizeof(saved),
                          reinterpret_cast<uint8_t *>(&saved)) == 1 &&
        saved.checksum == crc32(&saved, offsetof(IspSettings, checksum))) {
        for (size_t i = 0; i < ispControlCount; ++i) {
            if (!(saved.setMask >> i & 1u)) continue;
            if (saved.values[i] < ispControls[i].minimum || saved.values[i] > ispControls[i].maximum) return;
        }
        activeIsp = saved;
    }
    size_t count = 0;
    for (size_t i = 0; i < ispControlCount; ++i) count += activeIsp.setMask >> i & 1u;
    Serial.print("[ISP] Saved camera controls: ");
    Serial.println(count);
}

bool saveIsp(IspSettings settings)
{
    settings.checksum = crc32(&settings, offsetof(IspSettings, checksum));
    if (!writeRecord(ispFlashAddress, ispMagic, &settings, sizeof(settings))) return false;
    activeIsp = settings;
    return true;
}

int findIspControl(const char *key, size_t length)
{
    for (size_t i = 0; i < ispControlCount; ++i) {
        if (strlen(ispControls[i].key) == length && memcmp(ispControls[i].key, key, length) == 0) return int(i);
    }
    return -1;
}

void respondIsp(int client, const char *message)
{
    // Only the editor task uses this buffer.
    static char json[1024];
    uint8_t resolution, fps;
    uint32_t kbps;
    bool pending;
    videoSettingsForPage(resolution, fps, kbps, pending);
    size_t length = snprintf(json, sizeof(json),
                             "{\"running\":%s,\"message\":\"%s\",\"video\":{\"resolution\":%u,\"fps\":%u,\"kbps\":%lu,\"pending\":%s,"
                             "\"options\":[[%d,\"640 x 480\"],[%d,\"1280 x 720\"],[%d,\"1920 x 1080\"]]},"
                             "\"controls\":{",
                             cameraRunning ? "true" : "false", message, unsigned(resolution), unsigned(fps),
                             (unsigned long)kbps, pending ? "true" : "false", int(VIDEO_VGA), int(VIDEO_HD), int(VIDEO_FHD));
    for (size_t i = 0; i < ispControlCount && length < sizeof(json); ++i) {
        const bool saved = activeIsp.setMask >> i & 1u;
        const int value = saved ? int(activeIsp.values[i]) : ispControls[i].shown;
        length += snprintf(json + length, sizeof(json) - length, "%s\"%s\":[%d,%d,%d,%d]", i ? "," : "",
                           ispControls[i].key, value, ispControls[i].minimum, ispControls[i].maximum, saved ? 1 : 0);
    }
    if (length + 2 >= sizeof(json)) {
        respondText(client, "500 Internal Server Error", "Camera control list is too large.");
        return;
    }
    json[length++] = '}';
    json[length++] = '}';
    respond(client, "200 OK", "application/json", json, length);
}

// Body: "<key>=<value>" sets and saves one control, or "reset=1" restores defaults.
void handleIspPost(int client, const char *body, size_t size)
{
    const char *equals = static_cast<const char *>(memchr(body, '=', size));
    if (!equals) {
        respondText(client, "422 Unprocessable Content", "Invalid camera control.");
        return;
    }
    const size_t keyLength = size_t(equals - body);
    const char *cursor = equals + 1;
    const char *const end = body + size;
    const bool negative = cursor != end && *cursor == '-';
    if (negative) ++cursor;
    unsigned magnitude = 0;
    if (!readUnsigned(cursor, end, 100000, magnitude) || cursor != end) {
        respondText(client, "422 Unprocessable Content", "Invalid camera control value.");
        return;
    }
    const int value = negative ? -int(magnitude) : int(magnitude);
    if (keyLength == 5 && memcmp(body, "reset", 5) == 0) {
        IspSettings cleared = {};
        if (!saveIsp(cleared)) {
            respondText(client, "500 Internal Server Error", "Could not save. Previous controls are still saved.");
            return;
        }
        if (cameraRunning) isp.reset();
        Serial.println("[ISP] Camera controls reset to defaults");
        respondIsp(client, cameraRunning ? "Camera controls reset to defaults." : "Defaults saved. They apply when the camera starts.");
        return;
    }
    const int index = findIspControl(body, keyLength);
    if (index < 0 || value < ispControls[index].minimum || value > ispControls[index].maximum) {
        respondText(client, "422 Unprocessable Content", "Camera control or value out of range.");
        return;
    }
    IspSettings next = activeIsp;
    next.setMask |= 1u << index;
    next.values[index] = value;
    if (!saveIsp(next)) {
        respondText(client, "500 Internal Server Error", "Could not save. The previous value is still saved.");
        return;
    }
    if (cameraRunning) ispControls[index].set(isp, value);
    Serial.print("[ISP] ");
    Serial.print(ispControls[index].key);
    Serial.print(" = ");
    Serial.println(value);
    respondIsp(client, cameraRunning ? "Applied and saved. Refresh the snapshot to see it." : "Saved. It applies when the camera starts.");
}

// ---------- Request parsing ----------

bool readUnsigned(const char *&cursor, const char *end, unsigned limit, unsigned &value)
{
    if (cursor == end || *cursor < '0' || *cursor > '9') {
        return false;
    }
    value = 0;
    while (cursor != end && *cursor >= '0' && *cursor <= '9') {
        value = value * 10 + unsigned(*cursor++ - '0');
        if (value > limit) {
            return false;
        }
    }
    return true;
}

int hexValue(char c)
{
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

constexpr size_t maskDigits = detectionClassLimit / 4;

// One zone per line: "<flags>,<20 hex digits>,x,y,x,y,..." (flags bit 1: only on motion)
// Hex digit k holds items 4k..4k+3, lowest bit first. Coordinates are 0-10000.
enum class ZoneError { none, format, polygon };
ZoneError parseZones(const char *body, size_t size, DetectionZones &zones, size_t &badZone)
{
    const char *cursor = body;
    const char *const end = body + size;
    zones = {};
    badZone = 0;
    while (cursor < end) {
        if (zones.count == maxDetectionZones) return ZoneError::format;
        badZone = zones.count;
        DetectionZone &zone = zones.zones[zones.count++];
        defaultName(zone.name, badZone);
        if (cursor != end && *cursor == '@') {
            ++cursor;
            size_t n = 0;
            while (cursor != end && *cursor != ',') {
                unsigned char c = *cursor++;
                if (n >= sizeof(zone.name)-1 || c < 32 || c > 126 || c == '"' || c == 92)
                    return ZoneError::format;
                zone.name[n++] = c;
            }
            if (!n || cursor == end) return ZoneError::format;
            zone.name[n] = 0;
            ++cursor;
        }
        unsigned flags;
        if (!readUnsigned(cursor, end, zoneObjects | zoneMotionOnly, flags) || cursor == end || *cursor++ != ',') {
            return ZoneError::format;
        }
        zone.flags = uint8_t(flags | zoneObjects);
        if (size_t(end - cursor) < maskDigits) return ZoneError::format;
        for (size_t k = 0; k < maskDigits; ++k) {
            const int nibble = hexValue(*cursor++);
            if (nibble < 0) return ZoneError::format;
            for (size_t bit = 0; bit < 4; ++bit) {
                const size_t index = k * 4 + bit;
                if ((nibble >> bit) & 1) zone.mask[index / 32] |= 1u << (index % 32);
            }
        }
        while (cursor != end && *cursor == ',') {
            ++cursor;
            unsigned x;
            unsigned y;
            if (zone.polygon.count == maxPolygonVertices ||
                !readUnsigned(cursor, end, polygonCoordinateLimit, x) || cursor == end || *cursor++ != ',' ||
                !readUnsigned(cursor, end, polygonCoordinateLimit, y)) {
                return ZoneError::polygon;
            }
            zone.polygon.vertices[zone.polygon.count++] = {uint16_t(x), uint16_t(y)};
        }
        if (cursor != end && *cursor++ != '\n') return ZoneError::format;
        if (!isValidDetectionPolygon(zone.polygon)) return ZoneError::polygon;
    }
    return zones.count ? ZoneError::none : ZoneError::format;
}

bool retrySocket()
{
    return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR;
}

int receive(int client, char *buffer, size_t capacity, uint32_t started)
{
    while (millis() - started < requestTimeout) {
        const int received = lwip_recv(client, buffer, capacity, MSG_DONTWAIT);
        if (received >= 0 || !retrySocket()) {
            return received;
        }
        delay(5);
    }
    return -1;
}

bool sendAll(int client, const void *data, size_t size, uint32_t started)
{
    const auto *cursor = static_cast<const uint8_t *>(data);
    while (size && millis() - started < responseTimeout) {
        const size_t chunk = size > 4096 ? 4096 : size;
        const int sent = lwip_send(client, cursor, chunk, MSG_DONTWAIT);
        if (sent > 0) {
            cursor += sent;
            size -= sent;
        } else if (sent < 0 && retrySocket()) {
            delay(5);
        } else {
            return false;
        }
    }
    return size == 0;
}

void respond(int client, const char *status, const char *type, const void *data, size_t size)
{
    char header[256];
    const int length = snprintf(header, sizeof(header),
                                "HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %lu\r\n"
                                "Cache-Control: no-store\r\nConnection: close\r\n\r\n",
                                status, type, (unsigned long)size);
    const uint32_t started = millis();
    if (length > 0 && size_t(length) < sizeof(header) && sendAll(client, header, length, started)) {
        sendAll(client, data, size, started);
    }
}

void respondText(int client, const char *status, const char *message)
{
    respond(client, status, "text/plain; charset=utf-8", message, strlen(message));
}


void respondZones(int client, const DetectionZones &zones)
{
    // Only the editor task uses this buffer: about 1.2 KB of item names plus
    // 8 zones x (20 mask digits + 16 corners).
    static char json[5632];
    size_t length = snprintf(json, sizeof(json), "{\"items\":[");
    for (size_t i = 0; i < classCount() && length < sizeof(json); ++i) {
        length += snprintf(json + length, sizeof(json) - length, "%s\"%s\"", i ? "," : "", objectClassName(i));
    }
    if (length < sizeof(json)) length += snprintf(json + length, sizeof(json) - length, "],\"zones\":[");
    for (size_t z = 0; z < zones.count && length < sizeof(json); ++z) {
        const DetectionZone &zone = zones.zones[z];
        char mask[maskDigits + 1];
        for (size_t k = 0; k < maskDigits; ++k) {
            unsigned nibble = 0;
            for (size_t bit = 0; bit < 4; ++bit) {
                if (zoneHasClass(zone, int(k * 4 + bit))) nibble |= 1u << bit;
            }
            mask[k] = "0123456789abcdef"[nibble];
        }
        mask[maskDigits] = '\0';
        length += snprintf(json + length, sizeof(json) - length, "%s{\"name\":\"%s\",\"f\":%u,\"m\":\"%s\",\"p\":[",
                           z ? "," : "", zone.name, unsigned(zone.flags), mask);
        for (size_t i = 0; i < zone.polygon.count && length < sizeof(json); ++i) {
            length += snprintf(json + length, sizeof(json) - length, "%s[%u,%u]", i ? "," : "",
                               unsigned(zone.polygon.vertices[i].x), unsigned(zone.polygon.vertices[i].y));
        }
        if (length < sizeof(json)) length += snprintf(json + length, sizeof(json) - length, "]}");
    }
    if (length + 2 >= sizeof(json)) {
        respondText(client, "500 Internal Server Error", "Zone list is too large.");
        return;
    }
    json[length++] = ']';
    json[length++] = '}';
    respond(client, "200 OK", "application/json", json, length);
}

void respondObjects(int client, const ObjectSettings &settings)
{
    char json[160];
    const int length = snprintf(json, sizeof(json), "{\"enabled\":%s,\"motion\":%s,\"showZones\":%s,\"showBoxes\":%s}",
                                settings.enabled & flagObjects ? "true" : "false",
                                settings.enabled & flagMotion ? "true" : "false",
                                settings.enabled & flagHideZones ? "false" : "true",
                                settings.enabled & flagHideBoxes ? "false" : "true");
    respond(client, "200 OK", "application/json", json, size_t(length));
}

bool isCameraHost(int client, const char *host)
{
    sockaddr_in local = {};
    socklen_t length = sizeof(local);
    if (lwip_getsockname(client, reinterpret_cast<sockaddr *>(&local), &length) != 0) return false;
    const uint32_t address = ntohl(local.sin_addr.s_addr);
    const IPAddress ap = WiFi.localIP(1);
    const uint32_t apAddress = (uint32_t(ap[0]) << 24) | (uint32_t(ap[1]) << 16) |
                               (uint32_t(ap[2]) << 8) | ap[3];
    if (!apAddress || address != apAddress) return false;
    char expected[32], withPort[40];
    snprintf(expected, sizeof(expected), "%u.%u.%u.%u", unsigned(ap[0]), unsigned(ap[1]), unsigned(ap[2]), unsigned(ap[3]));
    const unsigned port = ntohs(local.sin_port);
    snprintf(withPort, sizeof(withPort), "%s:%u", expected, port);
    return strcmp(host, withPort) == 0 || (port == 80 && strcmp(host, expected) == 0);
}

struct HttpRequest {
    const char *method;
    const char *path;
    const char *host;
    const char *contentType;
    bool editHeader;
    bool hasContentLength;
    unsigned contentLength;
};

bool parseHeaders(char *headers, HttpRequest &request)
{
    char *next = strstr(headers, "\r\n");
    if (!next) {
        return false;
    }
    *next = '\0';
    next += 2;
    char *path = strchr(headers, ' ');
    if (!path) {
        return false;
    }
    *path++ = '\0';
    char *version = strchr(path, ' ');
    if (!version) {
        return false;
    }
    *version++ = '\0';
    if (strcmp(version, "HTTP/1.1") != 0 && strcmp(version, "HTTP/1.0") != 0) {
        return false;
    }
    request = {};
    request.method = headers;
    request.path = path;

    while (*next) {
        char *line = next;
        next = strstr(line, "\r\n");
        if (next) {
            *next = '\0';
            next += 2;
        } else {
            next = line + strlen(line);
        }
        char *value = strchr(line, ':');
        if (!value || value == line || *line == ' ' || *line == '\t') {
            return false;
        }
        *value++ = '\0';
        while (*value == ' ' || *value == '\t') {
            ++value;
        }
        char *end = value + strlen(value);
        while (end > value && (end[-1] == ' ' || end[-1] == '\t')) {
            *--end = '\0';
        }

        if (strcasecmp(line, "Host") == 0) {
            if (request.host) {
                return false;
            }
            request.host = value;
        } else if (strcasecmp(line, "Content-Length") == 0) {
            const char *cursor = value;
            if (request.hasContentLength || !readUnsigned(cursor, end, maxBody, request.contentLength) ||
                cursor != end) {
                return false;
            }
            request.hasContentLength = true;
        } else if (strcasecmp(line, "Content-Type") == 0) {
            request.contentType = value;
        } else if (strcasecmp(line, "X-Polygon-Edit") == 0) {
            request.editHeader = strcmp(value, "1") == 0;
        } else if (strcasecmp(line, "Transfer-Encoding") == 0) {
            return false;
        }
    }
    return request.host != nullptr;
}

void serveClient(int client, const char *requestLine)
{
    // Only the editor task uses this buffer.
    static char buffer[maxHeaders + maxBody + 1];
    const uint32_t started = millis();
    size_t length = strlen(requestLine);
    memcpy(buffer, requestLine, length);
    memcpy(buffer + length, "\r\n", 2);
    length += 2;
    buffer[length] = '\0';
    char *headerEnd = nullptr;
    while (!headerEnd && length < maxHeaders) {
        const int received = receive(client, buffer + length, maxHeaders - length, started);
        if (received <= 0 || memchr(buffer + length, '\0', received)) {
            return;
        }
        length += received;
        buffer[length] = '\0';
        headerEnd = strstr(buffer, "\r\n\r\n");
    }
    if (!headerEnd) {
        respondText(client, "431 Request Header Fields Too Large", "Request headers are too large.");
        return;
    }

    char *body = headerEnd + 4;
    // Retain the request-line terminator even if it is the only line.
    headerEnd[2] = '\0';
    HttpRequest request;
    if (!parseHeaders(buffer, request)) {
        respondText(client, "400 Bad Request", "Invalid request.");
        return;
    }
    // A cross-origin website cannot set the edit header without a CORS preflight.
    // Restrict Host to the camera IP to also prevent DNS rebinding.
    if (!isCameraHost(client, request.host)) {
        respondText(client, "403 Forbidden", "Open the editor using the camera IP address.");
        return;
    }

    if (strcmp(request.method, "GET") == 0) {
        if (strcmp(request.path, "/detection-area") == 0) {
            respond(client, "200 OK", "text/html; charset=utf-8", polygonEditorPage, sizeof(polygonEditorPage) - 1);
        } else if (strcmp(request.path, "/snapshot.jpg") == 0) {
            uint32_t address = 0;
            uint32_t size = 0;
            detectionSnapshot(address, size);
            if (address && size) {
                respond(client, "200 OK", "image/jpeg", reinterpret_cast<const void *>(address), size);
            } else {
                respondText(client, "503 Service Unavailable", "No snapshot yet. Connect to a router first.");
            }
        } else if (strcmp(request.path, "/zones") == 0) {
            respondZones(client, activeDetectionZones());
        } else if (strcmp(request.path, "/detection-objects") == 0) {
            respond(client, "200 OK", "text/html; charset=utf-8", objectSettingsPage, sizeof(objectSettingsPage) - 1);
        } else if (strcmp(request.path, "/objects") == 0) {
            respondObjects(client, copyObjects());
        } else if (strcmp(request.path, "/camera") == 0 || strncmp(request.path, "/camera?", 8) == 0) {
            respond(client, "200 OK", "text/html; charset=utf-8", cameraPage, sizeof(cameraPage) - 1);
        } else if (strcmp(request.path, "/isp") == 0) {
            xSemaphoreTake(ispMutex, portMAX_DELAY);
            respondIsp(client, "");
            xSemaphoreGive(ispMutex);
        } else {
            respondText(client, "404 Not Found", "Not found.");
        }
        return;
    }

    const bool objectsPost = strcmp(request.path, "/objects") == 0;
    const bool ispPost = strcmp(request.path, "/isp") == 0;
    if (strcmp(request.method, "POST") != 0 || (!objectsPost && !ispPost && strcmp(request.path, "/zones") != 0)) {
        respondText(client, "404 Not Found", "Not found.");
        return;
    }
    if (!request.editHeader || !request.contentType || strcasecmp(request.contentType, "text/plain") != 0 ||
        !request.hasContentLength || !request.contentLength) {
        respondText(client, "400 Bad Request", "Invalid settings request.");
        return;
    }

    size_t bodyLength = length - (body - buffer);
    while (bodyLength < request.contentLength) {
        const int received = receive(client, body + bodyLength, request.contentLength - bodyLength, started);
        if (received <= 0) {
            respondText(client, "408 Request Timeout", "The request did not finish.");
            return;
        }
        bodyLength += received;
    }

    if (ispPost) {
        xSemaphoreTake(ispMutex, portMAX_DELAY);
        handleIspPost(client, body, request.contentLength);
        xSemaphoreGive(ispMutex);
        return;
    }
    if (objectsPost) {
        // Body: the switch flag bits as a decimal number.
        ObjectSettings settings = copyObjects();
        uint32_t flags = 0;
        bool valid = request.contentLength >= 1 && request.contentLength <= 2;
        for (size_t i = 0; valid && i < request.contentLength; ++i) {
            valid = body[i] >= '0' && body[i] <= '9';
            flags = flags * 10 + uint32_t(body[i] - '0');
        }
        if (!valid || (flags & ~flagMask)) {
            respondText(client, "422 Unprocessable Content", "Invalid detection settings.");
            return;
        }
        settings.enabled = flags & ~flagUnused;
        if (!saveObjects(settings)) {
            Serial.println("[OBJECTS] Flash save failed; previous switches still active");
            respondText(client, "500 Internal Server Error", "Could not save. The previous settings are still active.");
            return;
        }
        logObjects("[OBJECTS] Saved. Object detection ", settings);
        respondObjects(client, settings);
        return;
    }

    static DetectionZones zones;
    size_t badZone = 0;
    const ZoneError error = parseZones(body, request.contentLength, zones, badZone);
    if (error != ZoneError::none) {
        char message[128];
        if (error == ZoneError::polygon) {
            snprintf(message, sizeof(message), "Zone %u: use 3-16 corners with no crossing edges.",
                     unsigned(badZone + 1));
        } else {
            snprintf(message, sizeof(message), "Invalid zone list. Use 1 to %u zones.", unsigned(maxDetectionZones));
        }
        respondText(client, "422 Unprocessable Content", message);
    } else if (!saveZones(zones)) {
        Serial.println("[ZONES] Flash save failed; previous zones still active");
        respondText(client, "500 Internal Server Error", "Could not save the zones. The previous zones are still active.");
    } else {
        Serial.print("[ZONES] Saved: ");
        Serial.println(zones.count);
        respondZones(client, zones);
    }
}

void editorTask(void *)
{
    EditorJob job;
    for (;;) {
        if (xQueueReceive(editorJobs, &job, portMAX_DELAY) == pdTRUE) {
            serveClient(job.client, job.requestLine);
            lwip_close(job.client);
        }
    }
}

} // namespace

bool initializePolygonEditor()
{
    // Factory default: one zone detecting all objects, all the time.
    const DetectionPolygon factory = {4, {{2500,3000},{7500,3000},{9000,8500},{1000,8500}}};
    activeZones = {};
    activeZones.count = 1;
    defaultName(activeZones.zones[0].name, 0);
    activeZones.zones[0].flags = zoneObjects;
    activeZones.zones[0].polygon = factory;
    setAllClasses(activeZones.zones[0].mask);
    zoneMutex = xSemaphoreCreateMutex();
    objectMutex = xSemaphoreCreateMutex();
    ispMutex = xSemaphoreCreateMutex();
    if (!zoneMutex || !objectMutex || !ispMutex) return false;
    loadObjects();
    loadZones();
    loadIsp();
    editorJobs = xQueueCreate(1, sizeof(EditorJob));
    if (!editorJobs) return false;
    if (xTaskCreate(editorTask, "PolygonEditor", 8 * 1024, nullptr, 1, nullptr) != pdPASS) {
        vQueueDelete(editorJobs);
        editorJobs = nullptr;
        return false;
    }
    return true;
}

bool dispatchPolygonRequest(int client, const String &requestLine)
{
    const int first = requestLine.indexOf(' ');
    const int last = requestLine.indexOf(' ', first + 1);
    if (first < 0 || last < 0) return false;
    const String path = requestLine.substring(first + 1, last);
    if (path != "/detection-area" && path != "/zones" && path != "/snapshot.jpg" &&
        path != "/detection-objects" && path != "/objects" && path != "/isp" &&
        path != "/camera" && !path.startsWith("/camera?")) return false;
    EditorJob job = {};
    job.client = client;
    requestLine.toCharArray(job.requestLine, sizeof(job.requestLine));
    if (!editorJobs || xQueueSend(editorJobs, &job, 0) != pdTRUE) {
        // One nonblocking reply: a slow client must never stall the network loop.
        const char reply[] = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        lwip_send(client, reply, sizeof(reply) - 1, MSG_DONTWAIT);
        lwip_close(client);
    }
    return true; // The caller must not close the socket.
}

DetectionZones activeDetectionZones()
{
    if (!zoneMutex) return activeZones;
    xSemaphoreTake(zoneMutex, portMAX_DELAY);
    const DetectionZones copy = activeZones;
    xSemaphoreGive(zoneMutex);
    return copy;
}

bool objectDetectionEnabled()
{
    return (copyObjects().enabled & flagObjects) != 0;
}

bool zoneOverlayEnabled()
{
    return (copyObjects().enabled & flagHideZones) == 0;
}

bool boxOverlayEnabled()
{
    return (copyObjects().enabled & flagHideBoxes) == 0;
}

bool motionDetectionEnabled()
{
    return (copyObjects().enabled & flagMotion) != 0;
}

void applyIspSettings()
{
    if (!ispMutex) return;
    xSemaphoreTake(ispMutex, portMAX_DELAY);
    size_t count = 0;
    for (size_t i = 0; i < ispControlCount; ++i) {
        if (!(activeIsp.setMask >> i & 1u)) continue;
        ispControls[i].set(isp, int(activeIsp.values[i]));
        ++count;
    }
    cameraRunning = true;
    xSemaphoreGive(ispMutex);
    Serial.print("[ISP] Applied saved camera controls: ");
    Serial.println(count);
}

bool motionStartAllowed()
{
    uint32_t marker = 0;
    if (flash_read_word(&detectionFlash, motionGuardAddress, &marker) == 1 && marker == motionGuardArmed) {
        // The previous boot started motion detection and never confirmed it ran:
        // it crashed. Switch motion off so the camera does not crash on every boot.
        flash_erase_sector(&detectionFlash, motionGuardAddress);
        xSemaphoreTake(objectMutex, portMAX_DELAY);
        ObjectSettings settings = activeObjects;
        xSemaphoreGive(objectMutex);
        settings.enabled &= ~flagMotion;
        saveObjects(settings);
        Serial.println("[MOTION] Motion detection crashed the camera last time; it has been switched off");
        return false;
    }
    if (marker != 0xffffffffu) flash_erase_sector(&detectionFlash, motionGuardAddress);
    flash_write_word(&detectionFlash, motionGuardAddress, motionGuardArmed);
    return true;
}

void motionStartConfirmed()
{
    flash_erase_sector(&detectionFlash, motionGuardAddress);
    Serial.println("[MOTION] Motion detection running normally");
}
