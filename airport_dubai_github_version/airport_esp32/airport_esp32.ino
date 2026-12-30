#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <time.h>
#include "settings.h"
#include "broker_ca.h"
#include <Wire.h>
#include <ESP32Servo.h>
#include <Adafruit_PWMServoDriver.h>
#include <stdio.h>
#include <Preferences.h>
#include <string.h>
#include "Operations.h"

// ---------- Servos: direct ESP32 outputs ----------
Servo servo1;
Servo servo2;
Servo servo3;
Servo servo4;
Servo servo5;

constexpr int SERVO1_PIN = 25;
constexpr int SERVO2_PIN = 26;
constexpr int SERVO3_PIN = 33;
constexpr int CAR2_PIN = 18;
constexpr int PERSON_PIN = 19;
constexpr unsigned long FUEL_FADE_MS = 1000;

// Conservative starting range for your servo.
// Actual angular travel depends on servo calibration.
constexpr int MIN_PULSE_US = 1000;
constexpr int MAX_PULSE_US = 2000;
constexpr int CAR_MAX_PULSE_US = 2500;
constexpr int STARTUP_PULSE_US = 1500;

constexpr unsigned long MOVE_TIME_MS = 6000;
constexpr unsigned long UPDATE_MS = 20;

// ---------- PCA9685: LEDs only ----------
Adafruit_PWMServoDriver pwm(0x40);

constexpr int SDA_PIN = 21;
constexpr int SCL_PIN = 22;

// false: HIGH turns LED on (including ULN2803 inputs).
// true: LOW turns LED on.
constexpr bool ACTIVE_LOW = false;

bool pwmReady = false;

float cubicEaseInOut(float t) {
  if (t < 0.5f) {
    return 4.0f * t * t * t;
  }

  const float remaining = 1.0f - t;
  return 1.0f - 4.0f * remaining * remaining * remaining;
}


WiFiClientSecure tls;
PubSubClient mqtt(tls);
WiFiClient localSocket;
PubSubClient localMqtt(localSocket);
const char *rootCommand="airport_dubai/model01/esp32/command";
const char *rootAck="airport_dubai/model01/esp32/ack";
const char *rootState="airport_dubai/model01/esp32/state";
int fuel[4]={0,0,0,0};
bool parked[2]={false,false}, carOnRunway=false;
int aircraftPulse[2]={MIN_PULSE_US,MIN_PULSE_US}, carPulse=MIN_PULSE_US;
bool auxiliaryOnRunway[2]={false,false};
int auxiliaryPulse[2]={MIN_PULSE_US,MIN_PULSE_US};
const char *aircraftIds[2]={"airplane_001","airplane_002"};
bool secondRestored=false;
// Slots 0..3: tanks, 4: car, 5..6: airplanes, 7: car 2, 8: person.
Operation operations[9];
AckRecord acknowledgments[32];
unsigned int nextAck=0;
String bootId, incomingNonce;
uint32_t stateSequence=0;
unsigned long lastConnect, lastLocalConnect, lastState;
Preferences preferences;
bool storageReady=false, savedValid=false;
uint8_t savedState[10]={};

// One NVS blob keeps levels and completed endpoints together atomically.
bool loadState(){
  storageReady=preferences.begin("airport",false);
  if(!storageReady){Serial.println("State storage unavailable");return false;}
  uint8_t state[10]={};
  size_t length=preferences.getBytesLength("state");
  if((length!=7&&length!=8&&length!=10)||preferences.getBytes("state",state,length)!=length)return false;
  if((length==7&&state[0]!=1)||(length==8&&state[0]!=2)||(length==10&&state[0]!=3)||state[5]>1||state[6]>1||state[7]>1||(length==10&&(state[8]>1||state[9]>1)))return false;
  for(int i=0;i<4;i++)if(state[i+1]>3)return false;
  for(int i=0;i<4;i++)fuel[i]=state[i+1]*300;
  parked[0]=state[5];carOnRunway=state[6];parked[1]=state[7];
  for(int i=0;i<2;i++)aircraftPulse[i]=parked[i]?MAX_PULSE_US:MIN_PULSE_US;
  carPulse=carOnRunway?CAR_MAX_PULSE_US:MIN_PULSE_US;
  for(int i=0;i<2;i++){auxiliaryOnRunway[i]=length==10&&state[8+i];auxiliaryPulse[i]=auxiliaryOnRunway[i]?CAR_MAX_PULSE_US:MIN_PULSE_US;}
  secondRestored=length>=8;
  memcpy(savedState,state,sizeof(state));savedValid=length==10;
  return true;
}

