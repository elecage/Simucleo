// What the simulator says about a circuit or a program, in the page's language.
//
// The Rust core writes its warnings and its reasons for stopping in English
// (the command line prints the same ones). Each pair here is such a text with
// its values as {names}, and the Korean with the same names. The Korean is a
// t() key, whose English entry (i18n/en/warnings.ts) is the text itself.
// test/warnings.test.ts finds a text of the core that has no pair.
import { lang, t } from "../i18n/index.ts";
import { josa } from "../lessons/korean.ts";

/** Circuit warnings: wiring, supplies and what the firmware sends to parts. */
const CIRCUIT: [string, string][] = [
  // Parts and pins
  ["{id}: unknown resistance {v} (e.g. 220, 4.7k, 4k7, 1M)", t("{id}: 저항값 {v}을(를) 읽을 수 없습니다(예: 220, 4.7k, 4k7, 1M)")],
  ["{id}: {ma} mA exceeds the LED's {max} mA — add a series resistor", t("{id}: LED에 {ma} mA가 흐릅니다. 최대 {max} mA이니 저항을 직렬로 연결하세요")],
  ["{id}: supply {v} V is below the sensor's {min} V minimum — no output", t("{id}: 전원이 {v} V라 센서가 출력하지 않습니다. {min} V 이상이 필요합니다")],
  ["short circuit: the {v} V supply's + is connected to its − (or to a lower voltage)", t("합선: {v} V 전원의 +가 −나 더 낮은 전압에 바로 연결되어 있습니다")],
  ["short circuit: {name} is connected straight to a lower voltage (GND?)", t("합선: {name|이/가} 더 낮은 전압(GND?)에 바로 연결되어 있습니다")],
  ["{pin}: output high sources {ma} mA, more than the pin's 25 mA (short or missing resistor?)", t("{pin}: High 출력에 {ma} mA가 흐릅니다. 핀의 한계는 25 mA입니다(합선이거나 저항이 없나요?)")],
  ["{pin}: output low sources {ma} mA, more than the pin's 25 mA (short or missing resistor?)", t("{pin}: Low 출력에 {ma} mA가 흐릅니다. 핀의 한계는 25 mA입니다(합선이거나 저항이 없나요?)")],
  ["{pin}: {v} V applied — more than the 5.5 V a 5 V-tolerant pin takes", t("{pin}: {v} V가 걸렸습니다. 5 V를 견디는 핀도 5.5 V까지만 견딥니다")],
  ["{pin}: {v} V applied — this pin is not 5 V tolerant (maximum VDD + 0.3 V)", t("{pin}: {v} V가 걸렸습니다. 이 핀은 5 V를 견디지 못합니다(최대 VDD + 0.3 V)")],
  ["{pin}: nothing holds this input while {id} is open — it floats and reads noise on a real board; turn on the pin's pull-up or pull-down (GPIO_PULLUP, GPIO_PULLDOWN) or add a 10 kΩ resistor", t("{pin}: {id|을/를} 누르지 않았을 때 이 입력의 전압이 정해지지 않습니다(플로팅). 실제 보드에서는 노이즈가 읽히니 핀의 내부 풀업·풀다운(GPIO_PULLUP, GPIO_PULLDOWN)을 켜거나 10 kΩ 저항을 연결하세요")],
  // Buses
  ["I2C {line} ({pin}) is not pulled up: the line stays low (power the module or add a pull-up resistor)", t("I2C {line}({pin})에 풀업이 없어 선이 계속 Low입니다. 모듈에 전원을 연결하거나 풀업 저항을 추가하세요")],
  ["I2C: SCL and SDA are swapped on a module ({scl} / {sda})", t("I2C: 모듈의 SCL과 SDA가 서로 바뀌었습니다({scl} / {sda})")],
  ["SPI: SCK and MOSI are swapped on {id} ({sck} / {mosi})", t("SPI: {id}의 SCK와 MOSI가 서로 바뀌었습니다({sck} / {mosi})")],
  ["SD: CLK and CMD are swapped on {id}", t("SD: {id}의 CLK와 CMD가 서로 바뀌었습니다")],
  ["{id}: an SD card takes 3.3 V, not {v} V", t("{id}: SD 카드에는 3.3 V가 필요한데 {v} V입니다")],
  ["I2S: {a} and {b} are swapped on {id}", t("I2S: {id}의 {a}와 {b}가 서로 바뀌었습니다")],
  ["{id}: the bus is not set to the I2S Philips format, so its samples are one bit off", t("{id}: I2S 형식이 Philips가 아니어서 데이터가 한 비트씩 어긋납니다")],
  ["{id}: {hz} Hz is no sample rate of the MAX98357A (8, 16, 32, 44.1, 48, 88.2 or 96 kHz), so it stays silent", t("{id}: MAX98357A는 표본화 주파수 {hz} Hz를 지원하지 않아 소리가 나지 않습니다(8, 16, 32, 44.1, 48, 88.2, 96 kHz)")],
  ["{id}: an INMP441 takes 3.3 V, not {v} V", t("{id}: INMP441에는 3.3 V가 필요한데 {v} V입니다")],
  ["{id}: an INMP441 needs 64 clocks per frame: set the data format to 24 or 32 bits (or 16 bits in 32)", t("{id}: INMP441은 한 프레임에 클럭 64개가 필요합니다. 데이터 형식을 24비트나 32비트(또는 32비트 확장 16비트)로 설정하세요")],
  ["USB: D+ and D- are swapped on {id}", t("USB: {id}의 D+와 D-가 서로 바뀌었습니다")],
  ["USB: GND of {id} is not connected to the board", t("USB: {id}의 GND가 보드의 GND에 연결되지 않았습니다")],
  ["SPI: {ids} are selected at once and both drive MISO", t("SPI: {ids}의 CS가 동시에 Low라 둘 다 MISO를 구동합니다")],
  ["{id}: CANH and CANL are shorted together — no frame can get through", t("{id}: CANH와 CANL이 합선되어 프레임을 보낼 수 없습니다")],
  ["CAN: {a}'s CANH is wired to {b}'s CANL — connect CANH to CANH and CANL to CANL", t("CAN: {a}의 CANH가 {b}의 CANL에 연결되어 있습니다. CANH는 CANH끼리, CANL은 CANL끼리 연결하세요")],
  ["CAN bus {ids}: no 120 Ω termination — fit the jumper on the modules at the two ends (without it no frame is acknowledged)", t("CAN 버스 {ids}: 120 Ω 종단 저항이 없습니다. 양 끝 모듈의 점퍼를 꽂으세요(없으면 프레임의 ACK를 받지 못합니다)")],
  ["CAN bus {ids}: {n} terminations — 120 Ω belongs only at the two ends of the bus", t("CAN 버스 {ids}: 종단 저항이 {n}개입니다. 120 Ω은 버스의 양 끝에만 연결하세요")],
  ["{id}: the TJA1050 transceiver needs 5 V (VCC is {v} V) — the module cannot reach the CAN bus", t("{id}: TJA1050 트랜시버에는 5 V가 필요합니다(지금 VCC {v} V). 모듈이 CAN 버스와 통신하지 못합니다")],
  ["{id}: the MFRC522 runs on 3.3 V (2.5–3.6 V) — {v} V on 3.3V can damage it", t("{id}: MFRC522는 3.3 V(2.5–3.6 V)로 동작합니다. 3.3V 핀에 {v} V를 연결하면 망가질 수 있습니다")],
  // Relay, shift register, PIR and other modules
  ["{id}: VCC is {v} V — the 5 V relay coil needs at least {min} V to pull in (connect VCC to 5V)", t("{id}: VCC가 {v} V입니다. 5 V 릴레이의 코일은 {min} V 이상이어야 붙습니다(VCC를 5V에 연결하세요)")],
  ["{id}: OE is not connected — the outputs are off (high impedance); tie OE to GND to enable them", t("{id}: OE가 연결되지 않아 출력이 꺼져 있습니다(하이 임피던스). OE를 GND에 연결하세요")],
  ["{id}: MR is not connected — the register stays cleared; tie MR to VCC (it is active low)", t("{id}: MR이 연결되지 않아 레지스터가 계속 지워집니다. MR은 Low에서 동작하니 VCC에 연결하세요")],
  ["{id}: VCC is {v} V — the HC-SR501 needs 4.5–20 V (connect VCC to 5V); it detects nothing", t("{id}: VCC가 {v} V라 아무것도 감지하지 못합니다. HC-SR501에는 4.5–20 V가 필요합니다(VCC를 5V에 연결하세요)")],
  ["{id}: VCC is {v} V — it needs {min} V or more (connect VCC to 5V)", t("{id}: VCC가 {v} V입니다. {min} V 이상이 필요합니다(VCC를 5V에 연결하세요)")],
  ["{id}: RESET is not connected — the controller stays in reset; connect it to a GPIO (or to 3V3)", t("{id}: RESET이 연결되지 않아 컨트롤러가 리셋 상태에 머뭅니다. GPIO나 3V3에 연결하세요")],
  ["{id}: LED (backlight) is not connected — the screen stays dark; connect it to 3V3 or a GPIO", t("{id}: LED(백라이트)가 연결되지 않아 화면이 어둡습니다. 3V3이나 GPIO에 연결하세요")],
  // Pulse timing
  ["{id}: start signal held low {ms} ms — the sensor needs at least {need} ms ({model})", t("{id}: 시작 신호의 Low가 {ms} ms입니다. {model|은/는} {need} ms 이상이어야 합니다")],
  ["{id}: TRIG pulse of {us} µs is shorter than the 10 µs the sensor needs", t("{id}: TRIG 펄스가 {us} µs입니다. 센서에는 10 µs 이상이 필요합니다")],
  ["{id}: a {us} µs high pulse is neither a 0 (0.4 µs) nor a 1 (0.8 µs) — check the timer period and duty values", t("{id}: {us} µs의 High 펄스는 0(0.4 µs)도 1(0.8 µs)도 아닙니다. 타이머의 주기와 듀티 값을 확인하세요")],
  // Steppers and their drivers
  ["{id}: steps faster than the motor can follow (< 0.8 ms per half step) — it stalls", t("{id}: 스텝이 너무 빨라(하프 스텝당 0.8 ms 미만) 모터가 따라가지 못하고 멈춥니다")],
  ["{id}: STEP at {v} V is not a valid high — with VDD at {vdd} V the {name} needs {vih} V (power VDD from 3V3 when the MCU's outputs are 3.3 V)", t("{id}: STEP의 {v} V는 High로 인식되지 않습니다. VDD가 {vdd} V이면 {name}에는 {vih} V가 필요합니다(MCU 출력이 3.3 V이니 VDD를 3V3에 연결하세요)")],
  ["{id}: RST is not connected — it floats and holds the {name} in reset (no steps); connect RST to SLP (or to VDD)", t("{id}: RST가 연결되지 않아 {name|이/가} 리셋 상태라 스텝을 출력하지 않습니다. RST를 SLP(또는 VDD)에 연결하세요")],
  ["{id}: VMOT is {v} V — the {name} needs an 8–35 V motor supply on VMOT (connect a 12 V supply's + to VMOT and its − to GND); the motor does not move", t("{id}: VMOT가 {v} V라 모터가 움직이지 않습니다. {name}의 VMOT에는 8–35 V 모터 전원이 필요합니다(12 V 전원의 +를 VMOT에, −를 GND에 연결하세요)")],
  ["{id}: VMOT is {v} V, more than the {name}'s maximum", t("{id}: VMOT의 {v} V가 {name}의 최대 전압을 넘습니다")],
  ["{id}: {name}: STEP low for only {us} µs — it needs at least {min} µs between pulses", t("{id}: {name}의 STEP이 {us} µs만 Low였습니다. 펄스 사이는 {min} µs 이상이어야 합니다")],
  ["{id}: {name}: STEP pulse only {us} µs high — it needs at least {min} µs (add a delay before setting STEP low)", t("{id}: {name}의 STEP 펄스가 {us} µs입니다. {min} µs 이상이어야 하니 STEP을 Low로 내리기 전에 지연을 넣으세요")],
  ["{id}: the {en} jumper is on, so the {pin} pin is ignored (the bridge is always enabled) — set jumpers off to use it for PWM", t("{id}: {en} 점퍼가 꽂혀 있어 {pin} 핀이 무시됩니다(브리지가 항상 켜짐). 이 핀으로 PWM을 주려면 jumpers를 off로 바꾸세요")],
  ["{id}: lost steps — the rotor fell a whole cycle behind the field (stepping faster than it can follow from rest: ramp the step rate up; or the load is more than its torque)", t("{id}: 스텝을 놓쳤습니다(탈조). 멈춘 상태에서 따라갈 수 없을 만큼 빠르면 스텝 속도를 서서히 올리고, 아니면 부하가 토크보다 큰지 확인하세요")],
  ["{id}: the coil field jumped by 180° from one step to the next — the rotor cannot tell which way to turn and jitters (check the step sequence and which pins drive which coil)", t("{id}: 한 스텝에 자기장이 180° 뒤집혀 회전자가 어느 쪽으로 돌지 모르고 떱니다. 스텝 순서와 코일을 구동하는 핀을 확인하세요")],
  ["{id}: coil {coil} ({plus}/{minus}) is not across one output pair (it is on {outs}) — put both ends of a coil on 1A/1B or 2A/2B (OUT1/OUT2 or OUT3/OUT4)", t("{id}: 코일 {coil}({plus}/{minus})의 양 끝이 한 쌍의 출력에 있지 않습니다(지금 {outs}). 1A/1B 또는 2A/2B(OUT1/OUT2 또는 OUT3/OUT4)에 연결하세요")],
  // BLDC motors, bridges and ESCs
  ["{id}: hall output {h} floats when high — the sensors are open collector: enable the pin's pull-up (GPIO_PULLUP) or add 10 kΩ to 3V3", t("{id}: 홀 출력 {h|이/가} High일 때 플로팅됩니다. 오픈 컬렉터 출력이니 핀의 풀업(GPIO_PULLUP)을 켜거나 3V3에 10 kΩ을 연결하세요")],
  ["{id}: {inh} and {inl} were on together (or one turned on less than {ns} ns after the other turned off): shoot-through shorts the supply; insert dead time (TIM1 BDTR.DTG) and check the CHxN polarity", t("{id}: {inh|와/과} {inl|이/가} 동시에 켜졌습니다(또는 하나가 꺼지고 {ns} ns가 지나기 전에 다른 쪽이 켜졌습니다). 관통 전류로 전원이 단락되니 데드타임(TIM1 BDTR.DTG)을 넣고 CHxN의 극성을 확인하세요")],
  ["{id}: the motor has current but does not turn — the commutation is not in step with the rotor (sensorless: align, then ramp up slowly enough before following the back-EMF zero crossings), or the load is more than its torque", t("{id}: 전류는 흐르지만 모터가 돌지 않습니다. 정류가 회전자와 맞지 않거나(센서리스는 먼저 정렬하고 천천히 가속한 뒤 역기전력 영점을 따라가야 함) 부하가 토크보다 큽니다")],
  ["{id}: the motor has current but does not turn — the commutation does not match the hall sensors (check the table and which hall and phase goes where), or the load is more than its torque", t("{id}: 전류는 흐르지만 모터가 돌지 않습니다. 정류가 홀 센서와 맞지 않거나(정류 표와 홀·상 배선 확인) 부하가 토크보다 큽니다")],
  ["{id}: only {n} of the phases U, V, W go to a bridge output — connect all three (OUTA, OUTB, OUTC)", t("{id}: U, V, W 가운데 {n}개만 브리지 출력에 연결되어 있습니다. 세 상을 모두 연결하세요(OUTA, OUTB, OUTC)")],
  ["{id}: ESC: a {ms} ms pulse is not a throttle signal — it takes 1–2 ms pulses (50–400 Hz)", t("{id}: {ms} ms 펄스는 스로틀 신호가 아닙니다. ESC에는 1–2 ms 펄스(50–400 Hz)가 필요합니다")],
  ["{id}: ESC: throttle at {pct} % before arming — it only arms after at least 1 s at minimum throttle (1000 µs)", t("{id}: 아밍 전에 스로틀이 {pct} %입니다. ESC는 최소 스로틀(1000 µs)을 1초 이상 받아야 아밍됩니다")],
  ["{id}: ESC: no throttle signal for 0.5 s — failsafe: the motor stops and the ESC has to be armed again", t("{id}: 0.5초 동안 스로틀 신호가 없어 페일세이프로 모터를 멈춥니다. ESC를 다시 아밍해야 합니다")],
  // TM1637
  ["{id}: TM1637: unknown command {cmd} — sent MSB first? Reversed it is {rev}: the TM1637 takes bits LSB first", t("{id}: TM1637에 없는 명령 {cmd}입니다. MSB부터 보냈나요? 뒤집으면 {rev}입니다. TM1637은 LSB부터 받습니다")],
  ["{id}: TM1637: unknown command {cmd} (data 0x40/0x44, address 0xC0–0xC3, display 0x80–0x8F)", t("{id}: TM1637에 없는 명령 {cmd}입니다(데이터 0x40/0x44, 주소 0xC0–0xC3, 표시 0x80–0x8F)")],
  ["{id}: TM1637: command {cmd} reads the keys — this module has none (it always reads 0xFF)", t("{id}: TM1637 명령 {cmd|은/는} 키를 읽습니다. 이 모듈에는 키가 없어 늘 0xFF가 읽힙니다")],
  ["{id}: TM1637: data byte {b} without an address command (0xC0–0xC5) before it in this transfer", t("{id}: TM1637 데이터 {b} 앞에 주소 명령(0xC0–0xC5)이 없습니다")],
  ["{id}: TM1637: CLK high for only {us} µs — keep each half period at least 2 µs (≤ 250 kHz)", t("{id}: TM1637의 CLK가 {us} µs만 High였습니다. 반 주기를 2 µs 이상으로 유지하세요(250 kHz 이하)")],
  ["{id}: TM1637: CLK low for only {us} µs — keep each half period at least 2 µs (≤ 250 kHz)", t("{id}: TM1637의 CLK가 {us} µs만 Low였습니다. 반 주기를 2 µs 이상으로 유지하세요(250 kHz 이하)")],
  ["{id}: TM1637: START in the middle of a byte — DIO changed while CLK was high (change DIO only while CLK is low)", t("{id}: TM1637 바이트 중간에 START가 나왔습니다. CLK가 High일 때 DIO가 바뀌었으니 DIO는 CLK가 Low일 때만 바꾸세요")],
  ["{id}: TM1637: STOP in the middle of a byte — DIO changed while CLK was high (change DIO only while CLK is low)", t("{id}: TM1637 바이트 중간에 STOP이 나왔습니다. CLK가 High일 때 DIO가 바뀌었으니 DIO는 CLK가 Low일 때만 바꾸세요")],
  // Sensors and displays on a bus
  ["{id}: {name}: data read before any measurement — ctrl_meas (0xF4) is in sleep mode; set forced (01) or normal (11) mode", t("{id}: {name|이/가} 측정하기 전에 데이터를 읽었습니다. ctrl_meas(0xF4)가 슬립 모드이니 forced(01)나 normal(11) 모드로 설정하세요")],
  ["{id}: {name}: config (0xF5) written in normal mode — the chip may ignore it; write it in sleep mode, before ctrl_meas (0xF4)", t("{id}: {name|이/가} 연속(normal) 모드일 때 config(0xF5)를 썼습니다. 칩이 무시할 수 있으니 슬립 모드에서, ctrl_meas(0xF4)보다 먼저 쓰세요")],
  ["{id}: CSB went low, so the sensor uses SPI until it is powered off and does not answer on I2C; tie CSB to VCC", t("{id}: CSB가 Low가 되어 센서가 전원을 끌 때까지 SPI로 동작하고 I2C에는 응답하지 않습니다. CSB를 VCC에 연결하세요")],
  // 74HC165
  ["{id}: {pins} not connected — a CMOS input that floats reads anything; tie it to GND or VCC, and give a button a 10 kΩ pull-up or pull-down", t("{id}: {pins} 핀이 연결되지 않았습니다. 플로팅된 CMOS 입력은 값이 정해지지 않으니 GND나 VCC에 연결하고, 버튼에는 10 kΩ 풀업이나 풀다운을 다세요")],
  ["{id}: CE is not connected — the clock may be inhibited; tie CE (CLK INH) to GND", t("{id}: CE가 연결되지 않아 클럭이 막힐 수 있습니다. CE(CLK INH)를 GND에 연결하세요")],
  ["{id}: PL is not connected — the register never loads its inputs; drive PL (SH/LD) from a GPIO: low loads, high shifts", t("{id}: PL이 연결되지 않아 입력을 읽어 들이지 못합니다. PL(SH/LD)을 GPIO로 구동하세요. Low면 읽어 들이고 High면 시프트합니다")],
  ["{id}: read {ms} ms after power-up — a conversion takes {conv} ms and pulling CS low stops it, so the previous result is read again", t("{id}: 전원이 켜지고 {ms} ms 만에 읽었습니다. 변환에는 {conv} ms가 걸리고 CS를 Low로 내리면 변환이 멈춰, 이전 결과를 다시 읽게 됩니다")],
  ["{id}: read {ms} ms after CS went high — a conversion takes {conv} ms and pulling CS low stops it, so the previous result is read again", t("{id}: CS가 High가 되고 {ms} ms 만에 읽었습니다. 변환에는 {conv} ms가 걸리고 CS를 Low로 내리면 변환이 멈춰, 이전 결과를 다시 읽게 됩니다")],
  ["{id}: SCK {mhz} MHz is faster than the {name}'s {max} MHz — SO changes after each falling edge too late for the MCU to sample it, the bits are read one place off", t("{id}: SCK {mhz} MHz는 {name}의 최대 {max} MHz보다 빠릅니다. SO가 늦게 바뀌어 비트가 한 자리씩 밀려 읽힙니다")],
  ["{id}: read in SPI mode {mode} (CPOL {cpol}, CPHA {cpha}) — the {name} changes SO after SCK falling edges and is read in mode 0, so the first bit is lost", t("{id}: SPI 모드 {mode}(CPOL {cpol}, CPHA {cpha})로 읽어 첫 비트를 놓칩니다. {name|은/는} SCK 하강 엣지 뒤에 SO를 바꾸므로 모드 0으로 읽어야 합니다")],
  ["{id}: {chip}: command {cmd} ignored — sent {ms} ms after a reset or SLPOUT; the chip needs 5 ms (wait 120 ms after a reset)", t("{id}: {chip}의 명령 {cmd|이/가} 무시되었습니다. 리셋이나 SLPOUT 뒤 {ms} ms 만에 보냈습니다. 5 ms가 필요합니다(리셋 뒤에는 120 ms)")],
  ["{id}: {chip}: SLPOUT ignored — sent {ms} ms after a reset; wait 120 ms", t("{id}: {chip}의 SLPOUT이 무시되었습니다. 리셋 뒤 {ms} ms 만에 보냈으니 120 ms를 기다리세요")],
  ["{id}: {chip}: {cmd} start {s} is after its end {e} — the window is unchanged", t("{id}: {chip}의 {cmd} 시작 {s|이/가} 끝 {e}보다 뒤라 창이 바뀌지 않았습니다")],
  ["{id}: {chip}: {cmd} {s}–{e} goes past the {n} columns of the memory (MADCTL MV {mv}) — those pixels are lost", t("{id}: {chip}의 {cmd} {s}–{e|이/가} 메모리의 {n}열을 벗어나(MADCTL MV {mv}) 그 픽셀은 표시되지 않습니다")],
  ["{id}: {chip}: {cmd} {s}–{e} goes past the {n} rows of the memory (MADCTL MV {mv}) — those pixels are lost", t("{id}: {chip}의 {cmd} {s}–{e|이/가} 메모리의 {n}행을 벗어나(MADCTL MV {mv}) 그 픽셀은 표시되지 않습니다")],
  ["{id}: {chip}: COLMOD {v} is not a pixel format it has ({formats}) — ignored", t("{id}: {chip}에는 COLMOD {v} 픽셀 형식이 없어 무시되었습니다({formats})")],
];

