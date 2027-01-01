#pragma once
#include <atomic>
#include <esp_heap_caps.h>
#include <esp_rom_crc.h>
#include "ads1220.h"
#include "plan.h"

namespace windowed {
struct Snapshot {
  Plan plan;
  int64_t start = 0;
  adc::Point data[4]{};
  const char *sample() {
    adc::reset();
    if (auto e = adc::checkBias(plan.pgaPins))
      return e;
    start = esp_timer_get_time();
    for (unsigned j = 0; j < plan.width; ++j)
      if (auto e = adc::one(plan.ch[j], plan.rate, data[j], start))
        return e;
    return nullptr;
  }
};
Run *runs = nullptr;
adc::Point *points = nullptr;
unsigned total = 0;
std::atomic<bool> working{false}, cancel{false};
std::atomic<unsigned> progress{0};
TaskHandle_t worker = nullptr;
const adc::Point *row(const Run &r, unsigned i) { return points + r.first + i * r.plan.width; }

const char *capture(Run &r) {
  const auto &p = r.plan;
  adc::reset();
  if (auto e = adc::checkBias(p.pgaPins))
    return e;
  adc::Conversion single;
  unsigned retries = 0;
  r.start = esp_timer_get_time();
  if (p.width == 1)
    if (auto e = single.start(p.ch[0], p.rate, true))
      return e;
  for (;;) {
    if (cancel.load())
      return "stopped";
    if (r.first + (r.n + 1) * p.width > capacity)
      return "full";
    if (esp_timer_get_time() - r.start >= int64_t(3700) * 1000000)
      return "time_limit";
    adc::Point frame[4];
    if (p.width == 1) {
      const char *e = single.read(frame[0], r.start);
      if (e) {
        // Another conversion may finish during a delayed SPI transfer. Drop the
        // ambiguous value, start a fresh conversion and preserve the real gap.
        if ((strcmp(e, "ADC_OVERRUN") && strcmp(e, "DRDY_MISSED") && strcmp(e, "DRDY_EARLY")) ||
            ++retries > 3)
          return e;
        ++r.resyncs;
        adc::powerDown();
        if (auto err = single.start(p.ch[0], p.rate, true))
          return err;
        continue;
      }
      retries = 0;
    }
    for (unsigned j = 0; j < p.width; j++) {
      if (p.width > 1)
        if (auto e = adc::one(p.ch[j], p.rate, frame[j], r.start))
          return e;
      if ((j && frame[j].us <= frame[j - 1].us) ||
          (!j && r.n && frame[j].us <= row(r, r.n - 1)[p.width - 1].us))
        return "time_order";
    }
    for (unsigned j = 0; j < p.width; j++) {
      auto &q = r.quality[j];
      const int32_t v = frame[j].code;
      if (adc::nearRail(v))
        ++q.near;
      if (v == 8388607 || v == -8388608)
        ++q.clipped;
      if (r.n) {
        uint32_t dt = frame[j].us - row(r, r.n - 1)[j].us;
        q.maxGap = std::max(q.maxGap, dt);
        if (p.width == 1 && dt > 1500000 / p.rate)
          ++q.longGaps;
      }
    }
    const size_t bytes = p.width * sizeof(adc::Point);
    memcpy(points + r.first + r.n * p.width, frame, bytes);
    r.crc = esp_rom_crc32_le(r.crc, (const uint8_t *)frame, bytes);
    // Only committed frames can be read concurrently by the host.
    progress.store(++r.n);
    if ((r.frames && r.n >= r.frames) ||
        (r.seconds && frame[p.width - 1].us >= r.seconds * 1000000U))
      break;
  }
  if (p.width == 1)
    adc::powerDown();
  if (auto e = adc::checkBias(p.pgaPins))
    return e;
  return cancel.load() ? "stopped" : nullptr;
}
void task(void *) {
  for (;;) {
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    Run &r = runs[total - 1];
    r.error = capture(r);
    adc::powerDown();
    working.store(false);
  }
}
void begin() {
  runs = (Run *)heap_caps_calloc(limit, sizeof(Run), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  points = (adc::Point *)heap_caps_malloc(capacity * sizeof(adc::Point),
                                          MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (runs && points && adc::readyEvent)
    xTaskCreatePinnedToCore(task, "daqADC", 6144, nullptr, 19, &worker, 1);
}
unsigned count(unsigned id) {
  return id == total && working.load() ? progress.load() : runs[id - 1].n;
}
unsigned available() {
  return total ? capacity - runs[total - 1].first - count(total) * runs[total - 1].plan.width
               : capacity;
}
bool ready() { return worker && points && runs; }
} // namespace windowed
