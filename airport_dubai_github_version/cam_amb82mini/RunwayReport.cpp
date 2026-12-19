#include <Arduino.h>
#include <Client.h>
#include <WiFi.h>
#include <errno.h>
#include "FreeRTOS.h"
#include "queue.h"
#include "task.h"
#include "RunwayReport.h"

#include <WiFiSSLClient.h>
#include <PubSubClient.h>
#include "CameraBroker.h"
#include "CameraTrust.h"

extern "C" {
#include "lwip/sockets.h"
}
// Use the lwip_* functions explicitly so the socket aliases do not rename Client methods.
#undef connect
#undef read
#undef write

// AmebaPro2 4.1.0's WiFiClient reports a boolean for writes. MQTT needs byte counts.
class LocalMqttSocket : public Client {
    int fd = -1;

    int receive(uint8_t *buffer, size_t length, int flags) {
        if (fd < 0) return -1;
        const int count = lwip_recv(fd, buffer, length, flags | MSG_DONTWAIT);
        if (count == 0 || (count < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)) stop();
        return count > 0 ? count : -1;
    }

public:
    int connect(IPAddress ip, uint16_t port) override {
        stop();
        fd = lwip_socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
        if (fd < 0) return 0;

        sockaddr_in address = {};
        address.sin_family = AF_INET;
        address.sin_addr.s_addr = static_cast<uint32_t>(ip);
        address.sin_port = htons(port);
        unsigned long nonblocking = 1;
        if (lwip_ioctl(fd, FIONBIO, &nonblocking) == 0) {
            if (lwip_connect(fd, reinterpret_cast<sockaddr *>(&address), sizeof(address)) == 0) return 1;
            if (errno == EINPROGRESS) {
                fd_set writable;
                FD_ZERO(&writable);
                FD_SET(fd, &writable);
                timeval timeout = {1, 0};
                int error = 0;
                socklen_t length = sizeof(error);
                if (lwip_select(fd + 1, nullptr, &writable, nullptr, &timeout) > 0 &&
                    lwip_getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &length) == 0 && error == 0) return 1;
            }
        }
        stop();
        return 0;
    }

    int connect(const char *host, uint16_t port) override {
        IPAddress ip;
        return WiFi.hostByName(host, ip) ? connect(ip, port) : 0;
    }

    size_t write(uint8_t byte) override { return write(&byte, 1); }
    size_t write(const uint8_t *buffer, size_t length) override {
        const unsigned long started = millis();
        size_t written = 0;
        while (fd >= 0 && written < length && millis() - started < 1000UL) {
            const int count = lwip_send(fd, buffer + written, length - written, MSG_DONTWAIT);
            if (count > 0) {
                written += count;
            } else if (count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) {
                delay(1);
            } else {
                break;
            }
        }
        if (written < length) stop();
        return written;
    }

    int available() override {
        if (peek() < 0) return 0;
        int count = 0;
        return lwip_ioctl(fd, FIONREAD, &count) == 0 && count > 0 ? count : 1;
    }

    int read() override {
        uint8_t byte = 0;
        return read(&byte, 1) == 1 ? byte : -1;
    }

    int read(uint8_t *buffer, size_t length) override { return receive(buffer, length, 0); }
    int peek() override {
        uint8_t byte = 0;
        return receive(&byte, 1, MSG_PEEK) == 1 ? byte : -1;
    }

    void flush() override {}
    void stop() override {
        if (fd >= 0) lwip_close(fd);
        fd = -1;
    }
    uint8_t connected() override { return fd >= 0; }
    operator bool() override { return connected(); }
};

static const char *topic = "airport_dubai/model01/amb82/runway";

