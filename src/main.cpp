#include <Arduino.h>
#include <ArduinoJson.h>
#include <ArduinoOTA.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <SPI.h>
#include <WebServer.h>
#include <WebSocketsServer.h>
#include <WiFi.h>
#include <base64.h>
#include <esp_ota_ops.h>
#include <memory>
#include "ads1220.h"
#include "settings.h"
#include "window.h"

namespace win = windowed;
SET_LOOP_TASK_STACK_SIZE(16384);

namespace {
constexpr char FW[] = "3.0.0-rc.1";
constexpr size_t pageLimit = 44 * 1024;
extern const char page[] asm("_binary_web_index_html_start");
WebServer http(80);
WebSocketsServer ws(81);
Preferences profiles, web;
settings::Config cfg;
char boot[17];
unsigned net = 0, tries = 0;
int64_t nextTry = 0, nextTryEnd = 0, rebootAt = 0;
bool configured = false, online = false, ap = false, trying = false;
bool ota = false, updating = false, storage = false, webReady = false;
bool valid = false;
uint32_t seq = 0;
win::Snapshot last;
const char *fault = "";

// Each station gets a bounded attempt. Keep an existing fallback AP available
// while retrying, and shut it down only after DHCP succeeds on the LAN.
void networkTick() {
  const auto now = nowMs();
  if (!configured || now < nextTry)
    return;
  nextTry = now + 500;
  if (cfg.count && WiFi.status() == WL_CONNECTED && WiFi.localIP() != IPAddress(0, 0, 0, 0)) {
    if (!online) {
      online = true;
      trying = false;
      tries = 0;
      if (ap) {
        WiFi.softAPdisconnect(true);
        ap = false;
      }
      MDNS.begin(cfg.hostname);
      MDNS.addService("http", "tcp", 80);
      if (cfg.ota && cfg.admin[0]) {
        ArduinoOTA.setHostname(cfg.hostname)
            .setPort(3232)
            .setMdnsEnabled(false)
            .setPassword(cfg.admin);
        ArduinoOTA.onStart([]() { updating = true; });
        ArduinoOTA.onError([](ota_error_t) { updating = false; });
        ArduinoOTA.begin();
        MDNS.enableArduino(3232, true);
        ota = true;
      }
    }
    return;
  }
  if (online) {
    online = false;
    if (ota) {
      ArduinoOTA.end();
      ota = false;
    }
    MDNS.end();
    tries = 0;
  }
  if (trying) {
    if (now < nextTryEnd)
      return;
    WiFi.disconnect();
    trying = false;
    net = (net + 1) % cfg.count;
  }
  if (tries < cfg.count) {
    ++tries;
    WiFi.begin(cfg.lan[net].ssid, cfg.lan[net].password);
    trying = true;
    nextTryEnd = now + 12000;
    return;
  }
  tries = 0;
  if (!ap && cfg.ap[0])
    ap = WiFi.softAP(cfg.hostname, cfg.ap);
  nextTry = now + 30000;
}

void wifiInfo(JsonObject w) {
  w["mode"] = !configured ? "OFF" : ap ? (cfg.count ? "APSTA" : "AP") : "STA";
  w["ip"] = (online ? WiFi.localIP() : ap ? WiFi.softAPIP() : IPAddress(0, 0, 0, 0)).toString();
  w["rssi"] = online ? WiFi.RSSI() : 0;
  w["ap_ip"] = ap ? WiFi.softAPIP().toString() : String("");
  w["online"] = online;
}

#include "api.h"

void headers() {
  http.sendHeader("Cache-Control", "no-store");
  http.sendHeader("X-Content-Type-Options", "nosniff");
  http.sendHeader("Referrer-Policy", "no-referrer");
  http.sendHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; "
      "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
}

void publish() {
  if (!configured || !ws.connectedClients())
    return;
  StaticJsonDocument<2304> d;
  command("status", d);
  String msg = json(d);
  ws.broadcastTXT(msg);
}

int catalog(JsonDocument &d) {
  command("ping", d);
  auto entries = d.createNestedArray("entries");
  const unsigned before = http.hasArg("before") ? indexOf(http.arg("before")) : win::total + 1;
  if (!before)
    return fail(d, 400, "range", "Invalid catalog cursor");
  for (unsigned i = std::min(win::total, before - 1); i && entries.size() < 20; --i) {
    const auto &r = win::runs[i - 1];
    auto item = entries.createNestedObject();
    item["id"] = i;
    item["run_id"] = r.name;
    const bool active = i == win::total && win::working.load();
    item["n"] = active ? win::progress.load() : r.n;
    item["active"] = active;
    if (!active && r.error)
      item["error"] = r.error;
  }
  return 200;
}

// Return 0 when the binary response has already been sent.
int raw(unsigned id, JsonDocument &d) {
  if (!id || id > win::total)
    return fail(d, 404, "no_run", "Unknown record");
  const auto &r = win::runs[id - 1];
  const unsigned n = win::count(id), off = indexOf(http.arg("offset"));
  const unsigned len = http.hasArg("count") ? indexOf(http.arg("count")) : (off < n ? n - off : 0);
  if ((http.hasArg("offset") && !off && http.arg("offset") != "0") || off >= n || !len ||
      len > n - off)
    return fail(d, 416, "range", "Request complete frames within the available range");
  if (id == win::total && win::working.load() && (!http.hasArg("count") || len > 4096))
    return fail(d, 409, "busy", "Specify count up to 4096 during acquisition");
  const char *ptr = reinterpret_cast<const char *>(win::row(r, off));
  size_t left = len * r.plan.width * sizeof(adc::Point);
  http.sendHeader("X-Frame-Offset", String(off));
  http.sendHeader("X-Frame-Count", String(len));
  http.setContentLength(left);
  http.send(200, "application/octet-stream", "");
  while (left && http.client().connected()) {
    const size_t size = std::min(left, size_t(8192));
    http.sendContent(ptr, size);
    ptr += size;
    left -= size;
    delay(1);
  }
  return 0;
}

bool clearPage() { return webReady && (!web.isKey("page") || web.remove("page")); }

int updatePage(JsonDocument &d) {
  const String body = http.arg("plain");
  if (body == "{}") {
    if (!clearPage())
      return fail(d, 500, "storage", "Cannot restore the built-in page");
  } else if (body.length() > pageLimit || !body.startsWith("<!doctype html>") ||
             body.indexOf("</html>") < 0) {
    return fail(d, 400, "bad_page", "Check HTML and size");
  } else if (!webReady || web.putBytes("page", body.c_str(), body.length()) != body.length()) {
    return fail(d, 500, "storage", "Cannot store the page");
  }
  return command("maint", d);
}

int route(JsonDocument &d) {
  const String uri = http.uri();
  const String cmd = uri.startsWith("/api/") ? uri.substring(5) : "";
  const bool post = http.method() == HTTP_POST;
  const bool admin = cmd == "maint" || cmd == "maint/web" || cmd == "reboot";
  if (!settings::authorized(cfg, admin, http.header("X-Token").c_str()))
    return fail(d, 401, "unauthorized", "Check the access token and role");
  if ((post || cmd == "raw" || http.hasArg("boot")) && http.arg("boot") != boot)
    return fail(d, 409, "wrong_boot", "Fetch the current boot ID and check existing records");
  if (post && admin && (win::working.load() || rebootAt))
    return fail(d, 409, "busy", "Maintenance unavailable during acquisition or reboot");
  if (post && cmd == "run") {
    const int code = launch(http.arg("plain"), d);
    if (code == 202)
      publish();
    return code;
  }
  if (post && cmd == "run/stop")
    return stopRun(indexOf(http.arg("id")), d);
  if (post && cmd == "maint/web")
    return updatePage(d);
  if (post && cmd == "reboot") {
    if (win::total)
      return fail(d, 409, "records", "Export records and restart locally");
    rebootAt = nowMs() + 800;
    return command("ping", d);
  }
  if (post && cmd == "sample") {
    const int code = command(cmd, d, http.arg("plain"));
    publish();
    return code;
  }
  if (http.method() == HTTP_GET && cmd != "sample") {
    if (cmd == "run")
      return runInfo(http.hasArg("id") ? indexOf(http.arg("id")) : win::total, d);
    if (cmd == "catalog")
      return catalog(d);
    if (cmd == "raw")
      return raw(indexOf(http.arg("id")), d);
    return command(cmd, d);
  }
  return fail(d, 404, "not_found", "Check method and route");
}

void handleApi() {
  settle();
  headers();
  DynamicJsonDocument d(6144);
  const int code = route(d);
  if (code)
    http.send(code, "application/json; charset=utf-8", json(d));
}

void servePage() {
  headers();
  if (cfg.admin[0] && webReady && web.isKey("page")) {
    const size_t n = web.getBytesLength("page");
    if (n && n <= pageLimit) {
      std::unique_ptr<char[]> data(new (std::nothrow) char[n + 1]);
      if (data && web.getBytes("page", data.get(), n) == n) {
        data[n] = 0;
        return http.send(200, "text/html; charset=utf-8", data.get());
      }
    }
  }
  http.send_P(200, "text/html; charset=utf-8", page);
}

// This entry point is reachable only from the physical UART or native USB.
// A new owner must never inherit an old administrator's custom web page.
void provision(const String &line, JsonDocument &d) {
  if (win::total || win::working.load() || rebootAt) {
    fail(d, 409, "busy", "Export records and restart locally before setup");
    return;
  }
  const bool reset = line.startsWith("unprovision ");
  const String prefix = String(reset ? "unprovision " : "provision ") + boot + (reset ? "" : " ");
  if (reset ? line != prefix : !line.startsWith(prefix)) {
    fail(d, 409, "wrong_boot", "Check the boot ID");
    return;
  }
  const char *raw = line.c_str() + prefix.length();
  settings::Config next;
  if (!reset && !settings::parse(raw, next)) {
    fail(d, 400, "bad_profile", "Check profile fields and use distinct credentials");
    return;
  }
  if (!storage || !clearPage() ||
      (reset ? (profiles.isKey("v1") && !profiles.remove("v1"))
             : profiles.putString("v1", raw) != strlen(raw))) {
    fail(d, 500, "storage", "Could not save configuration");
    return;
  }
  command("ping", d);
  d["reboot"] = true;
  rebootAt = nowMs() + 800;
}

void serialCommand(const String &line, JsonDocument &d) {
  if (line.startsWith("provision ") || line.startsWith("unprovision ")) {
    provision(line, d);
  } else if (line.startsWith("run ")) {
    if (launch(line.substring(4), d) == 202)
      publish();
  } else if (line.startsWith("sample ")) {
    command("sample", d, line.substring(7));
    publish();
  } else if (line == "result" || line.startsWith("result ")) {
    runInfo(line == "result" ? win::total : indexOf(line.substring(7)), d);
  } else if (line.startsWith("raw ") || line.startsWith("block ")) {
    const bool binary = line.startsWith("block ");
    int pos = binary ? 6 : 4;
    int space = line.indexOf(' ', pos);
    if (space < 0) {
      fail(d, 400, "range", "Specify the record and frame offset");
      return;
    }
    const auto off = line.substring(space + 1);
    rawPage(off != "0" && !indexOf(off) ? 0 : indexOf(line.substring(pos, space)), indexOf(off), d,
            binary);
  } else if (line.startsWith("stop ")) {
    stopRun(indexOf(line.substring(5)), d);
  } else if (line == "web reset" && !win::working.load() && !rebootAt) {
    if (clearPage())
      command("maint", d);
    else
      fail(d, 500, "storage", "Could not reset the page");
  } else {
    command(line, d);
    if (line == "sample")
      publish();
  }
}

struct Console {
  String line;
  bool discard = false;
  void poll(Stream &port) {
    // Reject the entire overlong command, including its tail. Never echo input.
    for (int budget = 256; budget && port.available(); --budget) {
      const int c = port.read();
      if (c < 0)
        return;
      if (c != '\n' && c != '\r') {
        if (!discard &&
            (c == 0 || line.length() >= settings::maxBytes + 32 || !line.concat(char(c))))
          discard = true;
        continue;
      }
      if (!discard && !line.length())
        continue;
      DynamicJsonDocument d(6144);
      settle();
      if (discard)
        fail(d, 400, "line", "Invalid or overlong command");
      else
        serialCommand(line, d);
      line = "";
      discard = false;
      port.println(json(d));
      return;
    }
  }
};
} // namespace

