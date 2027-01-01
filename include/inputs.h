#pragma once
#include <cstdint>
#include <cstddef>

namespace adc {
struct Input {
  const char *name;
  uint8_t mux, pins, gain;
};
constexpr Input inputs[] = {{"AIN0", 0x81, 1, 1}, {"AIN1", 0x91, 2, 1}, {"AIN2", 0xa1, 4, 1},
                            {"AIN3", 0xb1, 8, 1}, {"D01", 0x0c, 3, 64}, {"D23", 0x5c, 12, 64}};
constexpr unsigned rates[] = {20, 330, 1000, 2000};
struct Point {
  uint32_t us;
  int32_t code;
};
static_assert(sizeof(Point) == 8 && offsetof(Point, code) == 4);
inline double volts(int32_t code, unsigned ch) { return code / (4096000.0 * inputs[ch].gain); }
inline bool nearRail(int32_t code) { return code >= 8304721 || code <= -8304721; }
} // namespace adc
