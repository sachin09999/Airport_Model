#define AIRPORT_SETUP_NETWORK
#include "PrivateSettings.h"
/*
  Airport camera firmware for the AMB82-mini (Realtek AmebaPro2, Arduino SDK 4.1.0)

  - Setup access point (name: DEVICE_NAME, password: AP_PASSWORD) at http://192.168.1.1
  - Up to 3 saved Wi-Fi networks, each with its own DHCP or static address
  - H.264 RTSP stream on port 554 for up to five viewers (select TCP in the player)
  - Object detection in up to 8 zones, optional whole-picture motion detection
  - Web pages: Wi-Fi, Camera (image controls), Detection zones, Detection switches
*/
#include <Arduino.h>
#include <WiFi.h>
#include <FlashMemory.h>
#include "StreamIO.h"
#include "VideoStream.h"
#include "RTSP.h"
#include "NNObjectDetection.h"
#include "DetectionIntegration.h"
#include "RunwayReport.h"
#include "PolygonEditor.h"
#include <stddef.h>
#include <string.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
#include "platform_stdlib.h"
extern "C" {
#include "lwip/sockets.h"
#include "module_rtsp2.h"
#include "rtsp_drv.h"
#include "sys_api.h"
#include "wifi_conf.h"
#include "lwip_netconf.h"
#include "lwip/netifapi.h"
#include "lwip/dns.h"
#include "lwip/ip_addr.h"
#include "dhcp/dhcps.h"
extern struct netif xnetif[NET_IF_NUM];
}
#undef read
#undef write
#include <errno.h>
#include <ctype.h>
// ---------------- User configuration ----------------
// Network joined on first boot, before any network is saved from the web page.
// Camera name: setup AP SSID, page titles, Serial Monitor and RTSP server name.
#define DEVICE_NAME "Airport_cam_3"

static_assert(sizeof(DEVICE_NAME) > 1 && sizeof(DEVICE_NAME) <= 33, "DEVICE_NAME must be 1-32 characters");
#define AP_CHANNEL_NUMBER 6
#define HTTP_PORT 80
#define RTSP_PORT 554
#define WIFI_RETRY_MS 15000
#define WIFI_SETTLE_MS 10000
char AP_SSID[33] = DEVICE_NAME;
char DEVICE_HOSTNAME[33] = "";
char AP_PASS[65] = AP_PASSWORD;
char AP_CHANNEL[4] = "6";
// Flash: sector 0 Wi-Fi networks, 1 video settings, 2-6 detection and camera settings.
#define FLASH_ADDR FLASH_MEMORY_APP_BASE
#define FLASH_SIZE 4096
#define MAX_NETWORKS 3
#define WIFI_TIMEOUT_MS 10000UL
#define RETRY_INTERVAL_MS 15000UL
#define CONFIG_MAGIC 0x53435032UL
// Changing CONFIG_VERSION discards saved Wi-Fi networks once.
#define CONFIG_VERSION 7UL
#define VIDEO_CHANNEL 0

struct DeviceSettings {
  uint32_t magic, version;
  uint8_t dhcp, ip[4], gateway[4], mask[4], dns[4];
  uint8_t telemetryDisabled; // Version 3 uses the former padding byte before httpPort.
  uint16_t httpPort, rtspPort;
  char hostname[33], apSSID[33], apPassword[65];
  uint8_t apChannel, resolution, fps;
  uint32_t bitrate, retryMs, settleMs;
  uint32_t checksum;
};
static_assert(offsetof(DeviceSettings, httpPort)==26 && offsetof(DeviceSettings, checksum)==176,
              "Keep saved device settings compatible");
DeviceSettings device, runningDevice;
bool settingsPending = false;
unsigned long rebootAt = 0;
String settingsError = "";
// Declared early so the Arduino IDE's generated prototypes compile.
struct NetworkConfig;
struct LegacyNetworkConfig;
struct NetworkProfile;
class HttpClient;
uint32_t legacyChecksum(const LegacyNetworkConfig &value);
bool validateProfileAddress(const NetworkProfile &p);
int joinStation(const NetworkProfile &profile);
bool parseProfileSettings(const String &body, NetworkProfile &profile);
uint32_t settingsHash(const DeviceSettings &d);
bool validateSettings(const DeviceSettings &d);
void applyFixedSettings(DeviceSettings &d);
bool saveDeviceSettings();
void applyFixedSettings(DeviceSettings &d) {
  d.httpPort = HTTP_PORT; d.rtspPort = RTSP_PORT;
  memset(d.apPassword, 0, sizeof(d.apPassword)); strcpy(d.apPassword, AP_PASSWORD);
  d.apChannel = AP_CHANNEL_NUMBER;
  d.retryMs = WIFI_RETRY_MS; d.settleMs = WIFI_SETTLE_MS;
}
void defaultSettings() {
  memset(&device, 0, sizeof(device));
  device.magic = 0x414D4432; device.version = 3; device.dhcp = 1;
  uint8_t ip[4] = {192,168,1,1}, gw[4] = {192,168,1,254}, mask[4] = {255,255,255,0};
  memcpy(device.ip, ip, 4); memcpy(device.gateway, gw, 4);
  memcpy(device.mask, mask, 4); memcpy(device.dns, gw, 4);
  device.resolution = VIDEO_HD; device.fps = CAM_FPS;
  device.bitrate = 2000000;
  applyFixedSettings(device);
}
uint32_t settingsHash(const DeviceSettings &d) {
  const uint8_t *p = reinterpret_cast<const uint8_t *>(&d);
  uint32_t hash = 2166136261UL;
  for (size_t i=0; i<offsetof(DeviceSettings, checksum); ++i) { hash ^= p[i]; hash *= 16777619UL; }
  return hash;
}
bool validChannel(unsigned int n) {
  const uint8_t list[] = {1,2,3,4,5,6,7,8,9,10,11,12,13,14,36,40,44,48,52,56,60,64,100,104,108,112,116,120,124,128,132,136,140,144,149,153,157,161,165};
  for (size_t i=0;i<sizeof(list);++i) if (n==list[i]) return true;
  return false;
}
uint32_t ipv4Value(const uint8_t *p) { return (uint32_t(p[0])<<24)|(uint32_t(p[1])<<16)|(uint32_t(p[2])<<8)|p[3]; }
bool validateSettings(const DeviceSettings &d) {
  if (d.version>=3 && d.telemetryDisabled>1) return false;
  if (d.dhcp>1 || !d.httpPort || !d.rtspPort || d.httpPort==d.rtspPort || d.rtspPort==80) return false;
  if (!memchr(d.apPassword,0,sizeof(d.apPassword)) || strlen(d.apPassword)<8 || strlen(d.apPassword)>63) return false;
  if (!validChannel(d.apChannel) || d.fps<1 || d.fps>30 || d.bitrate<128000 || d.bitrate>8000000 ||
      d.retryMs<5000 || d.retryMs>300000 || d.settleMs<1000 || d.settleMs>60000) return false;
  if (d.resolution!=VIDEO_VGA && d.resolution!=VIDEO_HD && d.resolution!=VIDEO_FHD) return false;
  if (!d.dhcp) {
    uint32_t ip=ipv4Value(d.ip), gw=ipv4Value(d.gateway), mask=ipv4Value(d.mask), host=~mask;
    if (!mask || mask==0xFFFFFFFFUL || (host & (host+1)) || host<3 ||
        !d.ip[0] || d.ip[0]==127 || d.ip[0]>=224 || !d.gateway[0] || d.gateway[0]>=224 ||
        (ip & mask)!=(gw & mask) || ip==gw || (ip & host)==0 || (ip & host)==host ||
        (gw & host)==0 || (gw & host)==host || !ipv4Value(d.dns) || d.dns[0]>=224) return false;
  }
  return true;
}
bool saveDeviceSettings() {
  device.magic=0x414D4432; device.version=3; device.checksum=settingsHash(device);
  FlashMemory.begin(FLASH_MEMORY_APP_BASE+FLASH_SIZE, FLASH_SIZE);
  if (!FlashMemory.buf) { FlashMemory.end(); return false; }
  FlashMemory.eraseSector(0);
  const uint8_t *bytes=reinterpret_cast<const uint8_t *>(&device);
  for (size_t i=0;i<sizeof(device);i+=4) {
    uint32_t word=0xFFFFFFFFUL; size_t n=sizeof(device)-i; if(n>4)n=4;
    memcpy(&word,bytes+i,n); FlashMemory.writeWord(i,word);
  }
  memset(FlashMemory.buf,0xFF,FLASH_SIZE); FlashMemory.read(0);
  bool ok=memcmp(FlashMemory.buf,&device,sizeof(device))==0;
  FlashMemory.end(); return ok;
}
const char *resolutionLabel(uint8_t resolution) {
  if(resolution==VIDEO_VGA)return "640 x 480";
  if(resolution==VIDEO_HD)return "1280 x 720";
  if(resolution==VIDEO_FHD)return "1920 x 1080";
  return "unknown";
}
void loadDeviceSettings() {
  defaultSettings();
  DeviceSettings saved = {};
  FlashMemory.begin(FLASH_MEMORY_APP_BASE+FLASH_SIZE,FLASH_SIZE);
  if(FlashMemory.buf) { memset(FlashMemory.buf,0xFF,FLASH_SIZE); FlashMemory.read(0); memcpy(&saved,FlashMemory.buf,sizeof(saved)); }
  FlashMemory.end();
  bool fromFlash=saved.magic==0x414D4432 && (saved.version>=1 && saved.version<=3) && saved.checksum==settingsHash(saved) && validateSettings(saved);
  if(fromFlash) device=saved;
  if(device.version<3) device.telemetryDisabled=0;
  setRunwayTelemetry(!device.telemetryDisabled);
  applyFixedSettings(device);
  runningDevice=device;
  if(fromFlash) Serial.println("[SETTINGS] Device settings loaded from flash");
  else if(saved.magic==0xFFFFFFFFUL) Serial.println("[SETTINGS] No video settings saved yet (flash empty); using defaults");
  else if(saved.magic!=0x414D4432 || (saved.version<1 || saved.version>3)) Serial.println("[SETTINGS] Saved video settings have an unknown format; using defaults");
  else if(saved.checksum!=settingsHash(saved)) Serial.println("[SETTINGS] Saved video settings are damaged (checksum); using defaults");
  else Serial.println("[SETTINGS] Saved video settings are out of range; using defaults");
  Serial.print("[SETTINGS] Resolution: ");Serial.print(resolutionLabel(device.resolution));
  Serial.print(", FPS: ");Serial.print(device.fps);
  Serial.print(", bitrate: ");Serial.print(device.bitrate/1000);Serial.println(" kbps");
  memset(device.hostname,0,sizeof(device.hostname)); memset(device.apSSID,0,sizeof(device.apSSID));
  memset(runningDevice.hostname,0,sizeof(runningDevice.hostname)); memset(runningDevice.apSSID,0,sizeof(runningDevice.apSSID));
  if(fromFlash && (saved.hostname[0] || saved.apSSID[0]))
    Serial.println(saveDeviceSettings()?"[SETTINGS] Removed the old saved camera name from flash":"[SETTINGS] Could not remove the old saved camera name from flash");
  size_t h=0;
  for(const char *c=DEVICE_NAME;*c && h<sizeof(DEVICE_HOSTNAME)-1;++c) {
    if(isalnum(static_cast<unsigned char>(*c))) DEVICE_HOSTNAME[h++]=*c;
    else if(h && DEVICE_HOSTNAME[h-1]!='-') DEVICE_HOSTNAME[h++]='-';
  }
  while(h && DEVICE_HOSTNAME[h-1]=='-') --h;
  DEVICE_HOSTNAME[h]=0;
  if(!h) strcpy(DEVICE_HOSTNAME,"camera");
  if(runningDevice.apChannel==153)runningDevice.apChannel=6; // 2.4 GHz hotspot-compatible initial AP
  strcpy(AP_SSID, DEVICE_NAME);
  strcpy(AP_PASS, runningDevice.apPassword);
  snprintf(AP_CHANNEL,sizeof(AP_CHANNEL),"%u",runningDevice.apChannel);
}
// ---------------- Network configuration structures ----------------
// Each saved network has its own address settings.
struct LegacyNetworkProfile { char ssid[33]; char password[65]; };
struct LegacyNetworkConfig {
  uint32_t magic, version;
  uint8_t count;
  LegacyNetworkProfile profiles[MAX_NETWORKS];
  uint32_t checksum;
};
struct NetworkProfile {
  char ssid[33];
  char password[65];
  uint8_t dhcp;
  uint8_t ip[4], gateway[4], mask[4], dns[4];
};
struct NetworkConfig {
  uint32_t magic;
  uint32_t version;
  uint8_t count;
  NetworkProfile profiles[MAX_NETWORKS];
  uint32_t checksum;
};

