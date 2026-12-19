#pragma once
#include <Arduino.h>
struct Operation {
  bool active=false, up=false;
  String id, nonce;
  int before=0, target=0, level=0, from=0, to=0;
  unsigned long start=0, step=0;
};
struct AckRecord { String id, payload; };