/** The peripherals' warnings: what the program did to the chip. */
const CHIP: [string, string][] = [
  ["{p} was accessed while its clock was off (set {bit} first)", t("클럭이 꺼진 {p}에 접근했습니다({bit|을/를} 먼저 설정하세요)")],
  ["HCLK {mhz} MHz needs {n} flash wait states but FLASH.ACR.LATENCY is {l}", t("HCLK {mhz} MHz에는 플래시 웨이트 스테이트 {n}개가 필요한데 FLASH.ACR.LATENCY가 {l}입니다")],
  ["MCO{n} runs at {mhz} MHz, too fast to be simulated: choose a prescaler or a slower source", t("MCO{n} 출력이 {mhz} MHz로 너무 빨라 시뮬레이션하지 못합니다. 프리스케일러나 더 느린 소스를 선택하세요")],
  ["I2S_MCK{n} runs at {mhz} MHz, too fast to be simulated: choose a prescaler or a slower source", t("I2S{n} 마스터 클럭이 {mhz} MHz로, 시뮬레이션하기에 너무 빠릅니다. 핀에는 파형이 나오지 않습니다")],
  ["{user} has no 48 MHz clock: turn the PLL on and set its Q output (RCC_PLLCFGR.PLLQ)", t("{user}에 48 MHz 클럭이 없습니다. PLL을 켜고 Q 출력(RCC_PLLCFGR의 PLLQ)을 설정하세요")],
  ["I2S{n} has no clock: turn PLLI2S on (RCC_CR.PLLI2SON) before I2SE", t("I2S{n}에 클럭이 없습니다. I2SE를 켜기 전에 PLLI2S를 켜세요(RCC_CR의 PLLI2SON)")],
  ["USART{n} sends no clock pulse for the last data bit (CR2.LBCL is 0): the device on CK misses a bit of every byte", t("USART{n|이/가} 마지막 데이터 비트에 클럭을 내보내지 않습니다(CR2.LBCL = 0). CK에 연결된 부품이 바이트마다 한 비트를 놓칩니다")],
  ["a write to the backup domain (RTC, RCC_BDCR) did nothing: PWR_CR.DBP is 0 (HAL_PWR_EnableBkUpAccess first)", t("백업 도메인(RTC, RCC_BDCR)에 쓴 값이 적용되지 않았습니다. PWR_CR.DBP가 0입니다(HAL_PWR_EnableBkUpAccess를 먼저 호출하세요)")],
  ["a write to flash did nothing: FLASH_CR is locked (HAL_FLASH_Unlock first)", t("플래시에 쓰지 못했습니다. FLASH_CR이 잠겨 있습니다(HAL_FLASH_Unlock을 먼저 호출하세요)")],
  ["a write to flash did nothing: FLASH_CR.PG is not set (PGSERR)", t("플래시에 쓰지 못했습니다. FLASH_CR.PG가 설정되지 않았습니다(PGSERR)")],
  ["a write to flash did nothing: the access size differs from FLASH_CR.PSIZE (PGPERR)", t("플래시에 쓰지 못했습니다. 접근 크기가 FLASH_CR.PSIZE와 다릅니다(PGPERR)")],
  ["a write to flash did nothing: the data crosses a 128-bit row (PGAERR)", t("플래시에 쓰지 못했습니다. 데이터가 128비트 행의 경계를 넘습니다(PGAERR)")],
  ["a write to flash did nothing: the sector is write-protected (WRPERR)", t("플래시에 쓰지 못했습니다. 쓰기 보호된 섹터입니다(WRPERR)")],
];