static constexpr unsigned long retryMs = 2000UL;
// The low bit enables reporting. Each change invalidates earlier queued frames,
// even if a broker connection is still in progress during an off/on cycle.
static uint32_t telemetryEpoch = 1;
static uint32_t currentEpoch() {
    return __atomic_load_n(&telemetryEpoch, __ATOMIC_ACQUIRE);
}
void setRunwayTelemetry(bool enabled) {
    // Only the setup and HTTP task writes this setting.
    const uint32_t epoch = currentEpoch();
    if (bool(epoch & 1U) != enabled)
        __atomic_store_n(&telemetryEpoch, epoch + 1U, __ATOMIC_RELEASE);
}

#include "semphr.h"
#include "DetectionIntegration.h"
#include <stdarg.h>

// Only the detection task formats frames. Each broker copies its own snapshot,
// releases the lock, then performs network I/O independently.
namespace {
enum CameraStream { CONFIG, OBJECTS, MOTION, RUNWAY, STREAMS };
const char *suffix[] = {"config","detections","motion","runway"};
constexpr size_t capacity = 12288;
struct Message {
    char *data;
    uint32_t version, epoch;
    unsigned long captured;
};
char configData[4096], objectData[capacity], motionData[capacity], runwayData[160];
Message messages[STREAMS] = {{configData},{objectData},{motionData},{runwayData}};
SemaphoreHandle_t guard;
uint32_t bootId;
uint64_t serialNumber;
char buffer[capacity];
size_t length;
void append(const char *format, ...) {
    if (length >= capacity) return;
    va_list args;
    va_start(args, format);
    int n = vsnprintf(buffer + length, capacity - length, format, args);
    va_end(args);
    if (n < 0) length = capacity;
    else length += n;
}
void commit(CameraStream id, unsigned long captured) {
    const size_t limits[] = {sizeof(configData), sizeof(objectData), sizeof(motionData), sizeof(runwayData)};
    if (!guard) return;
    if (length + ((id==OBJECTS||id==MOTION)?32:0) >= limits[id]) {
        static unsigned long dropped;
        Serial.print("[CAMERA] Oversize frames dropped ");Serial.println(++dropped);
        return;
    }
    xSemaphoreTake(guard, portMAX_DELAY);
    Message &m = messages[id];
    memcpy(m.data, buffer, length + 1);
    m.captured = captured;
    m.epoch = currentEpoch();
    ++m.version;
    xSemaphoreGive(guard);
}
int coord(float v) { return v <= 0 ? 0 : v >= 1 ? 10000 : int(v * 10000 + 0.5f); }

bool centerInside(const DetectionPolygon &p, const CameraBox &b) {
    const double x = (b.left + b.right)*5000., y = (b.top + b.bottom)*5000.;
    bool inside = false;
    for (int i = 0, j = int(p.count)-1; i < p.count; j = i++) {
        const PolygonVertex a = p.vertices[i], c = p.vertices[j];
        if ((a.y > y) != (c.y > y) && x < a.x + (y-a.y)*(double(c.x)-a.x)/(double(c.y)-a.y))
            inside = !inside;
    }
    return inside;
}
}
void reportZones(const DetectionZones &zones, bool objects, bool motion) {
    static DetectionZones previous;
    static uint32_t oldEpoch;
    static int switches = -1;
    int flags = int(objects) + 2*int(motion);
    if (oldEpoch == currentEpoch() && switches == flags && !memcmp(&previous, &zones, sizeof(zones))) return;
    previous = zones;
    oldEpoch = currentEpoch();
    switches = flags;
    length = 0;
    append("{\"boot_id\":\"%08lx\",\"camera_name\":\"%s\",\"objects_enabled\":%s,\"motion_enabled\":%s,\"zones\":[",
           (unsigned long)bootId, cameraDeviceName(), objects ? "true":"false", motion ? "true":"false");
    for (size_t i=0; i<zones.count; ++i) {
        const DetectionZone &z = zones.zones[i];
        append("%s{\"zone_id\":%u,\"zone_name\":\"%s\",\"boundary\":[", i?",":"", unsigned(i+1), z.name);
        for (size_t j=0; j<z.polygon.count; ++j) {
            auto v = z.polygon.vertices[j];
            append("%s[%u,%u]", j?",":"", unsigned(v.x), unsigned(v.y));
        }
        append("]}");
    }
    append("]}");
    commit(CONFIG, millis());
}
void reportBoxes(const DetectionZones &zones, bool motion, const CameraBox *boxes, size_t count, unsigned long captured) {
    const CameraStream id = motion ? MOTION : OBJECTS;
    static unsigned long last[STREAMS];
    static int prior[STREAMS] = {-1,-1,-1,-1};
    static uint32_t epochs[STREAMS];
    unsigned long now = millis();
    if(motion) captured=now;
    // Runway membership is independent of overlay filters and motion-only display.
    static int lastOccupancy=-1;
    bool occupied=false, runway=false;
    if(!motion){
        for(size_t z=0;z<zones.count;z++){
            String name(zones.zones[z].name);name.trim();
            if(!name.equalsIgnoreCase("runway"))continue;
            runway=true;
            for(size_t k=0;k<count;k++){
                if((boxes[k].type==2 || boxes[k].type==7) &&
                   centerInside(zones.zones[z].polygon,boxes[k]))occupied=true;
            }
        }
        if(runway)reportRunwayFrame(occupied,captured);
    }
    if ((motion || lastOccupancy==int(occupied)) && prior[id] == int(count != 0) && epochs[id] == currentEpoch() && now-last[id] < (count ? 200UL : 1000UL)) return;
    if(!motion)lastOccupancy=int(occupied);
    prior[id] = int(count != 0);
    epochs[id] = currentEpoch();
    last[id] = now;
    length = 0;
    append("{\"camera_name\":\"%s\",\"event_id\":\"%08lx-%llu\",",cameraDeviceName(),
           (unsigned long)bootId, (unsigned long long)++serialNumber);
    append("\"captured_ms\":%lu,",captured);
    if (motion) append("\"motion\":%s,\"motion_count\":%u,\"boxes\":[",count?"true":"false",unsigned(count));
    else append("\"object_count\":%u,\"objects\":[",unsigned(count));
    for (size_t i=0; i<count; ++i) {
        const CameraBox &b = boxes[i];
        append("%s{",i?",":"");
        if (!motion) append("\"class_id\":%d,\"object\":\"%s\",\"confidence\":%d,",
            b.type, size_t(b.type)<objectClassCount()?objectClassName(b.type):"unknown", b.score);
        int first = -1;
        append("\"zone_ids\":[");
        for (size_t j=0; j<zones.count; ++j) {
            if (!centerInside(zones.zones[j].polygon,b)) continue;
            append("%s%u",first<0?"":",",unsigned(j+1));
            if (first<0) first=int(j);
        }
        if (first<0) append("],\"zone_id\":null,\"zone_name\":null,");
        else append("],\"zone_id\":%d,\"zone_name\":\"%s\",",first+1,zones.zones[first].name);
        append("\"bbox\":{\"xmin\":%d,\"ymin\":%d,\"xmax\":%d,\"ymax\":%d}}",
               coord(b.left),coord(b.top),coord(b.right),coord(b.bottom));
    }
    append("]}");
    commit(id, captured);
}
void reportRunwayFrame(bool occupied, unsigned long captured) {
    static int prior = -1;
    static unsigned long last;
    if (prior == int(occupied) && captured-last < (occupied ? 100UL : 500UL)) return;
    last = captured;
    prior = occupied;
    length = 0;
    append("{\"camera_id\":\"runway-cam-01\",\"camera_name\":\"%s\",\"status\":\"%s\"}",
           cameraDeviceName(),occupied?"obstructed":"clear");
    commit(RUNWAY,captured);
}

