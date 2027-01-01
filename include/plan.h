#pragma once
// Pure request validation and resource limits, shared with native tests.
#include <ArduinoJson.h>
#include <cctype>
#include <cstring>
#include <string>
#include "inputs.h"

namespace windowed {
constexpr unsigned capacity = 600000, limit = 192;
struct Plan {
  unsigned rate = 20, width = 4, pgaPins = 0;
  uint8_t ch[4] = {0, 1, 2, 3};
  bool parse(JsonObjectConst spec) {
    if (spec.isNull())
      return false;
    for (auto kv : spec)
      if (kv.key().size() != std::strlen(kv.key().c_str()))
        return false;
    if (spec.containsKey("sps")) {
      if (!spec["sps"].is<unsigned>())
        return false;
      rate = spec["sps"];
      bool known = false;
      for (auto s : adc::rates)
        if (s == rate)
          known = true;
      if (!known)
        return false;
    }
    if (!spec.containsKey("channels"))
      return true;
    JsonArrayConst list = spec["channels"];
    if (!list.size() || list.size() > 4)
      return false;
    width = 0;
    unsigned pins = 0;
    for (auto name : list) {
      if (!name.is<const char *>() ||
          name.as<JsonString>().size() != std::strlen(name.as<const char *>()))
        return false;
      unsigned i = 0;
      while (i < 6 && name != adc::inputs[i].name)
        ++i;
      if (i == 6 || (pins & adc::inputs[i].pins))
        return false;
      pins |= adc::inputs[i].pins;
      if (i >= 4)
        pgaPins |= adc::inputs[i].pins;
      ch[width++] = i;
    }
    return true;
  }
  void describe(JsonObject o) const {
    o["sps"] = rate;
    o["reference_V"] = 2.048;
    auto names = o.createNestedArray("channels"), gains = o.createNestedArray("gains");
    for (unsigned i = 0; i < width; i++) {
      names.add(adc::inputs[ch[i]].name);
      gains.add(adc::inputs[ch[i]].gain);
    }
  }
};
inline bool label(const char *s) {
  if (!s || !isalnum((unsigned char)*s) || strlen(s) > 40)
    return false;
  for (; *s; ++s)
    if (!isalnum((unsigned char)*s) && *s != '.' && *s != '_' && *s != '-')
      return false;
  return true;
}
struct Quality {
  uint32_t maxGap = 0, near = 0, clipped = 0, longGaps = 0;
};
struct Run {
  Plan plan;
  char name[41]{}, utc[41]{};
  unsigned first = 0, n = 0, seconds = 0, frames = 0, resyncs = 0;
  int64_t start = 0;
  Quality quality[4]{};
  const char *error = nullptr;
  uint32_t crc = 0;
  bool parse(JsonObjectConst spec) {
    plan.rate = 1000;
    if (spec.isNull() || !plan.parse(spec))
      return false;
    for (auto kv : spec) {
      const std::string k = kv.key().c_str();
      auto v = kv.value();
      if (k == "sps" || k == "channels")
        continue;
      if (k == "run_id" || k == "utc") {
        if (!v.is<const char *>() || !label(v.as<const char *>()) ||
            v.as<JsonString>().size() != std::strlen(v.as<const char *>()))
          return false;
        strcpy(k == "utc" ? utc : name, v.as<const char *>());
      } else if (k == "seconds" || k == "frames") {
        if (!v.is<unsigned>() || !v.as<unsigned>())
          return false;
        (k == "seconds" ? seconds : frames) = v.as<unsigned>();
      } else
        return false;
    }
    if (frames && seconds)
      return false;
    if (!seconds && !frames)
      seconds = 5;
    return seconds <= 3600 && frames <= capacity / plan.width &&
           frames * plan.width <= plan.rate * 2000;
  }
  unsigned reserve() const {
    // Include oscillator tolerance and the final complete scan.
    return frames ? frames * plan.width : seconds * plan.rate * 105 / 100 + plan.width * 2;
  }
};
} // namespace windowed