NetworkConfig config;
int activeNetwork = -1;
bool reconnectRequested = false;
bool preferSavedForNextConnection = false;
unsigned long applyAfter = 0;
uint32_t connectionGeneration = 0;
bool rtspStarted = false;
int apStartResult = WL_IDLE_STATUS; // Initialization result, not a beacon-health check.
unsigned long lastRetry = 0;
unsigned long lastConnectionAttempt = 0;
// ---------------- Connection monitor ----------------
String requestedSSID = "";
String connectedSSID = "";
String connectionState = "IDLE";
String lastConnectionError = "";
String connectionIP = "";
int connectionRSSI = 0;
// ---------------- Camera and server objects ----------------
VideoSetting videoConfig(
    VIDEO_HD,
    CAM_FPS,
    VIDEO_H264,
    0
);

class HttpClient : public Stream {
  int fd;
  bool alive;
public:
  explicit HttpClient(int socket) : fd(socket), alive(socket>=0) {}
  int available() override { int n=0; if(!alive)return 0; if(lwip_ioctl(fd,FIONREAD,&n)<0)return 0; return n; }
  int read() override {
    uint8_t b; int n=lwip_recv(fd,&b,1,MSG_DONTWAIT);
    if(n==1)return b;
    if(n==0 || (n<0 && errno!=EAGAIN && errno!=EWOULDBLOCK && errno!=EINTR))alive=false;
    delay(1); return -1;
  }
  int peek() override { uint8_t b; int n=lwip_recv(fd,&b,1,MSG_PEEK|MSG_DONTWAIT); return n==1?b:-1; }
  void flush() override {}
  size_t write(uint8_t b) override { return write(&b,1); }
  size_t write(const uint8_t *data,size_t length) override {
    int n=lwip_send(fd,data,length,MSG_DONTWAIT);
    if(n>0)return n;
    if(n==0 || (errno!=EAGAIN && errno!=EWOULDBLOCK && errno!=EINTR))alive=false;
    return 0;
  }
  using Print::write;
  bool connected() { return alive; }
  explicit operator bool() const { return fd>=0; }
  int socketHandle() const { return fd; }
  void releaseSocket() { fd=-1;alive=false; }
  void stop() { if(fd>=0)lwip_close(fd);fd=-1;alive=false; }
};
int recoveryListener=-1, configuredListener=-1;
int listenHttp(uint16_t port) {
  int fd=lwip_socket(AF_INET,SOCK_STREAM,0); if(fd<0)return -1;
  int yes=1; lwip_setsockopt(fd,SOL_SOCKET,SO_REUSEADDR,&yes,sizeof(yes));
  sockaddr_in address={}; address.sin_family=AF_INET; address.sin_port=htons(port); address.sin_addr.s_addr=htonl(INADDR_ANY);
  if(lwip_bind(fd,reinterpret_cast<sockaddr *>(&address),sizeof(address))<0 || lwip_listen(fd,2)<0) { lwip_close(fd);return -1; }
  unsigned long nonblocking=1; if(lwip_ioctl(fd,FIONBIO,&nonblocking)<0) { lwip_close(fd);return -1; }
  return fd;
}
int acceptHttp() {
  int fd=recoveryListener>=0?lwip_accept(recoveryListener,nullptr,nullptr):-1;
  if(fd<0 && configuredListener>=0)fd=lwip_accept(configuredListener,nullptr,nullptr);
  return fd;
}
void beginHttp() {
  recoveryListener=listenHttp(80);
  if(runningDevice.httpPort!=80)configuredListener=listenHttp(runningDevice.httpPort);
  Serial.print("[HTTP] Recovery port 80: ");Serial.println(recoveryListener>=0?"ready":"FAILED");
  if(runningDevice.httpPort!=80) { Serial.print("[HTTP] Configured port: ");Serial.println(configuredListener>=0?"ready":"FAILED"); }
}
int listenRTSP(uint16_t port) {
  int fd=lwip_socket(AF_INET,SOCK_STREAM,0); if(fd<0)return -1;
  int yes=1; lwip_setsockopt(fd,SOL_SOCKET,SO_REUSEADDR,&yes,sizeof(yes));
  sockaddr_in address={}; address.sin_family=AF_INET; address.sin_port=htons(port);
  address.sin_addr.s_addr=htonl(INADDR_ANY);
  if(lwip_bind(fd,reinterpret_cast<sockaddr *>(&address),sizeof(address))<0) { lwip_close(fd);return -1; }
  unsigned long nonblocking=1; if(lwip_ioctl(fd,FIONBIO,&nonblocking)<0) { lwip_close(fd);return -1; }
  return fd;
}
// H.264 RTSP/TCP server with five independent viewer sessions.
class CamMultiRTSP : public MMFModule {
  enum { MAX_VIEWERS=5, MAX_FRAME=262144, MAX_REQUEST=4096, RTP_PAYLOAD=1200, QUEUE_DEPTH=6, OUT_CAP=524288, STALL_MS=15000 };
  struct Frame { uint32_t serial, timestamp, size; uint8_t data[1]; };
  struct Client {
    int fd; bool setup, playing, waitIDR; uint8_t rtpChannel, rtcpChannel;
    uint16_t sequence; uint32_t ssrc, session, touched, deadline;
    size_t used; uint8_t request[MAX_REQUEST];
    uint8_t *out; size_t outLen, outSent; uint32_t lastProgress; // per-viewer output buffer
  };
  Client clients[MAX_VIEWERS];
  QueueHandle_t frames=NULL;
  int listener=-1; uint16_t port=554;
  uint32_t serial=0, lastSerial=0, sessionCounter=0;
  volatile bool networkReady=false;
  uint8_t sps[256],pps[256]; size_t spsLen=0,ppsLen=0;
  TaskHandle_t task=NULL;
  static CamMultiRTSP *instance;
  static void *create(void *) { return instance; }
  static void *destroy(void *) { return NULL; }
  static int control(void *,int,int) { return 0; }
  static int handle(void *ctx,void *input,void *) {
    CamMultiRTSP *self=static_cast<CamMultiRTSP *>(ctx);
    mm_queue_item_t *item=static_cast<mm_queue_item_t *>(input);
    uint32_t number=++self->serial;
    if(!self->networkReady || !self->frames || !item->size || item->size>MAX_FRAME ||
       uxQueueSpacesAvailable(self->frames)==0) return 0;
    Frame *f=static_cast<Frame *>(malloc(offsetof(Frame,data)+item->size));
    if(!f)return 0;
    f->serial=number; f->timestamp=item->timestamp*90U; f->size=item->size;
    memcpy(f->data,reinterpret_cast<void *>(item->data_addr),item->size);
    if(xQueueSend(self->frames,&f,0)!=pdPASS)free(f);
    return 0;
  }
  void closeClient(Client &c) {
    if(c.fd>=0)lwip_close(c.fd);
    if(c.out)free(c.out);
    memset(&c,0,sizeof(c));c.fd=-1;
  }
  // Each viewer has its own buffer, so a slow viewer never blocks the others.
  bool queueBytes(Client &c,const uint8_t *p,size_t n) {
    if(!c.out || c.fd<0)return false;
    size_t pending=c.outLen-c.outSent;
    if(pending+n>OUT_CAP)return false;
    if(c.outLen+n>OUT_CAP){memmove(c.out,c.out+c.outSent,pending);c.outLen=pending;c.outSent=0;}
    if(!pending)c.lastProgress=millis();
    memcpy(c.out+c.outLen,p,n);c.outLen+=n;return true;
  }
  void flush(Client &c) {
    if(c.fd<0 || !c.out)return;
    while(c.outSent<c.outLen) {
      int n=lwip_send(c.fd,c.out+c.outSent,c.outLen-c.outSent,MSG_DONTWAIT);
      if(n>0){c.outSent+=n;c.lastProgress=millis();continue;}
      if(n==0 || (errno!=EWOULDBLOCK && errno!=EAGAIN && errno!=EINTR)){closeClient(c);return;}
      break;
    }
    if(c.outSent==c.outLen){c.outSent=c.outLen=0;return;}
    if(millis()-c.lastProgress>STALL_MS){Serial.println("[RTSP] Dropping stalled viewer");closeClient(c);}
  }
  static bool expired(uint32_t deadline) { return static_cast<int32_t>(millis()-deadline)>=0; }
  static bool sendBytes(int fd,const uint8_t *p,size_t size,uint32_t deadline) {
    while(size) {
      if(expired(deadline))return false;
      int n=lwip_send(fd,p,size,MSG_DONTWAIT);
      if(n>0){p+=n;size-=n;continue;}
      if(n==0 || (errno!=EWOULDBLOCK && errno!=EAGAIN && errno!=EINTR))return false;
      vTaskDelay(1);
    }
    return true;
  }
  static String header(const String &request,const char *key) {
    int start=request.indexOf("\r\n")+2;
    while(start>1 && start<int(request.length())) {
      int end=request.indexOf("\r\n",start);if(end<0 || end==start)break;
      int colon=request.indexOf(':',start);
      if(colon>=start && colon<end) {
        String name=request.substring(start,colon);name.trim();
        if(name.equalsIgnoreCase(key)){String value=request.substring(colon+1,end);value.trim();return value;}
      }
      start=end+2;
    }
    return "";
  }
  static String base64(const uint8_t *p,size_t n) {
    const char *alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    String out;out.reserve(((n+2)/3)*4);
    for(size_t i=0;i<n;i+=3) {
      uint32_t v=uint32_t(p[i])<<16;
      if(i+1<n)v|=uint32_t(p[i+1])<<8;if(i+2<n)v|=p[i+2];
      out+=alphabet[(v>>18)&63];out+=alphabet[(v>>12)&63];
      out+=(i+1<n?alphabet[(v>>6)&63]:'=');out+=(i+2<n?alphabet[v&63]:'=');
    }
    return out;
  }
  void reply(Client &c,const String &seq,int status,const char *reason,const String &extra="",const String &body="") {
    String response="RTSP/1.0 "+String(status)+" "+reason+"\r\nCSeq: "+seq+"\r\nServer: " DEVICE_NAME "/1\r\n"+extra;
    response+="Content-Length: "+String(body.length())+"\r\n\r\n";response+=body;
    if(!queueBytes(c,reinterpret_cast<const uint8_t *>(response.c_str()),response.length())){closeClient(c);return;}
    flush(c);
  }
  void request(Client &c,const String &r) {
    String seq=header(r,"CSeq");if(!seq.length()){closeClient(c);return;}
    // Never reflect a malformed CSeq into response headers.
    for(size_t i=0;i<seq.length();++i)if(!isdigit(static_cast<unsigned char>(seq[i]))){closeClient(c);return;}
    int first=r.indexOf(' '),second=r.indexOf(' ',first+1);
    if(first<1 || second<first){reply(c,seq,400,"Bad Request");return;}
    String method=r.substring(0,first),uri=r.substring(first+1,second);
    if(uri.length()>1024){reply(c,seq,414,"URI Too Long");return;}
    if(uri.indexOf('\r')>=0 || uri.indexOf('\n')>=0){reply(c,seq,400,"Bad Request");return;}
    c.touched=millis();
    if(method=="OPTIONS") {
      reply(c,seq,200,"OK","Public: OPTIONS, DESCRIBE, SETUP, PLAY, PAUSE, TEARDOWN, GET_PARAMETER\r\n");return;
    }
    if(method=="DESCRIBE") {
      if(spsLen<4 || !ppsLen){reply(c,seq,503,"Service Unavailable","Retry-After: 1\r\n");return;}
      char profile[7];snprintf(profile,sizeof(profile),"%02X%02X%02X",sps[1],sps[2],sps[3]);
      String body="v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\ns=" DEVICE_NAME "\r\nc=IN IP4 0.0.0.0\r\nt=0 0\r\na=control:*\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=fmtp:96 packetization-mode=1;profile-level-id=";
      body+=profile;body+=";sprop-parameter-sets=";body+=base64(sps,spsLen);body+=",";body+=base64(pps,ppsLen);
      body+="\r\na=control:trackID=0\r\n";
      if(!uri.endsWith("/"))uri+="/";
      reply(c,seq,200,"OK","Content-Type: application/sdp\r\nContent-Base: "+uri+"\r\n",body);return;
    }
    String supplied=header(r,"Session");int semicolon=supplied.indexOf(';');if(semicolon>=0)supplied=supplied.substring(0,semicolon);
    supplied.trim();
    if(supplied.length() && supplied!=String(c.session)){reply(c,seq,454,"Session Not Found");return;}
    if(method=="SETUP") {
      String transport=header(r,"Transport");
      if(!transport.startsWith("RTP/AVP/TCP") || transport.indexOf("multicast")>=0){reply(c,seq,461,"Unsupported Transport");return;}
      if(!uri.endsWith("trackID=0")){reply(c,seq,404,"Not Found");return;}
      if(c.playing){reply(c,seq,455,"Method Not Valid in This State");return;}
      int pos=transport.indexOf("interleaved=");int a=0,b=1;
      if(pos<0 || sscanf(transport.c_str()+pos,"interleaved=%d-%d",&a,&b)!=2 || a<0 || a>255 || b<0 || b>255 || a==b){reply(c,seq,461,"Unsupported Transport");return;}
      c.rtpChannel=a;c.rtcpChannel=b;c.setup=true;
      char ss[9];snprintf(ss,sizeof(ss),"%08lX",static_cast<unsigned long>(c.ssrc));
      reply(c,seq,200,"OK","Transport: RTP/AVP/TCP;unicast;interleaved="+String(a)+"-"+String(b)+";ssrc="+ss+"\r\nSession: "+String(c.session)+";timeout=120\r\n");return;
    }
    if(!c.setup || supplied!=String(c.session)){reply(c,seq,454,"Session Not Found");return;}
    String session="Session: "+String(c.session)+"\r\n";
    if(method=="PLAY") {
      reply(c,seq,200,"OK",session+"Range: npt=0.000-\r\n");
      if(c.fd>=0){c.playing=true;c.waitIDR=true;}return;
    }
    if(method=="PAUSE"){c.playing=false;reply(c,seq,200,"OK",session);return;}
    if(method=="GET_PARAMETER"){reply(c,seq,200,"OK",session);return;}
    if(method=="TEARDOWN"){reply(c,seq,200,"OK",session);closeClient(c);return;}
    reply(c,seq,405,"Method Not Allowed");
  }
  void readClient(Client &c) {
    int n=lwip_recv(c.fd,c.request+c.used,sizeof(c.request)-c.used,MSG_DONTWAIT);
    if(n==0){closeClient(c);return;}
    if(n<0){if(errno!=EAGAIN && errno!=EWOULDBLOCK && errno!=EINTR)closeClient(c);return;}
    c.used+=n;
    while(c.used && c.fd>=0) {
      size_t consumed=0;
      if(c.request[0]=='$') {
        if(c.used<4)break;
        consumed=4+(size_t(c.request[2])<<8)+c.request[3];
        if(consumed>sizeof(c.request)){closeClient(c);return;}
        if(c.used<consumed)break;
        // A real RTCP packet on this session's channel is also a keepalive.
        if(c.setup && c.request[1]==c.rtcpChannel)c.touched=millis();
      } else {
        size_t end=0;
        for(size_t i=3;i<c.used;++i)if(!memcmp(c.request+i-3,"\r\n\r\n",4)){end=i+1;break;}
        if(!end)break;
        String r;r.reserve(end);for(size_t i=0;i<end;++i)r+=char(c.request[i]);
        String length=header(r,"Content-Length");
        if(length.length()>9){closeClient(c);return;}
        for(size_t i=0;i<length.length();++i)if(!isdigit(static_cast<unsigned char>(length[i]))){closeClient(c);return;}
        long body=length.toInt();
        if(body<0 || body>long(sizeof(c.request)-end)){closeClient(c);return;}
        consumed=end+body;if(c.used<consumed)break;
        request(c,r);if(c.fd<0)return;
      }
      memmove(c.request,c.request+consumed,c.used-consumed);c.used-=consumed;
    }
    if(c.used==sizeof(c.request))closeClient(c);
  }
  static size_t startCode(const uint8_t *p,size_t n,size_t i) {
    if(i+3<=n && p[i]==0 && p[i+1]==0 && p[i+2]==1)return 3;
    if(i+4<=n && p[i]==0 && p[i+1]==0 && p[i+2]==0 && p[i+3]==1)return 4;
    return 0;
  }
  static bool nal(const Frame *f,size_t &cursor,const uint8_t *&p,size_t &n) {
    size_t i=cursor,sc=0;
    while(i<f->size && !(sc=startCode(f->data,f->size,i)))++i;
    if(!sc)return false;
    size_t first=i+sc;i=first;
    while(i<f->size && !startCode(f->data,f->size,i))++i;
    cursor=i;n=i-first;p=f->data+first;
    while(n && p[n-1]==0)--n;
    return n>0;
  }
  bool packet(Client &c,const uint8_t *payload,size_t length,uint32_t timestamp,bool marker) {
    uint8_t b[4+12+RTP_PAYLOAD+2];size_t size=12+length;
    b[0]='$';b[1]=c.rtpChannel;b[2]=size>>8;b[3]=size;
    b[4]=0x80;b[5]=96|(marker?0x80:0);b[6]=c.sequence>>8;b[7]=c.sequence++;
    for(int i=0;i<4;++i){b[8+i]=timestamp>>(24-8*i);b[12+i]=c.ssrc>>(24-8*i);}
    memcpy(b+16,payload,length);
    return queueBytes(c,b,size+4);
  }
  bool sendNAL(Client &c,const uint8_t *p,size_t n,uint32_t timestamp,bool last) {
    if(n<=RTP_PAYLOAD)return packet(c,p,n,timestamp,last);
    uint8_t frag[RTP_PAYLOAD+2];frag[0]=(p[0]&0xE0)|28;uint8_t type=p[0]&31;
    ++p;--n;bool first=true;
    while(n){size_t count=n>RTP_PAYLOAD?RTP_PAYLOAD:n;
      frag[1]=type|(first?0x80:0)|(count==n?0x40:0);memcpy(frag+2,p,count);
      if(!packet(c,frag,count+2,timestamp,last && count==n))return false;
      first=false;p+=count;n-=count;
    }
    return true;
  }
  void consume(Frame *f) {
    bool gap=lastSerial && f->serial!=lastSerial+1;lastSerial=f->serial;
    size_t cursor=0,n=0;const uint8_t *p=NULL;bool idr=false;size_t lastNAL=0;
    while(nal(f,cursor,p,n)) {
      uint8_t type=p[0]&31;
      if(type==7 && n<=sizeof(sps)){memcpy(sps,p,n);spsLen=n;}
      if(type==8 && n<=sizeof(pps)){memcpy(pps,p,n);ppsLen=n;}
      if(type==5)idr=true;
      lastNAL=cursor;
    }
    for(int i=0;i<MAX_VIEWERS;++i) {
      Client &c=clients[i];if(c.fd<0 || !c.playing)continue;
      if(gap)c.waitIDR=true;
      if(c.waitIDR && (!idr || !spsLen || !ppsLen)){flush(c);continue;}
      // If this viewer's buffer is full, skip to the next keyframe.
      size_t pending=c.outLen-c.outSent;
      size_t need=f->size+f->size/16+2048+(c.waitIDR?spsLen+ppsLen+64:0);
      if(pending+need>OUT_CAP){c.waitIDR=true;flush(c);continue;}
      bool ok=true;
      if(c.waitIDR) {
        ok=sendNAL(c,sps,spsLen,f->timestamp,false) && sendNAL(c,pps,ppsLen,f->timestamp,false);
        c.waitIDR=false;
      }
      cursor=0;
      while(ok && nal(f,cursor,p,n))ok=sendNAL(c,p,n,f->timestamp,cursor==lastNAL);
      if(!ok)c.waitIDR=true;
      flush(c);
    }
  }
  static void run(void *p) { static_cast<CamMultiRTSP *>(p)->loop(); }
  void loop() {
    Serial.println("[RTSP] Five-session RTSP/TCP listener ready; select TCP in player");
    for(;;) {
      if(!networkReady) {
        for(int i=0;i<MAX_VIEWERS;++i)if(clients[i].fd>=0)closeClient(clients[i]);
        Frame *old=NULL;while(xQueueReceive(frames,&old,0)==pdPASS)free(old);
        lastSerial=0;vTaskDelay(pdMS_TO_TICKS(20));continue;
      }
      int fd=lwip_accept(listener,NULL,NULL);
      if(fd>=0) {
        int slot=-1;for(int i=0;i<MAX_VIEWERS;++i)if(clients[i].fd<0){slot=i;break;}
        if(slot<0)lwip_close(fd);
        else {
          Client &c=clients[slot];memset(&c,0,sizeof(c));c.fd=fd;
          c.out=static_cast<uint8_t *>(malloc(OUT_CAP));
          if(!c.out){Serial.println("[RTSP] No memory for viewer buffer");closeClient(c);}
          else {
            unsigned long nonblocking=1;lwip_ioctl(fd,FIONBIO,&nonblocking);
            c.session=++sessionCounter;c.ssrc=0x53430000U+c.session;c.sequence=uint16_t(millis());c.touched=millis();
            Serial.print("[RTSP] Viewer slot connected: ");Serial.println(slot+1);
          }
        }
      }
      for(int i=0;i<MAX_VIEWERS;++i)if(clients[i].fd>=0) {
        if(millis()-clients[i].touched>120000UL){closeClient(clients[i]);continue;}
        readClient(clients[i]);
        if(clients[i].fd>=0)flush(clients[i]);
      }
      Frame *f=NULL;
      if(xQueueReceive(frames,&f,pdMS_TO_TICKS(2))==pdPASS){consume(f);free(f);}
      vTaskDelay(1);
    }
  }
public:
  CamMultiRTSP(){for(int i=0;i<MAX_VIEWERS;++i)clients[i].fd=-1;}
  void setNetworkReady(bool value){networkReady=value;}
  bool preparePort(uint16_t value){port=value;return port!=0;}
  int getPort(){return port;}
  void configVideo(VideoSetting &) {}
  bool begin() {
    instance=this;
    static mm_module_t module={create,destroy,control,handle,NULL,NULL,NULL,NULL,MM_TYPE_NONE,MM_TYPE_VSINK,"cam_multi_rtsp"};
    frames=xQueueCreate(QUEUE_DEPTH,sizeof(Frame *));if(!frames)return false;
    _p_mmf_context=mm_module_open(&module);
    if(!_p_mmf_context){vQueueDelete(frames);frames=NULL;return false;}
    listener=listenRTSP(port);
    if(listener<0){mm_module_close(_p_mmf_context);_p_mmf_context=NULL;vQueueDelete(frames);frames=NULL;return false;}
    lwip_listen(listener,MAX_VIEWERS);
    if(xTaskCreate(run,"multiRTSP",8192,this,2,&task)!=pdPASS) {
      lwip_close(listener);listener=-1;mm_module_close(_p_mmf_context);_p_mmf_context=NULL;
      vQueueDelete(frames);frames=NULL;return false;
    }
    return true;
  }
};
CamMultiRTSP *CamMultiRTSP::instance=NULL;

