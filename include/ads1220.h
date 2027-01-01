#pragma once
#include <Arduino.h>
#include <SPI.h>
#include <esp_timer.h>
#include <freertos/semphr.h>
#include "inputs.h"

inline int64_t nowMs() { return esp_timer_get_time() / 1000; }

namespace adc {
constexpr int CS = 4, CLK = 5, MOSI_PIN = 6, MISO_PIN = 7, DRDY = 15;

// The ISR records conversion-ready time, independent of SPI, Wi-Fi and host latency.
// Both consumers (snapshot or worker) run on CPU 1, with mutually exclusive access.
SemaphoreHandle_t readyEvent = nullptr;
volatile uint32_t edgeUs = 0, edges = 0;
void IRAM_ATTR dataReady() {
  edgeUs = (uint32_t)esp_timer_get_time();
  edges = edges + 1;
  BaseType_t wake = pdFALSE;
  xSemaphoreGiveFromISR(readyEvent, &wake);
  if (wake)
    portYIELD_FROM_ISR();
}
void begin() {
  pinMode(CS, OUTPUT);
  digitalWrite(CS, HIGH);
  pinMode(DRDY, INPUT_PULLUP);
  SPI.begin(CLK, MISO_PIN, MOSI_PIN, CS);
  readyEvent = xSemaphoreCreateBinary();
  if (readyEvent)
    attachInterrupt(digitalPinToInterrupt(DRDY), dataReady, FALLING);
}
void transact(uint8_t op, const uint8_t *out = nullptr, uint8_t *in = nullptr, unsigned n = 0) {
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE1));
  digitalWrite(CS, LOW);
  SPI.transfer(op);
  for (unsigned i = 0; i < n; i++) {
    auto b = SPI.transfer(out ? out[i] : 0);
    if (in)
      in[i] = b;
  }
  digitalWrite(CS, HIGH);
  SPI.endTransaction();
  delayMicroseconds(5);
}
void reset() {
  transact(0x06);
  delay(5);
}
void powerDown() { transact(0x02); }

struct Conversion {
  uint32_t prev = 0, edgeCount = 0;
  unsigned rate = 20;
  const char *start(unsigned input, unsigned sps, bool repeat = false) {
    if (!readyEvent)
      return "ADC_INIT";
    rate = sps;
    uint8_t dr = sps == 2000 ? 0xd0 : sps == 1000 ? 0xc0 : sps == 330 ? 0x80 : 0;
    // SBAS501D section 8.6. CM=1 only for repeated reads on a single mux setting.
    const uint8_t cfg[] = {inputs[input].mux, uint8_t(dr | (repeat ? 4 : 0)),
                           uint8_t(sps == 20 ? 0x10 : 0), 0};
    uint8_t check[4];
    transact(0x43, cfg, nullptr, 4);
    transact(0x23, nullptr, check, 4);
    if (memcmp(cfg, check, sizeof cfg))
      return "SPI";
    xSemaphoreTake(readyEvent, 0);
    edgeCount = edges;
    prev = (uint32_t)esp_timer_get_time();
    transact(0x08);
    if (!digitalRead(DRDY) && edges == edgeCount)
      return "DRDY_LOW";
    return nullptr;
  }
  const char *read(Point &p, int64_t origin) {
    if (xSemaphoreTake(readyEvent, pdMS_TO_TICKS(125)) != pdTRUE)
      return "DRDY_TIMEOUT";
    const uint32_t count = edges, stamp = edgeUs;
    if (count - edgeCount != 1 || digitalRead(DRDY))
      return "DRDY_MISSED";
    if (stamp - prev < 750000 / rate)
      return "DRDY_EARLY";
    uint8_t data[3];
    transact(0x10, nullptr, data, 3);
    if (edges != count)
      return "ADC_OVERRUN";
    const int32_t u = (data[0] << 16) | (data[1] << 8) | data[2];
    p = {stamp - uint32_t(origin), u & 0x800000 ? u - 0x1000000 : u};
    edgeCount = count;
    prev = stamp;
    return nullptr;
  }
};
const char *one(unsigned ch, unsigned rate, Point &p, int64_t origin) {
  Conversion c;
  if (auto e = c.start(ch, rate))
    return e;
  return c.read(p, origin);
}
// This is an R6-specific conservative PGA check for selected differential pairs.
// It must never reject a single-ended channel on account of its DC bias.
const char *checkBias(unsigned mask) {
  for (unsigned i = 0; i < 4; ++i)
    if (mask & (1u << i)) {
      Point p;
      if (auto e = one(i, 20, p, 0))
        return e;
      if (p.code < 1300 * 4096 || p.code > 1950 * 4096)
        return "PGA_BIAS";
    }
  return nullptr;
}
} // namespace adc
