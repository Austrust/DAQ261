#pragma once
#include <ArduinoJson.h>
#include <cstring>

namespace request {
// ArduinoJson can read a stream of adjacent objects. Here a command must contain
// a single object, so check the unconsumed suffix before changing device state.
struct Reader {
  const char *cursor;
  int read() { return *cursor ? static_cast<unsigned char>(*cursor++) : -1; }
};

inline bool decode(JsonDocument &doc, const char *raw) {
  if (!raw)
    return false;
  Reader reader{raw};
  if (deserializeJson(doc, reader, DeserializationOption::NestingLimit(4)) || !doc.is<JsonObject>())
    return false;
  return reader.cursor[std::strspn(reader.cursor, " \t\r\n")] == 0;
}
} // namespace request