CamMultiRTSP rtsp;
StreamIO videoStreamer(1, 1);

// ---------------- Checksum ----------------
uint32_t configChecksum(
    const NetworkConfig &value
) {
  const uint8_t *data =
      (const uint8_t *)&value;
  size_t length =
      offsetof(NetworkConfig, checksum);
  uint32_t hash = 2166136261UL;
  for (size_t i = 0; i < length; i++) {
    hash ^= data[i];
    hash *= 16777619UL;
  }
  return hash;
}
uint32_t legacyChecksum(const LegacyNetworkConfig &value) {
  const uint8_t *p=reinterpret_cast<const uint8_t *>(&value);
  uint32_t hash=2166136261UL;
  for(size_t i=0;i<offsetof(LegacyNetworkConfig,checksum);++i) { hash^=p[i];hash*=16777619UL; }
  return hash;
}

bool validateProfileAddress(const NetworkProfile &p) {
  if(p.dhcp>1)return false;
  if(p.dhcp)return true;
  uint32_t ip=ipv4Value(p.ip),gw=ipv4Value(p.gateway),mask=ipv4Value(p.mask),host=~mask;
  if(!mask || mask==0xFFFFFFFFUL || (host & (host+1)) || host<3 ||
     !p.ip[0] || p.ip[0]>=224 || p.ip[0]==127 || !p.gateway[0] || p.gateway[0]>=224 ||
     (ip&mask)!=(gw&mask) || ip==gw || (ip&host)==0 || (ip&host)==host ||
     (gw&host)==0 || (gw&host)==host || !ipv4Value(p.dns) || p.dns[0]>=224)return false;
  return true;
}