/** Why the program stopped (each line of it). */
const STOPPED: [string, string][] = [
  ["Error_Handler() was called from {f}(): a HAL call returned an error", t("{f}()에서 Error_Handler()가 호출되었습니다. HAL 함수가 오류를 반환했습니다")],
  ["Error_Handler() was called: a HAL call returned an error", t("Error_Handler()가 호출되었습니다. HAL 함수가 오류를 반환했습니다")],
  ["stuck in {h} — faulting instruction at {at}", t("{h}에서 멈췄습니다. 폴트가 발생한 명령어: {at}")],
  ["stuck in {h}", t("{h}에서 멈췄습니다")],
  ["bus fault address: {a}", t("버스 폴트 주소: {a}")],
  ["address the MPU protects: {a}", t("MPU가 보호하는 주소: {a}")],
  ["interrupt {name} is enabled but has no handler (ended in Default_Handler)", t("인터럽트 {name|이/가} 켜져 있지만 핸들러가 없어 Default_Handler로 들어갔습니다")],
  ["stuck in an endless loop with interrupts disabled at {at}", t("인터럽트가 꺼진 채 무한 루프에 있습니다: {at}")],
  ["core lockup at {at} (a fault occurred inside a fault handler)", t("코어 록업: {at}(폴트 핸들러 안에서 다시 폴트가 발생했습니다)")],
  ["instruction {op} at {at} is not implemented in the simulator yet", t("시뮬레이터가 아직 지원하지 않는 명령어 {op}입니다: {at}")],
  ["IACCVIOL: instruction access violation (MPU)", t("IACCVIOL: 명령어 접근 위반(MPU)")],
  ["DACCVIOL: data access violation (MPU)", t("DACCVIOL: 데이터 접근 위반(MPU)")],
  ["MUNSTKERR: MemManage fault on exception return", t("MUNSTKERR: 예외에서 복귀하다 메모리 관리 폴트 발생")],
  ["MSTKERR: MemManage fault on exception entry", t("MSTKERR: 예외에 진입하다 메모리 관리 폴트 발생")],
  ["IBUSERR: instruction fetch from an invalid address", t("IBUSERR: 잘못된 주소에서 명령어를 읽음")],
  ["PRECISERR: data access to an invalid address", t("PRECISERR: 잘못된 주소의 데이터에 접근함(포인터를 확인하세요)")],
  ["IMPRECISERR: imprecise data bus error", t("IMPRECISERR: 위치가 정확하지 않은 데이터 버스 오류")],
  ["UNSTKERR: bus fault on exception return", t("UNSTKERR: 예외에서 복귀하다 버스 폴트 발생")],
  ["STKERR: bus fault while stacking (stack overflow?)", t("STKERR: 스택에 저장하다 버스 폴트 발생(스택 오버플로?)")],
  ["UNDEFINSTR: undefined instruction", t("UNDEFINSTR: 정의되지 않은 명령어")],
  ["INVSTATE: branch to an address without the Thumb bit (function pointer bug?)", t("INVSTATE: Thumb 비트가 없는 주소로 분기함(함수 포인터를 확인하세요)")],
  ["INVPC: invalid EXC_RETURN", t("INVPC: 잘못된 EXC_RETURN")],
  ["NOCP: FPU used while disabled (CPACR)", t("NOCP: 꺼져 있는 FPU를 사용함(CPACR)")],
  ["UNALIGNED: unaligned access with UNALIGN_TRP set", t("UNALIGNED: UNALIGN_TRP가 설정된 상태에서 정렬되지 않은 접근")],
  ["DIVBYZERO: division by zero with DIV_0_TRP set", t("DIVBYZERO: DIV_0_TRP가 설정된 상태에서 0으로 나눔")],
  ["FORCED: escalated to HardFault (the specific fault handler is disabled)", t("FORCED: HardFault로 격상됨(해당 폴트의 핸들러가 꺼져 있음)")],
  ["VECTTBL: vector table read failed", t("VECTTBL: 벡터 테이블을 읽지 못함")],
];