void setup() {
  Serial0.setRxBufferSize(1536);
  Serial0.begin(115200);
  Serial.setRxBufferSize(1536);
  Serial.begin(115200);
  snprintf(boot, sizeof boot, "%08lx%08lx", (unsigned long)esp_random(),
           (unsigned long)esp_random());
  adc::begin();
  win::begin();
  storage = profiles.begin("daq261", false, "profiles");
  webReady = web.begin("daq261v3", false, "webdata");
  configured =
      storage && profiles.isKey("v1") && settings::parse(profiles.getString("v1").c_str(), cfg);
  WiFi.persistent(false);
  if (!configured) {
    WiFi.mode(WIFI_OFF);
    return;
  }
  WiFi.setHostname(cfg.hostname);
  if (cfg.count) {
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(false);
  }
  networkTick();
  const char *keys[] = {"X-Token"};
  http.collectHeaders(keys, 1);
  http.on("/", HTTP_GET, servePage);
  http.onNotFound(handleApi);
  http.begin();
  ws.setAuthorization("daq261", cfg.token);
  ws.begin();
  ws.onEvent([](uint8_t id, WStype_t type, uint8_t *, size_t) {
    if (type != WStype_CONNECTED)
      return;
    StaticJsonDocument<2304> d;
    command("status", d);
    String msg = json(d);
    ws.sendTXT(id, msg);
  });
}

void loop() {
  static Console usb, uart;
  if (rebootAt && nowMs() >= rebootAt)
    ESP.restart();
  if (!rebootAt) {
    networkTick();
    if (observing && !win::working.load()) {
      settle();
      publish();
    }
    if (ota && !win::total && !win::working.load())
      ArduinoOTA.handle();
    if (!updating) {
      uart.poll(Serial0);
      if (!rebootAt)
        usb.poll(Serial);
      if (configured && !rebootAt) {
        http.handleClient();
        ws.loop();
      }
    }
  }
  delay(2);
}