// ---------------- Flash save ----------------
bool saveConfig() {
  config.magic = CONFIG_MAGIC;
  config.version = CONFIG_VERSION;
  config.checksum = configChecksum(config);
  FlashMemory.begin(
      FLASH_ADDR,
      FLASH_SIZE
  );
  if (!FlashMemory.buf) { FlashMemory.end(); return false; }
  // FlashMemory.write() erases the whole application region; write one sector instead.
  FlashMemory.eraseSector(0);
  const uint8_t *bytes = reinterpret_cast<const uint8_t *>(&config);
  for (size_t offset = 0; offset < sizeof(config); offset += 4) {
    uint32_t word = 0xFFFFFFFFUL;
    size_t n = sizeof(config) - offset;
    if (n > 4) n = 4;
    memcpy(&word, bytes + offset, n);
    FlashMemory.writeWord(offset, word);
  }
  FlashMemory.read(0);
  bool ok = memcmp(FlashMemory.buf, &config, sizeof(config)) == 0;
  FlashMemory.end();
  Serial.println(ok ? "[FLASH] Configuration verified" : "[FLASH] Read-back failed");
  return ok;
}
// ---------------- Flash load ----------------
void loadConfig() {
  memset(&config,0,sizeof(config));
  uint8_t raw[sizeof(NetworkConfig)]={};
  FlashMemory.begin(FLASH_ADDR,FLASH_SIZE);
  if(FlashMemory.buf) { memset(FlashMemory.buf,0xFF,FLASH_SIZE);FlashMemory.read(0);memcpy(raw,FlashMemory.buf,sizeof(raw)); }
  FlashMemory.end();
  NetworkConfig saved={};memcpy(&saved,raw,sizeof(saved));
  bool valid=saved.magic==CONFIG_MAGIC && saved.version==CONFIG_VERSION &&
             saved.count<=MAX_NETWORKS && saved.checksum==configChecksum(saved);
  if(valid) {
    for(int i=0;i<saved.count;++i) {
      const NetworkProfile &p=saved.profiles[i];
      if(!memchr(p.ssid,0,33)||!memchr(p.password,0,65)||!p.ssid[0]||
         (p.password[0]&&strlen(p.password)<8)||strlen(p.password)>63||!validateProfileAddress(p))valid=false;
    }
  }
  if(valid) {config=saved;Serial.println("[FLASH] Per-network IP profiles loaded");}
  else {
    LegacyNetworkConfig old={};memcpy(&old,raw,sizeof(old));
    bool legacy=old.magic==CONFIG_MAGIC && (old.version==4UL||old.version==5UL) &&
                old.count<=MAX_NETWORKS && old.checksum==legacyChecksum(old);
    if(legacy)for(int i=0;i<old.count;++i) {
      if(!memchr(old.profiles[i].ssid,0,33)||!memchr(old.profiles[i].password,0,65)||
         !old.profiles[i].ssid[0] ||
         (old.profiles[i].password[0] && strlen(old.profiles[i].password)<8) ||
         strlen(old.profiles[i].password)>63)legacy=false;
    }
    config.magic=CONFIG_MAGIC;config.version=CONFIG_VERSION;config.count=0;
    if(legacy) {
      config.count=old.count;
      for(int i=0;i<old.count;++i) {
        strncpy(config.profiles[i].ssid,old.profiles[i].ssid,32);
        strncpy(config.profiles[i].password,old.profiles[i].password,64);
        config.profiles[i].dhcp=1; // migration defaults to DHCP, avoiding wrong-subnet static IP
      }
      Serial.println("[FLASH] Migrated saved credentials v4/v5 to per-network DHCP profiles");
    } else if(strlen(DEFAULT_SSID)>0 && strlen(DEFAULT_SSID)<=32) {
      config.count=1;
      strncpy(config.profiles[0].ssid,DEFAULT_SSID,32);
      strncpy(config.profiles[0].password,DEFAULT_PASS,64);
      config.profiles[0].dhcp=1;
      Serial.println("[FLASH] Initialized compiled default profile");
    } else Serial.println("[FLASH] No valid saved network; setup AP only");
    if(!saveConfig())Serial.println("[FLASH] WARNING: profiles not persisted");
  }
  requestedSSID=config.count?String(config.profiles[0].ssid):String("");
  Serial.print("[FLASH] Network count: ");Serial.println(config.count);
  for(int i=0;i<config.count;++i) {Serial.print("[FLASH] ");Serial.print(config.profiles[i].ssid);
     Serial.println(config.profiles[i].dhcp?" (DHCP)":" (Static)");}
}

// ---------------- Add or update network ----------------
bool addNetwork(
    String ssid,
    String password,
    const NetworkProfile *addressSettings = nullptr
) {
  if (strlen(ssid.c_str()) != ssid.length() || strlen(password.c_str()) != password.length()) return false;
  if (ssid.length() == 0 ||
      ssid.length() > 32) {
    return false;
  }
  if ((password.length() && password.length() < 8) ||
      password.length() > 63) {
    return false;
  }
  NetworkConfig previous = config;
  // New network becomes highest priority.
  NetworkProfile selected;
  memset(&selected, 0, sizeof(selected));
  ssid.toCharArray(
      selected.ssid,
      sizeof(selected.ssid)
  );
  password.toCharArray(
      selected.password,
      sizeof(selected.password)
  );
  selected.dhcp = 1;
  if(addressSettings) {
    selected.dhcp=addressSettings->dhcp;
    memcpy(selected.ip,addressSettings->ip,4);
    memcpy(selected.gateway,addressSettings->gateway,4);
    memcpy(selected.mask,addressSettings->mask,4);
    memcpy(selected.dns,addressSettings->dns,4);
  } else {
    for(int i=0;i<config.count;++i)if(ssid==String(config.profiles[i].ssid)) {
      selected.dhcp=config.profiles[i].dhcp;
      memcpy(selected.ip,config.profiles[i].ip,4);
      memcpy(selected.gateway,config.profiles[i].gateway,4);
      memcpy(selected.mask,config.profiles[i].mask,4);
      memcpy(selected.dns,config.profiles[i].dns,4);break;
    }
  }
  if(!validateProfileAddress(selected))return false;
  NetworkProfile reordered[MAX_NETWORKS];
  memset(reordered, 0, sizeof(reordered));
  reordered[0] = selected;
  int count = 1;
  for (int i = 0; i < config.count; i++) {
    if (ssid == String(config.profiles[i].ssid)) {
      continue;
    }
    if (count >= MAX_NETWORKS) {
      break;
    }
    reordered[count++] = config.profiles[i];
  }
  memcpy(
      config.profiles,
      reordered,
      sizeof(reordered)
  );
  config.count = count;
  if (!saveConfig()) { config = previous; return false; }
  preferSavedForNextConnection = true;
  requestedSSID = ssid;
  connectionState = "CONNECTING";
  lastConnectionError = "";
  lastConnectionAttempt = millis();
  reconnectRequested = true;
  applyAfter = millis() + 1200UL;
  Serial.print("[WIFI] Requested SSID: ");
  Serial.println(requestedSSID);
  return true;
}
// ---------------- Delete saved network ----------------
bool connectSavedProfile(int index) {
  if(index<0 || index>=config.count)return false;
  if(index>0) {
    NetworkProfile selected=config.profiles[index];
    return addNetwork(String(selected.ssid),String(selected.password),&selected);
  }
  preferSavedForNextConnection=true;
  requestedSSID=config.profiles[0].ssid;
  connectionState="CONNECTING";lastConnectionError="";
  lastConnectionAttempt=millis();reconnectRequested=true;
  applyAfter=millis()+1200UL;
  return true;
}
bool removeNetwork(int index) {
  if (index < 0 ||
      index >= config.count) {
    return false;
  }
  NetworkConfig previous = config;
  for (int i = index; i < config.count - 1; i++) {
    config.profiles[i] = config.profiles[i + 1];
  }
  config.count--;
  memset(
      &config.profiles[config.count],
      0,
      sizeof(NetworkProfile)
  );
  if (!saveConfig()) { config = previous; return false; }
  requestedSSID = config.count ? String(config.profiles[0].ssid) : String("");
  connectionState = "CONNECTING";
  lastConnectionError = "";
  reconnectRequested = true;
  applyAfter = millis() + 1200UL;
  return true;
}
// ---------------- Connection status helpers ----------------
String ipToString(IPAddress ip) {
  char buffer[16];
  snprintf(
      buffer,
      sizeof(buffer),
      "%u.%u.%u.%u",
      (unsigned int)ip[0],
      (unsigned int)ip[1],
      (unsigned int)ip[2],
      (unsigned int)ip[3]
  );
  return String(buffer);
}
// ---------------- Connect to saved networks ----------------
// Only this worker task calls the station Wi-Fi APIs.
struct ConnectionJob { uint32_t generation; uint8_t count; NetworkProfile profiles[MAX_NETWORKS + 1]; };
struct ConnectionReport {
  uint32_t generation;
  char state[16], requested[33], actual[33], ip[16], error[128];
  int rssi, index;
  unsigned long attemptedAt;
};
void publishConnection(ConnectionReport &report); // Prevent Arduino's early auto-prototype.
QueueHandle_t connectionJobs = nullptr;
QueueHandle_t connectionReports = nullptr;
#define MAX_SCAN_NETWORKS 16
struct NearbyNetwork { char ssid[33]; int32_t rssi; bool secured; };
struct ScanReport {
  bool scanning, failed;
  int count;
  unsigned long completedAt;
  NearbyNetwork networks[MAX_SCAN_NETWORKS];
};
QueueHandle_t scanRequests=nullptr,scanReports=nullptr;
ScanReport nearby={};
void scanNearby(ScanReport &result);
void scanNearby(ScanReport &result) {
  result.scanning=true;result.failed=false;
  xQueueOverwrite(scanReports,&result);
  int count=WiFi.scanNetworks();
  result.count=0;result.failed=count<0;
  for(int i=0;i<count;++i) {
    const char *ssid=WiFi.SSID(static_cast<uint8_t>(i));
    if(!ssid || !ssid[0] || strcmp(ssid,AP_SSID)==0)continue;
    int found=-1;for(int j=0;j<result.count;++j)if(strcmp(result.networks[j].ssid,ssid)==0)found=j;
    int32_t signal=WiFi.RSSI(static_cast<uint8_t>(i));
    if(found<0) { if(result.count>=MAX_SCAN_NETWORKS)continue;found=result.count++;memset(&result.networks[found],0,sizeof(NearbyNetwork)); }
    else if(signal<=result.networks[found].rssi)continue;
    strncpy(result.networks[found].ssid,ssid,32);result.networks[found].rssi=signal;
    result.networks[found].secured=WiFi.encryptionType(static_cast<uint8_t>(i))!=ENC_TYPE_NONE;
  }
  for(int i=0;i<result.count;++i)for(int j=i+1;j<result.count;++j)
    if(result.networks[j].rssi>result.networks[i].rssi) { NearbyNetwork temp=result.networks[i];result.networks[i]=result.networks[j];result.networks[j]=temp; }
  result.scanning=false;result.completedAt=millis();
  xQueueOverwrite(scanReports,&result);
}
bool workerReady = false;
bool stationReady = false;
volatile bool liveNetValid = false;
uint8_t liveIp[4] = {0,0,0,0}, liveMask[4] = {0,0,0,0}, liveGw[4] = {0,0,0,0}, liveDns[4] = {0,0,0,0};
// First DNS server the station currently uses, or false if none is assigned.
bool currentDnsServer(uint8_t out[4]) {
#if LWIP_DNS
  for (int i = 0; i < DNS_MAX_SERVERS; ++i) {
    const ip_addr_t *dns = dns_getserver(i);
    if (dns == NULL || ip_addr_isany(dns)) continue;
    const uint32_t value = ip4_addr_get_u32(ip_2_ip4(dns));
    memcpy(out, &value, 4);
    if (out[0] && out[0] < 224) return true;
  }
#endif
  memset(out, 0, 4);
  return false;
}