bool saveState(){
  uint8_t state[10]={3};
  for(int i=0;i<4;i++)state[i+1]=fuel[i]/300;
  state[5]=parked[0];state[6]=carOnRunway;state[7]=parked[1];
  state[8]=auxiliaryOnRunway[0];state[9]=auxiliaryOnRunway[1];
  if(savedValid&&memcmp(savedState,state,sizeof(state))==0)return true;
  if(!storageReady||preferences.putBytes("state",state,sizeof(state))!=sizeof(state)){
    Serial.println("Failed to save completed state");return false;
  }
  memcpy(savedState,state,sizeof(state));savedValid=true;return true;
}
uint8_t tankChannel(int tank,int level){return tank*3+2-level;}
bool sendLed(uint8_t ch,bool on){
  bool outputHigh=ACTIVE_LOW?!on:on;
  return pwm.setPWM(ch,outputHigh?4096:0,outputHigh?0:4096)==0;
}
bool sendBrightness(uint8_t ch,int brightness){
  // Logical brightness is 0..4096; invert duty for active-low wiring.
  int duty=ACTIVE_LOW?4096-brightness:brightness;
  if(duty==4096)return pwm.setPWM(ch,4096,0)==0;
  if(duty==0)return pwm.setPWM(ch,0,4096)==0;
  return pwm.setPWM(ch,0,duty)==0;
}
String resourceName(int slot){
  if(slot<4)return String("tank_")+String(slot+1);
  if(slot==4)return "car";
  if(slot==7)return "car_2";
  if(slot==8)return "person";
  return String(aircraftIds[slot-5]);
}
bool anyOperation(){
  for(auto &op:operations)if(op.active)return true;
  return false;
}
void fillState(JsonDocument &d){
  d["boot_id"]=bootId; d["seq"]=++stateSequence; d["uptime_ms"]=millis();
  JsonArray values=d["silo_litres"].to<JsonArray>();
  for(int n:fuel)values.add(n);
  d["aircraft_position"]=parked[0]?"parked":"departed";
  JsonObject positions=d["aircraft_positions"].to<JsonObject>();
  for(int i=0;i<2;i++)positions[aircraftIds[i]]=parked[i]?"parked":"departed";
  d["car_position"]=carOnRunway?"on_runway":"off_runway";
  d["car_2_position"]=auxiliaryOnRunway[0]?"on_runway":"off_runway";
  d["person_position"]=auxiliaryOnRunway[1]?"on_runway":"off_runway";
  d["concurrent_operations"]=true;
  JsonArray active=d["active_operations"].to<JsonArray>();
  for(int i=0;i<9;i++)if(operations[i].active){
    JsonObject entry=active.add<JsonObject>();
    entry["resource"]=resourceName(i);entry["command_id"]=operations[i].id;
  }
}
void finishCommand(const String &id,JsonDocument &ack){
  ack["command_id"]=id;
  ack["boot_id"]=bootId;
  ack["seq"]=++stateSequence;
  ack["nonce"]=incomingNonce;
  for(auto &op:operations) if(op.id==id) {ack["nonce"]=op.nonce;break;}
  AckRecord &record=acknowledgments[nextAck++%32];
  record.id=id;record.payload="";serializeJson(ack,record.payload);
  if(storageReady){
    String key=String("ack")+String((nextAck-1)%32);
    if(!preferences.putString(key.c_str(),record.payload)||!preferences.putUInt("ackNext",nextAck))Serial.println("Ack persistence unavailable");
  }
  if(localMqtt.connected()) localMqtt.publish(rootAck,record.payload.c_str(),false);
  if(mqtt.connected()) mqtt.publish(rootAck,record.payload.c_str(),false);
}
void failCommand(const String &id,const char *reason){
  JsonDocument ack;ack["status"]="error";ack["reason"]=reason;
  if(strncmp(reason,"Movement completed",18)==0)ack["uncertain"]=true;
  finishCommand(id,ack);
}
void restoreTank(int tank,int litres){
  for(int j=0;j<3;j++)if(!sendLed(tankChannel(tank,j),j<litres/300))pwmReady=false;
}
void finishFuel(int tank){
  Operation &op=operations[tank];op.active=false;
  fuel[tank]=op.target;
  if(!saveState()){
    fuel[tank]=op.before;restoreTank(tank,op.before);
    failCommand(op.id,"State save failed; fuel change rolled back");return;
  }
  JsonDocument ack;ack["status"]="applied";ack["before_litres"]=op.before;
  fillState(ack);finishCommand(op.id,ack);
}
int fadeBrightness(float progress,bool up){
  float eased=cubicEaseInOut(progress);
  return roundf(4096*(up?eased:1.0f-eased));
}
void updateFuel(unsigned long t){
  for(int tank=0;tank<4;tank++){
    Operation &op=operations[tank];
    if(!op.active||t-op.step<UPDATE_MS)continue;
    op.step=t;
    bool done=t-op.start>=FUEL_FADE_MS;
    float progress=done?1.0f:float(t-op.start)/FUEL_FADE_MS;
    if(!sendBrightness(tankChannel(tank,op.level),fadeBrightness(progress,op.up))){
      op.active=false;restoreTank(tank,op.before);
      failCommand(op.id,"PCA9685 fade failed; fuel change rolled back");continue;
    }
    if(done){
      op.level+=op.up?1:-1;
      if(op.up?op.level>=op.target/300:op.level<op.target/300)finishFuel(tank);
      else op.start=t;
    }
  }
}
void onCommand(char*,byte *bytes,unsigned int size){
  JsonDocument d;
  if(deserializeJson(d,bytes,size))return;
  String id=d["command_id"]|"";
  if(!id.length()||id.length()>80)return;
  incomingNonce=d["nonce"]|"";
  String requestedBoot=d["boot_id"]|"";
  if(incomingNonce.length()!=32 || requestedBoot!=bootId || !d["issued_ms"].is<uint32_t>() ||
     uint32_t(millis()-d["issued_ms"].as<uint32_t>())>5000U)return;
  for(auto &op:operations)if(op.active&&op.id==id)return;
  for(auto &ack:acknowledgments)if(ack.id==id){
    JsonDocument prior;
    if(deserializeJson(prior,ack.payload) || incomingNonce!=(prior["nonce"]|""))return;
    if(localMqtt.connected()) localMqtt.publish(rootAck,ack.payload.c_str(),false);
    if(mqtt.connected()) mqtt.publish(rootAck,ack.payload.c_str(),false);
    return;
  }
  String action=d["action"]|"";
  int slot=-1,target=0;
  bool high=false;
  if(action=="set_fuel"){
    int silo=d["silo"]|0;
    if(silo<1 || silo>4){failCommand(id,"Invalid tank");return;}
    slot=silo-1;target=d["litres"]|-1;
    if((d["expected_litres"]|-1)!=fuel[slot]){failCommand(id,"Fuel baseline changed");return;}
    if((operations[5].active&&!operations[5].up)||(operations[6].active&&!operations[6].up)){
      failCommand(id,"Departure in progress");return;
    }
    if(slot<0||slot>3||target<0||target>900||target%300||!pwmReady){failCommand(id,"Invalid fuel command or PCA9685 unavailable");return;}
  }else if(action=="land"||action=="takeoff"){
    String selected=d["aircraft_id"]|"airplane_001";
    if(selected!=aircraftIds[0]&&selected!=aircraftIds[1]){failCommand(id,"Unknown airplane");return;}
    slot=selected==aircraftIds[0]?5:6;high=action=="land";
    if(parked[slot-5]==high || carOnRunway || operations[4].active){
      failCommand(id,"Movement conflicts with aircraft or car position");return;
    }
    if(!high){
      int total=0;
      for(int i=0;i<4;i++){
        if(operations[i].active){failCommand(id,"Fuel change in progress");return;}
        total+=fuel[i];
      }
      if(total<=600){failCommand(id,"Insufficient fuel");return;}
    }
  }else if(action=="set_car_position"){
    String pos=d["position"]|"";
    if(pos!="on_runway"&&pos!="off_runway"){failCommand(id,"Unknown car position");return;}
    if(operations[5].active||operations[6].active){failCommand(id,"Aircraft moving");return;}
    slot=4;high=pos=="on_runway";
  }else if(action=="set_car_2_position"||action=="set_person_position"){
    String pos=d["position"]|"";
    if(pos!="on_runway"&&pos!="off_runway"){failCommand(id,"Unknown auxiliary position");return;}
    slot=action=="set_car_2_position"?7:8;high=pos=="on_runway";
  }else{failCommand(id,"Unknown action");return;}
  // The backend queues the other aircraft. Reject overlapping direct MQTT requests too.
  if((slot==5||slot==6) && operations[slot==5?6:5].active){
    failCommand(id,"Other airplane is moving");return;
  }
  Operation &op=operations[slot];
  if(op.active){failCommand(id,"This device is busy");return;}
  op.id=id;op.nonce=incomingNonce;op.start=millis();op.step=op.start-UPDATE_MS;
  if(slot<4){
    op.before=fuel[slot];op.target=target;op.up=target>op.before;
    op.level=op.up?op.before/300:op.before/300-1;
    if(target==op.before){finishFuel(slot);return;}
  }else{
    op.up=high;op.from=slot==4?carPulse:slot>=7?auxiliaryPulse[slot-7]:aircraftPulse[slot-5];
    op.to=high?((slot==4||slot>=7)?CAR_MAX_PULSE_US:MAX_PULSE_US):MIN_PULSE_US;
  }
  op.active=true;
}
void updateMotion(unsigned long t){
  for(int slot=4;slot<9;slot++){
    Operation &op=operations[slot];
    if(!op.active||t-op.step<UPDATE_MS)continue;
    op.step=t;
    bool done=t-op.start>=MOVE_TIME_MS||op.from==op.to;
    int pulse=done?op.to:roundf(op.from+(op.to-op.from)*cubicEaseInOut(float(t-op.start)/MOVE_TIME_MS));
    if(slot==4){servo1.writeMicroseconds(pulse);carPulse=pulse;}
    else if(slot>=7){(slot==7?servo4:servo5).writeMicroseconds(pulse);auxiliaryPulse[slot-7]=pulse;}
    else{(slot==5?servo2:servo3).writeMicroseconds(pulse);aircraftPulse[slot-5]=pulse;}
    if(done){
      if(slot==4)carOnRunway=op.up;else if(slot>=7)auxiliaryOnRunway[slot-7]=op.up;else parked[slot-5]=op.up;
      op.active=false;
      if(!saveState()){failCommand(op.id,"Movement completed but state save failed; restart may restore an older position");continue;}
      JsonDocument ack;ack["status"]="applied";finishCommand(op.id,ack);
    }
  }
}
// Boot: every tank starts empty, then fills to its saved level with the same PWM fade,
// one layer per FUEL_FADE_MS, all tanks in step. Finishes before MQTT connects.
void bootFillTanks(){
  for(int i=0;i<4;i++)for(int level=0;level<3;level++)
    if(!sendLed(tankChannel(i,level),false))pwmReady=false;
  if(!pwmReady)return;
  for(int level=0;level<3;level++){
    bool any=false;
    for(int i=0;i<4;i++)if(level<fuel[i]/300)any=true;
    if(!any)break;
    unsigned long start=millis();
    while(true){
      unsigned long elapsed=millis()-start;
      bool done=elapsed>=FUEL_FADE_MS;
      int brightness=fadeBrightness(done?1.0f:float(elapsed)/FUEL_FADE_MS,true);
      for(int i=0;i<4;i++)
        if(level<fuel[i]/300&&!sendBrightness(tankChannel(i,level),brightness))pwmReady=false;
      if(!pwmReady){
        Serial.println("PCA9685 boot fill failed");
        for(int i=0;i<4;i++)restoreTank(i,fuel[i]);
        return;
      }
      if(done)break;
      delay(UPDATE_MS);
    }
  }
}
void setup(){
  Serial.begin(115200);
  bool restored=loadState();
  bool auxiliaryRestored=savedValid;
  // esp_random() is only pseudo-random before Wi-Fi starts, so add a stored boot
  // counter: a repeated boot ID would make the backend ignore this board's state.
  uint32_t boots=0;
  if(storageReady){boots=preferences.getUInt("boots",0)+1;preferences.putUInt("boots",boots);}
  bootId=String(boots,HEX)+"_"+String(esp_random(),HEX)+"_"+String(esp_random(),HEX);
  Wire.begin(SDA_PIN,SCL_PIN);Wire.setTimeOut(10);pwmReady=pwm.begin();
  if(pwmReady){
    pwm.setPWMFreq(1000);
    bootFillTanks();
  }
  servo1.setPeriodHertz(50);servo2.setPeriodHertz(50);servo3.setPeriodHertz(50);
  servo4.setPeriodHertz(50);servo5.setPeriodHertz(50);
  servo1.attach(SERVO1_PIN,MIN_PULSE_US,CAR_MAX_PULSE_US);
  servo1.writeMicroseconds(restored?carPulse:STARTUP_PULSE_US);
  servo2.attach(SERVO2_PIN,MIN_PULSE_US,MAX_PULSE_US);
  servo2.writeMicroseconds(restored?aircraftPulse[0]:STARTUP_PULSE_US);
  servo3.attach(SERVO3_PIN,MIN_PULSE_US,MAX_PULSE_US);
  servo3.writeMicroseconds(secondRestored?aircraftPulse[1]:STARTUP_PULSE_US);
  servo4.attach(CAR2_PIN,MIN_PULSE_US,CAR_MAX_PULSE_US);
  servo5.attach(PERSON_PIN,MIN_PULSE_US,CAR_MAX_PULSE_US);
  servo4.writeMicroseconds(auxiliaryRestored?auxiliaryPulse[0]:STARTUP_PULSE_US);
  servo5.writeMicroseconds(auxiliaryRestored?auxiliaryPulse[1]:STARTUP_PULSE_US);
  if(!restored||!secondRestored){
    // No feedback sensor: centre is only an assumed initial physical position.
    // Complete this ramp before connecting MQTT or advertising endpoint state.
    for(int plane=0;plane<2;plane++){
      if(plane==0?restored:secondRestored)continue;
      unsigned long start=millis();
      while(millis()-start<MOVE_TIME_MS){
        float progress=float(millis()-start)/MOVE_TIME_MS;
        int pulse=roundf(STARTUP_PULSE_US+(MIN_PULSE_US-STARTUP_PULSE_US)*cubicEaseInOut(progress));
        if(plane==0){servo1.writeMicroseconds(pulse);servo2.writeMicroseconds(pulse);}
        else servo3.writeMicroseconds(pulse);
        delay(UPDATE_MS);
      }
      (plane==0?servo2:servo3).writeMicroseconds(aircraftPulse[plane]);
    }
    servo1.writeMicroseconds(carPulse);servo2.writeMicroseconds(aircraftPulse[0]);servo3.writeMicroseconds(aircraftPulse[1]);
    if(auxiliaryRestored)saveState(); // Otherwise save after the new servos reach their endpoints.
  }
  if(!auxiliaryRestored){
    unsigned long start=millis();
    while(millis()-start<MOVE_TIME_MS){
      float progress=float(millis()-start)/MOVE_TIME_MS;
      int pulse=roundf(STARTUP_PULSE_US+(MIN_PULSE_US-STARTUP_PULSE_US)*cubicEaseInOut(progress));
      servo4.writeMicroseconds(pulse);servo5.writeMicroseconds(pulse);
      delay(UPDATE_MS);
    }
    servo4.writeMicroseconds(MIN_PULSE_US);servo5.writeMicroseconds(MIN_PULSE_US);
    saveState();
  }
  WiFi.onEvent([](arduino_event_id_t) {
    Serial.printf("[WiFi] ESP32 IP address: %s\n", WiFi.localIP().toString().c_str());
  }, ARDUINO_EVENT_WIFI_STA_GOT_IP);
  WiFi.mode(WIFI_STA);WiFi.setAutoReconnect(true);WiFi.begin(WIFI_SSID,WIFI_PASSWORD);
  configTime(0,0,"pool.ntp.org","time.google.com");
  tls.setCACert(BROKER_CA);
  // A slow or unreachable cloud broker must not stall this loop: the backend
  // treats more than 5 s without state as offline.
  tls.setHandshakeTimeout(3);
  localSocket.setConnectionTimeout(500);
  localMqtt.setServer(LOCAL_MQTT_HOST,LOCAL_MQTT_PORT);
  localMqtt.setSocketTimeout(1);
  if(storageReady){
    nextAck=preferences.getUInt("ackNext",0);
    for(unsigned i=0;i<32;i++){
      String key=String("ack")+String(i);
      if(!preferences.isKey(key.c_str()))continue;
      String payload=preferences.getString(key.c_str(),"");
      JsonDocument saved;
      if(payload.length() && !deserializeJson(saved,payload)){
        acknowledgments[i].id=saved["command_id"]|"";
        acknowledgments[i].payload=payload;
      }
    }
  }
  localMqtt.setBufferSize(2048);
  localMqtt.setCallback(onCommand);
  mqtt.setServer(MQTT_HOST,8883);mqtt.setBufferSize(2048);mqtt.setCallback(onCommand);mqtt.setSocketTimeout(3);
}
void loop(){
  unsigned long t=millis();
  updateMotion(t);
  updateFuel(t);
  if(!localMqtt.connected()&&!anyOperation()&&WiFi.status()==WL_CONNECTED&&t-lastLocalConnect>=3000){
    lastLocalConnect=t;
    if(localMqtt.connect("airport_dubai-esp32-local","airport",LOCAL_PASSWORD)){
      Serial.println("Local MQTT connected");
      localMqtt.subscribe(rootCommand,0);
      for(auto &ack:acknowledgments)if(ack.id.length())localMqtt.publish(rootAck,ack.payload.c_str());
    }else Serial.printf("Local MQTT connection failed (%d)\n",localMqtt.state());
  }
  if(localMqtt.connected()) localMqtt.loop();
  if(!mqtt.connected()&&!anyOperation()&&WiFi.status()==WL_CONNECTED&&time(nullptr)>1700000000&&t-lastConnect>=(localMqtt.connected()?60000UL:2000UL)){
    lastConnect=t;
    if(mqtt.connect("airport_dubai-esp32",MQTT_USER,MQTT_PASSWORD)){
      mqtt.subscribe(rootCommand,0);
      for(auto &ack:acknowledgments)if(ack.id.length())mqtt.publish(rootAck,ack.payload.c_str());
    }else Serial.printf("MQTT connection failed (%d)\n",mqtt.state());
  }
  if(mqtt.connected()) mqtt.loop();
  if(localMqtt.connected() || mqtt.connected()){
    if(t-lastState>=500){
      lastState=t;JsonDocument d;fillState(d);
      char buffer[1536];
      if(d.overflowed()||measureJson(d)>=sizeof(buffer)){Serial.println("State exceeds capacity");return;}
      serializeJson(d,buffer,sizeof(buffer));
      if(localMqtt.connected()) localMqtt.publish(rootState,buffer,false);
      if(mqtt.connected()) mqtt.publish(rootState,buffer,false);
    }
  }
}

