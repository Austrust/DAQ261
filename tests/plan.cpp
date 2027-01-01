#include <cassert>
#include <iostream>
#include "plan.h"
#include "request.h"

int main() {
  using namespace windowed;
  Run r;
  auto accept = [&](const char *body) {
    r = Run{};
    StaticJsonDocument<1024> doc;
    return request::decode(doc, body) && r.parse(doc.as<JsonObjectConst>());
  };
  assert(accept("{} \r\n"));
  assert(r.plan.width == 4 && r.plan.rate == 1000 && r.seconds == 5 && r.reserve() == 5258);
  assert(
      accept(R"({"channels":["AIN2","D01","AIN3"],"frames":100,"sps":330,"run_id":"test-1.0"})"));
  assert(r.plan.pgaPins == 3 && r.plan.width == 3 && r.reserve() == 300 && r.plan.ch[1] == 4);
  assert(accept(R"({"channels":["D23","D01"],"seconds":3600,"sps":20})"));
  assert(r.plan.pgaPins == 15 && r.reserve() == 75604);
  assert(accept(R"({"sps":2000,"frames":150000})") && r.reserve() == capacity);
  assert(accept(R"({"channels":["AIN0"],"frames":40000,"sps":20})"));
  assert(accept(R"({"seconds":3600,"sps":2000})") && r.reserve() > capacity);
  assert(adc::volts(4096000, 0) == 1.0 && adc::volts(-8388608, 5) == -0.032);
  for (auto invalid : {"",
                       "[]",
                       "null",
                       "{}{}",
                       "{} trailing",
                       R"({"channels":[]})",
                       R"({"sps":false})",
                       R"({"sps":19})",
                       R"({"sps":"20"})",
                       R"({"frames":0})",
                       R"({"seconds":-1})",
                       R"({"seconds":1.5})",
                       R"({"seconds":3601})",
                       R"({"frames":150001})",
                       R"({"frames":10001,"sps":20})",
                       R"({"frames":1,"seconds":1})",
                       R"({"channel":"D01"})",
                       R"({"channels":["AIN0","D01"]})",
                       R"({"channels":["D23","D23"]})",
                       R"({"channels":["AIN4"]})",
                       R"({"channels":[["AIN0"]]})",
                       R"({"channels":["AIN0\u0000x"]})",
                       R"({"run_id":".tmp"})",
                       R"({"run_id":5})",
                       R"({"run_id":"a\u0000b"})",
                       R"({"utc":"1,2"})"})
    assert(!accept(invalid));
  std::cout << "PASS plan limits, defaults, gain, labels, shared pins and malformed requests\n";
}
