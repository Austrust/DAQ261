// Native test. The keys are disposable test inputs and never device defaults.
#include <cassert>
#include <iostream>
#include <string>
#include "settings.h"

int main() {
  using namespace settings;
  Config config;
  assert(!authorized(config, false, ""));
  assert(!authorized(config, true, nullptr));
  const std::string key(32, 'a'), admin(32, 'b');
  const std::string start = "{\"token\":\"" + key + "\",\"ap\":\"" + std::string(18, 'c') + "\"";
  auto accept = [&](std::string data) { return parse(data.c_str(), config); };
  assert(accept(start + "}"));
  assert(!std::strcmp(config.hostname, "daq261"));
  assert(!config.ota && !config.count && authorized(config, false, key.c_str()));
  assert(!authorized(config, true, key.c_str()));
  assert(!authorized(config, false, nullptr));
  const std::string net = R"({"ssid":"lab 试验","password":"pass word"})";
  assert(accept(start + ",\"admin\":\"" + admin +
                "\",\"ota\":true,\"hostname\":\"node-2\",\"networks\":[" + net + "]}"));
  assert(config.count == 1 && config.ota && !std::strcmp(config.lan[0].ssid, "lab 试验"));
  assert(authorized(config, true, admin.c_str()));
  assert(!authorized(config, false, admin.c_str()));
  assert(!authorized(config, true, key.c_str()));
  assert(!accept("{\"token\":\"" + key + "\"}"));
  assert(!accept(start + ",\"admin\":\"" + key + "\"}"));
  assert(!accept(start + "} {}"));
  assert(!accept(start + ",\"admin\":\"" + admin + "\",\"ota\":true}"));
  assert(!accept(start + ",\"networks\":[" + net + "," + net + "]}"));
  for (auto bad : {R"("ota":true)", R"("ota":0)", R"("hostname":"a.local")", R"("hostname":"-a")",
                   R"("hostname":"abc\u0000hidden")", R"("admin":"short")", R"("networks":{})",
                   R"("networks":[{}])", R"("networks":[1,2,3])", R"("typo":true)"}) {
    assert(!accept(start + "," + bad + "}"));
  }
  assert(!accept(std::string(1025, ' ')));
  assert(!accept(R"({"token":"invalid character","ap":"abcdefgh"})"));
  assert(!accept(R"({"token":"abcdefgh12345678","ap":"abcdefgh12345678"})"));
  // Failed validation must not overwrite any part of the working configuration.
  assert(config.ota && config.count == 1 && !std::strcmp(config.hostname, "node-2"));
  assert(accept("{\"token\":\"" + key + "\",\"networks\":[" + net + "]}"));
  assert(!config.ota && !config.admin[0] && !config.ap[0]);
  std::cout << "PASS profile validation, role separation, AP and LAN, invalid input isolation\n";
}
