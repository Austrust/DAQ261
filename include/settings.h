#pragma once

// Shared by the ESP32 firmware and the native configuration tests. Keep all
// credentials in one NVS value so a failed write cannot mix two profiles.
#include <ArduinoJson.h>
#include <cstring>
#include <initializer_list>
#include "request.h"

namespace settings {
constexpr size_t maxBytes = 1024;

struct Network {
  char ssid[33]{};
  char password[64]{};
};

struct Config {
  char hostname[33] = "daq261";
  char token[64]{};
  char admin[64]{};
  char ap[64]{};
  Network lan[2]{};
  unsigned count = 0;
  bool ota = false;
};

enum class Field { Hostname, Token, SSID, Password };

template <size_t N> bool field(JsonVariantConst value, char (&out)[N], size_t min, Field kind) {
  if (!value.is<const char *>())
    return false;
  const auto text = value.as<JsonString>();
  const size_t n = text.size();
  const char *s = text.c_str();
  if (!s || n < min || n >= N || std::strlen(s) != n)
    return false;
  for (size_t i = 0; i < n; ++i) {
    const unsigned char c = s[i];
    if (c < 32 || c == 127 || (c > 127 && kind != Field::SSID))
      return false;
    const bool lower = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
    if (kind == Field::Hostname && !lower && !(c == '-' && i && i + 1 < n))
      return false;
    if (kind == Field::Token && !lower && !(c >= 'A' && c <= 'Z') && c != '.' && c != '_' &&
        c != '-')
      return false;
  }
  std::memcpy(out, s, n + 1);
  return true;
}

inline bool known(const char *key) {
  for (auto allowed : {"hostname", "token", "ap", "networks", "admin", "ota"})
    if (!std::strcmp(allowed, key))
      return true;
  return false;
}

inline bool parse(const char *raw, Config &out) {
  if (!raw || std::strlen(raw) > maxBytes)
    return false;
  StaticJsonDocument<2048> doc;
  if (!request::decode(doc, raw))
    return false;
  const auto root = doc.as<JsonObjectConst>();
  if (root.isNull())
    return false;
  for (auto kv : root)
    if (kv.key().size() != std::strlen(kv.key().c_str()) || !known(kv.key().c_str()))
      return false;
  Config next;
  if (!field(root["token"], next.token, 16, Field::Token))
    return false;
  if (root.containsKey("hostname") && !field(root["hostname"], next.hostname, 1, Field::Hostname))
    return false;
  if (root.containsKey("admin") &&
      (!field(root["admin"], next.admin, 16, Field::Token) || !std::strcmp(next.admin, next.token)))
    return false;
  if (root.containsKey("ota")) {
    if (!root["ota"].is<bool>())
      return false;
    next.ota = root["ota"].as<bool>();
    if (next.ota && !next.admin[0])
      return false;
  }
  auto separate = [&](const char *key) {
    return std::strcmp(key, next.token) && std::strcmp(key, next.admin);
  };
  if (root.containsKey("ap") &&
      (!field(root["ap"], next.ap, 8, Field::Password) || !separate(next.ap)))
    return false;
  if (root.containsKey("networks")) {
    const auto networks = root["networks"].as<JsonArrayConst>();
    if (networks.isNull() || networks.size() > 2)
      return false;
    for (JsonObjectConst item : networks) {
      for (auto kv : item)
        if (kv.key().size() != std::strlen(kv.key().c_str()))
          return false;
      auto &n = next.lan[next.count];
      if (item.size() != 2 || !field(item["ssid"], n.ssid, 1, Field::SSID) ||
          !field(item["password"], n.password, 8, Field::Password) || !separate(n.password))
        return false;
      if (next.count && !std::strcmp(n.ssid, next.lan[0].ssid))
        return false;
      ++next.count;
    }
  }
  if ((!next.ap[0] || next.ota) && !next.count)
    return false;
  out = next;
  return true;
}

// No fallback between acquisition and administrator roles. Empty keys disable
// the corresponding service, even for a request with a missing header.
inline bool authorized(const Config &config, bool admin, const char *provided) {
  const char *expected = admin ? config.admin : config.token;
  return expected[0] && provided && !std::strcmp(expected, provided);
}
} // namespace settings