char pageNotice[128] = "";
void publishConnection(ConnectionReport &report) {
  xQueueOverwrite(connectionReports, &report);
}
// WiFi.config() in SDK 4.1.0 forces static IP and changes the AP, so the station
// is joined and addressed directly through the SDK instead.
bool setInterfaceAddress(uint8_t index, IPAddress ip, IPAddress mask, IPAddress gw) {
  ip4_addr_t a, m, g;
  IP4_ADDR(&a,ip[0],ip[1],ip[2],ip[3]);
  IP4_ADDR(&m,mask[0],mask[1],mask[2],mask[3]);
  IP4_ADDR(&g,gw[0],gw[1],gw[2],gw[3]);
  return netifapi_netif_set_addr(&xnetif[index],&a,&m,&g)==ERR_OK;
}
bool separateSetupSubnet(IPAddress stationIP, IPAddress stationMask) {
  const uint8_t choices[][4]={{192,168,1,1},{192,168,4,1},{172,31,255,1},{10,255,255,1}};
  uint8_t ip[4],mask[4];
  for(int b=0;b<4;++b){ip[b]=stationIP[b];mask[b]=stationMask[b];}
  uint32_t sta=ipv4Value(ip),sm=ipv4Value(mask);
  IPAddress chosen(0,0,0,0);
  for(size_t i=0;i<sizeof(choices)/sizeof(choices[0]);++i) {
    uint32_t candidate=ipv4Value(choices[i]);
    // Overlap if either network contains the other's base; masks are contiguous.
    uint32_t common=sm & 0xFFFFFF00UL;
    if(sm && (candidate&common)==(sta&common))continue;
    chosen=IPAddress(choices[i]);break;
  }
  if(!chosen[0]){Serial.println("[AP] No disjoint recovery subnet available");return false;}
  IPAddress previous=WiFi.localIP(1);
  if(previous==chosen)return true;
  // Changing the AP subnet invalidates existing setup-client leases. Rejoin AP.
  dhcps_deinit();
  bool ok=setInterfaceAddress(1,chosen,IPAddress(255,255,255,0),chosen);
  dhcps_init(&xnetif[1]);
  Serial.print("[AP] Setup address: http://");Serial.print(WiFi.localIP(1));
  Serial.println("/ - rejoin setup Wi-Fi to renew its address");
  return ok;
}
int joinStation(const NetworkProfile &profile) {
  wifi_disconnect();
  // disconnect() alone neither stops DHCP nor clears the old interface address.
  LwIP_DHCP_stop(0);
  liveNetValid=false;
  if(!setInterfaceAddress(0,IPAddress(0,0,0,0),IPAddress(0,0,0,0),IPAddress(0,0,0,0)))
    return WL_CONNECT_FAILED;
  // Wait for old association to go away; do not race disconnect with a new join.
  unsigned long start=millis();
  while(wifi_is_connected_to_ap()==0 && millis()-start<2000UL)vTaskDelay(pdMS_TO_TICKS(20));
  if(wifi_is_connected_to_ap()==0)return WL_CONNECT_FAILED;
  if(!profile.dhcp && !separateSetupSubnet(IPAddress(profile.ip),IPAddress(profile.mask)))
    return WL_CONNECT_FAILED;
  rtw_network_info_t target={};
  target.ssid.len=strlen(profile.ssid);
  memcpy(target.ssid.val,profile.ssid,target.ssid.len);
  target.security_type=profile.password[0]?RTW_SECURITY_WPA2_AES_PSK:RTW_SECURITY_OPEN;
  target.password=profile.password[0]?reinterpret_cast<unsigned char *>(const_cast<char *>(profile.password)):nullptr;
  target.password_len=strlen(profile.password);target.key_id=0;
  Serial.print("[STA] Associating: ");Serial.println(profile.ssid);
  int joined=wifi_connect(&target,1); // Blocking SDK call, owned only by this worker.
  Serial.print("[STA] Join result: ");Serial.println(joined);
  if(joined!=RTW_SUCCESS)return WL_CONNECT_FAILED;
  Serial.print("[STA] Associated; address mode for ");Serial.print(profile.ssid);
  if(profile.dhcp) Serial.println(": DHCP");
  else { Serial.print(": static ");Serial.println(IPAddress(profile.ip)); }
  if(profile.dhcp) {
    // Clear a preceding static profile's DNS; DHCP supplies the new router DNS.
    WiFi.setDNS(IPAddress(0,0,0,0));
    uint8_t result=LwIP_DHCP(0,DHCP_START);
    Serial.print("[STA] DHCP result: ");Serial.println(result);
    if(result!=DHCP_ADDRESS_ASSIGNED){wifi_disconnect();return WL_CONNECT_FAILED;}
  } else {
    if(!setInterfaceAddress(0,IPAddress(profile.ip),IPAddress(profile.mask),IPAddress(profile.gateway)))
      {wifi_disconnect();return WL_CONNECT_FAILED;}
    WiFi.setDNS(IPAddress(profile.dns));
  }
  if(!separateSetupSubnet(WiFi.localIP(0),WiFi.subnetMask(0)))
    {wifi_disconnect();return WL_CONNECT_FAILED;}
  return WL_CONNECTED;
}

void connectionWorker(void *) {
  ConnectionJob job = {};
  ConnectionReport report = {};
  bool haveJob = false;
  unsigned long retryAt = 0;
  ScanReport scan={};
  wifi_config_autoreconnect(0,0,0);
  for (;;) {
    uint8_t scanNow=0;
    if(scanRequests && scanReports && !uxQueueMessagesWaiting(connectionJobs) &&
       (xQueueReceive(scanRequests,&scanNow,0)==pdPASS))
      scanNearby(scan); // Same worker owns scanning and connection APIs.
    if (xQueueReceive(connectionJobs, &job, pdMS_TO_TICKS(200)) == pdPASS) {
      haveJob = true;
      retryAt = 0;
    }
    if (!haveJob) continue;
    if (retryAt && (int32_t)(millis() - retryAt) < 0) {
      if (report.actual[0] && WiFi.status() != WL_CONNECTED) {
        memset(report.actual, 0, sizeof(report.actual));
        memset(report.ip, 0, sizeof(report.ip));
        report.rssi = 0;
        strcpy(report.state, "DISCONNECTED");
        publishConnection(report);
      }
      continue;
    }
    if (retryAt && report.actual[0] && WiFi.status() == WL_CONNECTED) {
      report.rssi = WiFi.RSSI();
      IPAddress ip = WiFi.localIP(0);
      snprintf(report.ip, sizeof(report.ip), "%u.%u.%u.%u", ip[0], ip[1], ip[2], ip[3]);
      publishConnection(report);
      retryAt = millis() + 1000UL;
      continue;
    }
    memset(&report, 0, sizeof(report));
    report.generation = job.generation;
    report.index = -1;
    if (job.count) strncpy(report.requested, job.profiles[0].ssid, 32);
    strcpy(report.state, job.count ? "CONNECTING" : "IDLE");
    report.attemptedAt = millis();
    if (!job.count) {
      wifi_disconnect(); LwIP_DHCP_stop(0); liveNetValid=false;
      setInterfaceAddress(0,IPAddress(0,0,0,0),IPAddress(0,0,0,0),IPAddress(0,0,0,0));
      separateSetupSubnet(IPAddress(0,0,0,0),IPAddress(0,0,0,0));
      strcpy(report.error, "No saved WiFi networks. Add one below.");
      publishConnection(report);
      haveJob = false;
      continue;
    }
    bool replaced = false;
    for (int i = 0; i < job.count; ++i) {
      if (uxQueueMessagesWaiting(connectionJobs)) { replaced = true; break; }
      snprintf(report.error, sizeof(report.error), "Trying candidate %d of %d: %s", i + 1, job.count, job.profiles[i].ssid);
      publishConnection(report);
      Serial.print("[STA] Trying: "); Serial.println(job.profiles[i].ssid);
      int result = joinStation(job.profiles[i]);
      unsigned long started = millis();
      bool connected = false;
      do {
        if (uxQueueMessagesWaiting(connectionJobs)) { replaced = true; break; }
        IPAddress ip = WiFi.localIP(0);
        const char *actual = WiFi.SSID();
        connected = WiFi.status() == WL_CONNECTED && (ip[0] || ip[1] || ip[2] || ip[3]) && actual && strcmp(actual, job.profiles[i].ssid) == 0;
        if (connected && !job.profiles[i].dhcp) {
          bool correctIP=true;
          for(int b=0;b<4;++b)if(ip[b]!=job.profiles[i].ip[b])correctIP=false;
          if(!correctIP) {
            Serial.print("[STA] REJECTED: ");Serial.print(job.profiles[i].ssid);
            Serial.print(" has IP ");Serial.print(ip);
            Serial.print(" instead of ");Serial.println(IPAddress(job.profiles[i].ip));
            connected=false; // Prevent marking a wrong-IP connection as successful.
            break; // Try next saved profile using its own DHCP/static settings.
          }
        }
        if (connected) {
          if(!job.profiles[i].dhcp) {
            bool same=true;for(int b=0;b<4;++b)if(ip[b]!=job.profiles[i].ip[b])same=false;
            Serial.print(same?"[STA] Static IP active: ":"[STA] Static IP not applied; current IP is ");
            Serial.println(ip);
            if(!same) {
              Serial.print("[STA] Expected static IP: "); Serial.println(IPAddress(job.profiles[i].ip));
              Serial.println("[STA] Make sure this address is outside the router's DHCP range.");
            }
          }
          {
            IPAddress mask = WiFi.subnetMask(), gw = WiFi.gatewayIP();
            for (int b = 0; b < 4; ++b) { liveIp[b] = ip[b]; liveMask[b] = mask[b]; liveGw[b] = gw[b]; }
            if (!currentDnsServer(liveDns)) memcpy(liveDns, liveGw, 4);
            Serial.print("[STA] Gateway: ");Serial.print(gw);
            Serial.print(", netmask: ");Serial.print(mask);
            Serial.print(", DNS: ");Serial.println(IPAddress(liveDns));
            liveNetValid = true;
          }
          strncpy(report.actual, actual, 32);
          snprintf(report.ip, sizeof(report.ip), "%u.%u.%u.%u", ip[0], ip[1], ip[2], ip[3]);
          report.rssi = WiFi.RSSI(); report.index = i;
          strcpy(report.state, i == 0 ? "CONNECTED" : "FALLBACK");
          if (i) snprintf(report.error, sizeof(report.error), "Requested WiFi failed. Using saved network: %s", report.actual);
          else report.error[0] = 0;
          publishConnection(report);
          break;
        }
        if (result == WL_CONNECT_FAILED) break;
        vTaskDelay(pdMS_TO_TICKS(200));
      } while (millis() - started < runningDevice.settleMs);
      if (connected || replaced) break;
      Serial.print("[STA] Failed: "); Serial.println(job.profiles[i].ssid);
    }
    if (replaced) {
      wifi_disconnect(); LwIP_DHCP_stop(0);
      continue;
    }
    if (!report.actual[0]) {
      wifi_disconnect(); LwIP_DHCP_stop(0); liveNetValid=false;
      setInterfaceAddress(0,IPAddress(0,0,0,0),IPAddress(0,0,0,0),IPAddress(0,0,0,0));
      separateSetupSubnet(IPAddress(0,0,0,0),IPAddress(0,0,0,0));
      strcpy(report.state, "FAILED");
      strcpy(report.error, "Saved WiFi profiles failed; retrying in priority order.");
      publishConnection(report);
    }
    retryAt = millis() + runningDevice.retryMs;
  }
}
bool hasStationIP() { return stationReady; }
bool connectSavedNetworks() {
  if (!workerReady) {
    connectionState = "FAILED";
    lastConnectionError = "Connection task unavailable; restart the board.";
    return false;
  }
  ConnectionJob job = {};
  job.generation = ++connectionGeneration;
  // Try saved networks in priority order.
  preferSavedForNextConnection=false;
  for(int i=0;i<config.count && job.count<MAX_NETWORKS;++i)
    job.profiles[job.count++]=config.profiles[i];
  Serial.println("[PRIORITY] Boot/reconnect order:");
  for(int i=0;i<job.count;++i) {
    Serial.print("[PRIORITY] ");Serial.print(i+1);Serial.print(": ");
    Serial.print(job.profiles[i].ssid);
    Serial.println(job.profiles[i].dhcp?" (DHCP)":" (STATIC)");
  }
  stationReady = false;
  rtsp.setNetworkReady(false);
  connectedSSID = ""; connectionIP = ""; connectionRSSI = 0;
  activeNetwork = -1;
  requestedSSID = job.count ? String(job.profiles[0].ssid) : String("");
  connectionState = job.count ? "CONNECTING" : "IDLE";
  lastConnectionError = "";
  return xQueueOverwrite(connectionJobs, &job) == pdPASS;
}
void serviceConnection() {
  if(scanReports)xQueueReceive(scanReports,&nearby,0);
  ConnectionReport report;
  if (connectionReports && xQueueReceive(connectionReports, &report, 0) == pdPASS) {
    if (reconnectRequested || report.generation != connectionGeneration) return;
    bool statusChanged=connectionState!=String(report.state) || connectionIP!=String(report.ip);
    connectionState = report.state; requestedSSID = report.requested;
    connectedSSID = report.actual; connectionIP = report.ip;
    connectionRSSI = report.rssi; activeNetwork = report.index;
    lastConnectionAttempt = report.attemptedAt;
    lastConnectionError = report.error;
    stationReady = report.actual[0] && report.ip[0];
    if(statusChanged) {
      Serial.print("[STATUS] ");Serial.println(connectionState);
      Serial.print("[STATUS] Router IP: ");Serial.println(connectionIP);
      if(stationReady && rtspStarted)printRTSP();
    }
  }
}

