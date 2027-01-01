# Wire a DAQ261 on the bench

The simplest build uses two modules and an isolated 1.5 V cell for the first reading. No custom PCB is required for this wiring plan. The [published measurements](validation.md) came from the R6 prototype, which has an additional analog front end. The direct module build still needs independent bench verification.

> **All inputs share ground.** USB can connect that ground to a computer and protective earth. Use only low-energy sources whose return can safely share ADC ground. Never connect mains, industrial ±10 V signals, negative supplies, or 3.3 V or 5 V logic outputs directly to the analog inputs. Battery power and wireless communication do not provide rated isolation.

## Parts

- An ESP32-S3 N16R8 development board with 16 MB flash, 8 MB octal PSRAM and a USB data cable. Check that GPIO4, 5, 6, 7 and 15 are available.
- An ADS1220 breakout with local supply decoupling, **3.3 V supply and logic compatibility**, and separate `DOUT/DRDY` and `DRDY` pins. Check the module schematic for supply jumpers, onboard regulators and clock connections before buying.
- Short jumpers, a multimeter and a single isolated 1.5 V alkaline cell in a holder. Check its actual voltage and polarity. A rechargeable lithium cell can exceed the input range.

## Connect the modules

Disconnect USB, other power and all signal sources before assembling the circuit. Use the **GPIO numbers** on the board, independent of their physical position. Keep SPI leads short, preferably under 10 cm, and route them away from analog wires.

![ESP32-S3 to ADS1220 wiring and first single-ended cell measurement](wiring.svg)

| ESP32-S3 | ADS1220 module | Function |
| --- | --- | --- |
| 3V3 | DVDD and AVDD | Regulated 3.3 V for a breakout exposing both rails |
| GND | DGND and AVSS | Common digital and analog return. AVSS may be marked AGND |
| GPIO4 | CS or CSN | Active-low chip select |
| GPIO5 | SCLK | SPI clock |
| GPIO6 | DIN | MOSI, controller to ADC |
| GPIO7 | DOUT/DRDY | MISO, ADC to controller |
| GPIO15 | DRDY | Dedicated falling-edge data-ready interrupt |

For the ADS1220 internal oscillator, tie the separate `CLK` pin to DGND if the breakout does not already do so and has no clock driving that pin. Some vendors label the SPI clock `CLK`. **Confirm the connection on the schematic before grounding anything.** The [driver](../include/ads1220.h) uses SPI mode 1 at 1 MHz and the internal nominal 2.048 V reference. No external reference source is required. If a breakout exposes just one supply input, use the vendor's specified connection and check both ADC rails and the digital output levels.

## First reading

1. Check for shorts and reversed supply pins. With analog inputs disconnected, power the development board and verify the ADC supplies against their respective grounds. Follow the [project setup](../README.md) to load the firmware and connect to the board.
2. Set the meter to DC volts. Verify that the isolated cell measures close to 1.5 V and below 2.048 V. With the ADC powered, attach the cell negative lead to AVSS, then the positive lead to AIN0. Keep the leads from touching each other.
3. Request a single reading with `{"channels":["AIN0"],"sps":20}`. Compare the reported voltage with a meter across the same terminals. Confirm polarity. An open input has no defined test voltage.
4. Request `{"channels":["AIN0"],"sps":330,"seconds":5}`. Save the record, check its [timing](validation.md) and compare the mean DC level with the meter. A waveform displayed with its mean removed will be centered on zero.
5. Disconnect the positive cell lead, then the negative lead, before powering down the ADC. Save any other required records first. Board memory is volatile.

## Input limits and channel selection

| Selection | Voltage at the ADC pins | Gain | Nominal conversion range |
| --- | --- | ---: | ---: |
| `AIN0` through `AIN3` | Selected pin relative to AVSS | 1, amplifier bypassed | 0 to 2.048 V |
| `D01` | AIN0 minus AIN1 | 64 | ±32 mV |
| `D23` | AIN2 minus AIN3 | 64 | ±32 mV |

Leave margin for transients, offsets and reference error. A differential input can report a negative **difference** with both pins above AVSS. For example, 1.651 V and 1.650 V give +1 mV on `D01`. A small difference alone does not guarantee a valid common-mode voltage.

The firmware checks each selected differential pin against **1.30 to 1.95 V relative to AVSS** before acquisition and again at the end of a normal run. Keep both pins within this window and within the amplifier's operating range for the entire run. For a differential zero check, connect both inputs to the same quiet, verified bias near 1.65 V. A bare breakout may need an external bias source. A short to ground will fail the bias check. See the [ADS1220 data sheet](https://www.ti.com/lit/ds/symlink/ads1220.pdf) for supply, input and amplifier restrictions. The software checks cannot protect the inputs from overvoltage.

Each pin can appear only once in a scan. `D01, AIN3, AIN2` is valid. `D01, AIN0` reuses AIN0. One ADC converts the selected channels in order, so even points in the same frame have different data-ready times.

## What changes on the R6 prototype

The R6 carrier feeds AVDD through 10 Ω and has a 1 kΩ series resistor, BAV199 diodes and a 1 MΩ midpoint bias on each input, plus 100 nF across each input pair. An open terminal can read about 1.6 V. Source impedance, bias and the shared capacitors can affect DC loading, settling, bandwidth and channel coupling. Recheck these effects for the actual source and cabling.

All four R6 signal terminals are inputs. Single-ended measurements require a separately verified AVSS return. **SH is a shield connection. Never use it as a signal return.**

## Troubleshooting

| Symptom | Check first |
| --- | --- |
| `SPI` | ADC supply, common ground, chip select, SCLK and DIN/DOUT direction |
| `DRDY_TIMEOUT` or `DRDY_LOW` | Dedicated DRDY to GPIO15, clock selection and module power |
| `PGA_BIAS` | Each differential pin relative to AVSS, measured individually |
| Single readings work but runs fail with `psram` | Board memory variant, octal PSRAM setting and `window_ready` in the device configuration |
| Near full scale, unexpected DC or coupling | Disconnect the source and verify voltage, reference return, gain, bias and source impedance |
