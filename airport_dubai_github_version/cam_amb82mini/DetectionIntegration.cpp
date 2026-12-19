#include "DetectionIntegration.h"
#include "RunwayReport.h"
#include "PolygonEditor.h"
#include "NNObjectDetection.h"
#include "MotionDetection.h"
#include "ObjectClassList.h"
#include "StreamIO.h"
#include "VideoStreamOverlay.h"
#include "FreeRTOS.h"
#include "queue.h"
#include "task.h"

// Needed to give the two-output (object + motion) stream a 64 KB task stack.
#if defined(__has_include)
#if __has_include("mmf2_simo.h") && __has_include("mmf2_link.h")
extern "C" {
#include "mmf2_link.h"
#include "mmf2_simo.h"
}
#define HAVE_MMF2_SIMO 1
#endif
#endif

namespace {
constexpr int streamChannel = 0;
constexpr int snapshotChannel = 1;
constexpr int nnChannel = 3;
VideoSetting nnVideo(576, 320, 10, VIDEO_RGB, 0);
VideoSetting snapshotVideo(VIDEO_HD, 5, VIDEO_JPEG, 1);
VideoSetting overlayVideo;
class Detector : public NNObjectDetection {
public:
    bool initialized() const { return _p_mmf_context != nullptr; }
};
Detector detector;
// Motion detection shares the 576x320 RGB frames of channel 3 with the detector.
MotionDetection motionDetector;
StreamIO *nnStreamer = nullptr;
bool motionRunning = false;
// Motion counts as present for this long after the last movement box.
constexpr unsigned long motionHoldMs = 3000;
unsigned long lastMotion = 0;
bool motionSeen = false;
bool motionWasActive = false;

// Detection results are copied from the SDK callback into a one-slot queue.
using Box = CameraBox;
struct Frame { unsigned long captured; size_t count; Box boxes[MAX_OBJ_DET]; };
struct Snapshot { uint32_t address, size; };
QueueHandle_t frames = nullptr;
QueueHandle_t snapshotRequests = nullptr;
QueueHandle_t snapshots = nullptr;
volatile bool snapshotReady = false;
bool snapshotPending = false;

void onDetections(std::vector<ObjectDetectionResult> results)
{
    Frame frame = {};
    frame.captured = millis();
    for (auto &item : results) {
        if (frame.count == MAX_OBJ_DET) break;
        int minScore = (item.type() == 4) ? 25 : 50;   // 4 = aeroplane
        if (item.score() < minScore) continue;
        frame.boxes[frame.count++] = {item.type(), item.score(), item.xMin(),
                                   item.yMin(), item.xMax(), item.yMax()};
    }
    xQueueOverwrite(frames, &frame);
}

int clampPixel(int value, int limit)
{
    return value < 0 ? 0 : (value >= limit ? limit - 1 : value);
}

void drawPolygon(const DetectionPolygon &polygon, int width, int height)
{
    for (size_t i = 0; i < polygon.count; ++i) {
        const PolygonVertex &a = polygon.vertices[i];
        const PolygonVertex &b = polygon.vertices[(i + 1) % polygon.count];
        OSD.drawLine(streamChannel, int(normalizedCoordinate(a.x) * (width - 1)),
                     int(normalizedCoordinate(a.y) * (height - 1)),
                     int(normalizedCoordinate(b.x) * (width - 1)),
                     int(normalizedCoordinate(b.y) * (height - 1)), 2, OSD_COLOR_CYAN);
    }
}

// Motion detection covers the whole frame.
void renderMotion(int width, int height, unsigned long now, bool draw, const DetectionZones &zones)
{
    std::vector<MotionDetectionResult> results = motionDetector.getResult();
    static unsigned long lastReport = 0;
    static size_t seenTotal = 0;
    static Box movement[MD_MAX_GOBJ];
    size_t count = 0;
    seenTotal += results.size();
    for (auto &result : results) {
        const float left = result.xMin(), top = result.yMin();
        const float right = result.xMax(), bottom = result.yMax();
        if (count < MD_MAX_GOBJ) movement[count++] = {-1, 0, left, top, right, bottom};
        lastMotion = now;
        motionSeen = true;
        if (!draw) continue;
        OSD.drawRect(streamChannel, clampPixel(int(left * width), width), clampPixel(int(top * height), height),
                     clampPixel(int(right * width), width), clampPixel(int(bottom * height), height), 3,
                     OSD_COLOR_GREEN);
    }
    reportBoxes(zones, true, movement, count);
    if (seenTotal && now - lastReport >= 5000) {
        Serial.print("[MOTION] Movement boxes in the last 5 s: ");
        Serial.println(seenTotal);
        seenTotal = 0;
        lastReport = now;
    }
}

void renderFrame(const Frame &frame, bool fresh)
{
    static DetectionZones zones;
    zones = activeDetectionZones();
    const int width = overlayVideo.width(), height = overlayVideo.height();
    const bool objects = objectDetectionEnabled();
    const bool motion = motionRunning && motionDetectionEnabled();
    const bool showZones = zoneOverlayEnabled();
    const bool showBoxes = boxOverlayEnabled();
    const unsigned long now = millis();
    reportZones(zones, objects, motion);
    if (fresh && objects && now-frame.captured<=5000UL)
        reportBoxes(zones, false, frame.boxes, frame.count, frame.captured);
    if (!motion) reportBoxes(zones, true, nullptr, 0);
    OSD.createBitmap(streamChannel);

    bool motionActive = false;
    if (motion) {
        renderMotion(width, height, now, showBoxes, zones);
        motionActive = motionSeen && now - lastMotion < motionHoldMs;
        if (motionActive != motionWasActive) {
            Serial.println(motionActive ? "[MOTION] Motion" : "[MOTION] No motion");
            motionWasActive = motionActive;
        }
    } else {
        motionSeen = motionWasActive = false;
    }

    // A zone set to "only while there is motion" is closed while no motion is
    // seen. With motion detection off the setting is ignored.
    bool objectZoneOpen[maxDetectionZones] = {};
    bool anyObjectZoneOpen = false;
    for (size_t z = 0; z < zones.count; ++z) {
        const uint8_t flags = zones.zones[z].flags;
        if (objects && showZones) drawPolygon(zones.zones[z].polygon, width, height);
        objectZoneOpen[z] = objects && !(motion && (flags & zoneMotionOnly) && !motionActive);
        anyObjectZoneOpen = anyObjectZoneOpen || objectZoneOpen[z];
    }
    if (!anyObjectZoneOpen) {
        OSD.update(streamChannel);
        return;
    }


    for (size_t i = 0; i < frame.count; ++i) {
        const Box &box = frame.boxes[i];
        if (box.type < 0 || size_t(box.type) >= sizeof(itemList) / sizeof(itemList[0])) continue;
        int zoneNumber = 0;
        for (size_t z = 0; z < zones.count && !zoneNumber; ++z) {
            if (objectZoneOpen[z] && zoneHasClass(zones.zones[z], box.type) &&
                isBoxInsideDetectionPolygon(zones.zones[z].polygon, box.left, box.top, box.right, box.bottom)) {
                zoneNumber = int(z + 1);
            }
        }
        if (!zoneNumber) continue;

        if (!showBoxes) continue;
        int left = int(box.left * width), right = int(box.right * width);
        int top = int(box.top * height), bottom = int(box.bottom * height);
        if (right >= width) right = width - 1;
        if (bottom >= height) bottom = height - 1;
        OSD.drawRect(streamChannel, left, top, right, bottom, 3, OSD_COLOR_WHITE);
        char label[48];
        snprintf(label, sizeof(label), "%s %d", itemList[box.type].objectName, box.score);
        int textTop = top - OSD.getTextHeight(streamChannel);
        if (textTop < 0) textTop = 0;
        OSD.drawText(streamChannel, left, textTop, label, OSD_COLOR_CYAN);
    }

    OSD.update(streamChannel);
}

void detectionTask(void *)
{
    detector.configVideo(nnVideo);
    detector.configThreshold(0.25, 0.3);
    selectDetectionModel(detector);
    detector.setResultCallback(onDetections);
    detector.begin();
    if (!detector.initialized()) {
        Serial.println("[DETECTION] Model failed to load; streaming continues without detection");
        vTaskDelete(nullptr);
        return;
    }
    // Motion detection starts only if its switch is on at boot.
    motionRunning = motionDetectionEnabled();
#if !defined(HAVE_MMF2_SIMO)
    if (motionRunning) {
        Serial.println("[MOTION] This SDK cannot give the shared stream a large stack; motion detection stays off");
        motionRunning = false;
    }
#endif
    motionRunning = motionRunning && motionStartAllowed();
    if (motionRunning) {
        motionDetector.configVideo(nnVideo);
        motionDetector.begin();
        nnStreamer = new StreamIO(1, 2);
    } else {
        nnStreamer = new StreamIO(1, 1);
    }
    nnStreamer->registerInput(Camera.getStream(nnChannel));
    nnStreamer->setStackSize();
    nnStreamer->setTaskPriority();
    if (motionRunning) {
        nnStreamer->registerOutput1(detector);
        nnStreamer->registerOutput2(motionDetector);
#if defined(HAVE_MMF2_SIMO)
        // Object detection runs in this stream's output task: give it the same
        // stack and priority as a one-output stream, before begin().
        mm_simo_t *simo = static_cast<mm_simo_t *>(nnStreamer->linker);
        if (simo) {
            simo_ctrl(simo, MMIC_CMD_SET_STACKSIZE, 64 * 1024, 0);
            simo_ctrl(simo, MMIC_CMD_SET_TASKPRIORITY, 3, 0);
            if (simo->stack_size != 64 * 1024) simo->stack_size = 64 * 1024;
            if (simo->task_priority != 3) simo->task_priority = 3;
        }
#endif
    } else {
        nnStreamer->registerOutput(detector);
    }
    Serial.println(motionRunning ? "[MOTION] Motion detection started" : "[MOTION] Motion detection off");
    if (nnStreamer->begin() != 0) {
        Serial.println("[DETECTION] Could not start the detection stream");
        vTaskDelete(nullptr);
        return;
    }
    Camera.channelBegin(nnChannel);
    OSD.configVideo(streamChannel, overlayVideo);
    OSD.begin();
    Serial.println("[DETECTION] Detection started");
    Frame frame = {};
    TickType_t lastWake = xTaskGetTickCount();
    const unsigned long started = millis();
    bool motionConfirmed = !motionRunning;
    for (;;) {
        if (!motionConfirmed && millis() - started > 20000UL) {
            motionStartConfirmed();
            motionConfirmed = true;
        }
        const bool fresh = xQueueReceive(frames, &frame, 0) == pdTRUE;
        renderFrame(frame, fresh);
        vTaskDelayUntil(&lastWake, pdMS_TO_TICKS(100));
    }
}

void snapshotTask(void *)
{
    Camera.channelBegin(snapshotChannel);
    snapshotReady = true;
    uint8_t request;
    for (;;) {
        if (xQueueReceive(snapshotRequests, &request, portMAX_DELAY) == pdTRUE) {
            Snapshot snapshot = {};
            // getImage() has no timeout, so it runs in its own task.
            Camera.getImage(snapshotChannel, &snapshot.address, &snapshot.size);
            xQueueOverwrite(snapshots, &snapshot);
        }
    }
}
} // namespace

