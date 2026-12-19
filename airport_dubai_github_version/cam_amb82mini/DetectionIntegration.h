#pragma once
#include <Arduino.h>
#include "VideoStream.h"

class NNObjectDetection;
void selectDetectionModel(NNObjectDetection &detector);

// Configure before Camera.videoInit(); start after the H.264 channel starts.
void configureDetectionChannels(VideoSetting &mainVideo);
void startDetectionChannels(VideoSetting &mainVideo);
// Called only by the web page worker task.
bool detectionSnapshot(uint32_t &address, uint32_t &size);
// Names of the objects the model can recognize.
size_t objectClassCount();
const char *objectClassName(size_t index);
