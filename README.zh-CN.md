# DAQ261 电压采集与离线频谱分析

[English](README.md) · **[在线体验](https://austrust.github.io/DAQ261/)** · [下载预发布版](https://github.com/Austrust/DAQ261/releases) · [模块接线图](docs/wiring.svg) · [自动测试](https://github.com/Austrust/DAQ261/actions/workflows/ci.yml)

用 ESP32-S3 和 ADS1220 采集低压信号。**每次转换都保留 ADC 原码和数据就绪时标**。采完可以断开设备，在手机或电脑上用一个 HTML 文件查看波形、检查采样间隔、分析频谱和导出 CSV。

四路输入共用一个 ADC。样例里，ADC 设为 2,000 SPS，四路轮询后每路实测 **322.25 Sa/s**。同一帧里，AIN3 比 AIN0 晚 **2.315 ms**（中位数）。对 50 Hz 信号，这段时间相当于约 42° 的相位。逐点时标能让你看见这些差异。

[![四路实测波形、各路采样率、最大间隔和交流分量有效值](docs/viewer.png)](https://austrust.github.io/DAQ261/)

## 不接硬件，先试五秒实测样例

[打开四路实测样例](https://austrust.github.io/DAQ261/)。浏览器从 GitHub Pages 加载页面，在本机分析你打开的文件，不上传数据。要离线使用，下载 [analysis.html](https://github.com/Austrust/DAQ261/releases/download/v3.0.0-rc.1/analysis.html) 后双击打开，或用源码中的 [host/analysis.html](host/analysis.html)。右上角可切换中英文。

1. 点通道卡片可隐藏或恢复曲线。点波形查看各路最近样本的原码、电压和时刻。
2. 选 **查看频谱**。AIN0 在约 50 Hz 和 100 Hz 处有候选峰，来源未确认。初始波形放大 16 倍，频谱仍使用全段。点 **用波形可见时段** 可只分析当前窗口。
3. 保存 `.daq` 原始记录或导出 CSV。重新打开记录时会检查头部和数据的 CRC32、帧长与时间顺序。

如果装有 Node.js 20 或更高版本，也可以直接复算，无需安装 npm 依赖。

```sh
git clone https://github.com/Austrust/DAQ261.git
cd DAQ261
node tools/timing.cjs
node host/daq.cjs report examples/bench-4ch.daq
node host/daq.cjs csv examples/bench-4ch.daq > readings.csv
```

**当前为 3.0.0-rc.1 源码预发布版。** [样例](examples/bench-4ch.daq)来自运行 2.0.0 的原型板，共 1,612 帧，电压未标定。新固件和模块直连方案仍需上板验证。[验证指南](docs/validation.md)列出了复算方法和台面测试步骤。

## 搭一台采集器

> **输入共地、无隔离，严禁直连市电或未知信号。** 单端相对 AVSS 的标称范围为 0–2.048 V。差分增益为 64，标称范围 ±32 mV，两个引脚各自的对地偏置都要保持在 1.30–1.95 V 内。先阅读[电压与接地限制](docs/hardware.md#input-limits-and-channel-selection)。

1. **接线**　准备 ESP32-S3 N16R8 开发板（16 MB Flash、8 MB 八线 PSRAM）和有独立 DRDY 的 3.3 V ADS1220 模块。按[接线指南](docs/hardware.md)断电接线。烧录时断开外部信号。
2. **编译与刷写**　安装 [PlatformIO Core](https://docs.platformio.org/en/latest/core/installation/index.html)（自动构建用 6.2.0），在仓库根目录运行下列命令。首次构建需要联网下载工具链。源码已包含板端页面。

   ```sh
   pio run -e esp32s3
   pio device list
   # 核对板型和串口，以下端口仅供示例
   pio run -e esp32s3 -t upload --upload-port /dev/ttyACM0
   ```

   刷写将替换固件并写入[分区表](partitions.csv)。先导出已有数据，初次建议用备用板验证。[工程配置](platformio.ini)使用 DIO 和原生 USB CDC。
3. **首次读取**　新板默认关闭 Wi-Fi。串口设为 115200 波特、LF 换行，依次发 `config` 和 `status`。核对 `window_ready=true`、`state=READY` 和 `free_points=600000`。按接线指南接入经万用表核对的独立 1.5 V 电池后，发送 `sample {"channels":["AIN0"],"sps":20}`。
4. **保存记录**　Linux 下先关闭串口监视器，再用下方命令采集。使用网页时，下载[配网向导](https://github.com/Austrust/DAQ261/releases/download/v3.0.0-rc.1/setup.html)，在电脑上用 Chrome 或 Edge 打开。确认可安全重启后选择串口，分别生成并保存采集令牌和热点密码。写入后连接热点，在 `http://192.168.4.1/` 输入采集令牌。也可以配置两组 2.4 GHz 局域网。设备使用明文 HTTP，只在隔离可信网络内访问。详见[配网与恢复](docs/setup.md)。

   ```sh
   export DAQ_URL=usb DAQ_PORT=/dev/ttyACM0
   node host/daq.cjs capture '{"channels":["AIN0"],"sps":330,"seconds":5,"run_id":"cell-01"}' cell.daq
   node tools/timing.cjs cell.daq
   ```

## 采集和恢复

单通道连续转换，多通道按顺序轮询。可选 `AIN0` 到 `AIN3`、差分对 `D01` 和 `D23`，同一引脚只能使用一次。ADC 档位为 20、330、1000、2000 SPS。采集长度按秒数或帧数指定。每次开机最多缓存 192 段，共用 600,000 个转换点，频谱在主机计算。

**重启、断电前先导出。** 打开部分 USB 串口也可能引起复位。网络断开后保持板子供电，用启动编号和标签[找回同一段记录](docs/cli.md#recover-without-triggering-a-second-measurement)。除了校验值，还要检查削顶、最长采样间隔与连续性。

[命令行](docs/cli.md) · [串口与网络接口](docs/api.md) · [记录格式与频谱算法](docs/format.md) · [参与贡献](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [版本变化](CHANGELOG.md)

原创代码、说明、图示和样例采用 [MIT 许可](LICENSE)，[第三方依赖](THIRD_PARTY.md)各自保留原许可。