void configureDetectionChannels(VideoSetting &mainVideo)
{
    overlayVideo = mainVideo;
    snapshotVideo = VideoSetting(mainVideo._resolution, 5, VIDEO_JPEG, 1);
    snapshotVideo.setRotation(0);
    nnVideo.setRotation(0);
    Camera.configVideoChannel(snapshotChannel, snapshotVideo);
    Camera.configVideoChannel(nnChannel, nnVideo);
}

void startDetectionChannels(VideoSetting &mainVideo)
{
    (void)mainVideo;
    static bool attempted = false;
    if (attempted) return;
    attempted = true;
    beginRunwayReports();
    snapshotRequests = xQueueCreate(1, sizeof(uint8_t));
    snapshots = xQueueCreate(1, sizeof(Snapshot));
    if (!snapshotRequests || !snapshots ||
        xTaskCreate(snapshotTask, "PolygonSnapshot", 4096, nullptr, 1, nullptr) != pdPASS) {
        Serial.println("[SNAPSHOT] Could not start the snapshot task");
    }
    frames = xQueueCreate(1, sizeof(Frame));
    if (!frames || xTaskCreate(detectionTask, "PolygonDetection", 8 * 1024, nullptr, 1, nullptr) != pdPASS) {
        Serial.println("[DETECTION] Could not start the detection task");
    }
}

bool detectionSnapshot(uint32_t &address, uint32_t &size)
{
    address = size = 0;
    if (!snapshotReady) return false;
    if (snapshotPending) {
        // An earlier request timed out. Its image belongs to that request: wait for it,
        // discard it, then take a fresh one, so a late frame is never returned here.
        Snapshot late;
        if (xQueueReceive(snapshots, &late, pdMS_TO_TICKS(1500)) != pdTRUE) return false;
        snapshotPending = false;
    }
    {
        const uint8_t request = 1;
        if (xQueueSend(snapshotRequests, &request, 0) != pdTRUE) return false;
        snapshotPending = true;
    }
    Snapshot snapshot;
    if (xQueueReceive(snapshots, &snapshot, pdMS_TO_TICKS(1500)) != pdTRUE) return false;
    snapshotPending = false;
    address = snapshot.address;
    size = snapshot.size;
    return address && size;
}

size_t objectClassCount()
{
    return sizeof(itemList) / sizeof(itemList[0]);
}

const char *objectClassName(size_t index)
{
    return index < objectClassCount() ? itemList[index].objectName : "";
}