static void runBroker(PubSubClient &mqtt, bool cloud) {
    const char *name = cameraDeviceName();
    char base[96], status[110], path[110], clientId[64], online[128], offline[128];
    snprintf(base,sizeof(base),"airport_dubai/model01/amb82/%s",name);
    snprintf(clientId,sizeof(clientId),"airport_dubai-%s",name);
    snprintf(status,sizeof(status),"%s/status",base);
    snprintf(online,sizeof(online),"{\"camera_name\":\"%s\",\"online\":true}",name);
    snprintf(offline,sizeof(offline),"{\"camera_name\":\"%s\",\"online\":false}",name);
    static char copies[2][capacity];
    char *copy = copies[cloud ? 1 : 0];
    if (!mqtt.setBufferSize(capacity+128)) {
        Serial.println("[CAMERA] MQTT buffer unavailable");
        return;
    }
    uint32_t sent[STREAMS] = {}, epoch = 0;
    unsigned long heartbeat = 0;
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(20));
        if (epoch != currentEpoch()) {
            if (mqtt.connected()) {
                mqtt.publish(status,offline,true);
                mqtt.disconnect();
            }
            epoch = currentEpoch();
        }
        if (!(epoch & 1U) || WiFi.status()!=WL_CONNECTED) continue;
        if (!mqtt.connected()) {
            if (!mqtt.connect(clientId,cloud?MQTT_USER:"airport",cloud?MQTT_PASSWORD:LOCAL_PASSWORD,status,1,true,offline)) {
                vTaskDelay(pdMS_TO_TICKS(retryMs));
                continue;
            }
            memset(sent,0,sizeof(sent));
            heartbeat = millis() - 5000UL;
            Serial.println(cloud ? "[CAMERA] HiveMQ connected" : "[CAMERA] Local MQTT connected");
        }
        if (epoch!=currentEpoch() || !mqtt.loop()) continue;
        if (millis()-heartbeat >= 5000UL) {
            if (!mqtt.publish(status,online,true)) { mqtt.disconnect(); continue; }
            heartbeat = millis();
        }
        for (int i=0; i<STREAMS && epoch==currentEpoch(); ++i) {
            xSemaphoreTake(guard,portMAX_DELAY);
            const Message &m = messages[i];
            bool pending = m.epoch==epoch && m.version!=sent[i] && (i==CONFIG || millis()-m.captured<=5000UL);
            if (pending) {
                strcpy(copy,m.data);
                if(i==MOTION||i==OBJECTS){
                    size_t used=strlen(copy);
                    if(!used || used+32>=capacity){xSemaphoreGive(guard);continue;}
                    snprintf(copy+used-1,capacity-used+1,",\"age_ms\":%lu}",millis()-m.captured);
                }
                sent[i]=m.version;
            }
            xSemaphoreGive(guard);
            if (!pending) continue;
            snprintf(path,sizeof(path),"%s/%s",base,suffix[i]);
            if (!mqtt.publish(i==RUNWAY?topic:path,copy,i==CONFIG)) {
                mqtt.disconnect();
                break;
            }
        }
    }
}
static void reporter(void *arg) {
    if (arg) {
        WiFiSSLClient tls;
        tls.setRootCA(CAMERA_CA);
        PubSubClient mqtt(tls);
        mqtt.setServer(MQTT_HOST,8883);
        runBroker(mqtt,true);
    } else {
        LocalMqttSocket socket;
        PubSubClient mqtt(socket);
        mqtt.setServer(LOCAL_MQTT_HOST,LOCAL_MQTT_PORT);
        mqtt.setSocketTimeout(1);
        runBroker(mqtt,false);
    }
    vTaskDelete(nullptr);
}
void beginRunwayReports() {
    guard = xSemaphoreCreateMutex();
    if (!guard) { Serial.println("[CAMERA] MQTT lock unavailable"); return; }
    bootId = micros() ^ uint32_t(random(0x7fffffff));
    if (xTaskCreate(reporter,"CameraLocal",8192,nullptr,1,nullptr)!=pdPASS)
        Serial.println("[CAMERA] Local reporter unavailable");
    if (xTaskCreate(reporter,"CameraCloud",8192,&bootId,1,nullptr)!=pdPASS)
        Serial.println("[CAMERA] Cloud reporter unavailable");
}