export const PAIRS = [...CIRCUIT, ...CHIP, ...STOPPED];

const NAME = /\{(\w+)(?:\|([^{}]*))?\}/g;

const RULES = PAIRS.map(([en, ko]) => {
  const names: string[] = [];
  const source = en
    .split(/\{(\w+)\}/)
    .map((s, i) => {
      if (i % 2 === 0) return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      names.push(s);
      return "(.+?)";
    })
    .join("");
  return { re: new RegExp(`^${source}$`), names, ko };
});

/** One line in Korean, or null when no pair fits it. */
export function koreanLine(line: string): string | null {
  for (const { re, names, ko } of RULES) {
    const m = re.exec(line);
    if (!m) continue;
    const v = Object.fromEntries(names.map((n, i) => [n, m[i + 1]]));
    return ko.replace(NAME, (_, n: string, particle?: string) => (particle ? josa(v[n], particle as Parameters<typeof josa>[1]) : v[n]));
  }
  return null;
}

/** A warning or stop reason of the core in the page's language (each line of it). */
export function warningText(text: string): string {
  if (lang() !== "ko") return text;
  return text
    .split("\n")
    .map((l) => {
      const body = l.trimStart();
      return l.slice(0, l.length - body.length) + (koreanLine(body) ?? body);
    })
    .join("\n");
}