// ---------------- Start concurrent access point ----------------
void startAccessPoint() {
  Serial.println("[AP] Configuring requested setup AP subnet 192.168.1.0/24");
  Serial.println("[AP] Enabling concurrent mode");
  WiFi.enableConcurrent();
  Serial.print("[AP] SSID: ");
  Serial.println(AP_SSID);
  Serial.print("[AP] Channel: ");
  Serial.println(AP_CHANNEL);
  int status = WiFi.apbegin(
      AP_SSID,
      AP_PASS,
      AP_CHANNEL,
      0
  );
  apStartResult = status;
  Serial.print("[AP] Start result: ");
  Serial.println(status);
  delay(300);
  Serial.print("[AP] Setup page IP: ");
  Serial.println(WiFi.localIP(1));
  Serial.print("[AP] Gateway: ");
  Serial.println(WiFi.gatewayIP(1));
}
// ---------------- RTSP video server ----------------
void printRTSP() {
  if (stationReady) {
    Serial.print("[RTSP] rtsp://");
    Serial.print(connectionIP);
    Serial.print(":");
    Serial.println(rtsp.getPort());
  }
}
void startRTSP() {
  if (rtspStarted) {
    return;
  }
  Serial.println("[CAMERA] Starting H264 encoder");
  videoConfig=VideoSetting(runningDevice.resolution,runningDevice.fps,VIDEO_H264,0);
  // SDK 4.1.0 leaves rotation unset in a temporary VideoSetting.
  videoConfig.setRotation(0);
  videoConfig.setBitrate(runningDevice.bitrate);
  Serial.print("[CAMERA] H264 dimensions: ");Serial.print(videoConfig.width());Serial.print('x');Serial.println(videoConfig.height());
  Serial.print("[CAMERA] FPS: ");Serial.println(videoConfig.fps());
  Serial.println("[CAMERA] Rotation: 0");
  Camera.configVideoChannel(
      VIDEO_CHANNEL,
      videoConfig
  );
  configureDetectionChannels(videoConfig);
  Camera.videoInit();
  Serial.print("[CAMERA] Open status: ");Serial.println(Camera.cameraOpenStatus());
  if (!rtsp.preparePort(runningDevice.rtspPort) || !rtsp.begin()) {
    Serial.println("[RTSP] Multi-viewer server allocation/listener failed");
    return;
  }
  videoStreamer.registerInput(
      Camera.getStream(VIDEO_CHANNEL)
  );
  videoStreamer.registerOutput(rtsp);
  if (videoStreamer.begin() != 0) {
    Serial.println("[RTSP] StreamIO failed");
    return;
  }
  Camera.channelBegin(VIDEO_CHANNEL);
  Camera.printInfo();
  applyIspSettings(); // saved exposure, white balance, etc. from the Camera (ISP) page
  rtspStarted = true;
  startDetectionChannels(videoConfig);
  rtsp.setNetworkReady(stationReady);
  Serial.println("[RTSP] Server ready (RTSP over TCP, up to 5 viewers)");
  printRTSP();
}
// ---------------- HTML, URL and JSON helpers ----------------
String escapeHTML(String value) {
  value.replace("&", "&amp;");
  value.replace("<", "&lt;");
  value.replace(">", "&gt;");
  value.replace("\"", "&quot;");
  value.replace("'", "&#39;");
  return value;
}
String escapeJSON(const String &input) {
  String output = "";
  for (unsigned int i = 0; i < input.length(); i++) {
    char c = input[i];
    if (c == '"' || c == '\\') {
      output += '\\';
      output += c;
    }
    else if ((unsigned char)c < 0x20) {
      output += ' ';
    }
    else {
      output += c;
    }
  }
  return output;
}
String urlDecode(const String &input) {
  String result = "";
  for (unsigned int i = 0; i < input.length(); i++) {
    if (input[i] == '+') {
      result += ' ';
    } else if (
        input[i] == '%' &&
        i + 2 < input.length()
    ) {
      char hex[3] = {
        input[i + 1],
        input[i + 2],
        '\0'
      };
      char *end = nullptr;
      long decoded = strtol(hex, &end, 16);
      if (end != hex + 2 || decoded <= 0 || decoded > 255) return "";
      result += (char)decoded;
      i += 2;
    } else if (input[i] == '%') {
      return "";
    } else {
      result += input[i];
    }
  }
  return result;
}
String formValue(
    const String &body,
    const String &name
) {
  const char *data=body.c_str();size_t length=body.length(),keyLength=name.length();
  for(size_t start=0;start<length;) {
    size_t end=start;while(end<length && data[end]!='&')++end;
    size_t equals=start;while(equals<end && data[equals]!='=')++equals;
    if(equals<end && equals-start==keyLength && memcmp(data+start,name.c_str(),keyLength)==0)
      return urlDecode(body.substring(equals+1,end));
    start=end+1;
  }
  return "";
}
// ---------------- Configuration webpage ----------------
void field(Print &out,const char *label,const char *name,const String &value,const char *type="text") {
  out.print("<label>");out.print(label);out.print("<input name='");out.print(name);
  out.print("' type='");out.print(type);out.print("' value='");out.print(escapeHTML(value));out.println("'></label>");
}
void renderPage(Print &out,const String &message="") {
  out.print("<!doctype html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Airport Dubai · ");
  out.print(DEVICE_NAME);
  out.print(R"WIFICSS( Wi-Fi</title><style>
:root{color-scheme:dark;font:16px/1.5 Inter,system-ui,sans-serif}
body{margin:0;background:#11161c;color:#edf2f5}
main{width:min(56rem,calc(100% - 2rem));margin:1.5rem auto}
nav.pages{display:flex;flex-wrap:wrap;gap:.5rem;margin-bottom:1rem}
nav.pages a{padding:.4rem .75rem;border-radius:.35rem;border:1px solid #455761;color:#edf2f5;text-decoration:none}
nav.pages a[aria-current]{background:#54e4df;border-color:#54e4df;color:#10262d;font-weight:650}
h1{font-size:clamp(1.35rem,5vw,2rem);margin:0}
h2{font-size:1.1rem;margin:0 0 .5rem}
p{margin:.35rem 0 .8rem;color:#bac7cf}
a{color:#91f4e9}
.panel{padding:.9rem 1rem;background:#1b242c;border-radius:.5rem;margin-top:1rem}
.notice{padding:.7rem 1rem;border-radius:.5rem;background:#203a3f;border:1px solid #54e4df;color:#edf2f5;margin-top:1rem}
.row{display:grid;grid-template-columns:11rem 1fr;gap:.7rem;align-items:center;margin:.55rem 0}
.status{display:grid;grid-template-columns:11rem 1fr;gap:.2rem .7rem;margin:0}
.status dt{color:#bac7cf}.status dd{margin:0;overflow-wrap:anywhere}
input,select{font:inherit;color:inherit;background:#11161c;border:1px solid #455761;border-radius:.35rem;padding:.45rem .6rem;width:100%;box-sizing:border-box;min-width:0}
input[type=checkbox]{width:auto}
.check{display:flex;gap:.5rem;align-items:center;margin:.3rem 0 .6rem 11.7rem;color:#bac7cf}
.scan{margin:0 0 .5rem 11.7rem}.scan span{color:#bac7cf}
.controls{display:flex;flex-wrap:wrap;gap:.55rem;align-items:center;margin-top:.85rem}
button,.button{font:inherit;padding:.5rem .85rem;color:inherit;background:#242f39;border:1px solid #455761;border-radius:.35rem;cursor:pointer;text-decoration:none}
button.primary{background:#91f4e9;color:#10262d;border-color:#91f4e9;font-weight:650}
button.danger{border-color:#b85c5c}
button:focus-visible,input:focus-visible,select:focus-visible,a:focus-visible{outline:2px solid #ffcc72;outline-offset:2px}
button:disabled{opacity:.5}
#staticFields[hidden]{display:none}
.saved{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;justify-content:space-between;padding:.6rem 0;border-top:1px solid #2c3a45}
.saved:first-of-type{border-top:0}
.saved span small{color:#bac7cf;margin-left:.4rem}
@media(max-width:34rem){.row,.status{grid-template-columns:1fr}.check,.scan{margin-left:0}}
</style></head><body><main>
<nav class='pages'><a href='/' aria-current='page'>Wi-Fi</a><a href='/camera'>Camera (ISP)</a><a href='/detection-area'>Detection zones</a><a href='/detection-objects'>Detection switches</a></nav>
)WIFICSS");
  out.print("<h1>Airport Dubai · ");out.print(DEVICE_NAME);out.print(" · Wi-Fi</h1>");
  if(message.length()) { out.print("<p class='notice' role='status'>");out.print(escapeHTML(message));out.print("</p>"); }

  // ---- Connection status ----
  out.print("<section class='panel'><h2>Connection</h2><dl class='status'><dt>Status</dt><dd>");
  out.print(escapeHTML(connectionState));
  out.print("</dd><dt>Network</dt><dd>");out.print(connectedSSID.length()?escapeHTML(connectedSSID):String("Not connected"));
  out.print("</dd><dt>Camera IP</dt><dd>");out.print(connectionIP.length()?escapeHTML(connectionIP):String("-"));
  if(stationReady) { out.print("</dd><dt>Signal</dt><dd>");out.print(connectionRSSI);out.print(" dBm"); }
  if(rtspStarted && stationReady) { out.print("</dd><dt>Video stream</dt><dd>rtsp://");out.print(connectionIP);out.print(":");out.print(rtsp.getPort()); }
  out.print("</dd><dt>Setup page</dt><dd>http://");out.print(ipToString(WiFi.localIP(1)));out.print("/</dd></dl>");
  if(lastConnectionError.length()) { out.print("<p>");out.print(escapeHTML(lastConnectionError));out.print("</p>"); }
  out.print("<div class='controls'><a class='button' href='/'>Refresh status</a></div></section>");

  out.print("<section class='panel'><h2>Camera telemetry</h2><p>MQTT camera and runway reports are <strong>");
  out.print(device.telemetryDisabled ? "OFF" : "ON");
  out.print("</strong>. Video and local detection stay active when reporting is off.</p>"
            "<form method='POST' action='/' class='controls'>"
            "<input type='hidden' name='operation' value='telemetry'>");
  if(device.telemetryDisabled)
    out.print("<button class='primary' name='enabled' value='1'>Turn telemetry ON</button>");
  else
    out.print("<button name='enabled' value='0'>Turn telemetry OFF</button>");
  out.print("</form></section>");

  // ---- Add or update a network ----
  out.print("<section class='panel'><h2>Add a Wi-Fi network</h2>");
  out.print("<div class='row'><span>Nearby networks</span><select id='nearbyNetworks'><option value=''>");
  if(nearby.scanning)out.print("Scanning…");
  else if(!nearby.completedAt)out.print("Press Scan to find networks");
  else if(nearby.failed)out.print("Scan failed, press Scan again");
  else if(!nearby.count)out.print("No networks found");
  else out.print("Choose a network");
  out.print("</option>");
  for(int i=0;i<nearby.count;++i) {
    out.print("<option value='");out.print(escapeHTML(String(nearby.networks[i].ssid)));out.print("'>");
    out.print(escapeHTML(String(nearby.networks[i].ssid)));out.print(" (");out.print(nearby.networks[i].rssi);
    out.print(nearby.networks[i].secured?" dBm)":" dBm, open)");out.print("</option>");
  }
  out.print("</select></div>");
  if(workerReady && scanRequests && scanReports)
    out.print("<form method='POST' action='/' class='controls scan'><input type='hidden' name='operation' value='scan'><button>Scan</button>"
              "<span>then press Refresh status to see the list</span></form>");

  // Live address of the current connection, used to pre-fill Static mode.
  out.print("<form method='POST' action='/' autocomplete='off' id='networkForm'");
  if(liveNetValid && connectedSSID.length()) {
    out.print(" data-live-ssid='");out.print(escapeHTML(connectedSSID));
    out.print("' data-live-ip='");out.print(ipToString(IPAddress(liveIp)));
    out.print("' data-live-gateway='");out.print(ipToString(IPAddress(liveGw)));
    out.print("' data-live-mask='");out.print(ipToString(IPAddress(liveMask)));
    out.print("' data-live-dns='");out.print(ipToString(IPAddress(liveDns)));out.print("'");
  }
  out.print("><input type='hidden' name='operation' value='save'>");
  out.print("<div class='row'><label for='ssid'>Network name (SSID)</label><input id='ssid' name='ssid' maxlength='32' required></div>");
  out.print("<div class='row'><label for='pass'>Password</label><input id='pass' name='pass' type='password' maxlength='63' placeholder='Leave empty for an open network'></div>");
  out.print("<label class='check'><input type='checkbox' id='showWifiPassword'> Show password</label>");
  // Each saved SSID's own address settings, loaded when that SSID is chosen.
  for(int i=0;i<config.count;++i) {
    const NetworkProfile &p=config.profiles[i];
    out.print("<span hidden class='savedProfile' data-ssid='");out.print(escapeHTML(String(p.ssid)));
    out.print("' data-dhcp='");out.print(p.dhcp?1:0);
    if(!p.dhcp) {
      out.print("' data-ip='");out.print(ipToString(IPAddress(p.ip)));
      out.print("' data-gateway='");out.print(ipToString(IPAddress(p.gateway)));
      out.print("' data-mask='");out.print(ipToString(IPAddress(p.mask)));
      out.print("' data-dns='");out.print(ipToString(IPAddress(p.dns)));
    }
    out.print("'></span>");
  }
  out.print("<div class='row'><label for='profile_dhcp'>IP address</label><select id='profile_dhcp' name='profile_dhcp'><option value='1'>Automatic (DHCP)</option><option value='0'>Static</option></select></div>");
  const char *ipPattern="((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\\.){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])";
  out.print("<div id='staticFields' hidden>");
  const char *names[]={"profile_ip","profile_gateway","profile_mask","profile_dns"};
  const char *labels[]={"Static IP","Gateway","Netmask","DNS"};
  for(int i=0;i<4;++i) {
    out.print("<div class='row'><label for='");out.print(names[i]);out.print("'>");out.print(labels[i]);
    out.print("</label><input id='");out.print(names[i]);out.print("' name='");out.print(names[i]);
    out.print("' inputmode='decimal' pattern='");out.print(ipPattern);out.print("' placeholder='e.g. 192.168.1.50'></div>");
  }
  out.print("</div>");
  out.print("<div class='controls'><button class='primary'>Save &amp; connect</button></div></form></section>");

  // ---- Saved networks ----
  out.print("<section class='panel'><h2>Saved networks</h2>");
  if(!config.count)out.print("<p>No saved networks yet.</p>");
  for(int i=0;i<config.count;++i) {
    out.print("<form method='POST' action='/' class='saved'><input type='hidden' name='id' value='");out.print(i);out.print("'><span>");
    out.print(i+1);out.print(". ");out.print(escapeHTML(String(config.profiles[i].ssid)));out.print("<small>");
    if(config.profiles[i].dhcp)out.print("Automatic IP");
    else { out.print("Static ");out.print(ipToString(IPAddress(config.profiles[i].ip))); }
    out.print("</small></span><span class='controls' style='margin:0'><button type='submit' name='operation' value='connect'>");
    out.print(i?"Connect &amp; make first":"Reconnect");
    out.print("</button><button type='submit' name='operation' value='delete' class='danger'>Delete</button></span></form>");
  }
  out.print("</section>");

  // ---- Restart ----
  out.print("<section class='panel'><h2>Restart</h2>");
  if(settingsPending)out.print("<p>Restart to apply saved video settings.</p>");
  out.print("<form method='POST' action='/'><input type='hidden' name='operation' value='restart'><button>Restart camera</button></form></section></main>");

  out.print(R"WIFIJS(<script>
(function(){
  var form=document.getElementById('networkForm');
  var ssid=document.getElementById('ssid');
  var mode=document.getElementById('profile_dhcp');
  var fields=document.getElementById('staticFields');
  var names=['profile_ip','profile_gateway','profile_mask','profile_dns'];
  var input=function(name){return document.getElementById(name);};
  document.getElementById('showWifiPassword').addEventListener('change',function(){input('pass').type=this.checked?'text':'password';});
  function savedProfile(){
    var found=null;
    document.querySelectorAll('.savedProfile').forEach(function(p){if(p.dataset.ssid===ssid.value)found=p;});
    return found;
  }
  function fill(source,prefix){
    var get=function(name){return source[prefix?prefix+name:name.toLowerCase()]||'';};
    input('profile_ip').value=get('Ip');
    input('profile_gateway').value=get('Gateway');
    input('profile_mask').value=get('Mask')||'255.255.255.0';
    input('profile_dns').value=get('Dns')||get('Gateway');
  }
  // Static: use this network's saved static address, else the address the camera
  // has on this network right now, else a netmask only.
  function fillStatic(){
    var saved=savedProfile();
    if(saved&&saved.dataset.dhcp==='0')fill(saved.dataset,'');
    else if(form.dataset.liveSsid&&form.dataset.liveSsid===ssid.value)fill(form.dataset,'live');
    else fill({},'');
  }
  function showMode(){
    var isStatic=mode.value==='0';
    fields.hidden=!isStatic;
    names.forEach(function(n){input(n).required=isStatic;});
  }
  // Choosing a network loads its own saved IP setting; any other network starts as DHCP.
  function loadProfile(){
    var saved=savedProfile();
    input('pass').placeholder=saved?'Saved password (leave empty to keep it)':'Leave empty for an open network';
    mode.value=saved&&saved.dataset.dhcp==='0'?'0':'1';
    if(mode.value==='0')fillStatic();else fill({},'');
    showMode();
  }
  mode.addEventListener('change',function(){if(mode.value==='0')fillStatic();showMode();});
  ssid.addEventListener('change',loadProfile);
  document.getElementById('nearbyNetworks').addEventListener('change',function(){if(this.value){ssid.value=this.value;loadProfile();input('pass').focus();}});
  if(!ssid.value&&form.dataset.liveSsid)ssid.value=form.dataset.liveSsid;
  ssid.addEventListener('input',loadProfile);
  loadProfile();
  // Show progress and prevent double submits while the camera handles a form.
  document.addEventListener('submit',function(e){
    var button=e.submitter;
    setTimeout(function(){e.target.querySelectorAll('button').forEach(function(b){b.disabled=true;});if(button)button.textContent='Working…';},0);
  });
})();
</script></body></html>)WIFIJS");
}
class PageBuffer : public Print {
public:
  String text;
  PageBuffer() { text.reserve(6144); }
  size_t write(uint8_t byte) override { text += char(byte); return 1; }
};
bool sendAll(HttpClient &client, const String &data) {
  size_t offset=0; unsigned long started=millis();
  while(offset<data.length() && millis()-started<5000UL && client.connected()) {
    size_t n=data.length()-offset;if(n>1024)n=1024;
    size_t sent=client.write(reinterpret_cast<const uint8_t *>(data.c_str())+offset,n);
    offset+=sent;
    if(!sent)delay(1);
  }
  return offset==data.length();
}
void sendPage(HttpClient &client, const String &message = "") {
  PageBuffer page;
  renderPage(page, message);
  String header = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: ";
  header += String(page.text.length()); header += "\r\n\r\n";
  if (sendAll(client, header)) sendAll(client, page.text);
}
// ---------------- HTTP request handler ----------------
bool decimal(const String &s,uint32_t &n,uint32_t min,uint32_t max) {
  if(!s.length() || s.length()>10)return false;
  uint64_t v=0;for(size_t i=0;i<s.length();++i) { if(s[i]<'0'||s[i]>'9')return false;v=v*10+s[i]-'0';if(v>max)return false; }
  if(v<min)return false;n=v;return true;
}
bool parseIPv4(const String &s,uint8_t *ip) {
  int start=0;for(int i=0;i<4;++i) {
    int end=s.indexOf('.',start);if(i==3) { if(end>=0)return false;end=s.length(); } else if(end<0)return false;
    uint32_t n;if(!decimal(s.substring(start,end),n,0,255))return false;ip[i]=n;start=end+1;
  }return true;
}
bool parseProfileSettings(const String &body, NetworkProfile &profile) {
  memset(&profile,0,sizeof(profile));
  uint32_t mode;
  if(!decimal(formValue(body,"profile_dhcp"),mode,0,1))return false;
  profile.dhcp=static_cast<uint8_t>(mode);
  // Static chosen but no address typed: this SSID has no static IP, so use DHCP.
  if(!profile.dhcp && !formValue(body,"profile_ip").length())profile.dhcp=1;
  if(!profile.dhcp) {
    if(!parseIPv4(formValue(body,"profile_ip"),profile.ip)||
       !parseIPv4(formValue(body,"profile_gateway"),profile.gateway)||
       !parseIPv4(formValue(body,"profile_mask"),profile.mask)||
       !parseIPv4(formValue(body,"profile_dns"),profile.dns))return false;
  }
  return validateProfileAddress(profile);
}

bool updateDeviceSettings(const String &body) {
  DeviceSettings next=device;uint32_t n;
  if(!decimal(formValue(body,"resolution"),n,0,10))return false;next.resolution=n;
  if(!decimal(formValue(body,"fps"),n,1,30))return false;next.fps=n;
  if(!decimal(formValue(body,"bitrate"),n,128,8000))return false;next.bitrate=n*1000;
  memset(next.hostname,0,sizeof(next.hostname));memset(next.apSSID,0,sizeof(next.apSSID));
  applyFixedSettings(next);
  if(!validateSettings(next))return false;
  DeviceSettings previous=device;device=next;
  if(!saveDeviceSettings()) { device=previous;settingsError="Flash verification failed. Settings were not accepted.";return false; }
  settingsPending=true;return true;
}
bool readHttpLine(HttpClient &client,String &line,size_t limit,unsigned long timeout) {
  line="";unsigned long started=millis();
  while(client.connected() && millis()-started<timeout) {
    int value=client.read();
    if(value<0)continue;
    if(value=='\n')return true;
    if(value=='\r')continue;
    if(line.length()>=limit)return false;
    line+=char(value);
  }
  return false;
}
void handleHTTP() {
  HttpClient client(acceptHttp());
  if (!client) {
    return;
  }
  String request;
  if(!readHttpLine(client,request,512,5000UL)) {
    sendAll(client,"HTTP/1.1 408 Request Timeout\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    Serial.println("[HTTP] Incomplete request line; no settings changed.");
    client.stop();return;
  }
  // Zone, switch and camera pages are served by their own worker task.
  if (dispatchPolygonRequest(client.socketHandle(), request)) {
    client.releaseSocket();
    return;
  }
  request.trim();
  int end=0;
  while(end<(int)request.length() && !isspace(static_cast<unsigned char>(request[end])))++end;
  String method=request.substring(0,end);method.toUpperCase();
  bool isGet=method=="GET",isPost=method=="POST";
  if(!isGet && !isPost) {
    sendAll(client,"HTTP/1.1 405 Method Not Allowed\r\nAllow: GET, POST\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    Serial.println("[HTTP] Unsupported request method.");
    client.stop();return;
  }
  Serial.println(isPost?"[HTTP] POST configuration":"[HTTP] GET configuration");
  // ---------- Read request headers ----------
  int contentLength = 0;
  bool lengthSeen=false;
  unsigned long headerStarted = millis();
  unsigned int headerBytes = 0;
  while (client.connected()) {
    if (millis() - headerStarted > 6000UL || headerBytes > 3072) { client.stop(); return; }
    String header;
    if(!readHttpLine(client,header,1024,3000UL)) {
      sendAll(client,"HTTP/1.1 408 Request Timeout\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      Serial.println("[HTTP] Incomplete headers; no settings changed.");
      client.stop();return;
    }
    headerBytes += header.length();
    header.trim();
    if (header.length() == 0) {
      break;
    }
    const char *raw=header.c_str(),*colon=strchr(raw,':');
    if(colon) {
      size_t keyLength=colon-raw;
      while(keyLength && isspace(static_cast<unsigned char>(raw[keyLength-1])))--keyLength;
      if(keyLength==17 && strncasecmp(raw,"Transfer-Encoding",17)==0) {
        sendPage(client,"That request was not recognised. Reload the page and use its buttons.");
        client.stop();return;
      }
      if(keyLength==14 && strncasecmp(raw,"Content-Length",14)==0) {
        const char *value=colon+1;while(*value==' '||*value=='\t')++value;
        char *tail=nullptr;unsigned long count=strtoul(value,&tail,10);
        while(tail && (*tail==' '||*tail=='\t'))++tail;
        if(lengthSeen || value==tail || !isdigit(static_cast<unsigned char>(*value)) || !tail || *tail || count>1536) {
          sendPage(client,"Invalid request length. Nothing was changed.");client.stop();return;
        }
        contentLength=static_cast<int>(count);lengthSeen=true;
      }
    }
  }
  if(isGet && request.indexOf("/favicon.ico")>=0) {
    sendAll(client,"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
    client.stop();return;
  }
  if (contentLength < 0 ||
      contentLength > 1536) {
    client.println(
        "HTTP/1.1 413 Payload Too Large"
    );
    client.println("Connection: close");
    client.println();
    client.stop();
    return;
  }
  // ---------- Read POST body ----------
  if(isPost && (!lengthSeen || contentLength==0)) {
    Serial.println("[HTTP] POST has no form body length; no action executed.");
    sendPage(client,"Empty form. Nothing changed.");
    client.stop();return;
  }
  String body = "";
  if(contentLength && !body.reserve(contentLength)) {
    sendPage(client,"The camera is busy. Nothing was changed. Try again.");client.stop();return;
  }
  unsigned long started = millis();
  while (
      (int)body.length() < contentLength &&
      millis() - started < 5000UL
  ) {
    int value=client.read();
    if(value>=0)body+=static_cast<char>(value);
    else if(!client.connected())break;
  }
  if ((int)body.length() != contentLength) {
    client.println("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nIncomplete body");
    client.stop();
    return;
  }
  String message = "";
  String operation=formValue(body,"operation");
  bool changed = false;
  if(isPost && operation=="telemetry") {
    const String enabled=formValue(body,"enabled");
    if(enabled!="0" && enabled!="1") {
      message="Invalid telemetry setting. Nothing changed.";
    } else {
      const bool disable=enabled=="0";
      if(device.telemetryDisabled!=disable) {
        const DeviceSettings previous=device;
        device.telemetryDisabled=disable;
        if(!saveDeviceSettings()) {
          device=previous;
          message="Could not save telemetry. The current setting is unchanged.";
        } else {
          setRunwayTelemetry(!disable);
        }
      }
      if(!message.length()) message=disable ? "Camera telemetry is OFF." : "Camera telemetry is ON.";
    }
  } else if(isPost && operation=="scan") {
    uint8_t command=1;
    if(workerReady && scanRequests && scanReports) {
      xQueueOverwrite(scanRequests,&command);nearby.scanning=true;
      message="Scanning… Press Refresh status in a few seconds.";
    } else message="Scanning is unavailable. Restart the camera.";
  } else if(isPost && operation=="settings") {
    settingsError="";
    if(updateDeviceSettings(body)) {
      Serial.print("[SETTINGS] Saved. Resolution: ");Serial.print(resolutionLabel(device.resolution));
      Serial.print(", FPS: ");Serial.print(device.fps);
      Serial.print(", bitrate: ");Serial.print(device.bitrate/1000);Serial.println(" kbps");
      if(formValue(body,"then")=="restart") {
        message="Saved. Restarting…";
        Serial.println("[SETTINGS] Restart requested with save");
        rebootAt=millis()+4000UL;
      } else message="Device settings saved. Restart to apply them.";
    } else {
      message=settingsError.length()?settingsError:String("Invalid video settings. Frame rate must be 1-30. Nothing was saved.");
      Serial.print("[SETTINGS] Rejected: ");Serial.println(message);
    }
    // The video form lives on the Camera (ISP) page: send the browser back there.
    if(formValue(body,"from")=="camera") {
      const char *code=rebootAt?"restart":(settingsPending&&!settingsError.length()&&message.startsWith("Device settings saved")?"saved":"rejected");
      String reply="HTTP/1.1 303 See Other\r\nLocation: /camera?video=";reply+=code;
      reply+="\r\nCache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
      sendAll(client,reply);delay(50);client.stop();return;
    }
  } else if(isPost && operation=="restart") {
    message="Restarting…";
    rebootAt=millis()+4000UL;
  } else if (isPost && operation == "save") {
    String ssid = formValue(body, "ssid");
    String pass = formValue(body, "pass");
    // An empty password for a saved network keeps its saved password.
    if (!pass.length())
      for (int i = 0; i < config.count; ++i)
        if (ssid == String(config.profiles[i].ssid)) { pass = String(config.profiles[i].password); break; }
    NetworkProfile address={};
    if (parseProfileSettings(body,address) && addNetwork(ssid, pass, &address)) {
      changed = true;
      message =
          "Network saved. Connecting now; press Refresh status in a few seconds.";
    } else {
      message =
          "Not saved. Check the network name, password (8-63 characters) and addresses.";
    }
  // ---------- Delete network ----------
  } else if(isPost && operation=="connect") {
    uint32_t index;
    if(decimal(formValue(body,"id"),index,0,MAX_NETWORKS-1) && connectSavedProfile(static_cast<int>(index))) {
      changed=true;
      message="Connecting to ";message+=requestedSSID;message+=". Press Refresh status in a few seconds.";
    } else message="Could not switch networks. Nothing was changed.";
  } else if (
      isPost && operation == "delete"
  ) {
    String id = formValue(body, "id");
    int index = -1;
    if (
        id.length() == 1 &&
        id[0] >= '0' &&
        id[0] <= '2'
    ) {
      index = id.toInt();
    }
    if (removeNetwork(index)) {
      changed = true;
      message = "Network deleted.";
    } else {
      message = "Invalid network ID.";
    }
  }
  if (changed) {
    strncpy(pageNotice, message.c_str(), sizeof(pageNotice) - 1);
    // Return the updated list in this response, without a redirect.
    sendPage(client, String(pageNotice));
  } else {
    if(isGet)sendPage(client);
    else {
      if(!message.length()) {
        message="Request not recognised. Nothing changed.";
      }
      sendPage(client,message);
    }
  }
  delay(50);
  client.stop();
}
void videoSettingsForPage(uint8_t &resolution, uint8_t &fps, uint32_t &kbps, bool &pending) {
  resolution=device.resolution;fps=device.fps;kbps=device.bitrate/1000;pending=settingsPending;
}
// The model must be selected in the .ino so the SDK packs it into the firmware.
void selectDetectionModel(NNObjectDetection &detector) {
  detector.modelSelect(OBJECT_DETECTION, DEFAULT_YOLOV4TINY, NA_MODEL, NA_MODEL);
}
// ---------------- Main setup ----------------
void setup() {
  Serial.begin(115200);
  delay(1500);
  Serial.println();
  Serial.println("================================");
  Serial.println(" " DEVICE_NAME " WIFI MANAGER + RTSP STATUS");
  Serial.println("================================");
  // Load saved Wi-Fi networks.
  loadDeviceSettings();
  loadConfig();
  WiFi.setHostname(DEVICE_HOSTNAME);
  // Start the setup access point alongside the station.
  startAccessPoint();
  connectionJobs = xQueueCreate(1, sizeof(ConnectionJob));
  connectionReports = xQueueCreate(1, sizeof(ConnectionReport));
  scanRequests=xQueueCreate(1,sizeof(uint8_t));
  scanReports=xQueueCreate(1,sizeof(ScanReport));
  if (connectionJobs && connectionReports)
    workerReady = xTaskCreate(connectionWorker, "wifi-connect", 4096, nullptr, 1, nullptr) == pdPASS;
  if (!workerReady) {
    connectionState = "FAILED";
    lastConnectionError = "Unable to create connection task.";
  }
  // Start the web server.
  if (!initializePolygonEditor()) Serial.println("[POLYGON] Editor initialization failed");
  beginHttp();
  Serial.println("[HTTP] Server started");
  Serial.print("[HTTP] AP URL: http://");
  Serial.println(WiFi.localIP(1));
  // The camera starts after the first successful router connection.
  lastRetry = millis();
  connectSavedNetworks();
  Serial.println("[SYSTEM] Ready");
}
// ---------------- Main loop ----------------
void loop() {
  serviceConnection();
  rtsp.setNetworkReady(stationReady && !reconnectRequested);
  // One startup attempt only: failed camera allocation must not loop and leak.
  static bool cameraAttempted=false;
  if(stationReady && !reconnectRequested && !cameraAttempted) {
    cameraAttempted=true;startRTSP();
  }
  handleHTTP();
  if (reconnectRequested && (int32_t)(millis() - applyAfter) >= 0) {
    reconnectRequested = false;
    // Discard an older report before queuing the latest profile snapshot.
    ConnectionReport old;
    if (connectionReports) xQueueReceive(connectionReports, &old, 0);
    connectSavedNetworks();
  }
  if(rebootAt && (int32_t)(millis()-rebootAt)>=0)sys_reset();
  delay(2);
}

const char *cameraDeviceName() { return DEVICE_NAME; }
