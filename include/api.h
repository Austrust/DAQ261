#pragma once
// Included in the Arduino loop's namespace. Serial, HTTP and WS share this schema.
void readings(JsonArray out, const win::Plan &plan, const adc::Point *p) {
  for (unsigned j = 0; j < plan.width; j++) {
    auto x = out.createNestedObject();
    const unsigned ch = plan.ch[j];
    x["channel"] = adc::inputs[ch].name;
    x["t_us"] = p[j].us;
    x["code"] = p[j].code;
    x["V"] = adc::volts(p[j].code, ch);
    x["near_rail"] = adc::nearRail(p[j].code);
  }
}
void sampleInfo(JsonObject s) {
  s["seq"] = seq;
  s["start_us"] = last.start;
  last.plan.describe(s);
  readings(s.createNestedArray("values"), last.plan, last.data);
}
int fail(JsonDocument &d, int code, const char *why, const char *msg) {
  d.clear();
  d["ok"] = false;
  d["error"] = why;
  d["msg"] = msg;
  return code;
}
String json(const JsonDocument &d) {
  if (d.overflowed())
    return "{\"ok\":false,\"error\":\"json_capacity\"}";
  String s;
  s.reserve(measureJson(d) + 1);
  serializeJson(d, s);
  return s;
}
bool observing = false;
void settle() {
  if (observing && !win::working.load()) {
    observing = false;
    const auto e = win::runs[win::total - 1].error;
    fault = e && strcmp(e, "stopped") ? e : "";
  }
}
int command(const String &cmd, JsonDocument &d, const String &body = "") {
  d["ok"] = true;
  d["protocol"] = 2;
  d["device"] = "daq261";
  d["schema"] = 3;
  d["fw"] = FW;
  d["boot"] = boot;
  d["uptime_s"] = nowMs() / 1000;
  if (cmd == "ping")
    return 200;
  if (cmd == "status") {
    d["type"] = "status";
    d["state"] = win::working.load() ? "SAMPLING" : *fault ? "FAULT" : "READY";
    d["runs"] = win::total;
    d["free_points"] = win::ready() ? win::available() : 0;
    d["last_error"] = fault;
    d["seq"] = seq;
    d["last_sample"] = nullptr;
    d["age_ms"] = nullptr;
    if (valid) {
      sampleInfo(d.createNestedObject("last_sample"));
      d["age_ms"] = (esp_timer_get_time() - last.start - last.data[last.plan.width - 1].us) / 1000;
    }
    wifiInfo(d.createNestedObject("wifi"));
  } else if (cmd == "config" || cmd == "settings") {
    d["mode"] = "single_ended";
    d["unit"] = "V";
    d["calibrated"] = false;
    d["channels"] = 4;
    d["reference_V"] = 2.048;
    d["reference_node"] = "AVSS";
    d["timing"] = "DRDY_us";
    d["format"] = "u32le_us,i32le_code";
    d["default_run_sps"] = 1000;
    d["default_seconds"] = 5;
    d["default_sample_sps"] = 20;
    auto rates = d.createNestedArray("rates");
    for (auto v : adc::rates)
      rates.add(v);
    auto inputs = d.createNestedArray("inputs");
    for (auto c : adc::inputs) {
      auto x = inputs.createNestedObject();
      x["name"] = c.name;
      x["gain"] = c.gain;
      x["pins"] = c.pins;
      x["full_scale_V"] = 2.048 / c.gain;
    }
    d["window_ready"] = win::ready();
    d["max_runs"] = win::limit;
    d["point_capacity"] = win::capacity;
    d["provisioning"] = 1;
    d["token_set"] = configured;
    d["profiles"] = cfg.count;
    d["ap_configured"] = cfg.ap[0] != 0;
    d["maintenance_enabled"] = cfg.admin[0] != 0;
  } else if (cmd == "wifi") {
    wifiInfo(d.as<JsonObject>());
    d["configured"] = configured;
    d["hostname"] = cfg.hostname;
    d["mdns"] = String(cfg.hostname) + ".local";
  } else if (cmd == "maint") {
    d["maintenance"] = true;
    d["ota"] = ota;
    d["port"] = 3232;
    d["partition"] = esp_ota_get_running_partition()->label;
    d["web_override"] = webReady && web.isKey("page");
    d["flash_bytes"] = ESP.getFlashChipSize();
    d["psram_bytes"] = ESP.getPsramSize();
  } else if (cmd == "sample") {
    if (updating || rebootAt || win::working.load())
      return fail(d, 409, "busy", "Maintenance or capture in progress");
    win::Snapshot next;
    if (body.length()) {
      StaticJsonDocument<768> m;
      if (body.length() > 400 || body.length() != strlen(body.c_str()) ||
          !request::decode(m, body.c_str()) || !next.plan.parse(m.as<JsonObjectConst>()))
        return fail(d, 400, "invalid_sample", "Check input selection and ADC rate");
      for (auto kv : m.as<JsonObjectConst>()) {
        String k = kv.key().c_str();
        if (k != "sps" && k != "channels")
          return fail(d, 400, "invalid_sample", "A sample accepts only channels and sps");
      }
    }
    valid = false;
    auto err = next.sample();
    adc::powerDown();
    if (err) {
      fault = err;
      return fail(d, 409, err,
                  !strcmp(err, "PGA_BIAS") ? "Check both differential pin biases"
                                           : "Check SPI and DRDY");
    }
    last = next;
    valid = true;
    fault = "";
    ++seq;
    d["type"] = "sample";
    sampleInfo(d.createNestedObject("sample"));
  } else
    return fail(d, 404, "not_found", "Unknown command");
  return 200;
}
int runInfo(unsigned id, JsonDocument &d) {
  if (!id || id > win::total)
    return fail(d, 404, "no_run", "Unknown run in this boot");
  command("ping", d);
  const auto &r = win::runs[id - 1];
  const bool active = id == win::total && win::working.load();
  const unsigned n = active ? win::progress.load() : r.n;
  d["type"] = "run";
  d["id"] = id;
  d["active"] = active;
  d["n"] = n;
  d["frame_bytes"] = 8 * r.plan.width;
  d["format"] = "u32le_us,i32le_code";
  d["timing"] = "DRDY_us";
  d["conversion"] = r.plan.width == 1 ? "continuous" : "scan";
  auto meta = d.createNestedObject("meta");
  r.plan.describe(meta);
  meta["run_id"] = r.name;
  if (*r.utc)
    meta["utc"] = r.utc;
  if (r.seconds)
    meta["seconds"] = r.seconds;
  else
    meta["frames"] = r.frames;
  d["valid"] = !active && !r.error;
  if (n) {
    d["start_us"] = r.start;
    const auto *end = win::row(r, n - 1);
    d["duration_us"] = end[r.plan.width - 1].us;
    readings(d.createNestedArray("latest"), r.plan, end);
  }
  if (active)
    return 200;
  if (r.error)
    d["error"] = r.error;
  d["crc32"] = r.crc;
  d["resyncs"] = r.resyncs;
  if (r.plan.width == 1)
    d["continuous_ok"] = !r.error && !r.resyncs && !r.quality[0].longGaps;
  auto quality = d.createNestedArray("quality");
  for (unsigned j = 0; j < r.plan.width; j++) {
    const auto &q = r.quality[j];
    auto x = quality.createNestedObject();
    x["channel"] = adc::inputs[r.plan.ch[j]].name;
    if (n >= 2)
      x["sample_Hz"] = (n - 1) * 1e6 / (win::row(r, n - 1)[j].us - win::row(r, 0)[j].us);
    x["max_gap_us"] = q.maxGap;
    x["near_rail"] = q.near;
    x["clipped"] = q.clipped;
    if (r.plan.width == 1)
      x["long_gaps"] = q.longGaps;
  }
  return 200;
}
int launch(const String &body, JsonDocument &d) {
  settle();
  if (win::working.load() || updating || rebootAt)
    return fail(d, 409, "busy", "Capture or maintenance in progress");
  if (!win::ready())
    return fail(d, 500, "psram", "Capture buffer unavailable");
  StaticJsonDocument<1024> m;
  win::Run request;
  if (body.length() > 800 || body.length() != strlen(body.c_str()) ||
      !::request::decode(m, body.c_str()) || !request.parse(m.as<JsonObjectConst>()))
    return fail(d, 400, "invalid_run", "Check channels, rate and labels. Choose seconds or frames");
  if (win::total >= win::limit || win::available() < request.reserve())
    return fail(d, 409, "full", "Shorten the run or export all records before a local restart");
  if (!*request.name)
    snprintf(request.name, sizeof request.name, "R%u-%08lx", win::total + 1,
             (unsigned long)esp_random());
  for (unsigned i = 0; i < win::total; ++i)
    if (!strcmp(request.name, win::runs[i].name))
      return fail(d, 409, "duplicate", "Run tag already exists. Check the catalog");
  request.first = win::capacity - win::available();
  new (&win::runs[win::total]) win::Run(request);
  ++win::total;
  valid = false;
  fault = "";
  observing = true;
  win::progress.store(0);
  win::cancel.store(false);
  win::working.store(true);
  xTaskNotifyGive(win::worker);
  runInfo(win::total, d);
  return 202;
}
int stopRun(unsigned id, JsonDocument &d) {
  if (!win::working.load() || id != win::total)
    return fail(d, 409, "not_active", "Run is no longer active");
  win::cancel.store(true);
  return runInfo(id, d);
}
unsigned indexOf(const String &s) {
  long v = s.toInt();
  return v > 0 && String(v) == s ? v : 0;
}
void rawPage(unsigned id, unsigned offset, JsonDocument &d, bool binary) {
  if (!id || id > win::total || offset >= win::count(id)) {
    fail(d, 404, "no_data", "Check run and frame offset");
    return;
  }
  const auto &r = win::runs[id - 1];
  command("ping", d);
  d["id"] = id;
  d["offset"] = offset;
  r.plan.describe(d.as<JsonObject>());
  if (binary) {
    unsigned len = std::min(192 / r.plan.width, win::count(id) - offset);
    d["count"] = len;
    d["base64"] = base64::encode((const uint8_t *)win::row(r, offset),
                                 len * r.plan.width * sizeof(adc::Point));
    return;
  }
  auto a = d.createNestedArray("frames");
  unsigned end = std::min(offset + 32 / r.plan.width, win::count(id));
  for (unsigned i = offset; i < end; ++i) {
    auto row = a.createNestedArray();
    auto p = win::row(r, i);
    for (unsigned j = 0; j < r.plan.width; j++) {
      row.add(p[j].us);
      row.add(p[j].code);
    }
  }
}
