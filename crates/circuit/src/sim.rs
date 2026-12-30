//! Electrical simulation of the external circuit against the MCU's pins.
//!
//! The circuit is reduced to nets (see [`crate::netlist`]); every
//! component becomes a linear element between nets: resistors, LEDs
//! (piecewise-linear diodes, iterated until each is consistently on or
//! off), resistive loads for buzzers, Norton sources for the supply pins
//! and for each MCU pin's driver (push-pull output, pull-up/down or
//! nothing). A DC nodal solve gives every net voltage and every element
//! current, from which we derive
//! - the logic level each MCU input pin sees (fed back to the GPIO model),
//! - what each part shows (LED brightness, buzzer on/frequency), and
//! - electrical-rule warnings (LED without resistor, pin over-current,
//!   short circuit).
//!
//! The solution only depends on the combination of pin drives, so results
//! are cached: PWM toggling between a few states costs a hash lookup.
//!
//! Motor windings (M28) are elements too: a resistance in series with the
//! back-EMF (or, behind a chopper driver, a current source), and the motor
//! drivers' outputs are switches to their supply and ground, whose states
//! are part of the cache key like the MCU's pins. The back-EMFs vary
//! continuously, so a cached solution holds the operating point with them
//! at zero and the sensitivity of every node to each of them (the circuit
//! is linear for a given key): the voltage now is `v0 + S·x`, and each
//! winding's current is `a + B·emf`, which the motors integrate with.
//! Visual quantities are integrated over time (in core cycles) between
//! display frames, so a 25 % PWM duty shows as a dimmer LED.

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::rc::Rc;

use crate::devices::{
    ds18b20_rom, Aht20, CharLcd, Device, Dht, Ds18b20, Ds3231, Encoder, Hc05, IrRemote, Max7219,
    Mpu6050, NeoPixel, Relay, SdAnswer, SdCard, Sonar, Ssd1306,
};

use crate::i2s::{amp_gain, amp_takes, AmpMode, AmpSet, AMP_VMIN, MIC_VMIN};
use crate::tft::{Tft, TftConfig};
use crate::thermocouple::{ProbeFault, TcChip, Thermocouple, TC_VMIN};
use crate::tier10::{
    soil_volts, Bh1750, Eeprom, GearMotor, Hx711, Ina219, Pca9685, Process, ProcessKind, Robot,
    HX711_VMIN, INA219_SHUNT, RIG_VMIN,
};
use crate::tier8::{Bmp280, Hc165, Hc595, Pir, Tm1637, PIR_VMIN};
use crate::tier9::{
    l298n_bridge, BipolarStepper, CoilDrive, Esc, EscState, HallBldc, PhaseBridge, PhaseDrive,
    StepDriver, BLDC_R, STEPPER_COIL_R, STEPPER_RATED,
};

use simucleo_core::usb::{Answer, Token};

use crate::mcp2515::{CanNet, CanPart, Chips, Mcp2515};
use crate::netlist::{build_netlist, BusCatalog, Circuit, PartCatalog, PartInstance, PinRef, Wire};

/// Simulated time in core clock cycles.
pub type Cycles = u64;

/// Supply voltage of the MCU and its I/O.
pub const VDD: f64 = 3.3;
/// Output driver resistance (gives ~25 mA into a short, the pin's limit).
const R_ON: f64 = 40.0;
/// Internal pull-up/down (RM0368: 30–50 kΩ).
const R_PULL: f64 = 40_000.0;
/// Board supply source resistance.
const R_SUPPLY: f64 = 0.05;
/// How a push button's contact bounces: when (ms after the first touch) it
/// leaves and comes back again. Real ones take 1–5 ms; each time differs.
const BOUNCES: [&[f64]; 4] = [
    &[0.15, 0.4, 0.9, 1.3, 2.4, 2.8],
    &[0.3, 0.5, 1.6, 1.9],
    &[0.1, 0.25, 0.6, 0.9, 1.5, 2.1, 3.6, 3.9],
    &[0.4, 1.1],
];
/// Leak to ground on every net so that floating nets stay solvable.
const GMIN: f64 = 1e-9;
/// Resistance of a closed relay contact (with its leads).
const R_CONTACT: f64 = 0.1;
/// LED dynamic resistance once conducting.
const R_LED: f64 = 15.0;
/// No-load speed of the DC motor at full drive (small 3–6 V hobby motor
/// with gearbox).
const MOTOR_MAX_RPM: f64 = 200.0;
/// Absolute maximum current of an I/O pin (datasheet: ±25 mA).
const PIN_MAX: f64 = 0.025;
/// Most voltage changes logged for analog probes between two drains.
const VOLTAGE_LOG_MAX: usize = 1 << 18;
/// On-resistance of a driver output switch (Ω): an L298N's Darlington
/// (about 1 V at 0.4 A), an A4988's DMOS, a 3-phase bridge's MOSFET.
const L298N_R_ON: f64 = 2.5;
const A4988_R_ON: f64 = 0.4;
const BRIDGE_R_ON: f64 = 0.02;
/// How often a probed net that a turning motor's back-EMF moves is
/// sampled when nothing else changes (s).
const EMF_PROBE_INTERVAL: f64 = 20e-6;
/// Most bridge outputs chopped at once whose PWM is averaged exactly for
/// the motors (2^n solutions); more are rounded to on or off.
const MAX_DUTY_LEGS: usize = 3;

/// How the MCU drives one pin.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Drive {
    High,
    Low,
    PullUp,
    PullDown,
    Float,
}

/// Part kind of the Nucleo board.
pub const BOARD_KIND: &str = "nucleo-f401re";

/// Parse an MCU pin name: `"PA5"` → `(0, 5)`.
pub fn parse_mcu_pin(s: &str) -> Option<(u8, u8)> {
    let b = s.as_bytes();
    if b.len() < 3 || b[0] != b'P' || !(b'A'..=b'H').contains(&b[1]) {
        return None;
    }
    let pin: u8 = s[2..].parse().ok()?;
    (pin < 16).then_some((b[1] - b'A', pin))
}

/// Parse a resistance: a number, or text such as `"220"`, `"4.7k"`,
/// `"4k7"`, `"1M"`, `"2M2"`, `"4R7"`, `"10 kΩ"`, `"330 ohm"` (the same
/// notations as the editor's `parseOhms`).
pub fn parse_ohms(v: &serde_json::Value) -> Option<f64> {
    if let Some(x) = v.as_f64() {
        return (x > 0.0 && x.is_finite()).then_some(x);
    }
    let s: String = v.as_str()?.chars().filter(|c| !c.is_whitespace()).collect();
    let lower = s.to_ascii_lowercase();
    let s = if let Some(t) = s.strip_suffix('Ω') {
        t.to_string()
    } else if lower.ends_with("ohms") {
        s[..s.len() - 4].to_string()
    } else if lower.ends_with("ohm") {
        s[..s.len() - 3].to_string()
    } else {
        s
    };
    let mult = |c: char| match c {
        'R' | 'r' => Some(1.0),
        'k' | 'K' => Some(1e3),
        'M' | 'm' => Some(1e6),
        _ => None,
    };
    // 4k7, 2M2, 4R7: the letter stands for the decimal point.
    if let Some((i, c)) = s.char_indices().find(|(_, c)| c.is_ascii_alphabetic()) {
        let m = mult(c)?;
        let (int, frac) = (&s[..i], &s[i + 1..]);
        let r = if frac.is_empty() {
            int.parse::<f64>().ok()? * m
        } else if int.chars().all(|c| c.is_ascii_digit())
            && frac.chars().all(|c| c.is_ascii_digit())
            && !int.is_empty()
        {
            format!("{int}.{frac}").parse::<f64>().ok()? * m
        } else {
            return None;
        };
        return (r > 0.0 && r.is_finite()).then_some(r);
    }
    s.parse::<f64>().ok().filter(|r| *r > 0.0 && r.is_finite())
}

fn led_vf(color: &str) -> f64 {
    match color {
        "red" => 1.9,
        "yellow" | "orange" => 2.0,
        "green" => 2.1,
        "blue" | "white" => 2.9,
        _ => 2.0,
    }
}

#[derive(Debug, Clone)]
enum Element {
    Resistor {
        a: usize,
        b: usize,
        r: f64,
    },
    /// LED from `a` (anode) to `k`; `visual` indexes [`CircuitSim::visuals`].
    Led {
        a: usize,
        k: usize,
        vf: f64,
        imax: f64,
        visual: usize,
        channel: usize,
    },
    /// Resistive load whose voltage the part senses (buzzers).
    Load {
        a: usize,
        b: usize,
        r: f64,
        visual: usize,
    },
    /// Fixed supply.
    Supply {
        n: usize,
        v: f64,
        name: &'static str,
    },
    /// Voltage output `v` (with resistance `r`) from `out` to `gnd`, working
    /// only while the part's supply `vs` − `gnd` is at least `vmin`
    /// (analog temperature sensors).
    Sensor {
        vs: usize,
        out: usize,
        gnd: usize,
        v: f64,
        r: f64,
        vmin: f64,
        visual: usize,
    },
    /// A relay contact between `a` and `b`, closed while relay `relay`
    /// (an index into the relay states after the device outputs in the
    /// drive key) is in state `when` (true = energised, COM–NO).
    Contact {
        a: usize,
        b: usize,
        relay: usize,
        when: bool,
    },
    /// A floating voltage source `v` from `n` to `p` (battery, adapter),
    /// with internal resistance `r`.
    Battery {
        p: usize,
        n: usize,
        v: f64,
        r: f64,
    },
    /// High-impedance input a part reads as a logic level: `a` − `b` above
    /// `threshold` (servo signal, motor driver inputs, supply detection).
    Sense {
        a: usize,
        b: usize,
        threshold: f64,
        visual: usize,
        channel: usize,
    },
    /// One output of a motor driver (M28): a switch with resistance `r`
    /// from `out` to `hi` (its supply) or to `lo` (its ground), as key
    /// entry `slot` of the legs says (High, Low, Float = both off).
    Leg {
        out: usize,
        hi: usize,
        lo: usize,
        r: f64,
        slot: usize,
    },
    /// A motor winding from `a` to `b` (M28): resistance `r` in series with
    /// the back-EMF `x[input]` (current from `a` to `b` is
    /// `(v_a − v_b − x)/r`), or — when the key puts it in current mode —
    /// a current source of `x[input]` amperes from `a` to `b`.
    Winding {
        a: usize,
        b: usize,
        r: f64,
        input: usize,
    },
}

/// What a part shows, integrated over one display frame.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct PartVisual {
    pub id: String,
    /// LED brightness per colour channel (one for a plain LED, R/G/B for an
    /// RGB LED), 0–1.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub brightness: Vec<f64>,
    /// Some LED channel carried more than its maximum current this frame.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub overcurrent: bool,
    /// Fraction of the frame a buzzer was powered.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on: Option<f64>,
    /// Tone of a passive buzzer (Hz), from the drive's transitions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub freq: Option<f64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pressed: bool,
    /// Servo horn or motor shaft angle (degrees).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub angle: Option<f64>,
    /// Motor speed (rev/min, negative = reverse).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rpm: Option<f64>,
    /// The part's supply is too low to work.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unpowered: bool,
    /// Display contents: 64 rows × 128 pixels, MSB first, base64.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screen: Option<String>,
    /// A reading to show on the part (RTC time).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// NeoPixel colours, 0xRRGGBB per LED.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub leds: Vec<u32>,
    /// SD card: moves whenever the contents change (to save them).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generation: Option<u32>,
    /// Character LCD contents.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lcd: Option<LcdView>,
    /// LED dot-matrix contents (MAX7219 chain).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matrix: Option<MatrixView>,
    /// Relay: COM is on NO (else on NC).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub closed: Option<bool>,
    /// 74HC595, 74HC165: the shift register and the outputs or inputs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub register: Option<ShiftView>,
    /// TM1637: the digits it shows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub digits: Option<DigitsView>,
    /// Motors and their drivers (M21).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motor: Option<MotorView>,
    /// Colour TFT display (M35): its state; the pixels come separately
    /// ([`CircuitSim::tft_pixels`]) when `version` moves.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tft: Option<TftView>,
    /// What a controlled process or a meter is at now (M40): soil
    /// moisture %, °C, level %, grams, mA.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    /// The robot on its table (M40).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub robot: Option<RobotView>,
}

/// Where the robot is and what it senses (M40).
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct RobotView {
    /// cm on the table, degrees clockwise from "to the right".
    pub x: f64,
    pub y: f64,
    pub heading: f64,
    /// Line sensors S1–S5 as bits 0–4 (1 = black).
    pub line: u8,
    /// Ultrasonic distance (cm).
    pub range: f64,
    /// Pushing against a wall.
    pub hit: bool,
}

/// What a colour TFT display shows (M35).
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct TftView {
    /// Panel size in pixels.
    pub width: u16,
    pub height: u16,
    /// Changes whenever the picture does (unique across displays).
    pub version: u64,
    /// The panel shows the frame memory (powered, out of reset, SLPOUT,
    /// DISPON).
    pub lit: bool,
    /// Backlight: the fraction of the frame the LED pin was high (PWM
    /// dims it).
    pub backlight: f64,
    pub sleeping: bool,
    pub display_on: bool,
    pub inverted: bool,
    pub madctl: u8,
    pub colmod: u8,
}

/// What a motor or a motor driver shows (M21).
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct MotorView {
    /// Stepper: rotor position in full steps from the drivers' home
    /// position; driver: STEP edges taken.
    pub steps: f64,
    /// Stepper: full steps lost so far.
    pub lost: u64,
    /// Coil currents (stepper: A, B; driver: its two outputs), units of
    /// the rated current, signed.
    pub coils: Vec<f64>,
    /// Lost steps or a jittering rotor just now.
    pub stalled: bool,
    /// Driver: "on", "disabled" (EN high), "sleep", "reset", "no-vmot",
    /// "no-vdd"; ESC: its state ("arming", "armed", …).
    pub state: String,
    /// Driver: microstep resolution (1/n steps).
    pub micro: u32,
    /// ESC: throttle 0–1 and the beeps so far.
    pub throttle: f64,
    pub beeps: u32,
    /// 3-phase bridge (M23): on fraction of each switch over the frame,
    /// INH A–C then INL A–C, and a shoot-through in the frame.
    pub duty: Vec<f64>,
    pub shoot_through: bool,
}

/// What a 74HC595 or a 74HC165 holds.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct ShiftView {
    /// Shift register, bit n = stage n.
    pub shift: u8,
    /// Storage register (Q0 = bit 0), driven while `enabled`; 74HC165: the
    /// levels on D0–D7.
    pub latch: u8,
    /// OE is low: Q0–Q7 drive their levels (else high impedance); 74HC165:
    /// PL is high and CE low, so that the clock shifts.
    pub enabled: bool,
}

/// What a TM1637 display module shows.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct DigitsView {
    /// Segment byte per digit, left first (bit 0 = a … bit 6 = g, bit 7
    /// = the colon on digit 1).
    pub segments: Vec<u8>,
    /// Pulse width setting 0–7.
    pub brightness: u8,
    pub on: bool,
}

/// What a chain of MAX7219 8×8 matrices shows.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct MatrixView {
    /// 8 rows per module (top first, bit 7 = left column), the module
    /// nearest DIN first.
    pub rows: Vec<u8>,
    /// Intensity setting 0–15 per module.
    pub intensity: Vec<u8>,
}

/// What a character LCD shows.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct LcdView {
    /// Character codes per row (0–7 are the custom characters).
    pub rows: Vec<Vec<u8>>,
    /// The 8 custom characters, 8 rows of 5 pixels each.
    pub cgram: Vec<u8>,
    pub backlight: bool,
    /// Cursor (row, column), shown as an underline/blinking block.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor: Option<(u8, u8)>,
    pub blink: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VisualKind {
    Led,
    BuzzerActive,
    BuzzerPassive,
    Switch,
    /// Channels: 0 = signal, 1 = supply present.
    Servo,
    /// Channels: 0 = IA, 1 = IB, 2 = supply present.
    Motor,
    /// Channel 0 = supply present.
    Sensor,
    /// Channels 0–3 = IN1–IN4 (coil driven), 4 = supply present.
    Stepper,
    /// M21 motors and drivers: their state lives in the motor maps.
    Motion,
}

#[derive(Debug, Clone)]
struct VisualSlot {
    id: String,
    kind: VisualKind,
    channels: usize,
    /// ∫ brightness dt per channel (cycles), or ∫ on dt for buzzers.
    acc: Vec<f64>,
    overcurrent: bool,
    rises: u32,
    /// Times of the first and last rising edge this frame (passive buzzer).
    first_rise: Cycles,
    last_rise: Cycles,
    /// Servo: start of the pulse being measured, last pulse width (cycles).
    pulse_start: Option<Cycles>,
    pulse: Option<Cycles>,
    /// Servo horn / motor shaft angle (°), servo target, motor speed (rpm).
    angle: f64,
    target: f64,
    rpm: f64,
    /// Stepper: coil pattern, electrical phase (half steps), last step (s).
    pattern: u8,
    phase: i32,
    last_step: f64,
    /// Before the last change (a change within 50 µs replaces it: pins
    /// written one after the other are one step).
    prev_phase: i32,
    prev_angle: f64,
    prev_step: f64,
    last_change: f64,
    /// The last change came too fast to follow (reported once it stands).
    stalled: bool,
}

/// The DC operating point for one combination of pin drives.
#[derive(Debug, Clone)]
struct Solution {
    /// Node voltages with every winding's input (back-EMF, current) at 0.
    v: Vec<f64>,
    /// Per winding input j: dv/dx_j of every node (M28).
    sens: Vec<Vec<f64>>,
    /// Nodes some winding input moves.
    sens_node: Vec<bool>,
    /// Winding currents `a + B·x` (A): `a` per winding, `B` row-major.
    /// Rows of current-mode windings are left at zero.
    coef_a: Vec<f64>,
    coef_b: Vec<f64>,
    /// Brightness per (visual, channel); buzzer "on" as 0/1.
    level: Vec<Vec<f64>>,
    over: Vec<bool>,
    /// Level seen by each watched MCU pin; `None` = floating.
    inputs: Vec<Option<bool>>,
    /// Nodes connected to some source (else floating).
    driven: Vec<bool>,
    warnings: Vec<String>,
}

/// The external circuit plus the Nucleo's own LD2 and B1, ready to be
/// simulated against MCU pin drives.
pub struct CircuitSim {
    /// Number of nodes; node 0 is ground.
    nodes: usize,
    elements: Vec<Element>,
    /// MCU pins on nets with something attached: ((port, pin), node).
    mcu: Vec<((u8, u8), usize)>,
    visuals: Vec<VisualSlot>,
    /// Pressed switches (part ids; `"B1"` is the board's user button).
    pressed: BTreeSet<String>,
    /// The push buttons and keypad keys whose contact is closed now: as
    /// `pressed`, except while a part with `bounce` set is bouncing.
    closed: BTreeSet<String>,
    /// Contact changes still to come: when (s), which contact, closed.
    bounces: VecDeque<(f64, String, bool)>,
    /// Presses and releases of bouncing contacts so far: no two alike.
    bounce_count: usize,
    circuit: Circuit,
    catalog: BusCatalog,
    signals: HashMap<String, String>,
    cache: HashMap<Vec<Drive>, Rc<Solution>>,
    drives: Option<Vec<Drive>>,
    current: Option<Rc<Solution>>,
    last_time: Cycles,
    /// When [`CircuitSim::update`] last ran, whether or not anything
    /// changed (`last_time` stays when nothing did).
    updated_at: Cycles,
    frame_start: Cycles,
    pub warnings: BTreeSet<String>,
    /// The warnings about part values (bad resistance), redone on rebuild.
    value_warnings: Vec<String>,
    board_id: String,
    /// Node of each net-attached pin (for probes): canonical pin → node.
    pin_nodes: HashMap<PinRef, usize>,
    /// Pins whose net voltage is logged whenever the operating point
    /// changes (analog probes), the values last logged and the log.
    voltage_probes: Vec<String>,
    voltage_last: Vec<Option<f64>>,
    voltage_log: Vec<(Cycles, Vec<Option<f64>>)>,
    /// Bus device parts and where their pins are.
    bus_parts: Vec<BusPart>,
    /// M35: MCP2515 CAN modules, the buses between them, and the probed
    /// part pins ("can1.CANH") that show a bus's bits.
    can_parts: Vec<CanPart>,
    can: CanNet,
    can_probes: Vec<String>,
    /// Their state (display RAM, clock, …), by part id.
    devices: HashMap<String, Device>,
    spi_parts: Vec<SpiPart>,
    sd_parts: Vec<SdPart>,
    usb_parts: Vec<UsbPart>,
    i2s_parts: Vec<I2sPart>,
    /// Thermocouple modules (M35), read over SPI or bit-banged.
    tc_parts: Vec<TcPart>,
    /// SCK rate (Hz) and mode (CPOL, CPHA) of hardware SPI, by SCK pin.
    spi_clocks: HashMap<(u8, u8), (f64, bool, bool)>,
    /// Single-wire parts (DHT, NeoPixel) and their data line.
    wire_parts: Vec<WirePart>,
    /// LED matrix drivers, whose CLK and CS edges are watched.
    matrix_parts: Vec<MatrixPart>,
    /// Colour TFT displays (M35): serial lines, reset and backlight.
    tft_parts: Vec<TftPart>,
    /// Lines devices pull low on their own: (part id, node).
    dev_outputs: Vec<(String, usize, usize)>,
    /// UART modules (HC-05) and where their pins are.
    uart_parts: Vec<UartPart>,
    /// Relay modules; their contact states follow the device outputs in
    /// the drive key.
    relay_parts: Vec<RelayPart>,
    /// 74HC595 shift registers, TM1637 displays and PIR sensors.
    shift_parts: Vec<ShiftPart>,
    tm_parts: Vec<TmPart>,
    /// 74HC165 shift registers and the sensors with CSB and SDO.
    load_parts: Vec<LoadPart>,
    baro_parts: Vec<BaroPart>,
    pir_parts: Vec<PirPart>,
    /// M40: parts with a simulated mechanism or process behind them, and
    /// current monitors.
    rig_parts: Vec<RigPart>,
    meter_parts: Vec<MeterPart>,
    /// NeoPixel parts: (id, DIN, DOUT), for chains.
    pixel_parts: Vec<(String, usize, usize)>,
    /// M21: bipolar steppers, step drivers, L298N modules and ESCs, with
    /// their state by part id.
    stepper_parts: Vec<StepperPart>,
    driver_parts: Vec<DriverPart>,
    bridge_parts: Vec<BridgePart>,
    esc_parts: Vec<EscPart>,
    bldc_parts: Vec<BldcPart>,
    phase_bridges: Vec<PhaseBridgePart>,
    /// What each 3-phase bridge does with its outputs, and its supply.
    phase_out: HashMap<String, ([PhaseDrive; 3], f64)>,
    /// M23: what each 3-phase bridge saw on its inputs (PWM duties,
    /// overlaps).
    phase_state: HashMap<String, PhaseBridge>,
    /// M28: the windings (inputs of the solve), the driver output switches
    /// as they are now (key entries after the relays), which windings a
    /// chopper drives as a current source, the inputs' values now, the MCU
    /// input levels with them, and when they were last brought up to date.
    windings: Vec<WindingInfo>,
    legs: Vec<Drive>,
    winding_cs: Vec<bool>,
    x: Vec<f64>,
    inputs_now: Vec<Option<bool>>,
    inputs_changed: bool,
    x_time: Cycles,
    /// Scratch drive key for the motors' averaged solutions, and the key
    /// and chopped outputs the motors were last given.
    mech: Vec<Drive>,
    mech_last: Vec<Drive>,
    duties_last: Vec<(usize, f64)>,
    /// The winding current coefficients last computed from those.
    net_last: (Vec<f64>, Vec<f64>),
    /// A probed net moves with a turning motor: sample it periodically.
    emf_probe_live: bool,
    steppers: HashMap<String, BipolarStepper>,
    drivers: HashMap<String, DriverState>,
    bridges: HashMap<String, BridgeState>,
    escs: HashMap<String, (Esc, Option<bool>)>,
    /// Re-solves in progress (device outputs that changed on what they saw).
    depth: u32,
    /// Last level each single-wire part saw on its line.
    line_levels: HashMap<String, bool>,
    /// The device addressed on each I2C bus (by SCL pin).
    i2c_active: HashMap<(u8, u8), String>,
    /// Time base: (cycle, seconds at that cycle, Hz).
    clock: (Cycles, f64, f64),
    /// Unix time a newly placed clock chip starts from.
    wall_clock: f64,
}

/// A part with a single data line.
#[derive(Debug, Clone)]
struct WirePart {
    id: String,
    vcc: usize,
    gnd: usize,
    data: usize,
    vmin: f64,
}

/// A UART module (HC-05): its supply, serial lines and mode pin.
#[derive(Debug, Clone)]
struct UartPart {
    id: String,
    vcc: usize,
    gnd: usize,
    rxd: usize,
    txd: usize,
    en: usize,
}

/// A relay module: supply and the input that drives its coil.
#[derive(Debug, Clone)]
struct RelayPart {
    id: String,
    vcc: usize,
    gnd: usize,
    inp: usize,
    active_low: bool,
}

/// Where a UART module's lines go: the MCU pins on the nets of its RXD
/// (the MCU's TX belongs here) and TXD (the MCU's RX).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UartLink {
    pub id: String,
    pub rxd: Vec<(u8, u8)>,
    pub txd: Vec<(u8, u8)>,
}

/// A 74HC595: supply, inputs and the serial output Q7'.
#[derive(Debug, Clone)]
struct ShiftPart {
    id: String,
    vcc: usize,
    gnd: usize,
    ds: usize,
    shcp: usize,
    stcp: usize,
    oe: usize,
    mr: usize,
    q7s: usize,
}

/// A 74HC165: supply, inputs and the serial output Q7.
#[derive(Debug, Clone)]
struct LoadPart {
    id: String,
    vcc: usize,
    gnd: usize,
    /// D0–D7.
    d: [usize; 8],
    pl: usize,
    cp: usize,
    ce: usize,
    ds: usize,
    q7: usize,
}

/// A BMP280 or BME280 module: supply, the interface select and SDO.
#[derive(Debug, Clone)]
struct BaroPart {
    id: String,
    vcc: usize,
    gnd: usize,
    csb: usize,
    sdo: usize,
}

/// A TM1637 display module (10 kΩ pull-ups on CLK and DIO).
#[derive(Debug, Clone)]
struct TmPart {
    id: String,
    vcc: usize,
    gnd: usize,
    clk: usize,
    dio: usize,
    /// It has 16 keys (their labels are `"id:1"` … `"id:16"`).
    keyed: bool,
}

/// A PIR motion sensor's supply.
#[derive(Debug, Clone)]
struct PirPart {
    id: String,
    vcc: usize,
    gnd: usize,
}

/// A part whose device follows logic inputs (M40): an HX711, a gear motor,
/// a controlled process, a robot.
#[derive(Debug, Clone)]
struct RigPart {
    id: String,
    vcc: usize,
    gnd: usize,
    vmin: f64,
    inputs: Vec<usize>,
    /// The element whose voltage a process sets.
    sensor: Option<usize>,
}

/// An INA219's shunt (M40): VIN+ and VIN−.
#[derive(Debug, Clone)]
struct MeterPart {
    id: String,
    gnd: usize,
    plus: usize,
    minus: usize,
}

/// Where the current in a stepper coil comes from: output pair `bridge`
/// (0 or 1) of driver part `driver`, `sign` = +1 when the coil's + end is
/// on the bridge's first output.
#[derive(Debug, Clone, PartialEq)]
struct CoilLink {
    driver: String,
    bridge: usize,
    sign: f64,
}

/// A bipolar stepper: its coils (+ end, − end) and what drives them,
/// and its windings' inputs in the solve.
#[derive(Debug, Clone)]
struct StepperPart {
    id: String,
    coils: [(usize, usize); 2],
    links: [Option<CoilLink>; 2],
    inputs: [usize; 2],
}

/// A motor winding in the solve (M28): its ends and resistance.
#[derive(Debug, Clone, Copy)]
struct WindingInfo {
    a: usize,
    b: usize,
    r: f64,
}

/// An A4988 / DRV8825 carrier board.
#[derive(Debug, Clone)]
struct DriverPart {
    id: String,
    step: usize,
    dir: usize,
    en: usize,
    ms: [usize; 3],
    rst: usize,
    slp: usize,
    vmot: usize,
    vdd: usize,
    gnd: usize,
    /// 1A/1B and 2A/2B.
    out: [(usize, usize); 2],
    /// Current limit (Vref pot) as a share of the motor's rated current.
    current: f64,
    /// First of its four output switches (1A, 1B, 2A, 2B) in the legs.
    legs: usize,
}

/// What a step driver is doing.
#[derive(Debug, Clone)]
struct DriverState {
    drv: StepDriver,
    /// Its outputs: target current and drive, per bridge.
    out: [(f64, CoilDrive); 2],
    state: &'static str,
    vmot: f64,
}

/// An L298N dual H-bridge module.
#[derive(Debug, Clone)]
struct BridgePart {
    id: String,
    inp: [usize; 4],
    en: [usize; 2],
    vs: usize,
    gnd: usize,
    v5: usize,
    out: [(usize, usize); 2],
    /// ENA/ENB jumpers on: the bridges are always enabled.
    jumpers: bool,
    /// First of its four output switches (OUT1–OUT4) in the legs.
    legs: usize,
}

/// An L298N's outputs now and averaged over the display frame.
#[derive(Debug, Clone, Default)]
struct BridgeState {
    out: [(f64, CoilDrive); 2],
    acc: [f64; 2],
    since: f64,
    frame_start: f64,
    powered: bool,
}

/// An ESC with its motor: signal, signal ground, battery.
#[derive(Debug, Clone)]
struct EscPart {
    id: String,
    sig: usize,
    gnd: usize,
    bat: usize,
}

/// A BLDC with hall sensors: phases U, V, W (and the bridge output each
/// sits on: part id, output), the halls' supply and outputs.
#[derive(Debug, Clone)]
struct BldcPart {
    id: String,
    phases: [usize; 3],
    links: [Option<(String, usize)>; 3],
    vcc: usize,
    gnd: usize,
    halls: [usize; 3],
    /// Its windings' inputs in the solve (U, V, W to the star point).
    inputs: [usize; 3],
    /// No hall sensors (M28, part `bldc`).
    sensorless: bool,
}

/// A 3-phase bridge module (DRV8302 class): INH/INL per phase.
#[derive(Debug, Clone)]
struct PhaseBridgePart {
    id: String,
    inh: [usize; 3],
    inl: [usize; 3],
    pvdd: usize,
    gnd: usize,
    out: [usize; 3],
    /// First of its three output switches (OUTA–OUTC) in the legs.
    legs: usize,
}

/// Lowest supply of the hall sensors and of the 3-phase bridge.
const HALL_VMIN: f64 = 3.0;
const PHASE_BRIDGE_VMIN: f64 = 6.0;

/// Lowest motor supply of an A4988 (8–35 V) and logic supply (3–5.5 V).
const VMOT_MIN: f64 = 8.0;
const DRIVER_VDD_MIN: f64 = 3.0;

/// Lowest supply of a 74HC595 (2–6 V) and of a TM1637 module.
const HC595_VMIN: f64 = 2.0;
const HC165_VMIN: f64 = 2.0;
const TM1637_VMIN: f64 = 3.0;

/// Lowest supply of an HC-05 board (3.6–6 V).
const HC05_VMIN: f64 = 3.5;
/// A 5 V relay coil pulls in at 75 % of its rated voltage.
const RELAY_PULL_IN: f64 = 3.75;

/// A MAX7219 chain: its serial lines as nets (bit-banged or SPI).
#[derive(Debug, Clone)]
struct MatrixPart {
    id: String,
    vcc: usize,
    gnd: usize,
    din: usize,
    clk: usize,
    cs: usize,
    /// Driven by the chip: the bit leaving its shift register.
    dout: usize,
    vmin: f64,
}

/// A part on an SPI bus.
#[derive(Debug, Clone)]
struct SpiPart {
    id: String,
    vcc: usize,
    gnd: usize,
    sck: usize,
    mosi: usize,
    miso: Option<usize>,
    cs: usize,
    /// Display data/command select and reset (SSD1306).
    dc: Option<usize>,
    res: Option<usize>,
    vmin: f64,
}

/// A card on an SD bus.
#[derive(Debug, Clone)]
struct SdPart {
    id: String,
    vcc: usize,
    gnd: usize,
    ck: usize,
    cmd: usize,
    data: [usize; 4],
}

/// The MCU pins of an SD bus, the data lines in use and the clock (Hz).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SdPins {
    pub ck: (u8, u8),
    pub cmd: (u8, u8),
    pub data: [Option<(u8, u8)>; 4],
    pub width: u8,
    pub hz: f64,
}

/// A USB socket with something plugged in.
#[derive(Debug, Clone)]
struct UsbPart {
    id: String,
    /// The cable is in.
    plugged: bool,
    vbus: usize,
    gnd: usize,
    dm: usize,
    dp: usize,
}

/// An amplifier or a microphone on an I2S bus.
#[derive(Debug, Clone)]
struct I2sPart {
    id: String,
    vdd: usize,
    gnd: usize,
    ck: usize,
    ws: usize,
    data: usize,
    /// Amplifier: SD_MODE and GAIN; microphone: L/R twice.
    set: [usize; 2],
}

/// The clock pins of an I2S bus and how its frame is laid out.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct I2sBus {
    pub ck: (u8, u8),
    pub ws: (u8, u8),
    /// The channel being moved.
    pub right: bool,
    /// Frames per second.
    pub rate: f64,
    /// Bit clocks per channel.
    pub bits: u32,
    /// The data begins with the word select's edge, not a clock later as
    /// in Philips' format.
    pub early: bool,
}

/// A colour TFT module (M35): its serial lines as nets (bit-banged or
/// SPI), RESET and the backlight pin.
#[derive(Debug, Clone)]
struct TftPart {
    id: String,
    vcc: usize,
    gnd: usize,
    sck: usize,
    mosi: usize,
    cs: usize,
    dc: usize,
    res: usize,
    led: usize,
}

/// A thermocouple module (M35): SO is a device output.
#[derive(Debug, Clone)]
struct TcPart {
    id: String,
    vcc: usize,
    gnd: usize,
    sck: usize,
    cs: usize,
    so: usize,
}

/// A part on an I2C bus.
#[derive(Debug, Clone)]
struct BusPart {
    id: String,
    vcc: usize,
    gnd: usize,
    scl: usize,
    sda: usize,
}

/// Key labels of the 4×4 keypad by row and column.
pub const KEYPAD: [[&str; 4]; 4] = [
    ["1", "2", "3", "A"],
    ["4", "5", "6", "B"],
    ["7", "8", "9", "C"],
    ["*", "0", "#", "D"],
];

/// Segment pins of a 7-segment display, in channel order.
const SEGMENTS: [&str; 8] = ["a", "b", "c", "d", "e", "f", "g", "dp"];

/// High level on the I2C lines (0.7 · VDD).
const I2C_HIGH: f64 = 0.7 * VDD;
/// Lowest supply a bus module works from.
const MODULE_VMIN: f64 = 2.0;
/// Supply an SD card needs.
const SD_VMIN: f64 = 2.7;
/// VBUS a USB device needs.
const USB_VMIN: f64 = 4.4;
/// Lowest VCC of a TFT module (its regulator and the controller's 2.8 V
/// minimum).
const TFT_VMIN: f64 = 2.8;
/// 2026-01-01 00:00:00 UTC, until the UI gives the real time.
const DEFAULT_WALL_CLOCK: f64 = 1_767_225_600.0;

/// Catalog view that hides the board's buses: board pins are canonicalised
/// to their signal names instead.
struct NoBoardBuses<'a>(&'a BusCatalog);

impl PartCatalog for NoBoardBuses<'_> {
    fn internal_buses(&self, kind: &str) -> &[Vec<String>] {
        if kind == BOARD_KIND {
            &[]
        } else {
            self.0.internal_buses(kind)
        }
    }
}

impl CircuitSim {
    /// Build the simulation. `signals` maps the board's pin ids (`"D13"`,
    /// `"CN10_11"`) to signals (`"PA5"`); pin ids missing from it are taken
    /// as signal names. A circuit without a board part gets one, so LD2 and
    /// B1 always exist.
    pub fn new(
        circuit: &Circuit,
        catalog: &BusCatalog,
        signals: &HashMap<String, String>,
        time: Cycles,
    ) -> Self {
        let mut sim = Self {
            nodes: 1,
            elements: Vec::new(),
            mcu: Vec::new(),
            visuals: Vec::new(),
            pressed: BTreeSet::new(),
            closed: BTreeSet::new(),
            bounces: VecDeque::new(),
            bounce_count: 0,
            circuit: circuit.clone(),
            catalog: catalog.clone(),
            signals: signals.clone(),
            cache: HashMap::new(),
            drives: None,
            current: None,
            last_time: time,
            updated_at: time,
            frame_start: time,
            warnings: BTreeSet::new(),
            value_warnings: Vec::new(),
            board_id: String::new(),
            pin_nodes: HashMap::new(),
            voltage_probes: Vec::new(),
            voltage_last: Vec::new(),
            voltage_log: Vec::new(),
            bus_parts: Vec::new(),
            can_parts: Vec::new(),
            can: CanNet::default(),
            can_probes: Vec::new(),
            spi_parts: Vec::new(),
            sd_parts: Vec::new(),
            usb_parts: Vec::new(),
            i2s_parts: Vec::new(),
            tc_parts: Vec::new(),
            spi_clocks: HashMap::new(),
            wire_parts: Vec::new(),
            matrix_parts: Vec::new(),
            tft_parts: Vec::new(),
            dev_outputs: Vec::new(),
            uart_parts: Vec::new(),
            relay_parts: Vec::new(),
            shift_parts: Vec::new(),
            tm_parts: Vec::new(),
            load_parts: Vec::new(),
            baro_parts: Vec::new(),
            pir_parts: Vec::new(),
            rig_parts: Vec::new(),
            meter_parts: Vec::new(),
            pixel_parts: Vec::new(),
            stepper_parts: Vec::new(),
            driver_parts: Vec::new(),
            bridge_parts: Vec::new(),
            esc_parts: Vec::new(),
            bldc_parts: Vec::new(),
            phase_bridges: Vec::new(),
            phase_out: HashMap::new(),
            windings: Vec::new(),
            legs: Vec::new(),
            winding_cs: Vec::new(),
            x: Vec::new(),
            inputs_now: Vec::new(),
            inputs_changed: false,
            x_time: time,
            mech: Vec::new(),
            mech_last: Vec::new(),
            duties_last: Vec::new(),
            net_last: (Vec::new(), Vec::new()),
            emf_probe_live: false,
            phase_state: HashMap::new(),
            steppers: HashMap::new(),
            drivers: HashMap::new(),
            bridges: HashMap::new(),
            escs: HashMap::new(),
            depth: 0,
            line_levels: HashMap::new(),
            devices: HashMap::new(),
            i2c_active: HashMap::new(),
            clock: (time, 0.0, 16e6),
            wall_clock: DEFAULT_WALL_CLOCK,
        };
        sim.rebuild();
        sim
    }

    /// Restart the time base (the machine was powered up again at `time`).
    pub fn reset_time(&mut self, time: Cycles) {
        // Clock chips run on their backup battery across the power cycle;
        // simulated time starts again from 0 s.
        let elapsed = self.seconds_at(self.last_time);
        for d in self.devices.values_mut() {
            match d {
                Device::Rtc(r) => {
                    r.advance(elapsed);
                    r.epoch_at_zero += elapsed;
                }
                Device::Oled(o) => **o = Ssd1306::new(o.address),
                Device::Aht(a) => *a = Aht20::new(a.temp, a.humidity),
                Device::Sd(sd) => sd.power_cycle(),
                Device::Dht(d) => *d = Dht::new(d.dht22, d.temp, d.humidity),
                Device::Pixels(n) => *n = NeoPixel::new(n.leds.len()),
                Device::Encoder(e) => e.rebase(elapsed),
                Device::Lcd(l) => **l = CharLcd::new(l.address),
                Device::Sonar(x) => *x = Sonar::new(x.distance_cm),
                Device::Thermo(x) => {
                    let rom = x.rom;
                    *x = Ds18b20::new(x.temp, 0);
                    x.rom = rom;
                }
                Device::Imu(m) => {
                    let mut fresh = Mpu6050::new(m.address);
                    (fresh.roll, fresh.pitch) = (m.roll, m.pitch);
                    (fresh.gyro, fresh.temp) = (m.gyro, m.temp);
                    **m = fresh;
                }
                Device::Matrix(m) => *m = Max7219::new(m.count),
                Device::Ir(r) => *r = IrRemote::default(),
                // Powered up again: EN is looked at afresh.
                Device::Bluetooth(b) => {
                    b.powered = false;
                    b.to_phone.clear();
                    b.to_mcu.clear();
                }
                Device::Relay(r) => *r = Relay::default(),
                Device::Shift(x) => *x = Hc595::default(),
                Device::Tm(x) => **x = Tm1637::new(),
                Device::Pir(x) => *x = Pir::new(x.retrigger, x.delay, x.warmup),
                Device::Load(x) => *x = Hc165::default(),
                Device::Baro(x) => x.power_cycle(),
                // The shaft stays where it is; the clock starts again.
                Device::Bldc(x) => x.rebase(0.0),
                Device::Rfid(r) => r.power_cycle(),
                Device::Tft(x) => **x = Tft::new(x.cfg),
                Device::Tc(x) => **x = x.power_cycled(),
                Device::Can(c) => c.power_cycle(),
                Device::Light(x) => *x = Bh1750::new(x.address, x.lux),
                Device::Meter(x) => *x = Ina219::new(x.address),
                Device::Eeprom(x) => x.power_cycle(),
                Device::Pwm(x) => **x = Pca9685::new(x.address),
                Device::Scale(x) => *x = Hx711::new(x.grams),
                Device::Gear(x) => x.rebase(),
                Device::Process(x) => x.restart(),
                Device::Robot(x) => x.restart(),
                Device::UsbPc(x) => **x = Default::default(),
                Device::UsbKeyboard(x) => **x = Default::default(),
                Device::Amp(x) => **x = Default::default(),
                Device::Mic(x) => x.power_off(),
            }
        }
        self.settle_contacts();
        self.can.reset_time();
        self.i2c_active.clear();
        // Simulated time starts again from 0 s: the motors keep where their
        // shafts are; the drivers start from home, the ESCs from scratch.
        for m in self.steppers.values_mut() {
            m.rebase(0.0);
        }
        for d in self.drivers.values_mut() {
            d.drv = StepDriver::new(d.drv.drv8825);
        }
        for b in self.bridges.values_mut() {
            *b = BridgeState::default();
        }
        for b in self.phase_state.values_mut() {
            *b = PhaseBridge::new(0.0);
        }
        for (e, last) in self.escs.values_mut() {
            e.rebase(0.0);
            *last = None;
        }
        // What the last program did wrong is over; what is wrong with the
        // circuit itself is found again by the next solution.
        self.warnings = self.value_warnings.iter().cloned().collect();
        self.cache.clear();
        self.clock = (time, 0.0, self.clock.2);
        self.drives = None;
        self.current = None;
        self.last_time = time;
        self.updated_at = time;
        self.frame_start = time;
        for slot in &mut self.visuals {
            slot.acc.iter_mut().for_each(|a| *a = 0.0);
            slot.overcurrent = false;
            slot.rises = 0;
        }
    }

    /// Change the part catalog and the board's pin → signal map.
    pub fn set_catalog(&mut self, catalog: &BusCatalog, signals: &HashMap<String, String>) {
        self.catalog = catalog.clone();
        self.signals = signals.clone();
        self.rebuild();
    }

    /// Replace the circuit (hot-plug); switch states of parts that still
    /// exist are kept.
    pub fn set_circuit(&mut self, circuit: &Circuit, time: Cycles) {
        self.integrate(time);
        self.circuit = circuit.clone();
        let ids: BTreeSet<&str> = circuit.parts.iter().map(|p| p.id.as_str()).collect();
        self.pressed
            .retain(|p| p == "B1" || ids.contains(p.split(':').next().unwrap_or(p)));
        self.settle_contacts();
        // The frame keeps its start: parts that survive the edit keep what
        // they accumulated since then (see `rebuild`).
        self.rebuild();
    }

    /// Press or release a switch (a `tact-switch` part id, or `"B1"`).
    /// Returns whether anything changed.
    pub fn set_pressed(&mut self, part: &str, pressed: bool, time: Cycles) -> bool {
        let changed = if pressed {
            self.pressed.insert(part.to_string())
        } else {
            self.pressed.remove(part)
        };
        if changed {
            // A remote button ("ir:OK") sends its code to the receiver.
            if let Some((id, key)) = part.split_once(':') {
                self.remote_button(id, key, pressed, time);
            }
            self.integrate(time);
            self.move_contact(part, pressed, time);
            self.rebuild();
        }
        changed
    }

    /// The contact of `part` follows its button: at once, or bouncing for a
    /// few ms first when the part's `bounce` is set.
    fn move_contact(&mut self, part: &str, pressed: bool, time: Cycles) {
        self.bounces.retain(|(_, p, _)| p != part);
        self.set_contact(part, pressed);
        let id = part.split(':').next().unwrap_or(part);
        let bouncing = self
            .circuit
            .parts
            .iter()
            .any(|p| p.id == id && p.props.get("bounce").is_some_and(truthy));
        if !bouncing {
            return;
        }
        let now = self.seconds_at(time);
        let pattern = BOUNCES[self.bounce_count % BOUNCES.len()];
        self.bounce_count += 1;
        // After the first touch: open, closed, … and last as the button is.
        for (i, ms) in pattern.iter().enumerate() {
            let as_pressed = i % 2 == 1;
            let at = now + ms * 1e-3;
            self.bounces
                .push_back((at, part.to_string(), pressed == as_pressed));
        }
        self.bounces
            .make_contiguous()
            .sort_by(|a, b| a.0.total_cmp(&b.0));
    }

    fn set_contact(&mut self, part: &str, closed: bool) {
        if closed {
            self.closed.insert(part.to_string());
        } else {
            self.closed.remove(part);
        }
    }

    /// Every contact is where its button is (no bounce to come).
    fn settle_contacts(&mut self) {
        self.bounces.clear();
        self.closed = self.pressed.clone();
    }

    /// Bouncing contacts up to `time`.
    fn advance_contacts(&mut self, time: Cycles, now: f64) {
        let mut moved = false;
        while self.bounces.front().is_some_and(|b| b.0 <= now + 1e-12) {
            if !moved {
                self.integrate(time);
                moved = true;
            }
            if let Some((_, part, closed)) = self.bounces.pop_front() {
                self.set_contact(&part, closed);
            }
        }
        if moved {
            self.rebuild();
        }
    }

    /// The MCU pins that a push button or keypad key (`"kp:5"`) switches and
    /// that nothing else holds at a level now: with the button up, such an
    /// input floats unless the pin's own pull resistor is on.
    pub fn floating_switch_pins(&self, part: &str) -> Vec<(u8, u8)> {
        let Some(sol) = &self.current else {
            return Vec::new();
        };
        let (id, key) = match part.split_once(':') {
            Some((id, key)) => (id, Some(key)),
            None => (part, None),
        };
        let kind = self.circuit.parts.iter().find(|p| p.id == id);
        let ends: Vec<String> = match (kind.map(|p| p.kind.as_str()), key) {
            (Some("tact-switch"), None) => vec!["1a".into(), "2a".into()],
            (Some("keypad-4x4"), Some(key)) => KEYPAD
                .iter()
                .enumerate()
                .filter_map(|(r, row)| {
                    let c = row.iter().position(|k| *k == key)?;
                    Some([format!("R{}", r + 1), format!("C{}", c + 1)])
                })
                .flatten()
                .collect(),
            _ => return Vec::new(),
        };
        let nodes: Vec<usize> = ends
            .iter()
            .filter_map(|e| self.pin_nodes.get(&PinRef::new(id, e)).copied())
            .filter(|&n| !sol.driven[n])
            .collect();
        self.mcu
            .iter()
            .filter(|(_, n)| nodes.contains(n))
            .map(|&(p, _)| p)
            .collect()
    }

    /// Press or release button `key` of the remote that belongs to IR
    /// receiver `id`; a powered receiver puts the NEC frames on its output.
    fn remote_button(&mut self, id: &str, key: &str, pressed: bool, time: Cycles) {
        let now = self.seconds_at(time);
        let powered = self
            .wire_parts
            .iter()
            .any(|w| w.id == id && self.node_voltage(w.vcc) - self.node_voltage(w.gnd) >= w.vmin);
        let Some(Device::Ir(r)) = self.devices.get_mut(id) else {
            return;
        };
        match (pressed, IrRemote::command(key)) {
            (true, Some(cmd)) if powered => {
                r.advance(now);
                r.press(now, cmd);
            }
            (false, _) => r.release(),
            _ => {}
        }
    }

    /// MCU pins the circuit observes, in the order [`CircuitSim::update`]
    /// expects their drives.
    pub fn mcu_pins(&self) -> Vec<(u8, u8)> {
        self.mcu.iter().map(|(p, _)| *p).collect()
    }

    fn canonical(&self, p: &PinRef) -> PinRef {
        if p.part == self.board_id {
            let sig = self.signals.get(&p.pin).unwrap_or(&p.pin);
            PinRef::new(&self.board_id, sig)
        } else {
            p.clone()
        }
    }

    fn rebuild(&mut self) {
        self.cache.clear();
        // The motors' current coefficients came from the old network.
        self.mech_last.clear();
        self.duties_last.clear();
        self.net_last = (Vec::new(), Vec::new());
        self.drives = None;
        self.current = None;
        let parts = self.circuit.parts.clone();
        self.board_id = parts
            .iter()
            .find(|p| p.kind == BOARD_KIND)
            .map_or_else(|| "board".to_string(), |p| p.id.clone());
        let board = self.board_id.clone();
        let bp = |sig: &str| PinRef::new(&board, sig);

        // Wires in canonical form, plus closed switches and the board's
        // own components.
        let mut wires: Vec<Wire> = self
            .circuit
            .wires
            .iter()
            .map(|w| Wire {
                a: self.canonical(&w.a),
                b: self.canonical(&w.b),
            })
            .collect();
        let mut all_parts = parts.clone();
        if !parts.iter().any(|p| p.kind == BOARD_KIND) {
            all_parts.push(PartInstance {
                id: board.clone(),
                kind: BOARD_KIND.into(),
                props: Default::default(),
            });
        }
        // LD2: PA5 → 510 Ω → green LED → GND. B1: 4.7 kΩ pull-up on PC13,
        // button to GND (UM1724).
        let ld2 = PinRef::new("@LD2", "A");
        let ld2r = PinRef::new("@LD2R", "2");
        wires.push(Wire {
            a: bp("PA5"),
            b: PinRef::new("@LD2R", "1"),
        });
        wires.push(Wire {
            a: ld2r.clone(),
            b: ld2.clone(),
        });
        wires.push(Wire {
            a: PinRef::new("@LD2", "K"),
            b: bp("GND"),
        });
        wires.push(Wire {
            a: bp("PC13"),
            b: PinRef::new("@B1R", "1"),
        });
        wires.push(Wire {
            a: PinRef::new("@B1R", "2"),
            b: bp("3V3"),
        });
        if self.pressed.contains("B1") {
            wires.push(Wire {
                a: bp("PC13"),
                b: bp("GND"),
            });
        }
        for p in &parts {
            if p.kind == "tact-switch" && self.closed.contains(&p.id) {
                wires.push(Wire {
                    a: PinRef::new(&p.id, "1a"),
                    b: PinRef::new(&p.id, "2a"),
                });
            }
            // Rotary encoder push button: SW to GND.
            if p.kind == "rotary-encoder" && self.pressed.contains(&p.id) {
                wires.push(Wire {
                    a: PinRef::new(&p.id, "SW"),
                    b: PinRef::new(&p.id, "GND"),
                });
            }
            // Joystick: the stick pressed down closes SW to GND.
            if p.kind == "joystick" && p.props.get("sw").is_some_and(truthy) {
                wires.push(Wire {
                    a: PinRef::new(&p.id, "SW"),
                    b: PinRef::new(&p.id, "GND"),
                });
            }
            // Keypad: a pressed key joins its row and column ("kp:5").
            if p.kind == "keypad-4x4" {
                for (r, row) in KEYPAD.iter().enumerate() {
                    for (c, key) in row.iter().enumerate() {
                        if self.closed.contains(&format!("{}:{key}", p.id)) {
                            wires.push(Wire {
                                a: PinRef::new(&p.id, format!("R{}", r + 1)),
                                b: PinRef::new(&p.id, format!("C{}", c + 1)),
                            });
                        }
                    }
                }
            }
        }
        // Every supply and ground pin exists even if nothing is wired.
        for s in ["GND", "3V3", "5V", "IOREF"] {
            wires.push(Wire { a: bp(s), b: bp(s) });
        }
        let aug = Circuit {
            parts: all_parts,
            wires,
        };
        let netlist = build_netlist(&aug, &NoBoardBuses(&self.catalog));

        // Node numbering: ground net first.
        let gnd = netlist.net_of(&bp("GND"));
        let mut node_of_net = vec![0usize; netlist.nets.len()];
        let mut next = 1;
        for (i, slot) in node_of_net.iter_mut().enumerate() {
            if Some(i) != gnd {
                *slot = next;
                next += 1;
            }
        }
        self.pin_nodes.clear();
        for (i, net) in netlist.nets.iter().enumerate() {
            for p in &net.pins {
                self.pin_nodes.insert(p.clone(), node_of_net[i]);
            }
        }
        let mut nodes = next;
        let mut node = |pin: PinRef, map: &mut HashMap<PinRef, usize>| -> usize {
            *map.entry(pin).or_insert_with(|| {
                nodes += 1;
                nodes - 1
            })
        };

        let mut elements = Vec::new();
        let mut visuals = Vec::new();
        let mut bad_values: Vec<String> = Vec::new();
        let mut bus_parts = Vec::new();
        let mut spi_parts = Vec::new();
        let mut sd_parts = Vec::new();
        let mut usb_parts = Vec::new();
        let mut i2s_parts = Vec::new();
        let mut tc_parts = Vec::new();
        let mut can_parts: Vec<CanPart> = Vec::new();
        let mut wire_parts = Vec::new();
        let mut matrix_parts = Vec::new();
        let mut tft_parts = Vec::new();
        let mut dev_outputs = Vec::new();
        let mut uart_parts = Vec::new();
        let mut relay_parts = Vec::new();
        let mut shift_parts = Vec::new();
        let mut tm_parts = Vec::new();
        let mut load_parts = Vec::new();
        let mut baro_parts = Vec::new();
        let mut pir_parts = Vec::new();
        let mut rig_parts: Vec<RigPart> = Vec::new();
        let mut meter_parts: Vec<MeterPart> = Vec::new();
        let mut pixel_parts = Vec::new();
        let mut stepper_parts: Vec<StepperPart> = Vec::new();
        let mut driver_parts: Vec<DriverPart> = Vec::new();
        let mut bridge_parts: Vec<BridgePart> = Vec::new();
        let mut esc_parts: Vec<EscPart> = Vec::new();
        let mut bldc_parts: Vec<BldcPart> = Vec::new();
        let mut phase_bridges: Vec<PhaseBridgePart> = Vec::new();
        // M28: windings and driver output switches, numbered as they come.
        let mut windings: Vec<WindingInfo> = Vec::new();
        let mut n_legs = 0usize;
        let now_s = self.seconds_at(self.last_time);
        let mut map = std::mem::take(&mut self.pin_nodes);
        let mut add_visual = |id: &str, kind: VisualKind, channels: usize| {
            visuals.push(VisualSlot {
                id: id.to_string(),
                kind,
                channels,
                acc: vec![0.0; channels],
                overcurrent: false,
                rises: 0,
                first_rise: 0,
                last_rise: 0,
                pulse_start: None,
                pulse: None,
                angle: if kind == VisualKind::Stepper {
                    0.0
                } else {
                    90.0
                },
                target: 90.0,
                rpm: 0.0,
                pattern: 0,
                phase: 0,
                last_step: f64::NEG_INFINITY,
                prev_phase: 0,
                prev_angle: 0.0,
                prev_step: f64::NEG_INFINITY,
                last_change: f64::NEG_INFINITY,
                stalled: false,
            });
            visuals.len() - 1
        };
        let prop = |p: &PartInstance, k: &str| p.props.get(k).cloned();
        let prop_f64 = |p: &PartInstance, k: &str, d: f64| -> f64 {
            match p.props.get(k) {
                Some(serde_json::Value::Number(n)) => n.as_f64().unwrap_or(d),
                Some(serde_json::Value::String(s)) => s.trim().parse().unwrap_or(d),
                _ => d,
            }
        };
        let prop_str = |p: &PartInstance, k: &str, d: &str| {
            p.props
                .get(k)
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_else(|| d.to_string())
        };

        // Board components.
        let a = node(ld2r.clone(), &mut map);
        let pa5 = node(bp("PA5"), &mut map);
        elements.push(Element::Resistor {
            a: pa5,
            b: a,
            r: 510.0,
        });
        let v = add_visual("LD2", VisualKind::Led, 1);
        let (la, lk) = (
            node(ld2, &mut map),
            node(PinRef::new("@LD2", "K"), &mut map),
        );
        elements.push(Element::Led {
            a: la,
            k: lk,
            vf: 2.1,
            imax: 0.02,
            visual: v,
            channel: 0,
        });
        let (r1, r2) = (
            node(PinRef::new("@B1R", "1"), &mut map),
            node(PinRef::new("@B1R", "2"), &mut map),
        );
        elements.push(Element::Resistor {
            a: r1,
            b: r2,
            r: 4_700.0,
        });
        add_visual("B1", VisualKind::Switch, 0);

        for (sig, v, name) in [
            ("3V3", VDD, "3V3"),
            ("IOREF", VDD, "IOREF"),
            ("5V", 5.0, "5V"),
        ] {
            let n = node(bp(sig), &mut map);
            elements.push(Element::Supply { n, v, name });
        }

        for p in &parts {
            match p.kind.as_str() {
                "led-5mm" => {
                    let color = prop_str(p, "color", "red");
                    let vis = add_visual(&p.id, VisualKind::Led, 1);
                    elements.push(Element::Led {
                        a: node(PinRef::new(&p.id, "A"), &mut map),
                        k: node(PinRef::new(&p.id, "K"), &mut map),
                        vf: led_vf(&color),
                        imax: 0.02,
                        visual: vis,
                        channel: 0,
                    });
                }
                "rgb-led" => {
                    let common = node(PinRef::new(&p.id, "COM"), &mut map);
                    let anode = prop_str(p, "common", "cathode") == "anode";
                    let vis = add_visual(&p.id, VisualKind::Led, 3);
                    for (ch, (pin, vf)) in
                        [("R", 1.9), ("G", 2.9), ("B", 2.9)].into_iter().enumerate()
                    {
                        let n = node(PinRef::new(&p.id, pin), &mut map);
                        let (a, k) = if anode { (common, n) } else { (n, common) };
                        elements.push(Element::Led {
                            a,
                            k,
                            vf,
                            imax: 0.02,
                            visual: vis,
                            channel: ch,
                        });
                    }
                }
                "seven-segment" | "seven-segment-4" => {
                    // Segment LEDs between the segment pins and the digit
                    // commons (cathodes or anodes).
                    let anode = prop_str(p, "common", "cathode") == "anode";
                    let vf = led_vf(&prop_str(p, "color", "red"));
                    let digits = if p.kind == "seven-segment-4" { 4 } else { 1 };
                    let vis = add_visual(&p.id, VisualKind::Led, 8 * digits);
                    for d in 0..digits {
                        let com_pin = if digits == 1 {
                            "COM".to_string()
                        } else {
                            format!("D{}", d + 1)
                        };
                        let com = node(PinRef::new(&p.id, com_pin.as_str()), &mut map);
                        for (s, seg) in SEGMENTS.iter().enumerate() {
                            let n = node(PinRef::new(&p.id, *seg), &mut map);
                            let (a, k) = if anode { (com, n) } else { (n, com) };
                            elements.push(Element::Led {
                                a,
                                k,
                                vf,
                                imax: 0.02,
                                visual: vis,
                                channel: d * 8 + s,
                            });
                        }
                    }
                }
                "stepper-28byj48" => {
                    // 28BYJ-48 (5 V) on a ULN2003 driver board: an IN pin
                    // high energises its coil.
                    let vis = add_visual(&p.id, VisualKind::Stepper, 5);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let gnd = node(pin("GND"), &mut map);
                    for i in 0..4 {
                        elements.push(Element::Sense {
                            a: node(pin(&format!("IN{}", i + 1)), &mut map),
                            b: gnd,
                            threshold: 1.6,
                            visual: vis,
                            channel: i,
                        });
                    }
                    elements.push(Element::Sense {
                        a: node(pin("VCC"), &mut map),
                        b: gnd,
                        threshold: 4.0,
                        visual: vis,
                        channel: 4,
                    });
                }
                "thermistor" => {
                    // NTC: R = R25 · exp(B (1/T − 1/298.15 K)).
                    let r25 = prop(p, "ohms")
                        .as_ref()
                        .and_then(parse_ohms)
                        .unwrap_or(10_000.0);
                    let beta = prop_f64(p, "beta", 3950.0);
                    let t = prop_f64(p, "temp", 25.0) + 273.15;
                    let r = (r25 * (beta * (1.0 / t - 1.0 / 298.15)).exp()).clamp(10.0, 1e8);
                    elements.push(Element::Resistor {
                        a: node(PinRef::new(&p.id, "1"), &mut map),
                        b: node(PinRef::new(&p.id, "2"), &mut map),
                        r,
                    });
                }
                "keypad-4x4" => {
                    // Rows and columns exist as nets even with nothing pressed.
                    for i in 1..=4 {
                        node(PinRef::new(&p.id, format!("R{i}")), &mut map);
                        node(PinRef::new(&p.id, format!("C{i}")), &mut map);
                    }
                }
                "rotary-encoder" => {
                    // KY-040: 10 kΩ pull-ups from + to CLK, DT and SW; the
                    // contacts close CLK and DT to GND.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("+"), &mut map), node(pin("GND"), &mut map));
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: 2.0,
                        visual: vis,
                        channel: 0,
                    });
                    for (i, name) in ["CLK", "DT", "SW"].into_iter().enumerate() {
                        let n = node(pin(name), &mut map);
                        elements.push(Element::Resistor {
                            a: vcc,
                            b: n,
                            r: 10_000.0,
                        });
                        if i < 2 {
                            dev_outputs.push((p.id.clone(), n, i));
                        }
                    }
                    if !matches!(self.devices.get(&p.id), Some(Device::Encoder(_))) {
                        self.devices
                            .insert(p.id.clone(), Device::Encoder(Encoder::default()));
                    }
                }
                "resistor" => {
                    let a = node(PinRef::new(&p.id, "1"), &mut map);
                    let b = node(PinRef::new(&p.id, "2"), &mut map);
                    match prop(p, "ohms") {
                        None => elements.push(Element::Resistor { a, b, r: 220.0 }),
                        Some(v) => match parse_ohms(&v) {
                            Some(r) => elements.push(Element::Resistor { a, b, r }),
                            // Unknown value: leave it open and say so.
                            None => bad_values.push(format!(
                                "{}: unknown resistance {v} (e.g. 220, 4.7k, 4k7, 1M)",
                                p.id
                            )),
                        },
                    }
                }
                "buzzer-active" | "buzzer-passive" => {
                    let active = p.kind == "buzzer-active";
                    let kind = if active {
                        VisualKind::BuzzerActive
                    } else {
                        VisualKind::BuzzerPassive
                    };
                    let vis = add_visual(&p.id, kind, 1);
                    elements.push(Element::Load {
                        a: node(PinRef::new(&p.id, "+"), &mut map),
                        b: node(PinRef::new(&p.id, "-"), &mut map),
                        r: if active { 330.0 } else { 1_000.0 },
                        visual: vis,
                    });
                }
                "tact-switch" => {
                    add_visual(&p.id, VisualKind::Switch, 0);
                }
                "potentiometer" => {
                    // 1 —[R·pos]— W —[R·(1−pos)]— 2
                    let r = prop(p, "ohms")
                        .as_ref()
                        .and_then(parse_ohms)
                        .unwrap_or(10_000.0);
                    let pos = prop_f64(p, "position", 0.5).clamp(0.0, 1.0);
                    let (a, w, b) = (
                        node(PinRef::new(&p.id, "1"), &mut map),
                        node(PinRef::new(&p.id, "W"), &mut map),
                        node(PinRef::new(&p.id, "2"), &mut map),
                    );
                    elements.push(Element::Resistor {
                        a,
                        b: w,
                        r: (r * pos).max(1.0),
                    });
                    elements.push(Element::Resistor {
                        a: w,
                        b,
                        r: (r * (1.0 - pos)).max(1.0),
                    });
                }
                "ldr" => {
                    // Light-dependent resistor (GL55xx class): 10 kΩ at 10 lux, γ = 0.7.
                    let lux = prop_f64(p, "lux", 300.0).max(0.01);
                    let r = (10_000.0 * (lux / 10.0).powf(-0.7)).clamp(50.0, 2e6);
                    elements.push(Element::Resistor {
                        a: node(PinRef::new(&p.id, "1"), &mut map),
                        b: node(PinRef::new(&p.id, "2"), &mut map),
                        r,
                    });
                }
                "temp-sensor" => {
                    // TMP36: 0.5 V + 10 mV/°C from 2.7 V; LM35: 10 mV/°C, needs 4 V.
                    let t = prop_f64(p, "temp", 25.0);
                    let lm35 = prop_str(p, "model", "TMP36") == "LM35";
                    let (v, vmin) = if lm35 {
                        ((0.01 * t).max(0.0), 4.0)
                    } else {
                        ((0.5 + 0.01 * t).max(0.0), 2.7)
                    };
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    elements.push(Element::Sensor {
                        vs: node(PinRef::new(&p.id, "VS"), &mut map),
                        out: node(PinRef::new(&p.id, "OUT"), &mut map),
                        gnd: node(PinRef::new(&p.id, "GND"), &mut map),
                        v,
                        r: 50.0,
                        vmin,
                        visual: vis,
                    });
                }
                "servo" => {
                    let vis = add_visual(&p.id, VisualKind::Servo, 2);
                    let gnd = node(PinRef::new(&p.id, "GND"), &mut map);
                    elements.push(Element::Sense {
                        a: node(PinRef::new(&p.id, "SIG"), &mut map),
                        b: gnd,
                        threshold: 1.5,
                        visual: vis,
                        channel: 0,
                    });
                    elements.push(Element::Sense {
                        a: node(PinRef::new(&p.id, "V+"), &mut map),
                        b: gnd,
                        threshold: 3.0,
                        visual: vis,
                        channel: 1,
                    });
                }
                "dc-motor" => {
                    // Motor with an H-bridge driver module (L9110S class).
                    let vis = add_visual(&p.id, VisualKind::Motor, 3);
                    let gnd = node(PinRef::new(&p.id, "GND"), &mut map);
                    for (ch, pin, threshold) in [(0, "IA", 1.5), (1, "IB", 1.5), (2, "VCC", 2.5)] {
                        elements.push(Element::Sense {
                            a: node(PinRef::new(&p.id, pin), &mut map),
                            b: gnd,
                            threshold,
                            visual: vis,
                            channel: ch,
                        });
                    }
                }
                "dht" => {
                    // 3-pin module: sensor plus a 10 kΩ pull-up on DATA.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let data = node(pin("DATA"), &mut map);
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: 3.0,
                        visual: vis,
                        channel: 0,
                    });
                    elements.push(Element::Resistor {
                        a: vcc,
                        b: data,
                        r: 10_000.0,
                    });
                    wire_parts.push(WirePart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        data,
                        vmin: 3.0,
                    });
                    dev_outputs.push((p.id.clone(), data, 0));
                    let dht22 = prop_str(p, "model", "DHT22") != "DHT11";
                    let (t, h) = (prop_f64(p, "temp", 25.0), prop_f64(p, "humidity", 50.0));
                    match self.devices.get_mut(&p.id) {
                        Some(Device::Dht(d)) if d.dht22 == dht22 => {
                            d.temp = t;
                            d.humidity = h;
                        }
                        _ => {
                            self.devices
                                .insert(p.id.clone(), Device::Dht(Dht::new(dht22, t, h)));
                        }
                    }
                }
                "hc-sr04" => {
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let (trig, echo) = (node(pin("TRIG"), &mut map), node(pin("ECHO"), &mut map));
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: 3.0,
                        visual: vis,
                        channel: 0,
                    });
                    wire_parts.push(WirePart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        data: trig,
                        vmin: 3.0,
                    });
                    dev_outputs.push((p.id.clone(), echo, 0));
                    let d = prop_f64(p, "distance", 50.0);
                    match self.devices.get_mut(&p.id) {
                        Some(Device::Sonar(x)) => x.distance_cm = d,
                        _ => {
                            self.devices
                                .insert(p.id.clone(), Device::Sonar(Sonar::new(d)));
                        }
                    }
                }
                "ds18b20" => {
                    // TO-92 sensor on a module with a 4.7 kΩ pull-up on DQ.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VDD"), &mut map), node(pin("GND"), &mut map));
                    let dq = node(pin("DQ"), &mut map);
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: 3.0,
                        visual: vis,
                        channel: 0,
                    });
                    elements.push(Element::Resistor {
                        a: vcc,
                        b: dq,
                        r: 4_700.0,
                    });
                    wire_parts.push(WirePart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        data: dq,
                        vmin: 3.0,
                    });
                    dev_outputs.push((p.id.clone(), dq, 0));
                    let t = prop_f64(p, "temp", 25.0);
                    // The 48-bit serial: the `serial` prop (hex), else one
                    // derived from the part id, stable across sessions, so
                    // every sensor on a shared line has its own ROM code.
                    let serial = prop_str(p, "serial", "")
                        .trim()
                        .trim_start_matches("0x")
                        .trim_start_matches("0X")
                        .replace(['-', ' ', ':'], "");
                    let serial = u64::from_str_radix(&serial, 16).ok().unwrap_or_else(|| {
                        p.id.bytes().fold(0x5EED_u64, |a, b| {
                            a.wrapping_mul(131).wrapping_add(b as u64)
                        })
                    }) & 0xFFFF_FFFF_FFFF;
                    let rom = ds18b20_rom(serial);
                    match self.devices.get_mut(&p.id) {
                        Some(Device::Thermo(x)) => {
                            x.temp = t;
                            x.rom = rom;
                        }
                        _ => {
                            self.devices
                                .insert(p.id.clone(), Device::Thermo(Ds18b20::new(t, serial)));
                        }
                    }
                }
                "hc05" => {
                    // HC-05 on a ZS-040 board: regulator for 3.6–6 V, 3.3 V
                    // logic. TXD idles high, STATE is high while a phone is
                    // connected, EN (KEY) has a pull-down.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let (txd, rxd) = (node(pin("TXD"), &mut map), node(pin("RXD"), &mut map));
                    let (state, en) = (node(pin("STATE"), &mut map), node(pin("EN"), &mut map));
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: HC05_VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    elements.push(Element::Resistor {
                        a: en,
                        b: gnd,
                        r: 100_000.0,
                    });
                    dev_outputs.push((p.id.clone(), state, 0));
                    dev_outputs.push((p.id.clone(), txd, 1));
                    uart_parts.push(UartPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        rxd,
                        txd,
                        en,
                    });
                    let baud = prop_f64(p, "baud", 9600.0).clamp(1200.0, 1_382_400.0) as u32;
                    match self.devices.get_mut(&p.id) {
                        Some(Device::Bluetooth(b)) => {
                            // The prop changed (an AT+UART setting stays
                            // otherwise).
                            if b.prop_baud != baud {
                                b.baud = baud;
                                b.prop_baud = baud;
                            }
                        }
                        _ => {
                            self.devices
                                .insert(p.id.clone(), Device::Bluetooth(Box::new(Hc05::new(baud))));
                        }
                    }
                }
                "relay" => {
                    // 1-channel 5 V relay module (SRD-05VDC-SL-C, driver
                    // transistor, flyback diode, LED). Active-low boards pull
                    // IN up to VCC; active-high ones pull it down.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let inp = node(pin("IN"), &mut map);
                    let (com, no, nc) = (
                        node(pin("COM"), &mut map),
                        node(pin("NO"), &mut map),
                        node(pin("NC"), &mut map),
                    );
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: RELAY_PULL_IN,
                        visual: vis,
                        channel: 0,
                    });
                    let active_low = prop_str(p, "trigger", "low") != "high";
                    let (a, b) = if active_low { (vcc, inp) } else { (inp, gnd) };
                    elements.push(Element::Resistor { a, b, r: 10_000.0 });
                    let k = relay_parts.len();
                    elements.push(Element::Contact {
                        a: com,
                        b: no,
                        relay: k,
                        when: true,
                    });
                    elements.push(Element::Contact {
                        a: com,
                        b: nc,
                        relay: k,
                        when: false,
                    });
                    relay_parts.push(RelayPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        inp,
                        active_low,
                    });
                    if !matches!(self.devices.get(&p.id), Some(Device::Relay(_))) {
                        self.devices
                            .insert(p.id.clone(), Device::Relay(Relay::default()));
                    }
                }
                "neopixel" | "neopixel-ring" | "neopixel-strip" | "neopixel-matrix" => {
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let din = node(pin("DIN"), &mut map);
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: 3.5,
                        visual: vis,
                        channel: 0,
                    });
                    wire_parts.push(WirePart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        data: din,
                        vmin: 3.5,
                    });
                    // What goes past its own LEDs leaves on DOUT.
                    pixel_parts.push((p.id.clone(), din, node(pin("DOUT"), &mut map)));
                    let count = prop_f64(p, "count", 8.0).clamp(1.0, 256.0) as usize;
                    let keep = matches!(self.devices.get(&p.id), Some(Device::Pixels(n)) if n.leds.len() == count);
                    if !keep {
                        self.devices
                            .insert(p.id.clone(), Device::Pixels(NeoPixel::new(count)));
                    }
                }
                "ir-receiver" => {
                    // VS1838B module: open-collector output with a 10 kΩ
                    // pull-up, low while a carrier burst arrives.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let out = node(pin("OUT"), &mut map);
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: 2.5,
                        visual: vis,
                        channel: 0,
                    });
                    elements.push(Element::Resistor {
                        a: vcc,
                        b: out,
                        r: 10_000.0,
                    });
                    wire_parts.push(WirePart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        data: out,
                        vmin: 2.5,
                    });
                    dev_outputs.push((p.id.clone(), out, 0));
                    if !matches!(self.devices.get(&p.id), Some(Device::Ir(_))) {
                        self.devices
                            .insert(p.id.clone(), Device::Ir(IrRemote::default()));
                    }
                }
                "battery" => {
                    // A DC supply that floats: a 12 V adapter, a LiPo pack.
                    let v = prop_f64(p, "voltage", 12.0).clamp(0.0, 60.0);
                    elements.push(Element::Battery {
                        p: node(PinRef::new(&p.id, "+"), &mut map),
                        n: node(PinRef::new(&p.id, "-"), &mut map),
                        v,
                        r: R_SUPPLY,
                    });
                }
                "stepper-nema17" => {
                    // Bipolar stepper: two coils, driven through the nets by
                    // a driver module (see `link_steppers`).
                    add_visual(&p.id, VisualKind::Motion, 0);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let coils = [
                        (node(pin("A+"), &mut map), node(pin("A-"), &mut map)),
                        (node(pin("B+"), &mut map), node(pin("B-"), &mut map)),
                    ];
                    let inputs = [windings.len(), windings.len() + 1];
                    for (k, &(a, b)) in coils.iter().enumerate() {
                        windings.push(WindingInfo {
                            a,
                            b,
                            r: STEPPER_COIL_R,
                        });
                        elements.push(Element::Winding {
                            a,
                            b,
                            r: STEPPER_COIL_R,
                            input: inputs[k],
                        });
                    }
                    stepper_parts.push(StepperPart {
                        id: p.id.clone(),
                        coils,
                        links: [None, None],
                        inputs,
                    });
                    let load = prop_f64(p, "load", 0.0).clamp(0.0, 100.0) / 100.0;
                    let inertia = prop_f64(p, "inertia", 0.0).clamp(0.0, 5000.0) * 1e-7;
                    let turn = prop_f64(p, "turn", 0.0);
                    let m = self.steppers.entry(p.id.clone()).or_insert_with(|| {
                        let mut m = BipolarStepper::new();
                        m.rebase(now_s);
                        m.turned = turn;
                        m
                    });
                    m.advance(now_s);
                    m.load = load;
                    m.inertia = crate::tier9::ROTOR_INERTIA + inertia;
                    if turn != m.turned {
                        m.turn_by_hand(now_s, turn - m.turned);
                        m.turned = turn;
                    }
                }
                "a4988" => {
                    // Pololu-style carrier: MS1–MS3 and EN pulled down
                    // (100 kΩ), SLEEP pulled up (10 kΩ to VDD), RESET floats.
                    add_visual(&p.id, VisualKind::Motion, 0);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let gnd = node(pin("GND"), &mut map);
                    let vdd = node(pin("VDD"), &mut map);
                    let ms = [
                        node(pin("MS1"), &mut map),
                        node(pin("MS2"), &mut map),
                        node(pin("MS3"), &mut map),
                    ];
                    let en = node(pin("EN"), &mut map);
                    for n in ms.into_iter().chain([en]) {
                        elements.push(Element::Resistor {
                            a: n,
                            b: gnd,
                            r: 100_000.0,
                        });
                    }
                    let slp = node(pin("SLP"), &mut map);
                    elements.push(Element::Resistor {
                        a: vdd,
                        b: slp,
                        r: 10_000.0,
                    });
                    let drv8825 = prop_str(p, "model", "A4988") == "DRV8825";
                    let vmot = node(pin("VMOT"), &mut map);
                    let out = [
                        (node(pin("1A"), &mut map), node(pin("1B"), &mut map)),
                        (node(pin("2A"), &mut map), node(pin("2B"), &mut map)),
                    ];
                    // Output switches 1A, 1B, 2A, 2B (VMOT or GND).
                    let legs = n_legs;
                    for (i, o) in [out[0].0, out[0].1, out[1].0, out[1].1]
                        .into_iter()
                        .enumerate()
                    {
                        elements.push(Element::Leg {
                            out: o,
                            hi: vmot,
                            lo: gnd,
                            r: A4988_R_ON,
                            slot: legs + i,
                        });
                    }
                    n_legs += 4;
                    driver_parts.push(DriverPart {
                        id: p.id.clone(),
                        step: node(pin("STEP"), &mut map),
                        dir: node(pin("DIR"), &mut map),
                        en,
                        ms,
                        rst: node(pin("RST"), &mut map),
                        slp,
                        vmot,
                        vdd,
                        gnd,
                        out,
                        current: prop_f64(p, "current", 100.0).clamp(10.0, 100.0) / 100.0,
                        legs,
                    });
                    match self.drivers.get_mut(&p.id) {
                        Some(d) if d.drv.drv8825 == drv8825 => {}
                        _ => {
                            self.drivers.insert(
                                p.id.clone(),
                                DriverState {
                                    drv: StepDriver::new(drv8825),
                                    out: [(0.0, CoilDrive::Off); 2],
                                    state: "no-vmot",
                                    vmot: 0.0,
                                },
                            );
                        }
                    }
                }
                "l298n" => {
                    // Dual H-bridge module; the inputs have no pull resistors.
                    add_visual(&p.id, VisualKind::Motion, 0);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let vs = node(pin("12V"), &mut map);
                    let gnd = node(pin("GND"), &mut map);
                    let out = [
                        (node(pin("OUT1"), &mut map), node(pin("OUT2"), &mut map)),
                        (node(pin("OUT3"), &mut map), node(pin("OUT4"), &mut map)),
                    ];
                    // Output switches OUT1–OUT4 (12V or GND).
                    let legs = n_legs;
                    for (i, o) in [out[0].0, out[0].1, out[1].0, out[1].1]
                        .into_iter()
                        .enumerate()
                    {
                        elements.push(Element::Leg {
                            out: o,
                            hi: vs,
                            lo: gnd,
                            r: L298N_R_ON,
                            slot: legs + i,
                        });
                    }
                    n_legs += 4;
                    bridge_parts.push(BridgePart {
                        id: p.id.clone(),
                        inp: [
                            node(pin("IN1"), &mut map),
                            node(pin("IN2"), &mut map),
                            node(pin("IN3"), &mut map),
                            node(pin("IN4"), &mut map),
                        ],
                        en: [node(pin("ENA"), &mut map), node(pin("ENB"), &mut map)],
                        vs,
                        gnd,
                        v5: node(pin("5V"), &mut map),
                        out,
                        jumpers: prop_str(p, "jumpers", "on") != "off",
                        legs,
                    });
                    self.bridges
                        .entry(p.id.clone())
                        .or_insert_with(|| BridgeState {
                            since: now_s,
                            frame_start: now_s,
                            ..Default::default()
                        });
                }
                "esc-bldc" => {
                    // ESC (BLHeli class) with a brushless outrunner and a
                    // propeller; the signal cable's GND is the battery's −.
                    add_visual(&p.id, VisualKind::Motion, 0);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    esc_parts.push(EscPart {
                        id: p.id.clone(),
                        sig: node(pin("SIG"), &mut map),
                        gnd: node(pin("GND"), &mut map),
                        bat: node(pin("BAT+"), &mut map),
                    });
                    let kv = prop_f64(p, "kv", 1000.0).clamp(100.0, 5000.0);
                    let load = prop_f64(p, "load", 0.0).clamp(0.0, 100.0) / 100.0;
                    let (e, _) = self.escs.entry(p.id.clone()).or_insert_with(|| {
                        let mut e = Esc::new(kv);
                        e.rebase(now_s);
                        (e, None)
                    });
                    e.advance(now_s);
                    e.kv = kv;
                    e.load = load;
                }
                "bldc-hall" | "bldc" => {
                    // 3-phase BLDC (star) with three open-collector hall
                    // sensors (device outputs 0–2: A, B, C); "bldc" (M28)
                    // is the same motor without them (sensorless).
                    add_visual(&p.id, VisualKind::Motion, 0);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let sensorless = p.kind == "bldc";
                    let mut halls = [0; 3];
                    let (mut vcc, mut gnd) = (0, 0);
                    if !sensorless {
                        halls = [
                            node(pin("HA"), &mut map),
                            node(pin("HB"), &mut map),
                            node(pin("HC"), &mut map),
                        ];
                        for (i, &h) in halls.iter().enumerate() {
                            dev_outputs.push((p.id.clone(), h, i));
                        }
                        vcc = node(pin("VCC"), &mut map);
                        gnd = node(pin("GND"), &mut map);
                    }
                    let phases = [
                        node(pin("U"), &mut map),
                        node(pin("V"), &mut map),
                        node(pin("W"), &mut map),
                    ];
                    // The windings meet at the star point inside the motor.
                    let star = node(pin("@star"), &mut map);
                    let inputs = [0, 1, 2].map(|k| windings.len() + k);
                    for (k, &ph) in phases.iter().enumerate() {
                        windings.push(WindingInfo {
                            a: ph,
                            b: star,
                            r: BLDC_R,
                        });
                        elements.push(Element::Winding {
                            a: ph,
                            b: star,
                            r: BLDC_R,
                            input: inputs[k],
                        });
                    }
                    bldc_parts.push(BldcPart {
                        id: p.id.clone(),
                        phases,
                        links: [None, None, None],
                        vcc,
                        gnd,
                        halls,
                        inputs,
                        sensorless,
                    });
                    let load = prop_f64(p, "load", 0.0).clamp(0.0, 100.0) / 100.0;
                    match self.devices.get_mut(&p.id) {
                        Some(Device::Bldc(b)) if b.sensorless == sensorless => {
                            b.advance(now_s);
                            b.load = load;
                        }
                        _ => {
                            let mut b = HallBldc::new();
                            b.rebase(now_s);
                            b.load = load;
                            b.sensorless = sensorless;
                            self.devices.insert(p.id.clone(), Device::Bldc(Box::new(b)));
                        }
                    }
                }
                "bridge-3ph" => {
                    // INH/INL inputs pulled down on the module (100 kΩ).
                    add_visual(&p.id, VisualKind::Motion, 0);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let gnd = node(pin("GND"), &mut map);
                    let mut inh = [0; 3];
                    let mut inl = [0; 3];
                    let mut out = [0; 3];
                    for (k, ph) in ["A", "B", "C"].iter().enumerate() {
                        inh[k] = node(pin(&format!("INH{ph}")), &mut map);
                        inl[k] = node(pin(&format!("INL{ph}")), &mut map);
                        out[k] = node(pin(&format!("OUT{ph}")), &mut map);
                        for n in [inh[k], inl[k]] {
                            elements.push(Element::Resistor {
                                a: n,
                                b: gnd,
                                r: 100_000.0,
                            });
                        }
                    }
                    self.phase_state
                        .entry(p.id.clone())
                        .or_insert_with(|| PhaseBridge::new(now_s));
                    let pvdd = node(pin("PVDD"), &mut map);
                    // Output switches OUTA–OUTC (PVDD or GND).
                    let legs = n_legs;
                    for (k, &o) in out.iter().enumerate() {
                        elements.push(Element::Leg {
                            out: o,
                            hi: pvdd,
                            lo: gnd,
                            r: BRIDGE_R_ON,
                            slot: legs + k,
                        });
                    }
                    n_legs += 3;
                    phase_bridges.push(PhaseBridgePart {
                        id: p.id.clone(),
                        inh,
                        inl,
                        pvdd,
                        gnd,
                        out,
                        legs,
                    });
                }
                "joystick" => {
                    // KY-023: two 10 kΩ pots between GND and +5V, wipers on
                    // VRx and VRy; the push switch closes SW to GND (no
                    // pull-up on the module).
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("+5V"), &mut map), node(pin("GND"), &mut map));
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: 1.0,
                        visual: vis,
                        channel: 0,
                    });
                    node(pin("SW"), &mut map);
                    for (axis, wiper) in [("x", "VRx"), ("y", "VRy")] {
                        let pos = prop_f64(p, axis, 0.5).clamp(0.0, 1.0);
                        let w = node(pin(wiper), &mut map);
                        elements.push(Element::Resistor {
                            a: gnd,
                            b: w,
                            r: (10_000.0 * pos).max(1.0),
                        });
                        elements.push(Element::Resistor {
                            a: w,
                            b: vcc,
                            r: (10_000.0 * (1.0 - pos)).max(1.0),
                        });
                    }
                }
                "hc595" => {
                    // 74HC595 in DIP-16: Q0–Q7 and Q7' are push-pull
                    // outputs of the chip (device outputs 0–7 and 8).
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: HC595_VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    for i in 0..8 {
                        let q = node(pin(&format!("Q{i}")), &mut map);
                        dev_outputs.push((p.id.clone(), q, i));
                    }
                    let q7s = node(pin("Q7S"), &mut map);
                    dev_outputs.push((p.id.clone(), q7s, 8));
                    shift_parts.push(ShiftPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        ds: node(pin("DS"), &mut map),
                        shcp: node(pin("SHCP"), &mut map),
                        stcp: node(pin("STCP"), &mut map),
                        oe: node(pin("OE"), &mut map),
                        mr: node(pin("MR"), &mut map),
                        q7s,
                    });
                    if !matches!(self.devices.get(&p.id), Some(Device::Shift(_))) {
                        self.devices
                            .insert(p.id.clone(), Device::Shift(Hc595::default()));
                    }
                }
                "hc165" => {
                    // 74HC165 in DIP-16: Q7 and Q7N are push-pull outputs
                    // (device outputs 0 and 1).
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: HC165_VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    let q7 = node(pin("Q7"), &mut map);
                    dev_outputs.push((p.id.clone(), q7, 0));
                    dev_outputs.push((p.id.clone(), node(pin("Q7N"), &mut map), 1));
                    load_parts.push(LoadPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        d: std::array::from_fn(|i| node(pin(&format!("D{i}")), &mut map)),
                        pl: node(pin("PL"), &mut map),
                        cp: node(pin("CP"), &mut map),
                        ce: node(pin("CE"), &mut map),
                        ds: node(pin("DS"), &mut map),
                        q7,
                    });
                    if !matches!(self.devices.get(&p.id), Some(Device::Load(_))) {
                        self.devices
                            .insert(p.id.clone(), Device::Load(Hc165::default()));
                    }
                }
                "tm1637" | "tm1637-keys" => {
                    // Display module (4 digits, or 6 with 16 keys): 10 kΩ
                    // pull-ups on CLK and DIO; the chip pulls DIO low for
                    // each ACK.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let (clk, dio) = (node(pin("CLK"), &mut map), node(pin("DIO"), &mut map));
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: TM1637_VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    for line in [clk, dio] {
                        elements.push(Element::Resistor {
                            a: vcc,
                            b: line,
                            r: 10_000.0,
                        });
                    }
                    dev_outputs.push((p.id.clone(), dio, 0));
                    tm_parts.push(TmPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        clk,
                        dio,
                        keyed: p.kind == "tm1637-keys",
                    });
                    if !matches!(self.devices.get(&p.id), Some(Device::Tm(_))) {
                        self.devices
                            .insert(p.id.clone(), Device::Tm(Box::new(Tm1637::new())));
                    }
                }
                "pir" => {
                    // HC-SR501: regulator for 4.5–20 V, OUT a 3.3 V output.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: PIR_VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    dev_outputs.push((p.id.clone(), node(pin("OUT"), &mut map), 0));
                    pir_parts.push(PirPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                    });
                    let retrigger = prop_str(p, "mode", "H") != "L";
                    let delay = prop_f64(p, "delay", 3.0).clamp(0.3, 300.0);
                    let warmup = prop_f64(p, "warmup", 3.0).clamp(0.0, 60.0);
                    let motion = p.props.get("motion").is_some_and(truthy);
                    match self.devices.get_mut(&p.id) {
                        Some(Device::Pir(x)) => x.configure(now_s, retrigger, delay, warmup),
                        _ => {
                            self.devices.insert(
                                p.id.clone(),
                                Device::Pir(Pir::new(retrigger, delay, warmup)),
                            );
                        }
                    }
                    if let Some(Device::Pir(x)) = self.devices.get_mut(&p.id) {
                        x.set_motion(now_s, motion);
                    }
                }
                "soil-moisture" => {
                    // Capacitive probe with its own regulator.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    elements.push(Element::Sensor {
                        vs: node(pin("VCC"), &mut map),
                        out: node(pin("AO"), &mut map),
                        gnd: node(pin("GND"), &mut map),
                        v: soil_volts(prop_f64(p, "moisture", 40.0)),
                        r: 1_000.0,
                        vmin: 3.0,
                        visual: vis,
                    });
                }
                "gas-mq2" | "flame-sensor" | "sound-sensor" | "water-sensor" | "ir-obstacle"
                | "touch-ttp223" => {
                    // Modules without a protocol: an analog divider AO and
                    // a comparator DO, both between VCC and GND.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let held = self.pressed.contains(&p.id);
                    // (share of VCC on AO, DO, DO is push-pull, lowest VCC)
                    let (ao, out, push_pull, vmin) = match p.kind.as_str() {
                        "gas-mq2" => {
                            // Log-log curve: 0.3 V in clean air, 3 V at
                            // 10 000 ppm (of 5 V).
                            let ppm = prop_f64(p, "ppm", 50.0).clamp(0.0, 20_000.0);
                            let share = 0.06 + 0.2 * (1.0 + ppm / 20.0).log10();
                            let over = ppm >= prop_f64(p, "trigger", 1000.0);
                            (Some(share), Some(!over), false, 4.5)
                        }
                        "flame-sensor" => {
                            let flame = prop_f64(p, "flame", 0.0).clamp(0.0, 100.0);
                            let over = flame >= prop_f64(p, "trigger", 30.0);
                            (Some(0.95 - 0.0085 * flame), Some(!over), false, 3.0)
                        }
                        "sound-sensor" => {
                            // A clap (the part held down) is 95 dB.
                            let db = prop_f64(p, "level", 40.0).clamp(30.0, 110.0);
                            let db = if held { db.max(95.0) } else { db };
                            let over = db >= prop_f64(p, "trigger", 75.0);
                            (Some(0.05 + 0.011 * (db - 30.0)), Some(!over), false, 3.0)
                        }
                        "water-sensor" => {
                            let wet = prop_f64(p, "level", 0.0).clamp(0.0, 100.0);
                            let share = if wet > 0.0 { 0.2 + 0.0045 * wet } else { 0.001 };
                            (Some(share), None, false, 3.0)
                        }
                        "ir-obstacle" => {
                            let near = prop_f64(p, "distance", 30.0) <= prop_f64(p, "range", 10.0);
                            (None, Some(!near), false, 3.0)
                        }
                        _ => (None, Some(held), true, 2.0),
                    };
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: vmin,
                        visual: vis,
                        channel: 0,
                    });
                    if let Some(share) = ao {
                        let n = node(pin("AO"), &mut map);
                        for (rail, k) in [(vcc, 1.0 - share), (gnd, share)] {
                            elements.push(Element::Resistor {
                                a: rail,
                                b: n,
                                r: (10_000.0 * k).max(1.0),
                            });
                        }
                    }
                    if let Some(high) = out {
                        let n = node(pin("DO"), &mut map);
                        // Open collector with a pull-up, or push-pull.
                        let (up, down) = match (push_pull, high) {
                            (false, _) => (Some(10_000.0), (!high).then_some(50.0)),
                            (true, true) => (Some(100.0), None),
                            (true, false) => (None, Some(100.0)),
                        };
                        for (rail, r) in [(vcc, up), (gnd, down)] {
                            if let Some(r) = r {
                                elements.push(Element::Resistor { a: rail, b: n, r });
                            }
                        }
                    }
                }
                "reed-switch" => {
                    // Magnetic door contact: closed while the door is shut.
                    add_visual(&p.id, VisualKind::Switch, 0);
                    let (a, b) = (
                        node(PinRef::new(&p.id, "1"), &mut map),
                        node(PinRef::new(&p.id, "2"), &mut map),
                    );
                    if !p.props.get("open").is_some_and(truthy) {
                        elements.push(Element::Resistor { a, b, r: R_CONTACT });
                    }
                }
                "fan-5v" | "solenoid-lock" => {
                    // 5 V fan (100 mA), 5 V solenoid (500 mA).
                    let vis = add_visual(&p.id, VisualKind::BuzzerActive, 1);
                    elements.push(Element::Load {
                        a: node(PinRef::new(&p.id, "+"), &mut map),
                        b: node(PinRef::new(&p.id, "-"), &mut map),
                        r: if p.kind == "fan-5v" { 50.0 } else { 10.0 },
                        visual: vis,
                    });
                }
                "hx711" | "motor-encoder" | "plant-pot" | "heat-box" | "water-tank"
                | "robot-car" => {
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let (vmin, ins, outs): (f64, &[&str], &[&str]) = match p.kind.as_str() {
                        "hx711" => (HX711_VMIN, &["SCK"], &["DT"]),
                        "motor-encoder" => (RIG_VMIN, &["IA", "IB"], &["A", "B"]),
                        "plant-pot" => (RIG_VMIN, &["PUMP"], &[]),
                        "heat-box" => (RIG_VMIN, &["HEAT", "FAN"], &[]),
                        "water-tank" => (RIG_VMIN, &["PUMP", "VALVE"], &[]),
                        _ => (
                            RIG_VMIN,
                            &["L_IA", "L_IB", "R_IA", "R_IB", "TRIG"],
                            &["S1", "S2", "S3", "S4", "S5", "ECHO", "ENC_L", "ENC_R"],
                        ),
                    };
                    for (i, name) in outs.iter().enumerate() {
                        dev_outputs.push((p.id.clone(), node(pin(name), &mut map), i));
                    }
                    let inputs: Vec<usize> = ins.iter().map(|n| node(pin(n), &mut map)).collect();
                    let process = |kind, k: &str, d: f64| {
                        Process::new(kind, prop_f64(p, k, d), prop_f64(p, "ambient", 25.0))
                    };
                    let track = prop_str(p, "track", "oval");
                    // Where the robot was put (its track's start until then).
                    let home = crate::tier10::tables()
                        .tracks
                        .get(&track)
                        .map_or([60.0, 40.0, 0.0], |t| t.start);
                    let placed = [("startX", 0), ("startY", 1), ("startA", 2)]
                        .map(|(k, i)| prop_f64(p, k, home[i]));
                    let fresh = match p.kind.as_str() {
                        "hx711" => Device::Scale(Hx711::new(0.0)),
                        "motor-encoder" => Device::Gear(GearMotor::new(0.0)),
                        "plant-pot" => {
                            Device::Process(process(ProcessKind::Plant, "moisture", 30.0))
                        }
                        "heat-box" => Device::Process(process(ProcessKind::HeatBox, "temp", 25.0)),
                        "water-tank" => Device::Process(process(ProcessKind::Tank, "level", 20.0)),
                        _ => Device::Robot(Box::new(Robot::new(&track, placed))),
                    };
                    let d = match self.devices.entry(p.id.clone()) {
                        Entry::Occupied(mut e) => {
                            if std::mem::discriminant(e.get()) != std::mem::discriminant(&fresh) {
                                e.insert(fresh);
                            }
                            e.into_mut()
                        }
                        Entry::Vacant(e) => e.insert(fresh),
                    };
                    let mut sensor = None;
                    match d {
                        Device::Scale(x) => x.grams = prop_f64(p, "grams", 0.0),
                        Device::Gear(x) => {
                            x.advance(now_s);
                            x.load = prop_f64(p, "load", 0.0) / 100.0;
                        }
                        Device::Process(x) => {
                            let (key, d, out) = match x.kind {
                                ProcessKind::Plant => ("moisture", 30.0, "AO"),
                                ProcessKind::HeatBox => ("temp", 25.0, "OUT"),
                                ProcessKind::Tank => ("level", 20.0, "AO"),
                            };
                            x.configure(
                                prop_f64(p, key, d),
                                prop_f64(p, "ambient", 25.0),
                                p.props.get("disturb").is_some_and(truthy),
                            );
                            sensor = Some(elements.len());
                            elements.push(Element::Sensor {
                                vs: vcc,
                                out: node(pin(out), &mut map),
                                gnd,
                                v: x.volts(),
                                r: 100.0,
                                vmin,
                                visual: vis,
                            });
                        }
                        Device::Robot(x) => {
                            x.advance(now_s);
                            let o = ["boxX", "boxY"].map(|k| prop_f64(p, k, -50.0));
                            x.configure(&track, placed, o, prop_f64(p, "look", 0.0));
                        }
                        _ => {}
                    }
                    if sensor.is_none() {
                        elements.push(Element::Sense {
                            a: vcc,
                            b: gnd,
                            threshold: vmin,
                            visual: vis,
                            channel: 0,
                        });
                    }
                    rig_parts.push(RigPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        vmin,
                        inputs,
                        sensor,
                    });
                }
                "max7219" => {
                    // FC-16 module(s): DIN, CLK, CS (LOAD); taken from
                    // hardware SPI bytes or from bit-banged CLK edges.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let (din, clk, cs) = (
                        node(pin("DIN"), &mut map),
                        node(pin("CLK"), &mut map),
                        node(pin("CS"), &mut map),
                    );
                    // DOUT is a push-pull output: a further module on it
                    // shifts in what leaves this one (bit-banged chains
                    // work through the nets; SPI bytes are forwarded, see
                    // `spi`).
                    let dout = node(pin("DOUT"), &mut map);
                    dev_outputs.push((p.id.clone(), dout, 0));
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: 3.0,
                        visual: vis,
                        channel: 0,
                    });
                    spi_parts.push(SpiPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        sck: clk,
                        mosi: din,
                        miso: None,
                        cs,
                        dc: None,
                        res: None,
                        vmin: 3.0,
                    });
                    matrix_parts.push(MatrixPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        din,
                        clk,
                        cs,
                        dout,
                        vmin: 3.0,
                    });
                    let count = prop_f64(p, "count", 1.0).clamp(1.0, 4.0) as usize;
                    let keep = matches!(self.devices.get(&p.id), Some(Device::Matrix(m)) if m.count == count);
                    if !keep {
                        self.devices
                            .insert(p.id.clone(), Device::Matrix(Max7219::new(count)));
                    }
                }
                "rfid-rc522" => {
                    // RC522 module (M35): SPI with SDA as NSS, IRQ an open-
                    // drain output, RST (NRSTPD) with a 10 kΩ pull-up.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("3V3"), &mut map), node(pin("GND"), &mut map));
                    let rst = node(pin("RST"), &mut map);
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: crate::rc522::VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    elements.push(Element::Resistor {
                        a: vcc,
                        b: rst,
                        r: 10_000.0,
                    });
                    dev_outputs.push((p.id.clone(), node(pin("IRQ"), &mut map), 0));
                    spi_parts.push(SpiPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        sck: node(pin("SCK"), &mut map),
                        mosi: node(pin("MOSI"), &mut map),
                        miso: Some(node(pin("MISO"), &mut map)),
                        cs: node(pin("SDA"), &mut map),
                        dc: None,
                        res: Some(rst),
                        vmin: crate::rc522::VMIN,
                    });
                    let card = prop_f64(p, "card", 0.0).clamp(0.0, 9.0) as usize;
                    if !matches!(self.devices.get(&p.id), Some(Device::Rfid(_))) {
                        self.devices
                            .insert(p.id.clone(), Device::Rfid(Box::default()));
                    }
                    if let Some(Device::Rfid(r)) = self.devices.get_mut(&p.id) {
                        r.set_card(card);
                    }
                }
                "tft-st7735" | "tft-ili9341" => {
                    // M35: channel 0 = supply, 1 = backlight (LED pin).
                    let vis = add_visual(&p.id, VisualKind::Sensor, 2);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let ili = p.kind == "tft-ili9341";
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let (sda, dc) = if ili { ("SDI", "DC") } else { ("SDA", "A0") };
                    let part = TftPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        sck: node(pin("SCK"), &mut map),
                        mosi: node(pin(sda), &mut map),
                        cs: node(pin("CS"), &mut map),
                        dc: node(pin(dc), &mut map),
                        res: node(pin("RESET"), &mut map),
                        led: node(pin("LED"), &mut map),
                    };
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: TFT_VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    elements.push(Element::Sense {
                        a: part.led,
                        b: gnd,
                        threshold: 1.5,
                        visual: vis,
                        channel: 1,
                    });
                    spi_parts.push(SpiPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        sck: part.sck,
                        mosi: part.mosi,
                        miso: ili.then(|| node(pin("SDO"), &mut map)),
                        cs: part.cs,
                        dc: Some(part.dc),
                        res: Some(part.res),
                        vmin: TFT_VMIN,
                    });
                    tft_parts.push(part);
                    let cfg = if ili {
                        TftConfig::ili9341()
                    } else {
                        TftConfig::st7735(&prop_str(p, "tab", "black"))
                    };
                    if !matches!(self.devices.get(&p.id), Some(Device::Tft(t)) if t.cfg == cfg) {
                        self.devices
                            .insert(p.id.clone(), Device::Tft(Box::new(Tft::new(cfg))));
                    }
                }
                "max6675" | "max31855" => {
                    // Thermocouple module: MAX6675 VCC GND SCK CS SO,
                    // MAX31855 (Adafruit style) VIN 3Vo GND DO CS CLK.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let chip = if p.kind == "max6675" {
                        TcChip::Max6675
                    } else {
                        TcChip::Max31855
                    };
                    let [v, k, o] = match chip {
                        TcChip::Max6675 => ["VCC", "SCK", "SO"],
                        TcChip::Max31855 => ["VIN", "CLK", "DO"],
                    };
                    let (vcc, gnd) = (node(pin(v), &mut map), node(pin("GND"), &mut map));
                    let (sck, cs, so) = (
                        node(pin(k), &mut map),
                        node(pin("CS"), &mut map),
                        node(pin(o), &mut map),
                    );
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: TC_VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    dev_outputs.push((p.id.clone(), so, 0));
                    if chip == TcChip::Max31855 {
                        dev_outputs.push((p.id.clone(), node(pin("3Vo"), &mut map), 1));
                    }
                    tc_parts.push(TcPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        sck,
                        cs,
                        so,
                    });
                    if !matches!(self.devices.get(&p.id), Some(Device::Tc(t)) if t.chip == chip) {
                        let fresh = Box::new(Thermocouple::new(chip));
                        self.devices.insert(p.id.clone(), Device::Tc(fresh));
                    }
                    if let Some(Device::Tc(t)) = self.devices.get_mut(&p.id) {
                        t.hot = prop_f64(p, "temp", 25.0);
                        t.cold = prop_f64(p, "ambient", 25.0);
                        t.reversed = p.props.get("reversed").is_some_and(truthy);
                        let unplugged = p.props.get("unplugged").is_some_and(truthy);
                        t.fault = match prop_str(p, "short", "none").as_str() {
                            _ if unplugged => ProbeFault::Open,
                            "gnd" => ProbeFault::ShortGnd,
                            "vcc" => ProbeFault::ShortVcc,
                            _ => ProbeFault::None,
                        };
                    }
                }
                "can-mcp2515" => {
                    // M35: MCP2515 + TJA1050 module. SPI on SCK/SI/SO/CS,
                    // INT push-pull; the transceiver biases CANH and CANL
                    // to VCC/2, the J1 jumper puts 120 Ω across them.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let (canh, canl) = (node(pin("CANH"), &mut map), node(pin("CANL"), &mut map));
                    let cs = node(pin("CS"), &mut map);
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: crate::mcp2515::CHIP_VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    for line in [canh, canl] {
                        for (a, b) in [(vcc, line), (line, gnd)] {
                            elements.push(Element::Resistor { a, b, r: 50_000.0 });
                        }
                    }
                    let term = p.props.get("term").is_none_or(truthy);
                    if term {
                        elements.push(Element::Resistor {
                            a: canh,
                            b: canl,
                            r: 120.0,
                        });
                    }
                    dev_outputs.push((p.id.clone(), node(pin("INT"), &mut map), 0));
                    spi_parts.push(SpiPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        sck: node(pin("SCK"), &mut map),
                        mosi: node(pin("SI"), &mut map),
                        miso: Some(node(pin("SO"), &mut map)),
                        cs,
                        dc: None,
                        res: None,
                        vmin: crate::mcp2515::CHIP_VMIN,
                    });
                    can_parts.push(CanPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        cs,
                        canh,
                        canl,
                        term,
                    });
                    let osc = if prop_str(p, "osc", "8").starts_with("16") {
                        16e6
                    } else {
                        8e6
                    };
                    match self.devices.get_mut(&p.id) {
                        Some(Device::Can(c)) => c.osc = osc,
                        _ => {
                            self.devices
                                .insert(p.id.clone(), Device::Can(Box::new(Mcp2515::new(osc))));
                        }
                    }
                }
                "usb-pc" | "usb-keyboard" => {
                    // A USB socket: the cable to a PC, which gives 5 V, or
                    // a keyboard, which takes them.
                    let pc = p.kind == "usb-pc";
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let mut pin = |n: &str| node(PinRef::new(&p.id, n), &mut map);
                    let plugged = prop_str(p, "cable", "on") != "off";
                    let part = UsbPart {
                        id: p.id.clone(),
                        plugged,
                        vbus: pin("VBUS"),
                        gnd: pin("GND"),
                        dm: pin("D-"),
                        dp: pin("D+"),
                    };
                    elements.push(Element::Sense {
                        a: part.vbus,
                        b: part.gnd,
                        threshold: USB_VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    if pc && plugged {
                        elements.push(Element::Battery {
                            p: part.vbus,
                            n: part.gnd,
                            v: 5.0,
                            r: R_SUPPLY,
                        });
                    }
                    usb_parts.push(part);
                    let dev = self.devices.entry(p.id.clone());
                    dev.or_insert_with(|| match pc {
                        true => Device::UsbPc(Default::default()),
                        false => Device::UsbKeyboard(Default::default()),
                    });
                }
                "i2s-amp" | "i2s-mic" => {
                    let amp = p.kind == "i2s-amp";
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let mut pin = |n: &str| node(PinRef::new(&p.id, n), &mut map);
                    let gnd = pin("GND");
                    let part = if amp {
                        I2sPart {
                            id: p.id.clone(),
                            vdd: pin("VIN"),
                            gnd,
                            ck: pin("BCLK"),
                            ws: pin("LRC"),
                            data: pin("DIN"),
                            set: [pin("SD"), pin("GAIN")],
                        }
                    } else {
                        I2sPart {
                            id: p.id.clone(),
                            vdd: pin("VDD"),
                            gnd,
                            ck: pin("SCK"),
                            ws: pin("WS"),
                            data: pin("SD"),
                            set: [pin("L/R"); 2],
                        }
                    };
                    elements.push(Element::Sense {
                        a: part.vdd,
                        b: part.gnd,
                        threshold: if amp { AMP_VMIN } else { MIC_VMIN },
                        visual: vis,
                        channel: 0,
                    });
                    // Amplifier: SD over 1 MΩ to VIN on the board and 100 kΩ
                    // to GND in the chip, GAIN in the middle when open. The
                    // microphone's L/R rests low.
                    let pulls: &[(usize, usize, f64)] = if amp {
                        &[
                            (part.vdd, part.set[0], 1e6),
                            (part.gnd, part.set[0], 100e3),
                            (part.vdd, part.set[1], 100e3),
                            (part.gnd, part.set[1], 100e3),
                        ]
                    } else {
                        &[(part.gnd, part.set[0], 100e3)]
                    };
                    for &(a, b, r) in pulls {
                        elements.push(Element::Resistor { a, b, r });
                    }
                    i2s_parts.push(part);
                    let dev = self
                        .devices
                        .entry(p.id.clone())
                        .or_insert_with(|| match amp {
                            true => Device::Amp(Default::default()),
                            false => Device::Mic(Default::default()),
                        });
                    if let Device::Mic(m) = dev {
                        m.freq = prop_f64(p, "freq", 440.0).clamp(20.0, 20_000.0);
                        m.level = prop_f64(p, "level", 60.0).clamp(30.0, 120.0);
                    }
                }
                "sd-socket" => {
                    // A socket on the SD bus: 3.3 V, 10 kΩ pull-ups on CMD
                    // and the data lines.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let mut pin = |n: &str| node(PinRef::new(&p.id, n), &mut map);
                    let (vcc, gnd) = (pin("VCC"), pin("GND"));
                    let (ck, cmd) = (pin("CLK"), pin("CMD"));
                    let data = ["D0", "D1", "D2", "D3"].map(&mut pin);
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: SD_VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    for line in data.into_iter().chain([cmd]) {
                        elements.push(Element::Resistor {
                            a: vcc,
                            b: line,
                            r: 10_000.0,
                        });
                    }
                    sd_parts.push(SdPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        ck,
                        cmd,
                        data,
                    });
                    let size = prop_f64(p, "size", 32.0).clamp(1.0, 2048.0) as u32;
                    let keep = matches!(self.devices.get(&p.id), Some(Device::Sd(sd)) if sd.nominal_mb == size);
                    if !keep {
                        let card = Device::Sd(Box::new(SdCard::new(size)));
                        self.devices.insert(p.id.clone(), card);
                    }
                }
                "oled-ssd1306-spi" | "sd-card" => {
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let oled = p.kind == "oled-ssd1306-spi";
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let (sck, mosi) = if oled { ("D0", "D1") } else { ("SCK", "MOSI") };
                    // SD modules regulate 5 V down and need at least 3 V.
                    let vmin = if oled { MODULE_VMIN } else { 3.0 };
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: vmin,
                        visual: vis,
                        channel: 0,
                    });
                    spi_parts.push(SpiPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        sck: node(pin(sck), &mut map),
                        mosi: node(pin(mosi), &mut map),
                        miso: (!oled).then(|| node(pin("MISO"), &mut map)),
                        cs: node(pin("CS"), &mut map),
                        dc: oled.then(|| node(pin("DC"), &mut map)),
                        res: oled.then(|| node(pin("RES"), &mut map)),
                        vmin,
                    });
                    let size = prop_f64(p, "size", 32.0).clamp(1.0, 2048.0) as u32;
                    let keep = match self.devices.get(&p.id) {
                        Some(Device::Oled(_)) => oled,
                        Some(Device::Sd(sd)) => !oled && sd.nominal_mb == size,
                        _ => false,
                    };
                    if !keep {
                        let fresh = if oled {
                            Device::Oled(Box::new(Ssd1306::new(0x3C)))
                        } else {
                            Device::Sd(Box::new(SdCard::new(size)))
                        };
                        self.devices.insert(p.id.clone(), fresh);
                    }
                }
                "oled-ssd1306" | "rtc-ds3231" | "aht20" | "lcd-i2c" | "mpu6050" | "bmp280"
                | "bme280" | "bh1750" | "ina219" | "eeprom-24c32" | "pca9685" => {
                    // Breakout module: the chip plus 4.7 kΩ pull-ups from
                    // its VCC to SCL and SDA.
                    let vis = add_visual(&p.id, VisualKind::Sensor, 1);
                    let pin = |n: &str| PinRef::new(&p.id, n);
                    let (vcc, gnd) = (node(pin("VCC"), &mut map), node(pin("GND"), &mut map));
                    let (scl, sda) = (node(pin("SCL"), &mut map), node(pin("SDA"), &mut map));
                    elements.push(Element::Sense {
                        a: vcc,
                        b: gnd,
                        threshold: MODULE_VMIN,
                        visual: vis,
                        channel: 0,
                    });
                    for line in [scl, sda] {
                        elements.push(Element::Resistor {
                            a: vcc,
                            b: line,
                            r: 4_700.0,
                        });
                    }
                    bus_parts.push(BusPart {
                        id: p.id.clone(),
                        vcc,
                        gnd,
                        scl,
                        sda,
                    });
                    let temp = prop_f64(p, "temp", 25.0);
                    let address = |default: u8| {
                        let a = prop_str(p, "address", "");
                        u8::from_str_radix(a.trim_start_matches("0x"), 16).unwrap_or(default)
                    };
                    if p.kind == "ina219" {
                        let (plus, minus) =
                            (node(pin("VIN+"), &mut map), node(pin("VIN-"), &mut map));
                        elements.push(Element::Resistor {
                            a: plus,
                            b: minus,
                            r: INA219_SHUNT,
                        });
                        meter_parts.push(MeterPart {
                            id: p.id.clone(),
                            gnd,
                            plus,
                            minus,
                        });
                    }
                    // The clock's INT/SQW (open drain, pulled up on the
                    // module) and the motion sensor's INT.
                    if p.kind == "rtc-ds3231" {
                        let sqw = node(pin("SQW"), &mut map);
                        elements.push(Element::Resistor {
                            a: vcc,
                            b: sqw,
                            r: 4_700.0,
                        });
                        dev_outputs.push((p.id.clone(), sqw, 0));
                    }
                    if p.kind == "mpu6050" {
                        dev_outputs.push((p.id.clone(), node(pin("INT"), &mut map), 0));
                    }
                    if p.kind == "pca9685" {
                        for ch in 0..16 {
                            let n = node(pin(&format!("PWM{ch}")), &mut map);
                            dev_outputs.push((p.id.clone(), n, ch));
                        }
                    }
                    if let "bmp280" | "bme280" = p.kind.as_str() {
                        // CSB pulled up (I2C); SDO pulled to the address
                        // that the module is made for. A low CSB makes SCL,
                        // SDA and SDO the lines SCK, SDI and SDO of SPI.
                        let (csb, sdo) = (node(pin("CSB"), &mut map), node(pin("SDO"), &mut map));
                        let high = prop_str(p, "address", "0x76") == "0x77";
                        for (a, b) in [(vcc, csb), (if high { vcc } else { gnd }, sdo)] {
                            elements.push(Element::Resistor { a, b, r: 10_000.0 });
                        }
                        baro_parts.push(BaroPart {
                            id: p.id.clone(),
                            vcc,
                            gnd,
                            csb,
                            sdo,
                        });
                        spi_parts.push(SpiPart {
                            id: p.id.clone(),
                            vcc,
                            gnd,
                            sck: scl,
                            mosi: sda,
                            miso: Some(sdo),
                            cs: csb,
                            dc: None,
                            res: None,
                            vmin: MODULE_VMIN,
                        });
                    }
                    let fresh = match p.kind.as_str() {
                        "oled-ssd1306" => {
                            let addr = if prop_str(p, "address", "0x3C") == "0x3D" {
                                0x3D
                            } else {
                                0x3C
                            };
                            Device::Oled(Box::new(Ssd1306::new(addr)))
                        }
                        "rtc-ds3231" => Device::Rtc(Ds3231::new(self.wall_clock - now_s)),
                        "lcd-i2c" => {
                            let addr = u8::from_str_radix(
                                prop_str(p, "address", "0x27").trim_start_matches("0x"),
                                16,
                            )
                            .unwrap_or(0x27);
                            Device::Lcd(Box::new(CharLcd::new(addr)))
                        }
                        "mpu6050" => {
                            // AD0 high: 0x69.
                            let addr = if prop_str(p, "address", "0x68") == "0x69" {
                                0x69
                            } else {
                                0x68
                            };
                            Device::Imu(Box::new(Mpu6050::new(addr)))
                        }
                        // (SDO decides the address: `observe_baros`.)
                        "bmp280" => Device::Baro(Box::new(Bmp280::new(0x76, temp, 101_325.0))),
                        "bme280" => Device::Baro(Box::new(Bmp280::bme(0x76, temp, 101_325.0))),
                        "bh1750" => Device::Light(Bh1750::new(address(0x23), 0.0)),
                        "ina219" => Device::Meter(Ina219::new(address(0x40))),
                        "eeprom-24c32" => Device::Eeprom(Box::new(Eeprom::new(address(0x57)))),
                        "pca9685" => Device::Pwm(Box::new(Pca9685::new(address(0x40)))),
                        _ => Device::Aht(Aht20::new(temp, prop_f64(p, "humidity", 50.0))),
                    };
                    let keep = self.devices.get(&p.id).is_some_and(|d| {
                        std::mem::discriminant(d) == std::mem::discriminant(&fresh)
                            && match (d, &fresh) {
                                (Device::Baro(d), Device::Baro(f)) => d.bme == f.bme,
                                _ => d.address() == fresh.address(),
                            }
                    });
                    if !keep {
                        self.devices.insert(p.id.clone(), fresh);
                    }
                    // Inputs from the inspector.
                    match self.devices.get_mut(&p.id) {
                        Some(Device::Rtc(r)) => r.temp = temp,
                        Some(Device::Aht(a)) => {
                            a.temp = temp;
                            a.humidity = prop_f64(p, "humidity", 50.0).clamp(0.0, 100.0);
                        }
                        Some(Device::Imu(m)) => {
                            // Samples so far were taken before the change.
                            m.run(now_s);
                            m.temp = temp;
                            m.roll = prop_f64(p, "roll", 0.0);
                            m.pitch = prop_f64(p, "pitch", 0.0);
                            m.gyro = ["gx", "gy", "gz"].map(|k| prop_f64(p, k, 0.0));
                            // A shake: acceleration on top of gravity (g).
                            m.extra = ["ax", "ay", "az"].map(|k| prop_f64(p, k, 0.0));
                        }
                        Some(Device::Baro(b)) => {
                            // Measurements so far were taken before the change.
                            b.finish(now_s);
                            b.humidity = prop_f64(p, "humidity", 50.0);
                            b.temp = temp;
                            b.pressure = prop_f64(p, "pressure", 1013.25) * 100.0;
                        }
                        Some(Device::Light(l)) => l.lux = prop_f64(p, "lux", 300.0),
                        _ => {}
                    }
                }
                _ => {}
            }
        }

        // MCU pins with anything attached besides themselves.
        let mut mcu: BTreeMap<(u8, u8), usize> = BTreeMap::new();
        for net in &netlist.nets {
            for pin in &net.pins {
                if pin.part != board {
                    continue;
                }
                if let Some(pp) = parse_mcu_pin(&pin.pin) {
                    mcu.insert(pp, map[pin]);
                }
            }
        }
        // Keep what this frame accumulated for parts that still exist.
        for slot in &mut visuals {
            if let Some(old) = self
                .visuals
                .iter()
                .find(|o| o.id == slot.id && o.channels == slot.channels)
            {
                slot.acc = old.acc.clone();
                slot.overcurrent = old.overcurrent;
                slot.rises = old.rises;
                slot.pulse_start = old.pulse_start;
                slot.pulse = old.pulse;
                slot.angle = old.angle;
                slot.target = old.target;
                slot.rpm = old.rpm;
                slot.pattern = old.pattern;
                slot.phase = old.phase;
                slot.last_step = old.last_step;
                slot.prev_phase = old.prev_phase;
                slot.prev_angle = old.prev_angle;
                slot.prev_step = old.prev_step;
                slot.last_change = old.last_change;
            }
        }
        // Value problems describe the circuit as it is now.
        for w in self.value_warnings.drain(..) {
            self.warnings.remove(&w);
        }
        self.warnings.extend(bad_values.iter().cloned());
        self.value_warnings = bad_values;
        self.pin_nodes = map;
        // Parts that were removed take their state with them.
        let encoders: Vec<&str> = parts
            .iter()
            .filter(|p| p.kind == "rotary-encoder")
            .map(|p| p.id.as_str())
            .collect();
        let ids: BTreeSet<&str> = bus_parts
            .iter()
            .map(|b: &BusPart| b.id.as_str())
            .chain(spi_parts.iter().map(|b: &SpiPart| b.id.as_str()))
            .chain(sd_parts.iter().map(|b: &SdPart| b.id.as_str()))
            .chain(usb_parts.iter().map(|b: &UsbPart| b.id.as_str()))
            .chain(i2s_parts.iter().map(|b: &I2sPart| b.id.as_str()))
            .chain(wire_parts.iter().map(|b: &WirePart| b.id.as_str()))
            .chain(uart_parts.iter().map(|b: &UartPart| b.id.as_str()))
            .chain(relay_parts.iter().map(|b: &RelayPart| b.id.as_str()))
            .chain(shift_parts.iter().map(|b: &ShiftPart| b.id.as_str()))
            .chain(tm_parts.iter().map(|b: &TmPart| b.id.as_str()))
            .chain(load_parts.iter().map(|b: &LoadPart| b.id.as_str()))
            .chain(pir_parts.iter().map(|b: &PirPart| b.id.as_str()))
            .chain(rig_parts.iter().map(|b: &RigPart| b.id.as_str()))
            .chain(bldc_parts.iter().map(|b: &BldcPart| b.id.as_str()))
            .chain(tc_parts.iter().map(|b: &TcPart| b.id.as_str()))
            .chain(encoders)
            .collect();
        self.devices.retain(|id, _| ids.contains(id.as_str()));
        // A transfer in progress continues if its device is still on the
        // bus (a switch was pressed or a sensor value changed meanwhile).
        let on_bus = |id: &str| bus_parts.iter().any(|b: &BusPart| b.id == id);
        self.i2c_active.retain(|_, id| on_bus(id));
        self.bus_parts = bus_parts;
        self.spi_parts = spi_parts;
        self.sd_parts = sd_parts;
        self.usb_parts = usb_parts;
        self.i2s_parts = i2s_parts;
        self.tc_parts = tc_parts;
        self.line_levels
            .retain(|id, _| wire_parts.iter().any(|w| &w.id == id));
        self.wire_parts = wire_parts;
        self.matrix_parts = matrix_parts;
        self.tft_parts = tft_parts;
        self.dev_outputs = dev_outputs;
        self.uart_parts = uart_parts;
        self.relay_parts = relay_parts;
        self.shift_parts = shift_parts;
        self.tm_parts = tm_parts;
        self.load_parts = load_parts;
        self.baro_parts = baro_parts;
        self.pir_parts = pir_parts;
        self.rig_parts = rig_parts;
        self.meter_parts = meter_parts;
        self.pixel_parts = pixel_parts;
        // Motors: which driver outputs each coil sits across.
        let mut link_warnings = link_steppers(&mut stepper_parts, &driver_parts, &bridge_parts);
        link_warnings.extend(link_bldcs(&mut bldc_parts, &phase_bridges));
        self.warnings.extend(link_warnings.iter().cloned());
        self.value_warnings.extend(link_warnings);
        let (buses, can_warnings) = crate::mcp2515::group_buses(&can_parts);
        self.can.set_buses(buses);
        self.can_parts = can_parts;
        self.warnings.extend(can_warnings.iter().cloned());
        self.value_warnings.extend(can_warnings);
        self.can_logging();
        let ids: Vec<String> = stepper_parts.iter().map(|m| m.id.clone()).collect();
        self.steppers.retain(|id, _| ids.contains(id));
        let ids: Vec<String> = driver_parts.iter().map(|m| m.id.clone()).collect();
        self.drivers.retain(|id, _| ids.contains(id));
        let ids: Vec<String> = bridge_parts.iter().map(|m| m.id.clone()).collect();
        self.bridges.retain(|id, _| ids.contains(id));
        let ids: Vec<String> = esc_parts.iter().map(|m| m.id.clone()).collect();
        self.escs.retain(|id, _| ids.contains(id));
        self.stepper_parts = stepper_parts;
        self.driver_parts = driver_parts;
        self.bridge_parts = bridge_parts;
        self.esc_parts = esc_parts;
        self.phase_out
            .retain(|id, _| phase_bridges.iter().any(|b| &b.id == id));
        self.phase_state
            .retain(|id, _| phase_bridges.iter().any(|b| &b.id == id));
        self.bldc_parts = bldc_parts;
        self.phase_bridges = phase_bridges;
        // The switches start off; the windings on their back-EMF.
        self.legs = vec![Drive::Float; n_legs];
        self.winding_cs = vec![false; windings.len()];
        self.x = vec![0.0; windings.len()];
        self.windings = windings;
        self.emf_probe_live = false;
        self.nodes = nodes;
        self.elements = elements;
        self.visuals = visuals;
        self.mcu = mcu.into_iter().collect();
    }

    /// Node voltages and currents for a set of drives.
    fn solve(&self, drives: &[Drive]) -> Solution {
        let n = self.nodes;
        // Per-LED on/off state, iterated to consistency.
        let leds: Vec<usize> = (0..self.elements.len())
            .filter(|&i| {
                matches!(
                    self.elements[i],
                    Element::Led { .. } | Element::Sensor { .. }
                )
            })
            .collect();
        // Sensors start powered; LEDs start off.
        let mut on: Vec<bool> = self
            .elements
            .iter()
            .map(|e| matches!(e, Element::Sensor { .. }))
            .collect();
        let mut v = vec![0.0; n];
        for _ in 0..32 {
            v = self.nodal(drives, &on);
            let mut changed = false;
            for &i in &leds {
                let now = match self.elements[i] {
                    Element::Led { a, k, vf, .. } => {
                        let vd = v[a] - v[k];
                        if on[i] {
                            vd - vf > -1e-9
                        } else {
                            vd > vf + 1e-6
                        }
                    }
                    Element::Sensor { vs, gnd, vmin, .. } => v[vs] - v[gnd] >= vmin - 1e-6,
                    _ => on[i],
                };
                if now != on[i] {
                    on[i] = now;
                    changed = true;
                }
            }
            if !changed {
                break;
            }
        }
        // Motor windings: the same operating point once more with each
        // node's sensitivity to the windings' inputs (M28).
        let sens = if self.windings.is_empty() {
            Vec::new()
        } else {
            let (v2, sens) = self.nodal_sens(drives, &on);
            v = v2;
            sens
        };

        let mut warnings = Vec::new();
        let mut level: Vec<Vec<f64>> = self.visuals.iter().map(|s| vec![0.0; s.channels]).collect();
        let mut over = vec![false; self.visuals.len()];
        for (i, e) in self.elements.iter().enumerate() {
            match *e {
                Element::Led {
                    a,
                    k,
                    vf,
                    imax,
                    visual,
                    channel,
                } if on[i] => {
                    let cur = ((v[a] - v[k] - vf) / R_LED).max(0.0);
                    // Perceived brightness: a 5 mm LED looks fully lit from
                    // about 2 mA; below that, roughly with √I.
                    level[visual][channel] = (cur / 0.002).sqrt().min(1.0);
                    if cur > imax {
                        over[visual] = true;
                        warnings.push(format!(
                            "{}: {:.0} mA exceeds the LED's {:.0} mA — add a series resistor",
                            self.visuals[visual].id,
                            cur * 1e3,
                            imax * 1e3
                        ));
                    }
                }
                Element::Load { a, b, visual, .. } => {
                    level[visual][0] = if v[a] - v[b] > 2.0 { 1.0 } else { 0.0 };
                }
                Element::Sense {
                    a,
                    b,
                    threshold,
                    visual,
                    channel,
                } => {
                    level[visual][channel] = if v[a] - v[b] > threshold { 1.0 } else { 0.0 };
                }
                Element::Sensor {
                    vs,
                    gnd,
                    vmin,
                    visual,
                    ..
                } => {
                    level[visual][0] = if on[i] { 1.0 } else { 0.0 };
                    let supply = v[vs] - v[gnd];
                    if !on[i] && supply > 0.5 {
                        warnings.push(format!(
                            "{}: supply {supply:.1} V is below the sensor's {vmin:.1} V minimum — no output",
                            self.visuals[visual].id
                        ));
                    }
                }
                Element::Battery { p, n, v: vb, r } => {
                    let cur = (vb - (v[p] - v[n])) / r;
                    // A short pulls the terminals together; a stalled
                    // motor draws amperes but leaves the voltage.
                    if cur > 5.0 && v[p] - v[n] < 0.5 * vb {
                        warnings.push(format!(
                            "short circuit: the {vb:.0} V supply's + is connected to its − (or to a lower voltage)"
                        ));
                    }
                }
                Element::Supply { n, v: vs, name } => {
                    let cur = (vs - v[n]) / R_SUPPLY;
                    if cur > 0.5 {
                        warnings.push(format!(
                            "short circuit: {name} is connected straight to a lower voltage (GND?)"
                        ));
                    }
                }
                _ => {}
            }
        }

        // MCU pins: logic level and over-current.
        let comp = self.components(drives, &on);
        let mut inputs = Vec::with_capacity(self.mcu.len());
        for (i, &((port, pin), node)) in self.mcu.iter().enumerate() {
            let name = format!("P{}{}", (b'A' + port) as char, pin);
            if let Some((vs, _)) = drive_source(drives[i]) {
                if matches!(drives[i], Drive::High | Drive::Low) {
                    let cur = (vs - v[node]) / R_ON;
                    if cur.abs() > PIN_MAX {
                        warnings.push(format!(
                            "{name}: output {} sources {:.0} mA, more than the pin's 25 mA (short or missing resistor?)",
                            if drives[i] == Drive::High { "high" } else { "low" },
                            cur.abs() * 1e3
                        ));
                    }
                }
            }
            // Five-volt tolerant (FT) pins take up to 5.5 V; the analog-capable
            // and oscillator pins only VDD + 0.3 V (STM32F401 datasheet).
            let tolerant = !matches!(
                (port, pin),
                (0, 0..=7) | (1, 0..=1) | (2, 0..=5) | (2, 14..=15) | (7, _)
            );
            let max = if tolerant { 5.5 } else { 4.0 };
            if v[node] > max && node != 0 {
                warnings.push(if tolerant {
                    format!("{name}: {:.1} V applied — more than the 5.5 V a 5 V-tolerant pin takes", v[node])
                } else {
                    format!(
                        "{name}: {:.1} V applied — this pin is not 5 V tolerant (maximum VDD + 0.3 V)",
                        v[node]
                    )
                });
            }
            inputs.push(comp[node].then_some(v[node] > VDD / 2.0));
        }
        // Which nodes the windings' inputs move, and the winding currents
        // a + B·x (rows of back-EMF windings; a current source's current
        // is its input).
        let tiny = |x: f64| x.abs() < 1e-9;
        let sens_node: Vec<bool> = (0..self.nodes)
            .map(|k| sens.iter().any(|c| !tiny(c[k])))
            .collect();
        let nw = self.windings.len();
        let mut coef_a = vec![0.0; nw];
        let mut coef_b = vec![0.0; nw * nw];
        for (j, w) in self.windings.iter().enumerate() {
            if self.current_mode(drives, j) {
                continue;
            }
            coef_a[j] = (v[w.a] - v[w.b]) / w.r;
            for (k, c) in sens.iter().enumerate() {
                let own = if k == j { 1.0 } else { 0.0 };
                coef_b[j * nw + k] = (c[w.a] - c[w.b] - own) / w.r;
            }
        }
        Solution {
            v,
            sens,
            sens_node,
            coef_a,
            coef_b,
            level,
            over,
            inputs,
            driven: comp,
            warnings,
        }
    }

    /// Whether relay `k` has COM on NO in this drive key.
    fn contact(&self, drives: &[Drive], k: usize) -> bool {
        drives.get(self.mcu.len() + self.dev_outputs.len() + k) == Some(&Drive::High)
    }

    /// Nodes connected to some source through conducting elements.
    fn components(&self, drives: &[Drive], on: &[bool]) -> Vec<bool> {
        let n = self.nodes;
        let mut parent: Vec<usize> = (0..n).collect();
        fn find(p: &mut [usize], x: usize) -> usize {
            let mut r = x;
            while p[r] != r {
                r = p[r];
            }
            p[x] = r;
            r
        }
        let union = |p: &mut Vec<usize>, a: usize, b: usize| {
            let (ra, rb) = (find(p, a), find(p, b));
            if ra != rb {
                p[ra.max(rb)] = ra.min(rb);
            }
        };
        for (i, e) in self.elements.iter().enumerate() {
            match *e {
                Element::Resistor { a, b, .. } | Element::Load { a, b, .. } => {
                    union(&mut parent, a, b)
                }
                Element::Battery { p, n, .. } => union(&mut parent, p, n),
                Element::Led { a, k, .. } if on[i] => union(&mut parent, a, k),
                Element::Sensor { out, gnd, .. } if on[i] => union(&mut parent, out, gnd),
                Element::Contact { a, b, relay, when } if self.contact(drives, relay) == when => {
                    union(&mut parent, a, b)
                }
                Element::Leg {
                    out, hi, lo, slot, ..
                } => match self.leg(drives, slot) {
                    Drive::High => union(&mut parent, out, hi),
                    Drive::Low => union(&mut parent, out, lo),
                    _ => {}
                },
                Element::Winding { a, b, input, .. } if !self.current_mode(drives, input) => {
                    union(&mut parent, a, b)
                }
                _ => {}
            }
        }
        let mut sourced = vec![false; n];
        sourced[find(&mut parent, 0)] = true;
        for e in &self.elements {
            if let Element::Supply { n, .. } | Element::Battery { p: n, .. } = *e {
                let r = find(&mut parent, n);
                sourced[r] = true;
            }
        }
        for (i, &(_, node)) in self.mcu.iter().enumerate() {
            if drive_source(drives[i]).is_some() {
                let r = find(&mut parent, node);
                sourced[r] = true;
            }
        }
        for (j, (_, node, _)) in self.dev_outputs.iter().enumerate() {
            if drives
                .get(self.mcu.len() + j)
                .is_some_and(|&d| drive_source(d).is_some())
            {
                let r = find(&mut parent, *node);
                sourced[r] = true;
            }
        }
        (0..n).map(|x| sourced[find(&mut parent, x)]).collect()
    }

    /// Linear nodal analysis with the LEDs in the given states.
    fn nodal(&self, drives: &[Drive], on: &[bool]) -> Vec<f64> {
        let n = self.nodes;
        let m = n - 1;
        let (mut g, rhs) = self.stamp(drives, on);
        let mut cols = vec![rhs];
        let x = gauss_cols(&mut g, &mut cols, m).swap_remove(0);
        let mut v = vec![0.0; n];
        v[1..].copy_from_slice(&x);
        v
    }

    /// The operating point and each node's sensitivity to every winding
    /// input (unit back-EMF, or unit current in current mode), from one
    /// factorisation.
    fn nodal_sens(&self, drives: &[Drive], on: &[bool]) -> (Vec<f64>, Vec<Vec<f64>>) {
        let n = self.nodes;
        let m = n - 1;
        let (mut g, rhs) = self.stamp(drives, on);
        let mut cols = vec![rhs];
        for (j, w) in self.windings.iter().enumerate() {
            let mut c = vec![0.0; m];
            let (ia, ib) = if self.current_mode(drives, j) {
                (-1.0, 1.0)
            } else {
                (1.0 / w.r, -1.0 / w.r)
            };
            if w.a > 0 {
                c[w.a - 1] += ia;
            }
            if w.b > 0 {
                c[w.b - 1] += ib;
            }
            cols.push(c);
        }
        let xs = gauss_cols(&mut g, &mut cols, m);
        let mut out = xs.into_iter().map(|x| {
            let mut v = vec![0.0; n];
            v[1..].copy_from_slice(&x);
            v
        });
        let v = out.next().unwrap_or_default();
        (v, out.collect())
    }

    /// The conductance matrix (nodes 1..n) and source vector.
    fn stamp(&self, drives: &[Drive], on: &[bool]) -> (Vec<f64>, Vec<f64>) {
        let n = self.nodes;
        let m = n - 1; // unknowns: nodes 1..n
        let mut g = vec![0.0; m * m];
        let mut rhs = vec![0.0; m];
        let stamp = |g: &mut [f64], a: usize, b: usize, cond: f64| {
            if a > 0 {
                g[(a - 1) * m + (a - 1)] += cond;
            }
            if b > 0 {
                g[(b - 1) * m + (b - 1)] += cond;
            }
            if a > 0 && b > 0 {
                g[(a - 1) * m + (b - 1)] -= cond;
                g[(b - 1) * m + (a - 1)] -= cond;
            }
        };
        let source = |g: &mut [f64], rhs: &mut [f64], node: usize, v: f64, r: f64| {
            if node > 0 {
                g[(node - 1) * m + (node - 1)] += 1.0 / r;
                rhs[node - 1] += v / r;
            }
        };
        for i in 1..n {
            g[(i - 1) * m + (i - 1)] += GMIN;
        }
        for (i, e) in self.elements.iter().enumerate() {
            match *e {
                Element::Resistor { a, b, r } | Element::Load { a, b, r, .. } => {
                    stamp(&mut g, a, b, 1.0 / r)
                }
                Element::Led { a, k, vf, .. } if on[i] => {
                    let c = 1.0 / R_LED;
                    stamp(&mut g, a, k, c);
                    if a > 0 {
                        rhs[a - 1] += vf * c;
                    }
                    if k > 0 {
                        rhs[k - 1] -= vf * c;
                    }
                }
                Element::Supply { n, v, .. } => source(&mut g, &mut rhs, n, v, R_SUPPLY),
                Element::Battery { p, n, v, r } => {
                    // Norton: v/r from n into p, with r across.
                    let c = 1.0 / r;
                    stamp(&mut g, p, n, c);
                    if p > 0 {
                        rhs[p - 1] += v * c;
                    }
                    if n > 0 {
                        rhs[n - 1] -= v * c;
                    }
                }
                Element::Contact { a, b, relay, when } if self.contact(drives, relay) == when => {
                    stamp(&mut g, a, b, 1.0 / R_CONTACT)
                }
                Element::Leg {
                    out,
                    hi,
                    lo,
                    r,
                    slot,
                } => match self.leg(drives, slot) {
                    Drive::High => stamp(&mut g, out, hi, 1.0 / r),
                    Drive::Low => stamp(&mut g, out, lo, 1.0 / r),
                    _ => {}
                },
                // The back-EMF itself is an input (zero here).
                Element::Winding { a, b, r, input } if !self.current_mode(drives, input) => {
                    stamp(&mut g, a, b, 1.0 / r)
                }
                Element::Sensor { out, gnd, v, r, .. } if on[i] => {
                    // Norton source v/r from gnd into out, with r across.
                    let c = 1.0 / r;
                    stamp(&mut g, out, gnd, c);
                    if out > 0 {
                        rhs[out - 1] += v * c;
                    }
                    if gnd > 0 {
                        rhs[gnd - 1] -= v * c;
                    }
                }
                _ => {}
            }
        }
        for (i, &(_, node)) in self.mcu.iter().enumerate() {
            if let Some((v, r)) = drive_source(drives[i]) {
                source(&mut g, &mut rhs, node, v, r);
            }
        }
        for (j, (_, node, _)) in self.dev_outputs.iter().enumerate() {
            if let Some((v, r)) = drives
                .get(self.mcu.len() + j)
                .and_then(|&d| drive_source(d))
            {
                source(&mut g, &mut rhs, *node, v, r);
            }
        }
        (g, rhs)
    }

    /// Accumulate the current solution's visual levels up to `time`.
    fn integrate(&mut self, time: Cycles) {
        if let Some(sol) = &self.current {
            let dt = time.saturating_sub(self.last_time) as f64;
            for (slot, lv) in self.visuals.iter_mut().zip(&sol.level) {
                for (acc, l) in slot.acc.iter_mut().zip(lv) {
                    *acc += l * dt;
                }
            }
        }
        self.last_time = self.last_time.max(time);
    }

    /// The MCU's drives changed (or this is the first call). Returns the
    /// input level of every pin of [`CircuitSim::mcu_pins`] if any of them
    /// may have changed.
    pub fn update(&mut self, time: Cycles, drives: &[Drive]) -> Option<Vec<Option<bool>>> {
        let first = self.current.is_none();
        self.updated_at = time;
        // (Input changes since the last call count too: a chip's output
        // that moved with an SPI byte, such as the MCP2515's INT.)
        self.update_inner(time, drives);
        self.current.as_ref()?;
        let changed = std::mem::take(&mut self.inputs_changed);
        (first || changed).then(|| self.inputs_now.clone())
    }

    /// The solution for a drive key, from the cache or solved now.
    fn solution_for(&mut self, key: &[Drive]) -> Rc<Solution> {
        if let Some(s) = self.cache.get(key) {
            return s.clone();
        }
        let s = Rc::new(self.solve(key));
        for w in &s.warnings {
            self.warnings.insert(w.clone());
        }
        if self.cache.len() > 4096 {
            self.cache.clear();
        }
        self.cache.insert(key.to_vec(), s.clone());
        s
    }

    /// What the devices drive and where the relay contacts are, after the
    /// MCU's pins in the drive key.
    fn device_key(&mut self, now_s: f64) -> Vec<Drive> {
        self.advance_can(now_s);
        let mut key = Vec::new();
        for (id, _, idx) in &self.dev_outputs {
            let out = self.devices.get_mut(id).and_then(|d| {
                d.advance(now_s);
                d.drive(*idx)
            });
            key.push(match out {
                Some(false) => Drive::Low,
                Some(true) => Drive::High,
                None => Drive::Float,
            });
        }
        // Then where each relay's contacts are.
        for part in &self.relay_parts {
            let closed = match self.devices.get_mut(&part.id) {
                Some(Device::Relay(r)) => {
                    r.advance(now_s);
                    r.closed
                }
                _ => false,
            };
            key.push(if closed { Drive::High } else { Drive::Low });
        }
        // Then the motor drivers' output switches, and which windings a
        // chopper drives as a current source (M28).
        key.extend_from_slice(&self.legs);
        key.extend(
            self.winding_cs
                .iter()
                .map(|&cs| if cs { Drive::High } else { Drive::Low }),
        );
        key
    }

    /// Index in the drive key of the first output switch.
    fn leg_base(&self) -> usize {
        self.mcu.len() + self.dev_outputs.len() + self.relay_parts.len()
    }

    /// The state of output switch `slot` in this drive key.
    fn leg(&self, drives: &[Drive], slot: usize) -> Drive {
        drives
            .get(self.leg_base() + slot)
            .copied()
            .unwrap_or(Drive::Float)
    }

    /// Winding `j` is a current source (a chopper's regulated current) in
    /// this drive key.
    fn current_mode(&self, drives: &[Drive], j: usize) -> bool {
        drives.get(self.leg_base() + self.legs.len() + j) == Some(&Drive::High)
    }

    fn update_inner(&mut self, time: Cycles, drives: &[Drive]) {
        // Devices that drive a line on their own schedule (DHT) come after
        // the MCU's pins in the drive list, so they are part of the cache key.
        let now_s = self.seconds_at(time);
        let mcu = drives.len();
        self.advance_contacts(time, now_s);
        self.advance_processes(time, now_s);
        // The MCU's pins as they were: a 3-phase bridge input may have
        // stopped switching (its outputs then change by themselves).
        let same_pins = self
            .drives
            .as_ref()
            .is_some_and(|d| d.len() >= mcu && d[..mcu] == *drives);
        let phases_due = same_pins && self.phase_bridges_due(now_s);
        if !same_pins {
            self.predict_phase_legs(drives, now_s);
        }
        let mut key = drives.to_vec();
        key.extend(self.device_key(now_s));
        let drives = &key[..];
        if self.drives.as_deref() == Some(drives) {
            if phases_due {
                self.apply_motor_networks(now_s);
            }
            self.refresh_windings(time, now_s, true);
            return;
        }
        self.integrate(time);
        let sol = self.solution_for(drives);
        let old = self.current.replace(sol.clone());
        for (i, slot) in self.visuals.iter_mut().enumerate() {
            if sol.over[i] {
                slot.overcurrent = true;
            }
            let was = old
                .as_ref()
                .is_some_and(|o| o.level[i].first() > Some(&0.5));
            if slot.kind == VisualKind::BuzzerPassive && !was && sol.level[i].first() > Some(&0.5) {
                if slot.rises == 0 {
                    slot.first_rise = time;
                }
                slot.last_rise = time;
                slot.rises += 1;
            }
            // Stepper: follow the coil pattern half step by half step.
            if slot.kind == VisualKind::Stepper {
                let lv = &sol.level[i];
                let pattern = (0..4).fold(0u8, |a, c| a | ((lv[c] > 0.5) as u8) << c);
                let powered = lv[4] > 0.5;
                if pattern != slot.pattern {
                    slot.pattern = pattern;
                    let now_s = self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2;
                    // Pins written one after the other: the intermediate
                    // pattern lasted microseconds and moved nothing.
                    if now_s - slot.last_change < 50e-6 {
                        slot.stalled = false;
                        slot.phase = slot.prev_phase;
                        slot.angle = slot.prev_angle;
                        slot.last_step = slot.prev_step;
                    }
                    if std::mem::take(&mut slot.stalled) {
                        self.warnings.insert(format!(
                            "{}: steps faster than the motor can follow (< 0.8 ms per half step) — it stalls",
                            slot.id
                        ));
                    }
                    slot.prev_phase = slot.phase;
                    slot.prev_angle = slot.angle;
                    slot.prev_step = slot.last_step;
                    slot.last_change = now_s;
                    // Half-step sequence A, AB, B, BC, C, CD, D, DA.
                    const SEQ: [u8; 8] = [
                        0b0001, 0b0011, 0b0010, 0b0110, 0b0100, 0b1100, 0b1000, 0b1001,
                    ];
                    if let (Some(ph), true) = (SEQ.iter().position(|&p| p == pattern), powered) {
                        let delta = (ph as i32 - slot.phase).rem_euclid(8);
                        let delta = if delta > 4 { delta - 8 } else { delta };
                        if (1..=2).contains(&delta.abs()) {
                            // About 1 ms per half step is as fast as the rotor follows.
                            if now_s - slot.last_step < 0.0008 * delta.abs() as f64 {
                                slot.stalled = true;
                            } else {
                                slot.angle =
                                    (slot.angle + delta as f64 * 360.0 / 4096.0).rem_euclid(360.0);
                            }
                            slot.last_step = now_s;
                        }
                        slot.phase = ph as i32;
                    }
                }
            }
            // Servo: measure the width of each signal pulse.
            if slot.kind == VisualKind::Servo {
                let now = sol.level[i].first() > Some(&0.5);
                if !was && now {
                    slot.pulse_start = Some(time);
                } else if was && !now {
                    if let Some(start) = slot.pulse_start.take() {
                        slot.pulse = Some(time - start);
                    }
                }
            }
        }
        // A display held in reset forgets everything.
        for part in &self.spi_parts {
            if let (Some(res), Some(Device::Oled(o))) = (part.res, self.devices.get_mut(&part.id)) {
                if sol.v[res] < 0.3 * VDD {
                    **o = Ssd1306::new(o.address);
                }
            }
        }
        self.observe_rfid(&sol);
        self.drives = Some(drives.to_vec());
        self.observe_lines(now_s, &sol);
        self.observe_matrices(&sol);
        self.observe_tfts(now_s, &sol);
        self.observe_thermocouples(now_s, &sol);
        self.observe_can(&sol);
        self.observe_relays(now_s, &sol);
        self.observe_shift_registers(&sol);
        self.observe_load_registers(&sol);
        self.observe_baros(&sol);
        self.observe_tm1637(now_s, &sol);
        self.observe_pirs(now_s, &sol);
        self.observe_imus(&sol);
        self.observe_rigs(now_s, &sol);
        self.observe_motors(now_s, &sol);
        // A module that powered up or down, a register that latched, a
        // chip that acknowledged: its outputs differ from what was solved
        // with, so solve again with them (the MCU sees the result now).
        let powered = self.observe_uart_parts(&sol);
        if (powered || self.device_key(now_s) != key[mcu..]) && self.depth < 8 {
            self.depth += 1;
            self.update_inner(time, &key[..mcu]);
            self.depth -= 1;
        } else {
            // Settled: the motors get the currents this circuit gives them,
            // and the voltages and inputs that their back-EMF moves follow.
            self.apply_motor_networks(now_s);
            self.refresh_windings(time, now_s, true);
        }
    }

    /// The windings' inputs (back-EMF, a chopper's current) at `time`, and
    /// what they move: the probed voltages and (`inputs`) the MCU's input
    /// levels.
    fn refresh_windings(&mut self, time: Cycles, now_s: f64, inputs: bool) {
        let Some(sol) = self.current.clone() else {
            return;
        };
        if !self.windings.is_empty() {
            for part in &self.stepper_parts {
                if let Some(m) = self.steppers.get_mut(&part.id) {
                    // (A chopper's current ramps between updates.)
                    m.advance(now_s);
                    let e = m.emf_at(now_s);
                    for (k, &emf) in e.iter().enumerate().take(2) {
                        let j = part.inputs[k];
                        self.x[j] = if self.winding_cs[j] {
                            m.current[k] * STEPPER_RATED
                        } else {
                            emf
                        };
                    }
                }
            }
            for part in &self.bldc_parts {
                if let Some(Device::Bldc(b)) = self.devices.get(&part.id) {
                    let e = b.emf_at(now_s);
                    for (&j, &emf) in part.inputs.iter().zip(&e) {
                        self.x[j] = emf;
                    }
                }
            }
            self.x_time = time;
        }
        if inputs {
            let mut changed = self.inputs_now.len() != sol.inputs.len();
            self.inputs_now.resize(sol.inputs.len(), None);
            for (i, (now, &solved)) in self.inputs_now.iter_mut().zip(&sol.inputs).enumerate() {
                let node = self.mcu[i].1;
                let level = if sol.sens_node[node] && sol.driven[node] {
                    let mut v = sol.v[node];
                    for (c, x) in sol.sens.iter().zip(&self.x) {
                        v += c[node] * x;
                    }
                    Some(v > VDD / 2.0)
                } else {
                    solved
                };
                if *now != level {
                    *now = level;
                    changed = true;
                }
            }
            self.inputs_changed |= changed;
        }
        if !self.voltage_probes.is_empty() {
            self.log_voltages(time);
            let moving = self.x.iter().any(|x| x.abs() > 1e-6);
            self.emf_probe_live = moving
                && self.voltage_probes.iter().any(|n| {
                    self.pin_nodes
                        .get(&self.canonical(&self.probe_pin(n)))
                        .is_some_and(|&node| sol.sens_node[node])
                });
        } else {
            self.emf_probe_live = false;
        }
    }

    /// Bring the windings' inputs up to `time` without a new solve (before
    /// the ADC samples a pin).
    pub fn refresh(&mut self, time: Cycles) {
        if !self.windings.is_empty() {
            let now_s = self.seconds_at(time);
            self.refresh_windings(time, now_s, false);
        }
    }

    /// A node's voltage in a solution with the windings' inputs as now.
    fn v_eff(&self, sol: &Solution, node: usize) -> f64 {
        let mut v = sol.v[node];
        if sol.sens_node.get(node) == Some(&true) {
            for (c, x) in sol.sens.iter().zip(&self.x) {
                v += c[node] * x;
            }
        }
        v
    }

    /// The 3-phase bridges' outputs from what their inputs did: the
    /// switches as they are now (the output switches of the solve) and,
    /// PWM averaged, what the motors get (`phase_out`).
    fn drive_phases(&mut self, now: f64) {
        for part in &self.phase_bridges {
            let Some(st) = self.phase_state.get(&part.id) else {
                continue;
            };
            let powered = st.supply >= PHASE_BRIDGE_VMIN;
            let out = if powered {
                st.drive(now)
            } else {
                [PhaseDrive::Float; 3]
            };
            for k in 0..3 {
                self.legs[part.legs + k] = match st.leg(k, now) {
                    Some(true) if powered => Drive::High,
                    Some(false) if powered => Drive::Low,
                    _ => Drive::Float,
                };
            }
            self.phase_out.insert(part.id.clone(), (out, st.supply));
        }
    }

    /// The 3-phase bridges' output switches for new MCU pin drives, before
    /// solving: an input on an MCU pin driven high or low is at that level
    /// (else it is left as it was). Saves solving twice at every PWM edge;
    /// if this is wrong, the bridge's outputs change once the inputs are
    /// seen and the circuit is solved again.
    fn predict_phase_legs(&mut self, drives: &[Drive], now: f64) {
        let level = |node: usize| {
            let i = self.mcu.iter().position(|&(_, n)| n == node)?;
            match drives.get(i) {
                Some(Drive::High) => Some(true),
                Some(Drive::Low) => Some(false),
                _ => None,
            }
        };
        for part in &self.phase_bridges {
            let Some(st) = self.phase_state.get(&part.id) else {
                continue;
            };
            if st.supply < PHASE_BRIDGE_VMIN {
                continue;
            }
            for k in 0..3 {
                if let (Some(h), Some(l)) = (level(part.inh[k]), level(part.inl[k])) {
                    self.legs[part.legs + k] = match st.leg_for(k, h, l, now) {
                        Some(true) => Drive::High,
                        Some(false) => Drive::Low,
                        None => Drive::Float,
                    };
                }
            }
        }
    }

    /// A bridge input stopped switching (no edge for a PWM period): the
    /// phase follows its static level from now on. Returns whether one did.
    fn phase_bridges_due(&mut self, now: f64) -> bool {
        let due = self
            .phase_state
            .values()
            .any(|st| st.next_change().is_some_and(|t| t <= now + 1e-9));
        if !due {
            return false;
        }
        for st in self.phase_state.values_mut() {
            let levels = st.levels();
            st.inputs(now, levels);
        }
        self.drive_phases(now);
        true
    }

    /// Hand each motor the currents the circuit gives its windings (M28):
    /// `a + B·emf` from the solution of the present key, with each chopping
    /// 3-phase bridge output averaged over its PWM (the solutions with it
    /// on and off, weighted by the duty). Coils behind an A4988 that is on
    /// keep the driver's regulated current.
    fn apply_motor_networks(&mut self, now: f64) {
        let nw = self.windings.len();
        if nw == 0 {
            return;
        }
        let mut mech = std::mem::take(&mut self.mech);
        mech.clear();
        match &self.drives {
            Some(key) => mech.extend_from_slice(key),
            None => return,
        }
        let base = self.leg_base();
        let mut duties: Vec<(usize, f64)> = Vec::new();
        for part in &self.phase_bridges {
            let Some((out, _)) = self.phase_out.get(&part.id) else {
                continue;
            };
            for (k, o) in out.iter().enumerate() {
                let i = base + part.legs + k;
                mech[i] = match *o {
                    PhaseDrive::High => Drive::High,
                    PhaseDrive::Low => Drive::Low,
                    PhaseDrive::Float => Drive::Float,
                    PhaseDrive::Duty(d) => {
                        let f = d as f64 / 1000.0;
                        if duties.len() < MAX_DUTY_LEGS {
                            duties.push((i, f));
                        }
                        if f >= 0.5 {
                            Drive::High
                        } else {
                            Drive::Low
                        }
                    }
                };
            }
        }
        // Nothing new for the motors: the same key but for MCU pins whose
        // nets the windings do not reach (the network is reciprocal: a
        // pin the back-EMF does not move cannot move a winding current) —
        // say a PWM edge on a bridge input.
        if duties == self.duties_last && mech.len() == self.mech_last.len() {
            let sol = self.current.clone();
            let n_mcu = self.mcu.len();
            let same = mech
                .iter()
                .zip(&self.mech_last)
                .enumerate()
                .all(|(i, (x, y))| {
                    x == y
                        || (i < n_mcu && sol.as_ref().is_some_and(|s| !s.sens_node[self.mcu[i].1]))
                });
            if !same {
                self.mech_last.clear();
            }
        } else {
            self.mech_last.clear();
        }
        if self.mech_last.is_empty() || self.net_last.0.len() != nw {
            self.mech_last.clone_from(&mech);
            self.duties_last.clone_from(&duties);
            let mut a = vec![0.0; nw];
            let mut b = vec![0.0; nw * nw];
            for combo in 0..1usize << duties.len() {
                let mut w = 1.0;
                for (bit, &(i, f)) in duties.iter().enumerate() {
                    let on = combo >> bit & 1 == 1;
                    w *= if on { f } else { 1.0 - f };
                    mech[i] = if on { Drive::High } else { Drive::Low };
                }
                if w <= 0.0 {
                    continue;
                }
                let sol = self.solution_for(&mech);
                for (acc, c) in a.iter_mut().zip(&sol.coef_a) {
                    *acc += w * c;
                }
                for (acc, c) in b.iter_mut().zip(&sol.coef_b) {
                    *acc += w * c;
                }
            }
            self.net_last = (a, b);
        }
        let (a, b) = std::mem::take(&mut self.net_last);
        let pwm = !duties.is_empty();
        for part in &self.stepper_parts {
            let Some(m) = self.steppers.get_mut(&part.id) else {
                continue;
            };
            let mut target = [0.0; 2];
            let mut drive = [CoilDrive::Off; 2];
            for k in 0..2 {
                let j = part.inputs[k];
                // Behind a chopper that is on: its regulated current.
                let link = part.links[k].as_ref();
                let chopper = link.and_then(|l| {
                    self.drivers
                        .get(&l.driver)
                        .map(|d| (l.sign * d.out[l.bridge].0, d.out[l.bridge].1))
                });
                if let Some((t, d @ CoilDrive::Chopper { .. })) = chopper {
                    target[k] = t;
                    drive[k] = d;
                    continue;
                }
                // Else what the circuit gives the coil. An open coil lets
                // its current die away through the diodes, except on an
                // L298N whose enable is off (slow decay, so a PWM on the
                // enable averages, as in M21).
                let own = [part.inputs[0], part.inputs[1]];
                let bb = [b[j * nw + own[0]], b[j * nw + own[1]]];
                let open = b[j * nw + j].abs() < 1e-6;
                let l298n_on = link.is_some_and(|l| {
                    self.bridges
                        .get(&l.driver)
                        .is_some_and(|br| br.out[l.bridge].1 != CoilDrive::Off)
                });
                let tau = if open && !l298n_on {
                    crate::tier9::FREEWHEEL_TAU
                } else {
                    crate::tier9::COIL_TAU
                };
                target[k] = a[j] / STEPPER_RATED;
                drive[k] = CoilDrive::Network {
                    b: bb.map(|x| x / STEPPER_RATED),
                    tau,
                };
            }
            m.set_drive(now, target, drive);
        }
        for part in &self.bldc_parts {
            let Some(Device::Bldc(m)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            let ins = part.inputs;
            let na: [f64; 3] = std::array::from_fn(|k| a[ins[k]]);
            let nb: [[f64; 3]; 3] =
                std::array::from_fn(|k| std::array::from_fn(|j| b[ins[k] * nw + ins[j]]));
            m.set_network(now, na, nb, pwm);
        }
        self.net_last = (a, b);
        self.mech = mech;
    }

    /// Relay coils follow their input; the contacts follow the coil after
    /// the mechanical delay (see [`Relay`]).
    fn observe_relays(&mut self, now: f64, sol: &Solution) {
        for part in &self.relay_parts {
            let supply = sol.v[part.vcc] - sol.v[part.gnd];
            let vin = sol.v[part.inp] - sol.v[part.gnd];
            let drive = if part.active_low {
                vin < 1.5
            } else {
                vin > 2.0
            };
            if supply > 1.0 && supply < RELAY_PULL_IN && drive {
                self.warnings.insert(format!(
                    "{}: VCC is {supply:.1} V — the 5 V relay coil needs at least {RELAY_PULL_IN} V to pull in (connect VCC to 5V)",
                    part.id
                ));
            }
            if let Some(Device::Relay(r)) = self.devices.get_mut(&part.id) {
                r.set_coil(now, supply >= RELAY_PULL_IN && drive);
            }
        }
    }

    /// 74HC595s watch SHCP and STCP: bit-banged bits shift in on SHCP
    /// rising edges, the outputs take them on STCP rising edges.
    fn observe_shift_registers(&mut self, sol: &Solution) {
        let high = |n: usize| sol.v[n] > VDD / 2.0;
        // Every chip samples DS as it was before this edge (a chip chained
        // on Q7' takes the bit that left the one before it).
        for part in &self.shift_parts {
            let Some(Device::Shift(x)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            let powered = sol.v[part.vcc] - sol.v[part.gnd] >= HC595_VMIN;
            if !powered {
                *x = Hc595::default();
                continue;
            }
            x.powered = true;
            let (oe_float, mr_float) = (!sol.driven[part.oe], !sol.driven[part.mr]);
            if oe_float {
                self.warnings.insert(format!(
                    "{}: OE is not connected — the outputs are off (high impedance); tie OE to GND to enable them",
                    part.id
                ));
            }
            if mr_float {
                self.warnings.insert(format!(
                    "{}: MR is not connected — the register stays cleared; tie MR to VCC (it is active low)",
                    part.id
                ));
            }
            x.enabled = !oe_float && !high(part.oe);
            let mr = !mr_float && high(part.mr);
            x.pins(high(part.shcp), high(part.stcp), high(part.ds), mr);
        }
    }

    /// 74HC165s take D0–D7 while PL is low and shift on CP rising edges.
    fn observe_load_registers(&mut self, sol: &Solution) {
        let high = |n: usize| sol.driven[n] && sol.v[n] > VDD / 2.0;
        // An MCU pin is a connection, also before the firmware drives it.
        let open = |n: usize| !sol.driven[n] && !self.mcu.iter().any(|&(_, m)| m == n);
        // (Every chip samples DS as it was before this edge, as above.)
        for part in &self.load_parts {
            let Some(Device::Load(x)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            if sol.v[part.vcc] - sol.v[part.gnd] < HC165_VMIN {
                *x = Hc165::default();
                continue;
            }
            let floating: Vec<String> = (0..8)
                .filter(|&i| open(part.d[i]))
                .map(|i| format!("D{i}"))
                .collect();
            if !floating.is_empty() {
                self.warnings.insert(format!(
                    "{}: {} not connected — a CMOS input that floats reads anything; tie it to GND or VCC, and give a button a 10 kΩ pull-up or pull-down",
                    part.id,
                    floating.join(", ")
                ));
            }
            if open(part.ce) {
                self.warnings.insert(format!(
                    "{}: CE is not connected — the clock may be inhibited; tie CE (CLK INH) to GND",
                    part.id
                ));
            }
            if open(part.pl) {
                self.warnings.insert(format!(
                    "{}: PL is not connected — the register never loads its inputs; drive PL (SH/LD) from a GPIO: low loads, high shifts",
                    part.id
                ));
            }
            let mut inputs = 0;
            for (i, &n) in part.d.iter().enumerate() {
                inputs |= (high(n) as u8) << i;
            }
            let pl = !sol.driven[part.pl] || high(part.pl);
            let ce = !sol.driven[part.ce] || high(part.ce);
            x.pins(inputs, pl, high(part.cp), ce, high(part.ds));
        }
    }

    /// BMP280 and BME280 modules: SDO is the last bit of the I2C address,
    /// and a low CSB turns the chip to SPI.
    fn observe_baros(&mut self, sol: &Solution) {
        for part in &self.baro_parts {
            let Some(Device::Baro(b)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            if sol.v[part.vcc] - sol.v[part.gnd] < MODULE_VMIN {
                if b.spi || b.ctrl_meas != 0 {
                    b.power_cycle();
                }
                continue;
            }
            b.address = 0x76 | (sol.v[part.sdo] > VDD / 2.0) as u8;
            b.select(sol.v[part.csb] < 0.3 * VDD);
        }
    }

    /// TM1637 modules watch CLK and DIO; their warnings are the firmware's.
    fn observe_tm1637(&mut self, now: f64, sol: &Solution) {
        for part in &self.tm_parts {
            let Some(Device::Tm(x)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            if sol.v[part.vcc] - sol.v[part.gnd] < TM1637_VMIN {
                if x.bytes > 0 || x.ack {
                    **x = Tm1637::new();
                }
                continue;
            }
            x.keyed = part.keyed;
            if part.keyed {
                // (One key at a time: the first of several.)
                x.key = self
                    .pressed
                    .iter()
                    .filter_map(|p| p.split_once(':'))
                    .filter(|(id, _)| *id == part.id)
                    .filter_map(|(_, k)| k.parse().ok())
                    .min();
            }
            let high = |n: usize| sol.v[n] > VDD / 2.0;
            x.pins(now, high(part.clk), high(part.dio));
            if let Some(w) = x.warning.take() {
                self.warnings.insert(format!("{}: {w}", part.id));
            }
        }
    }

    /// PIR sensors notice their supply (the warm-up starts at power-up).
    fn observe_pirs(&mut self, now: f64, sol: &Solution) {
        for part in &self.pir_parts {
            let supply = sol.v[part.vcc] - sol.v[part.gnd];
            if supply > 1.0 && supply < PIR_VMIN {
                self.warnings.insert(format!(
                    "{}: VCC is {supply:.1} V — the HC-SR501 needs 4.5–20 V (connect VCC to 5V); it detects nothing",
                    part.id
                ));
            }
            if let Some(Device::Pir(x)) = self.devices.get_mut(&part.id) {
                x.power(now, supply >= PIR_VMIN);
            }
        }
    }

    /// A motion sensor drives its INT pin only while it has power.
    fn observe_imus(&mut self, sol: &Solution) {
        for part in &self.bus_parts {
            if let Some(Device::Imu(m)) = self.devices.get_mut(&part.id) {
                m.powered = sol.v[part.vcc] - sol.v[part.gnd] >= MODULE_VMIN;
            }
        }
    }

    /// Controlled processes move on by a tick; their sensor's voltage
    /// follows, which changes the circuit (M40).
    fn advance_processes(&mut self, time: Cycles, now: f64) {
        for k in 0..self.rig_parts.len() {
            let part = &self.rig_parts[k];
            let (Some(i), Some(Device::Process(x))) = (part.sensor, self.devices.get_mut(&part.id))
            else {
                continue;
            };
            if !x.advance(now) {
                continue;
            }
            let volts = x.volts();
            // (A quarter of the ADC's step.)
            if let Element::Sensor { v, .. } = self.elements[i] {
                if (v - volts).abs() < 2e-4 {
                    continue;
                }
            }
            self.integrate(time);
            if let Element::Sensor { v, .. } = &mut self.elements[i] {
                *v = volts;
            }
            self.cache.clear();
            self.drives = None;
        }
    }

    /// M40: load cell, gear motor, processes and robots take their inputs;
    /// current monitors their shunt.
    fn observe_rigs(&mut self, now: f64, sol: &Solution) {
        for part in &self.rig_parts {
            let rel = |n: usize| sol.v[n] - sol.v[part.gnd];
            let supply = rel(part.vcc);
            let powered = supply >= part.vmin;
            if supply > 1.0 && !powered {
                self.warnings.insert(format!(
                    "{}: VCC is {supply:.1} V — it needs {:.1} V or more (connect VCC to 5V)",
                    part.id, part.vmin
                ));
            }
            let lv: Vec<bool> = part.inputs.iter().map(|&n| rel(n) > 1.5).collect();
            match self.devices.get_mut(&part.id) {
                Some(Device::Scale(x)) => x.pins(now, powered, lv[0]),
                Some(Device::Gear(x)) => x.inputs(now, powered, lv[0], lv[1]),
                Some(Device::Process(x)) => {
                    x.inputs(now, powered, [lv[0], lv.get(1) == Some(&true)]);
                }
                Some(Device::Robot(x)) => {
                    let drive = [lv[0], lv[1], lv[2], lv[3]];
                    x.inputs(now, powered, drive, lv[4]);
                }
                _ => {}
            }
        }
        for part in &self.meter_parts {
            if let Some(Device::Meter(x)) = self.devices.get_mut(&part.id) {
                let bus = sol.v[part.minus] - sol.v[part.gnd];
                x.observe(now, sol.v[part.plus] - sol.v[part.minus], bus);
            }
        }
    }

    /// M21: step drivers and L298N bridges take their inputs, the steppers
    /// get the currents of the outputs their coils sit on, ESCs watch
    /// their signal and battery.
    fn observe_motors(&mut self, now: f64, sol: &Solution) {
        let v = |n: usize| sol.v[n];
        for part in &self.driver_parts {
            let Some(d) = self.drivers.get_mut(&part.id) else {
                continue;
            };
            let id = &part.id;
            let name = d.drv.name();
            let rel = |n: usize| v(n) - v(part.gnd);
            let vdd = rel(part.vdd);
            let vmot = rel(part.vmot);
            d.vmot = vmot;
            // The DRV8825 makes its logic supply from VMOT.
            let logic = if d.drv.drv8825 {
                vmot >= VMOT_MIN
            } else {
                vdd >= DRIVER_VDD_MIN
            };
            let vih = if d.drv.drv8825 { 2.2 } else { 0.7 * vdd };
            let high = |n: usize| rel(n) > vih;
            let step_v = rel(part.step);
            if logic && !d.drv.drv8825 && step_v > 0.3 * vdd && step_v < vih {
                self.warnings.insert(format!(
                    "{id}: STEP at {step_v:.1} V is not a valid high — with VDD at {vdd:.1} V the {name} needs {vih:.1} V (power VDD from 3V3 when the MCU's outputs are 3.3 V)"
                ));
            }
            let rst_float = !sol.driven[part.rst];
            if rst_float && logic {
                self.warnings.insert(format!(
                    "{id}: RST is not connected — it floats and holds the {name} in reset (no steps); connect RST to SLP (or to VDD)"
                ));
            }
            let reset = rst_float || !high(part.rst);
            let asleep = !high(part.slp);
            let active = logic && !reset && !asleep;
            if !logic {
                d.drv.home();
            }
            let ms = part.ms.map(high);
            let stepped = d.drv.pins(now, high(part.step), high(part.dir), ms, active);
            if let Some(w) = d.drv.warning.take() {
                self.warnings.insert(format!("{id}: {w}"));
            }
            if reset {
                d.drv.home();
            }
            let disabled = high(part.en);
            let powered = vmot >= VMOT_MIN;
            if stepped && !powered {
                self.warnings.insert(format!(
                    "{id}: VMOT is {vmot:.1} V — the {name} needs an 8–35 V motor supply on VMOT (connect a 12 V supply's + to VMOT and its − to GND); the motor does not move"
                ));
            }
            if vmot > if d.drv.drv8825 { 45.0 } else { 35.0 } {
                self.warnings.insert(format!(
                    "{id}: VMOT is {vmot:.1} V, more than the {name}'s maximum"
                ));
            }
            d.state = if !logic {
                if d.drv.drv8825 {
                    "no-vmot"
                } else {
                    "no-vdd"
                }
            } else if reset {
                "reset"
            } else if asleep {
                "sleep"
            } else if disabled {
                "disabled"
            } else if !powered {
                "no-vmot"
            } else {
                "on"
            };
            d.out = if d.state == "on" {
                let c = d.drv.currents();
                [0, 1].map(|k| (c[k] * part.current, CoilDrive::Chopper { vmot }))
            } else {
                [(0.0, CoilDrive::Off); 2]
            };
            // The outputs: each bridge drives its coil one way, VMOT on one
            // side and GND on the other (the chopper's PWM is not modelled;
            // the coil is a current source of the regulated current).
            for k in 0..2 {
                let (a, b) = if d.state != "on" {
                    (Drive::Float, Drive::Float)
                } else if d.out[k].0 >= 0.0 {
                    (Drive::High, Drive::Low)
                } else {
                    (Drive::Low, Drive::High)
                };
                self.legs[part.legs + 2 * k] = a;
                self.legs[part.legs + 2 * k + 1] = b;
            }
        }
        for part in &self.bridge_parts {
            let Some(b) = self.bridges.get_mut(&part.id) else {
                continue;
            };
            let rel = |n: usize| v(n) - v(part.gnd);
            let vs = rel(part.vs);
            // The on-board 78M05 makes 5 V from 7 V up; else 5V is an input.
            b.powered = vs >= 7.0 || rel(part.v5) >= 4.5;
            let high = |n: usize| rel(n) > 2.3;
            let mut out = [(0.0, CoilDrive::Off); 2];
            for (k, o) in out.iter_mut().enumerate() {
                if part.jumpers && self.mcu.iter().any(|&(_, n)| n == part.en[k]) {
                    self.warnings.insert(format!(
                        "{}: the {} jumper is on, so the {} pin is ignored (the bridge is always enabled) — set jumpers off to use it for PWM",
                        part.id,
                        ["ENA", "ENB"][k],
                        ["ENA", "ENB"][k]
                    ));
                }
                let en = part.jumpers || high(part.en[k]);
                let (in1, in2) = (high(part.inp[2 * k]), high(part.inp[2 * k + 1]));
                if b.powered {
                    *o = l298n_bridge(in1, in2, en, vs);
                }
                // The output switches: each output to 12V or GND by its
                // input while enabled, both off otherwise.
                let on = b.powered && en && vs >= 4.5;
                let leg = |x: bool| match (on, x) {
                    (false, _) => Drive::Float,
                    (true, true) => Drive::High,
                    (true, false) => Drive::Low,
                };
                self.legs[part.legs + 2 * k] = leg(in1);
                self.legs[part.legs + 2 * k + 1] = leg(in2);
            }
            // Averaged for the display.
            for k in 0..2 {
                b.acc[k] += b.out[k].0 * (now - b.since).max(0.0);
            }
            b.since = now;
            b.out = out;
        }
        // A coil behind an A4988 that is on is a current source (its
        // regulated current); every other winding is R + back-EMF. The
        // motors themselves are driven once the circuit has settled
        // (`apply_motor_networks`).
        for part in &self.stepper_parts {
            for k in 0..2 {
                let chopper = part.links[k].as_ref().is_some_and(|l| {
                    self.drivers
                        .get(&l.driver)
                        .is_some_and(|d| matches!(d.out[l.bridge].1, CoilDrive::Chopper { .. }))
                });
                self.winding_cs[part.inputs[k]] = chopper;
            }
            if let Some(m) = self.steppers.get_mut(&part.id) {
                stepper_warnings(&part.id, m, &mut self.warnings);
            }
        }
        for part in &self.phase_bridges {
            let rel = |n: usize| v(n) - v(part.gnd);
            let high = |n: usize| rel(n) > 2.0;
            let Some(st) = self.phase_state.get_mut(&part.id) else {
                continue;
            };
            st.supply = rel(part.pvdd);
            let levels = std::array::from_fn(|k| (high(part.inh[k]), high(part.inl[k])));
            let shoot = st.inputs(now, levels);
            shoot_through_warnings(&part.id, shoot, &mut self.warnings);
        }
        for part in &self.bldc_parts {
            if let Some(Device::Bldc(b)) = self.devices.get_mut(&part.id) {
                b.powered = v(part.vcc) - v(part.gnd) >= HALL_VMIN;
            }
        }
        self.drive_phases(now);
        for part in &self.bldc_parts {
            let Some(Device::Bldc(b)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            hall_pull_ups(part, b, now, sol, &self.mcu, &mut self.warnings);
            bldc_warnings(&part.id, b, &mut self.warnings);
        }
        for part in &self.esc_parts {
            let Some((e, last)) = self.escs.get_mut(&part.id) else {
                continue;
            };
            e.power(now, v(part.bat) - v(part.gnd));
            let high = v(part.sig) - v(part.gnd) > 1.5;
            if last.is_some() && *last != Some(high) {
                e.edge(now, high);
            }
            *last = Some(high);
            if let Some(w) = e.warning.take() {
                self.warnings.insert(format!("{}: {w}", part.id));
            }
        }
    }

    /// NeoPixels pass what went past their own LEDs to the part on their
    /// DOUT, down the chain.
    fn forward_pixels(&mut self, id: &str) {
        let mut queue = vec![id.to_string()];
        let mut seen: BTreeSet<String> = queue.iter().cloned().collect();
        while let Some(id) = queue.pop() {
            let bits = match self.devices.get_mut(&id) {
                Some(Device::Pixels(n)) if !n.spill.is_empty() => std::mem::take(&mut n.spill),
                _ => continue,
            };
            let Some(&(_, _, dout)) = self.pixel_parts.iter().find(|p| p.0 == id) else {
                continue;
            };
            let next: Vec<String> = self
                .pixel_parts
                .iter()
                .filter(|p| p.1 == dout && !seen.contains(&p.0))
                .map(|p| p.0.clone())
                .collect();
            for next in next {
                let powered = self.wire_parts.iter().any(|w| {
                    w.id == next && self.node_voltage(w.vcc) - self.node_voltage(w.gnd) >= w.vmin
                });
                if let (true, Some(Device::Pixels(m))) = (powered, self.devices.get_mut(&next)) {
                    m.receive(bits.clone());
                    seen.insert(next.clone());
                    queue.push(next);
                }
            }
        }
    }

    /// UART modules notice their supply (and, at power-up, EN). Returns
    /// whether one powered up or down.
    fn observe_uart_parts(&mut self, sol: &Solution) -> bool {
        let mut changed = false;
        for part in &self.uart_parts {
            let on = sol.v[part.vcc] - sol.v[part.gnd] >= HC05_VMIN;
            let en = sol.v[part.en] - sol.v[part.gnd] > 2.0;
            if let Some(Device::Bluetooth(b)) = self.devices.get_mut(&part.id) {
                changed |= b.powered != on;
                b.power(on, en);
            }
        }
        changed
    }

    /// Where each UART module's RXD and TXD go (MCU pins on those nets).
    pub fn uart_links(&self) -> Vec<UartLink> {
        let on = |node: usize| -> Vec<(u8, u8)> {
            self.mcu
                .iter()
                .filter(|&&(_, n)| n == node)
                .map(|&(p, _)| p)
                .collect()
        };
        self.uart_parts
            .iter()
            .map(|u| UartLink {
                id: u.id.clone(),
                rxd: on(u.rxd),
                txd: on(u.txd),
            })
            .collect()
    }

    /// Contact changes of relay `id` so far (bounces included).
    pub fn relay_clicks(&self, id: &str) -> u32 {
        match self.devices.get(id) {
            Some(Device::Relay(r)) => r.clicks,
            _ => 0,
        }
    }

    /// The HC-05 module of part `id`.
    pub fn hc05(&mut self, id: &str) -> Option<&mut Hc05> {
        match self.devices.get_mut(id) {
            Some(Device::Bluetooth(b)) => Some(b),
            _ => None,
        }
    }

    /// Close the display frame at `time`; `seconds` is its simulated length.
    pub fn end_frame(&mut self, time: Cycles, seconds: f64) -> Vec<PartVisual> {
        self.integrate(time);
        self.refresh(time);
        let mut spilled = Vec::new();
        let span = time.saturating_sub(self.frame_start) as f64;
        let cur = self.current.clone();
        let mut out = Vec::new();
        for (i, slot) in self.visuals.iter_mut().enumerate() {
            // Without elapsed time, show the present state.
            let now: Vec<f64> = cur
                .as_ref()
                .map_or(vec![0.0; slot.channels], |s| s.level[i].clone());
            let avg: Vec<f64> = if span > 0.0 {
                slot.acc
                    .iter()
                    .map(|a| (a / span).clamp(0.0, 1.0))
                    .collect()
            } else {
                now
            };
            let mut v = PartVisual {
                id: slot.id.clone(),
                ..Default::default()
            };
            match slot.kind {
                VisualKind::Led => {
                    v.brightness = avg;
                    v.overcurrent = slot.overcurrent;
                }
                VisualKind::BuzzerActive => v.on = avg.first().copied(),
                VisualKind::BuzzerPassive => {
                    v.on = avg.first().copied();
                    // Periods between the first and last rising edge.
                    let between = slot.last_rise.saturating_sub(slot.first_rise) as f64;
                    if seconds > 0.0 && span > 0.0 && slot.rises > 1 && between > 0.0 {
                        v.freq = Some((slot.rises - 1) as f64 / (between * seconds / span));
                    }
                }
                VisualKind::Switch => v.pressed = self.pressed.contains(&slot.id),
                VisualKind::Servo => {
                    let powered = avg.get(1).copied().unwrap_or(0.0) > 0.5;
                    // Pulse width → angle: 0.5 ms = 0°, 1.5 ms = 90°, 2.5 ms = 180°.
                    if let (Some(p), true) = (slot.pulse, seconds > 0.0 && span > 0.0) {
                        let width = p as f64 * seconds / span;
                        if (0.0003..0.003).contains(&width) {
                            slot.target = ((width - 0.0005) / 0.002 * 180.0).clamp(0.0, 180.0);
                        }
                    }
                    if powered {
                        // About 0.1 s per 60° (SG90 class).
                        let step = 600.0 * seconds;
                        slot.angle += (slot.target - slot.angle).clamp(-step, step);
                    }
                    v.angle = Some(slot.angle);
                    v.unpowered = !powered;
                }
                VisualKind::Motor => {
                    let powered = avg.get(2).copied().unwrap_or(0.0) > 0.5;
                    let duty = avg[0] - avg[1];
                    let target = if powered { duty * MOTOR_MAX_RPM } else { 0.0 };
                    // First-order response, time constant 0.15 s.
                    slot.rpm = target + (slot.rpm - target) * (-seconds / 0.15).exp();
                    slot.angle = (slot.angle + slot.rpm / 60.0 * 360.0 * seconds).rem_euclid(360.0);
                    v.rpm = Some(slot.rpm);
                    v.angle = Some(slot.angle);
                    v.unpowered = !powered;
                }
                VisualKind::Stepper => {
                    if std::mem::take(&mut slot.stalled) {
                        self.warnings.insert(format!(
                            "{}: steps faster than the motor can follow (< 0.8 ms per half step) — it stalls",
                            slot.id
                        ));
                    }
                    v.unpowered = avg.get(4).copied().unwrap_or(0.0) < 0.5;
                    v.brightness = avg[..4].to_vec();
                    v.angle = Some(slot.angle);
                }
                VisualKind::Motion => {
                    let now = self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2;
                    if let Some(m) = self.steppers.get_mut(&slot.id) {
                        m.advance(now);
                        stepper_warnings(&slot.id, m, &mut self.warnings);
                        // Speed over the frame (prev_angle holds the rotor
                        // angle at the last frame).
                        if seconds > 0.0 && span > 0.0 {
                            slot.rpm =
                                (m.theta - slot.prev_angle) / std::f64::consts::TAU / seconds
                                    * 60.0;
                        }
                        slot.prev_angle = m.theta;
                        v.angle = Some(m.degrees());
                        v.rpm = Some(slot.rpm);
                        v.motor = Some(MotorView {
                            steps: (m.steps() * 100.0).round() / 100.0,
                            lost: m.lost(),
                            coils: m.current.to_vec(),
                            stalled: m.stalled(now),
                            ..Default::default()
                        });
                    } else if let Some(d) = self.drivers.get(&slot.id) {
                        v.unpowered = matches!(d.state, "no-vmot" | "no-vdd");
                        v.text = Some(format!("1/{}", d.drv.div));
                        v.motor = Some(MotorView {
                            steps: d.drv.steps as f64,
                            coils: d.out.iter().map(|o| o.0).collect(),
                            state: d.state.into(),
                            micro: d.drv.div,
                            ..Default::default()
                        });
                    } else if let Some(b) = self.bridges.get_mut(&slot.id) {
                        for k in 0..2 {
                            b.acc[k] += b.out[k].0 * (now - b.since).max(0.0);
                        }
                        b.since = now;
                        let len = now - b.frame_start;
                        let coils = (0..2)
                            .map(|k| {
                                if len > 0.0 {
                                    b.acc[k] / len
                                } else {
                                    b.out[k].0
                                }
                            })
                            .collect();
                        b.acc = [0.0; 2];
                        b.frame_start = now;
                        v.unpowered = !b.powered;
                        v.motor = Some(MotorView {
                            coils,
                            state: if b.powered { "on" } else { "no-power" }.into(),
                            ..Default::default()
                        });
                    } else if let Some(Device::Bldc(b)) = self.devices.get_mut(&slot.id) {
                        b.advance(now);
                        bldc_warnings(&slot.id, b, &mut self.warnings);
                        let part = self.bldc_parts.iter().find(|p| p.id == slot.id);
                        if let (Some(part), Some(sol)) = (part, &cur) {
                            hall_pull_ups(part, b, now, sol, &self.mcu, &mut self.warnings);
                        }
                        v.angle = Some(b.degrees());
                        v.rpm = Some(b.rpm());
                        let on = b.powered || b.sensorless;
                        v.unpowered = !on;
                        let h = b.hall();
                        if !b.sensorless {
                            v.text = Some(format!("{}{}{}", h & 1, h >> 1 & 1, h >> 2 & 1));
                        }
                        v.motor = Some(MotorView {
                            coils: b.current.iter().map(|i| i / 6.0).collect(),
                            stalled: b.stalled,
                            state: if on { "on" } else { "off" }.into(),
                            ..Default::default()
                        });
                    } else if let Some((out, supply)) = self.phase_out.get(&slot.id) {
                        v.unpowered = *supply < PHASE_BRIDGE_VMIN;
                        let (duty, shoot) = match self.phase_state.get_mut(&slot.id) {
                            Some(st) => {
                                let levels = st.levels();
                                let sh = st.inputs(now, levels);
                                shoot_through_warnings(&slot.id, sh, &mut self.warnings);
                                st.end_frame(now)
                            }
                            None => (Vec::new(), false),
                        };
                        v.motor = Some(MotorView {
                            coils: out
                                .iter()
                                .map(|d| match d {
                                    PhaseDrive::High => 1.0,
                                    PhaseDrive::Low => -1.0,
                                    PhaseDrive::Float => 0.0,
                                    // Chopped: the switched (high) side.
                                    PhaseDrive::Duty(_) => 1.0,
                                })
                                .collect(),
                            state: if v.unpowered { "no-power" } else { "on" }.into(),
                            duty,
                            shoot_through: shoot,
                            ..Default::default()
                        });
                    } else if let Some((e, _)) = self.escs.get_mut(&slot.id) {
                        e.advance(now);
                        if let Some(w) = e.warning.take() {
                            self.warnings.insert(format!("{}: {w}", slot.id));
                        }
                        v.angle = Some(e.angle);
                        v.rpm = Some(e.rpm);
                        v.unpowered = e.state == EscState::Off;
                        v.motor = Some(MotorView {
                            state: e.state.name().into(),
                            throttle: e.throttle,
                            beeps: e.beeps,
                            stalled: e.state == EscState::Armed
                                && e.throttle > 0.05
                                && e.load >= 0.95,
                            ..Default::default()
                        });
                    }
                }
                VisualKind::Sensor => {
                    v.unpowered = avg.first().copied().unwrap_or(0.0) < 0.5;
                    let powered_now = cur
                        .as_ref()
                        .is_some_and(|s| s.level[i].first() > Some(&0.5));
                    match self.devices.get_mut(&slot.id) {
                        Some(Device::Oled(o)) => {
                            // Without power the controller forgets everything.
                            if !powered_now {
                                **o = Ssd1306::new(o.address);
                            }
                            if o.lit() {
                                v.screen = Some(crate::devices::base64(&o.screen()));
                            }
                        }
                        Some(Device::Rtc(r)) => {
                            let t =
                                self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2;
                            v.text = Some(r.display(t));
                        }
                        Some(Device::Aht(a)) if !powered_now => *a = Aht20::new(a.temp, a.humidity),
                        Some(Device::Imu(m)) if !powered_now && !m.asleep() => {
                            let mut fresh = Mpu6050::new(m.address);
                            (fresh.roll, fresh.pitch) = (m.roll, m.pitch);
                            (fresh.gyro, fresh.temp) = (m.gyro, m.temp);
                            **m = fresh;
                        }
                        Some(Device::Tft(t)) => {
                            v.tft = Some(TftView {
                                width: t.cfg.panel_w,
                                height: t.cfg.panel_h,
                                version: t.frame_version(),
                                lit: t.lit() && powered_now,
                                backlight: avg.get(1).copied().unwrap_or(0.0),
                                sleeping: t.sleeping,
                                display_on: t.display_on,
                                inverted: t.inverted,
                                madctl: t.madctl,
                                colmod: t.colmod,
                            });
                        }
                        Some(Device::Matrix(m)) => {
                            v.matrix = Some(MatrixView {
                                rows: (0..m.count).flat_map(|i| m.rows(i)).collect(),
                                intensity: (0..m.count).map(|i| m.intensity(i)).collect(),
                            });
                        }
                        Some(Device::Ir(r)) => {
                            v.text = r.last.map(|(cmd, repeat)| {
                                format!("0x{cmd:02X}{}", if repeat { " ⟳" } else { "" })
                            });
                            v.on = Some(if r.low || r.next().is_some() {
                                1.0
                            } else {
                                0.0
                            });
                        }
                        Some(Device::Lcd(l)) => {
                            if !powered_now {
                                **l = CharLcd::new(l.address);
                            }
                            v.lcd = Some(LcdView {
                                rows: l.rows(),
                                cgram: l.cgram.to_vec(),
                                backlight: powered_now && l.backlight(),
                                cursor: l.cursor_at(),
                                blink: l.blink,
                            });
                        }
                        Some(Device::Thermo(d)) => v.text = Some(d.rom_text()),
                        Some(Device::Amp(a)) => {
                            let t =
                                self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2;
                            let h = a.end_frame(t);
                            v.on = Some((h.volts > 0.005) as u8 as f64);
                            v.value = Some(h.volts);
                            v.freq = h.freq;
                            v.text = h.clipped.then(|| "clipped".into());
                        }
                        Some(Device::Mic(m)) => {
                            let t =
                                self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2;
                            if !powered_now {
                                m.power_off();
                            }
                            v.on = Some(m.runs(t) as u8 as f64);
                        }
                        Some(Device::UsbPc(pc)) => {
                            let now =
                                self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2;
                            v.text = Some(pc.info(now).state.into());
                        }
                        Some(Device::UsbKeyboard(k)) => {
                            let ready = powered_now && k.configured();
                            v.text = Some(if ready { "ready" } else { "off" }.into());
                            v.value = Some(f64::from(k.leds));
                        }
                        Some(Device::Relay(r)) => {
                            // The module's LED shows the coil.
                            v.on = Some(if r.coil && powered_now { 1.0 } else { 0.0 });
                            v.closed = Some(r.closed);
                        }
                        Some(Device::Bluetooth(b)) => {
                            v.text = Some(
                                if !b.powered {
                                    "off"
                                } else if b.at_mode {
                                    "at"
                                } else if b.connected {
                                    "connected"
                                } else {
                                    "waiting"
                                }
                                .into(),
                            );
                        }
                        Some(Device::Encoder(e)) => {
                            v.angle = Some((e.position.rem_euclid(20) * 18) as f64)
                        }
                        Some(Device::Pixels(n)) => {
                            if powered_now {
                                n.settle(
                                    self.clock.1
                                        + (time as f64 - self.clock.0 as f64) / self.clock.2,
                                );
                            } else {
                                *n = NeoPixel::new(n.leds.len());
                            }
                            if !n.spill.is_empty() {
                                spilled.push(slot.id.clone());
                            }
                            v.leds = n.leds.clone();
                        }
                        Some(Device::Shift(x)) => {
                            v.register = Some(ShiftView {
                                shift: x.shift,
                                latch: x.latch,
                                enabled: x.enabled,
                            });
                        }
                        Some(Device::Load(x)) => {
                            v.register = Some(ShiftView {
                                shift: x.shift,
                                latch: x.inputs,
                                enabled: !x.loading && x.enabled,
                            });
                        }
                        Some(Device::Tm(x)) => {
                            v.digits = Some(DigitsView {
                                segments: x.ram[..if x.keyed { 6 } else { 4 }].to_vec(),
                                brightness: x.brightness(),
                                on: powered_now && x.on(),
                            });
                        }
                        Some(Device::Pir(x)) => {
                            let t =
                                self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2;
                            x.advance(t);
                            v.on = Some(if x.out { 1.0 } else { 0.0 });
                            v.text = Some(
                                if !x.powered() {
                                    "off"
                                } else if x.out {
                                    "high"
                                } else if x.warming(t) {
                                    "warmup"
                                } else if x.blocked(t) {
                                    "block"
                                } else {
                                    "ready"
                                }
                                .into(),
                            );
                        }
                        Some(Device::Light(l)) => {
                            if !powered_now {
                                *l = Bh1750::new(l.address, l.lux);
                            }
                        }
                        Some(Device::Meter(m)) => {
                            let t =
                                self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2;
                            m.settle(t);
                            v.value = Some((m.milliamps() * 10.0).round() / 10.0);
                            v.text = Some(format!("{:.2} V", m.bus));
                        }
                        Some(Device::Eeprom(e)) => {
                            if !powered_now {
                                e.power_cycle();
                            }
                            v.value = Some(f64::from(e.writes));
                        }
                        Some(Device::Pwm(x)) => {
                            if !powered_now {
                                **x = Pca9685::new(x.address);
                            }
                            v.brightness = (0..16)
                                .map(|ch| x.pulse_us(ch) / (x.period() * 1e6))
                                .collect();
                            v.text = Some(if x.asleep() {
                                "sleep".into()
                            } else {
                                format!("{:.0} Hz", 1.0 / x.period())
                            });
                        }
                        Some(Device::Scale(x)) => v.value = Some(x.grams),
                        Some(Device::Gear(m)) => {
                            let t =
                                self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2;
                            m.advance(t);
                            v.rpm = Some(m.rpm());
                            v.angle = Some(m.wheel.theta.to_degrees().rem_euclid(360.0));
                        }
                        Some(Device::Process(x)) => {
                            v.unpowered = !x.powered;
                            v.value = Some((x.value * 10.0).round() / 10.0);
                            v.brightness = x.duty.to_vec();
                        }
                        Some(Device::Robot(r)) => {
                            let t =
                                self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2;
                            r.advance(t);
                            v.robot = Some(RobotView {
                                x: r.x,
                                y: r.y,
                                heading: r.heading,
                                line: r.line,
                                range: (r.range() * 10.0).round() / 10.0,
                                hit: r.hit,
                            });
                        }
                        Some(Device::Baro(b)) => {
                            // Without its supply it forgets everything but
                            // its address and what it measures.
                            if !powered_now {
                                b.power_cycle();
                            }
                            v.text = Some(
                                match b.ctrl_meas & 3 {
                                    0 => "sleep",
                                    3 => "normal",
                                    _ => "forced",
                                }
                                .into(),
                            );
                        }
                        Some(Device::Rfid(r)) => {
                            r.advance(
                                self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2,
                            );
                            v.on = Some(if r.field { 1.0 } else { 0.0 });
                            v.text = Some(r.card_state().into());
                        }
                        Some(Device::Tc(x)) => {
                            // The word the next read gives, in hex.
                            let t =
                                self.clock.1 + (time as f64 - self.clock.0 as f64) / self.clock.2;
                            if x.powered {
                                let digits = x.chip.bits() as usize / 4;
                                v.text = Some(format!("{:0digits$X}", x.word(t)));
                            }
                        }
                        Some(Device::Can(c)) => {
                            v.text = Some(c.display());
                            v.on = Some(if c.int_active() { 1.0 } else { 0.0 });
                        }
                        Some(Device::Sd(sd)) => {
                            if !powered_now {
                                sd.power_cycle();
                            }
                            // The activity LED.
                            let busy = sd.reads + sd.writes > 0;
                            v.on = Some(if busy { 1.0 } else { 0.0 });
                            sd.reads = 0;
                            sd.writes = 0;
                            v.generation = Some(sd.generation);
                        }
                        _ => {}
                    }
                }
            }
            slot.acc.iter_mut().for_each(|a| *a = 0.0);
            // The next frame starts in the present operating point.
            slot.overcurrent = cur.as_ref().is_some_and(|s| s.over[i]);
            slot.rises = 0;
            out.push(v);
        }
        self.frame_start = time;
        if !spilled.is_empty() {
            for id in spilled {
                self.forward_pixels(&id);
            }
            // The chained parts show what they took now, not next frame.
            for v in &mut out {
                if let Some(Device::Pixels(n)) = self.devices.get(&v.id) {
                    v.leds = n.leds.clone();
                }
            }
        }
        out
    }

    /// Single-wire devices watch their data line: a DHT notices the host's
    /// start signal, a NeoPixel chain decodes pulses.
    fn observe_lines(&mut self, now: f64, sol: &Solution) {
        let mut latched = Vec::new();
        for part in &self.wire_parts {
            let powered = sol.v[part.vcc] - sol.v[part.gnd] >= part.vmin;
            let high = sol.v[part.data] > VDD / 2.0;
            let last = self.line_levels.insert(part.id.clone(), high);
            // The first level seen is a state, not an edge.
            if last.is_none() || last == Some(high) || !powered {
                continue;
            }
            match self.devices.get_mut(&part.id) {
                Some(Device::Dht(d)) => {
                    d.observe(now, high);
                    if let Some(w) = d.short_start.take() {
                        let need = if d.dht22 {
                            "1 ms (DHT22)"
                        } else {
                            "18 ms (DHT11)"
                        };
                        self.warnings.insert(format!(
                            "{}: start signal held low {:.2} ms — the sensor needs at least {need}",
                            part.id,
                            w * 1e3
                        ));
                    }
                }
                Some(Device::Sonar(x)) => {
                    x.trig(now, high);
                    if let Some(w) = x.short_trigger.take() {
                        self.warnings.insert(format!(
                            "{}: TRIG pulse of {:.1} µs is shorter than the 10 µs the sensor needs",
                            part.id,
                            w * 1e6
                        ));
                    }
                }
                Some(Device::Thermo(d)) => {
                    // Its own pulls are not the host's slots.
                    if !d.pulling {
                        d.observe(now, high);
                    }
                }
                Some(Device::Pixels(n)) => {
                    n.edge(now, high);
                    if let Some(w) = n.bad_pulse.take() {
                        self.warnings.insert(format!(
                            "{}: a {w:.2} µs high pulse is neither a 0 (0.4 µs) nor a 1 (0.8 µs) — check the timer period and duty values",
                            part.id
                        ));
                    }
                    if !n.spill.is_empty() {
                        latched.push(part.id.clone());
                    }
                }
                _ => {}
            }
        }
        for id in latched {
            self.forward_pixels(&id);
        }
    }

    /// TFT displays (M35) watch their supply, RESET and (bit-banged) serial
    /// lines.
    fn observe_tfts(&mut self, now: f64, sol: &Solution) {
        for part in &self.tft_parts {
            let Some(Device::Tft(t)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            let high = |n: usize| sol.v[n] > VDD / 2.0;
            if sol.v[part.vcc] - sol.v[part.gnd] < TFT_VMIN {
                // Without power the controller forgets everything.
                if t.powered {
                    **t = Tft::new(t.cfg);
                }
                continue;
            }
            if !t.powered {
                t.power_on(now);
            }
            // Wired to nothing that drives it (an MCU pin counts even while
            // it is still an input).
            let open = |n: usize| !sol.driven[n] && !self.mcu.iter().any(|&(_, m)| m == n);
            if open(part.res) {
                self.warnings.insert(format!(
                    "{}: RESET is not connected — the controller stays in reset; connect it to a GPIO (or to 3V3)",
                    part.id
                ));
            }
            if open(part.led) {
                self.warnings.insert(format!(
                    "{}: LED (backlight) is not connected — the screen stays dark; connect it to 3V3 or a GPIO",
                    part.id
                ));
            }
            t.reset_pin(now, !high(part.res));
            t.pins(
                now,
                high(part.sck),
                high(part.cs),
                high(part.mosi),
                high(part.dc),
            );
            if let Some(w) = t.warning.take() {
                self.warnings.insert(format!("{}: {w}", part.id));
            }
        }
    }

    /// Thermocouple modules power up and down, and watch CS (and SCK, for
    /// bit-banged reads).
    fn observe_thermocouples(&mut self, now: f64, sol: &Solution) {
        for part in &self.tc_parts {
            let Some(Device::Tc(t)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            t.power(now, sol.v[part.vcc] - sol.v[part.gnd] >= TC_VMIN);
            let high = |n: usize| sol.v[n] > VDD / 2.0;
            t.pins(now, high(part.sck), high(part.cs));
            if let Some(w) = t.warning.take() {
                self.warnings.insert(format!("{}: {w}", part.id));
            }
        }
    }

    /// Hardware SPI on SCK `sck` into the thermocouple modules selected by
    /// a low CS (they have no data input): what those whose SO is on
    /// `miso` return, and who they are.
    fn spi_thermocouples(&mut self, sck: (u8, u8), miso: Option<(u8, u8)>) -> (u8, Vec<String>) {
        let (mut reply, mut drivers) = (0xFF, Vec::new());
        let Some(kn) = self.mcu_node(sck) else {
            return (reply, drivers);
        };
        let miso_n = miso.and_then(|p| self.mcu_node(p));
        let (hz, cpol, cpha) = self
            .spi_clocks
            .get(&sck)
            .copied()
            .unwrap_or((1e6, false, false));
        for i in 0..self.tc_parts.len() {
            let part = self.tc_parts[i].clone();
            let v = |n: usize| self.node_voltage(n);
            if part.sck != kn || v(part.vcc) - v(part.gnd) < TC_VMIN || v(part.cs) >= 0.3 * VDD {
                continue;
            }
            let Some(Device::Tc(t)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            let r = t.exchange(hz, cpol, cpha);
            if let Some(w) = t.warning.take() {
                self.warnings.insert(format!("{}: {w}", part.id));
            }
            if miso_n == Some(part.so) {
                reply &= r;
                drivers.push(part.id);
            }
        }
        (reply, drivers)
    }

    /// The SCK rate and mode of the hardware SPI on `sck` (before its bytes).
    pub fn spi_clock(&mut self, sck: (u8, u8), hz: f64, cpol: bool, cpha: bool) {
        self.spi_clocks.insert(sck, (hz, cpol, cpha));
    }

    /// One byte of a receive-only SPI master (RXONLY: SCK and MISO, MOSI
    /// not driven): the thermocouple modules and 74HC165s take part.
    pub fn spi_rx(&mut self, time: Cycles, sck: (u8, u8), miso: Option<(u8, u8)>) -> u8 {
        let (mut reply, mut drivers) = self.spi_thermocouples(sck, miso);
        if let Some(sent) = self.spi_load_registers(sck, None, miso) {
            if let Some((r, id)) = sent {
                reply &= r;
                drivers.push(id);
            }
            self.settle(time);
        }
        if drivers.len() > 1 {
            self.warnings.insert(format!(
                "SPI: {} are selected at once and both drive MISO",
                drivers.join(" and ")
            ));
        }
        reply
    }

    /// LED matrix drivers watch CLK and CS: bit-banged frames shift in on
    /// CLK rising edges, and every frame (SPI too) is taken when CS rises.
    fn observe_matrices(&mut self, sol: &Solution) {
        for part in &self.matrix_parts {
            let Some(Device::Matrix(m)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            if sol.v[part.vcc] - sol.v[part.gnd] < part.vmin {
                if m.latches > 0 || m.regs != [[0; 16]; 4] {
                    *m = Max7219::new(m.count);
                }
                continue;
            }
            let high = |n: usize| sol.v[n] > VDD / 2.0;
            m.pins(high(part.clk), high(part.cs), high(part.din));
        }
    }

    /// MFRC522 modules (M35): supply, NRSTPD and the end of an SPI frame
    /// (SDA/NSS high).
    fn observe_rfid(&mut self, sol: &Solution) {
        for part in &self.spi_parts {
            let Some(Device::Rfid(r)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            let supply = sol.v[part.vcc] - sol.v[part.gnd];
            let high = |n: usize| sol.v[n] - sol.v[part.gnd] > 0.5 * supply.max(0.0);
            let rst = part.res.is_some_and(high);
            r.pins(supply >= part.vmin, rst, sol.v[part.cs] >= 0.3 * VDD);
            if supply > crate::rc522::VMAX {
                self.warnings.insert(format!(
                    "{}: the MFRC522 runs on 3.3 V (2.5–3.6 V) — {supply:.1} V on 3.3V can damage it",
                    part.id
                ));
            }
        }
    }

    /// When a device next changes a line by itself (a DHT's reply), in
    /// core cycles.
    pub fn next_event(&self) -> Option<Cycles> {
        let (c, s, hz) = self.clock;
        let now = self.seconds_at(self.updated_at);
        self.dev_outputs
            .iter()
            .map(|(id, _, _)| id)
            .chain(self.relay_parts.iter().map(|r| &r.id))
            // Processes have no logic outputs, but run by themselves.
            .chain(
                self.rig_parts
                    .iter()
                    .filter(|r| r.sensor.is_some())
                    .map(|r| &r.id),
            )
            .filter_map(|id| self.devices.get(id).and_then(|d| d.next_change(now)))
            .chain(self.phase_state.values().filter_map(|b| b.next_change()))
            .chain(self.can_next())
            .chain(self.bounces.front().map(|b| b.0))
            .map(|t| c + ((t - s) * hz).ceil().max(0.0) as Cycles)
            // A probed net that a turning motor's back-EMF moves.
            .chain(
                self.emf_probe_live
                    .then(|| self.x_time + (EMF_PROBE_INTERVAL * hz).ceil() as Cycles),
            )
            .min()
    }

    /// The CAN chips by part id.
    fn can_chips(&mut self) -> Chips<'_> {
        self.devices
            .iter_mut()
            .filter_map(|(id, d)| match d {
                Device::Can(c) => Some((id.as_str(), c.as_mut())),
                _ => None,
            })
            .collect()
    }

    /// Bring the CAN buses up to `now` (s).
    fn advance_can(&mut self, now: f64) {
        if self.can_parts.is_empty() {
            return;
        }
        let mut can = std::mem::take(&mut self.can);
        can.advance(&mut self.can_chips(), now);
        self.can = can;
    }

    /// When the CAN buses next do something (s).
    fn can_next(&self) -> Option<f64> {
        if self.can_parts.is_empty() {
            return None;
        }
        self.can
            .next_event(self.devices.iter().filter_map(|(id, d)| match d {
                Device::Can(c) => Some((id.as_str(), &**c)),
                _ => None,
            }))
    }

    /// The CAN modules' supply, transceiver supply and chip select.
    fn observe_can(&mut self, sol: &Solution) {
        for part in &self.can_parts {
            let Some(Device::Can(c)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            let vs = sol.v[part.vcc] - sol.v[part.gnd];
            let powered = vs >= crate::mcp2515::CHIP_VMIN;
            if c.powered && !powered {
                c.power_cycle();
            }
            c.powered = powered;
            c.transceiver = vs >= crate::mcp2515::TRANSCEIVER_VMIN;
            if powered && !c.transceiver {
                self.warnings.insert(format!(
                    "{}: the TJA1050 transceiver needs 5 V (VCC is {vs:.1} V) — the module cannot reach the CAN bus",
                    part.id
                ));
            }
            if sol.v[part.cs] >= 0.3 * VDD {
                c.deselect();
            }
        }
    }

    /// Probe part pins as a CAN bus's level: `"can1.CANH"` or
    /// `"can1.CANL"` of a CAN module shows the bus it is on (high:
    /// recessive, as a transceiver's RXD). Other names show nothing.
    pub fn set_line_probes(&mut self, names: &[String]) {
        self.can_probes = names.to_vec();
        self.can_logging();
    }

    /// The bus a line probe shows.
    fn line_bus(&self, name: &str) -> Option<usize> {
        let (part, pin) = name.split_once('.')?;
        if !matches!(pin, "CANH" | "CANL") || !self.can_parts.iter().any(|p| p.id == part) {
            return None;
        }
        self.can.bus_of(part)
    }

    fn can_logging(&mut self) {
        let buses: Vec<usize> = self
            .can_probes
            .iter()
            .filter_map(|n| self.line_bus(n))
            .collect();
        self.can.set_logging(&buses);
    }

    /// Levels of the line probes now (`None`: not a CAN pin).
    pub fn line_levels(&self) -> Vec<Option<bool>> {
        self.can_probes
            .iter()
            .map(|n| self.line_bus(n).map(|b| self.can.level(b)))
            .collect()
    }

    /// Level changes of the line probes up to `time`: (seconds, probe,
    /// level).
    pub fn take_line_edges(&mut self, time: Cycles) -> Vec<(f64, usize, bool)> {
        let now = self.seconds_at(time);
        let edges = self.can.take_edges(now);
        let probes: Vec<Option<usize>> = self.can_probes.iter().map(|n| self.line_bus(n)).collect();
        let mut out = Vec::new();
        for (bus, t, level) in edges {
            for (k, b) in probes.iter().enumerate() {
                if *b == Some(bus) {
                    out.push((t, k, level));
                }
            }
        }
        out
    }

    /// Turn a rotary encoder by `detents` (negative: counter-clockwise),
    /// from `time` on. Returns whether the part exists.
    pub fn rotate(&mut self, part: &str, detents: i32, time: Cycles) -> bool {
        let now = self.seconds_at(time);
        match self.devices.get_mut(part) {
            Some(Device::Encoder(e)) => {
                e.rotate(now, detents);
                true
            }
            _ => false,
        }
    }

    /// The time base: `cycle` is `seconds` of simulated time and the core
    /// runs at `hz` from there.
    pub fn set_clock(&mut self, cycle: Cycles, seconds: f64, hz: f64) {
        self.clock = (cycle, seconds, hz.max(1.0));
    }

    /// The real time (Unix seconds) clock chips placed from now on start at.
    pub fn set_wall_clock(&mut self, unix: f64) {
        self.wall_clock = unix;
    }

    fn seconds_at(&self, t: Cycles) -> f64 {
        let (c, s, hz) = self.clock;
        s + (t as f64 - c as f64) / hz
    }

    /// A node's voltage now: the operating point with the windings'
    /// back-EMF as last brought up to date.
    fn node_voltage(&self, node: usize) -> f64 {
        self.current.as_ref().map_or(0.0, |s| self.v_eff(s, node))
    }

    fn mcu_node(&self, pin: (u8, u8)) -> Option<usize> {
        self.mcu.iter().find(|(p, _)| *p == pin).map(|&(_, n)| n)
    }

    /// Whether a wire joins two MCU pins.
    pub fn connected(&self, a: (u8, u8), b: (u8, u8)) -> bool {
        self.mcu_node(a)
            .is_some_and(|n| self.mcu_node(b) == Some(n))
    }

    /// I2C START (or repeated START) with `addr` on the bus whose lines are
    /// the MCU pins `scl` and `sda`. Returns whether a device acknowledged.
    pub fn i2c_start(
        &mut self,
        time: Cycles,
        scl: (u8, u8),
        sda: (u8, u8),
        addr: u8,
        read: bool,
    ) -> bool {
        self.i2c_active.remove(&scl);
        let (Some(cn), Some(dn)) = (self.mcu_node(scl), self.mcu_node(sda)) else {
            return false;
        };
        let name = |(port, pin): (u8, u8)| format!("P{}{}", (b'A' + port) as char, pin);
        for (line, n) in [(scl, cn), (sda, dn)] {
            if self.node_voltage(n) < I2C_HIGH {
                let which = if line == scl { "SCL" } else { "SDA" };
                self.warnings.insert(format!(
                    "I2C {which} ({}) is not pulled up: the line stays low (power the module or add a pull-up resistor)",
                    name(line)
                ));
                return false;
            }
        }
        if self
            .bus_parts
            .iter()
            .any(|b| b.scl == dn && b.sda == cn && b.scl != b.sda)
        {
            self.warnings.insert(format!(
                "I2C: SCL and SDA are swapped on a module ({} / {})",
                name(scl),
                name(sda)
            ));
        }
        let now = self.seconds_at(time);
        // (A sensor that a low CSB turned to SPI is deaf here.)
        for b in &self.bus_parts {
            if b.scl == cn && b.sda == dn {
                if let Some(Device::Baro(x)) = self.devices.get(&b.id) {
                    if x.spi && x.address == addr {
                        self.warnings.insert(format!(
                            "{}: CSB went low, so the sensor uses SPI until it is powered off and does not answer on I2C; tie CSB to VCC",
                            b.id
                        ));
                    }
                }
            }
        }
        let target = self
            .bus_parts
            .iter()
            .filter(|b| b.scl == cn && b.sda == dn)
            .filter(|b| self.node_voltage(b.vcc) - self.node_voltage(b.gnd) >= MODULE_VMIN)
            .map(|b| b.id.clone())
            .find(|id| {
                self.devices
                    .get(id)
                    .is_some_and(|d| d.address() == addr && !matches!(d, Device::Baro(b) if b.spi))
            });
        let Some(id) = target else {
            return false;
        };
        if let Some(d) = self.devices.get_mut(&id) {
            // An EEPROM does not answer during its write cycle.
            if matches!(d, Device::Eeprom(e) if e.busy(now)) {
                return false;
            }
            if let Some(i) = d.i2c() {
                i.start(read, now);
            }
        }
        self.i2c_active.insert(scl, id);
        true
    }

    fn i2c_device(&mut self, scl: (u8, u8)) -> Option<&mut Device> {
        let id = self.i2c_active.get(&scl)?;
        self.devices.get_mut(id)
    }

    /// A byte from the controller to the addressed device; returns the ACK.
    pub fn i2c_write(&mut self, time: Cycles, scl: (u8, u8), byte: u8) -> bool {
        let now = self.seconds_at(time);
        self.i2c_device(scl)
            .and_then(|d| d.i2c())
            .is_some_and(|d| d.write(byte, now))
    }

    /// A byte from the addressed device (0xFF: nobody drives SDA).
    pub fn i2c_read(&mut self, time: Cycles, scl: (u8, u8)) -> u8 {
        let now = self.seconds_at(time);
        self.i2c_device(scl)
            .and_then(|d| d.i2c())
            .map_or(0xFF, |d| d.read(now))
    }

    /// STOP: the transfer ends.
    pub fn i2c_stop(&mut self, time: Cycles, scl: (u8, u8)) {
        let now = self.seconds_at(time);
        if let Some(d) = self.i2c_device(scl).and_then(|d| d.i2c()) {
            d.stop(now);
        }
        // What the transfer did wrong (a BMP280 read in sleep mode).
        if let Some(id) = self.i2c_active.remove(&scl) {
            if let Some(Device::Baro(b)) = self.devices.get_mut(&id) {
                if let Some(w) = b.warning.take() {
                    self.warnings.insert(format!("{id}: {w}"));
                }
            }
        }
    }

    /// One byte on the SPI bus whose SCK and MOSI are the MCU pins `sck` and
    /// `mosi`: every powered device selected by a low CS takes it; the
    /// byte the one on `miso` returns comes back (0xFF: nobody drives it).
    pub fn spi(
        &mut self,
        time: Cycles,
        sck: (u8, u8),
        mosi: (u8, u8),
        miso: Option<(u8, u8)>,
        out: u8,
    ) -> u8 {
        // Thermocouple modules need SCK only (they have no data input).
        let (mut reply, mut drivers) = self.spi_thermocouples(sck, miso);
        let shifted = self.spi_load_registers(sck, Some((mosi, out)), miso);
        if let Some((r, id)) = shifted.clone().flatten() {
            reply &= r;
            drivers.push(id);
        }
        let (Some(kn), Some(mn)) = (self.mcu_node(sck), self.mcu_node(mosi)) else {
            // No device without SCK and MOSI, but a loopback needs no SCK.
            if shifted.is_some() {
                self.settle(time);
            }
            return if drivers.is_empty() {
                self.spi_wired_miso(mosi, miso, out)
            } else {
                reply
            };
        };
        let miso_n = miso.and_then(|p| self.mcu_node(p));
        let now_s = self.seconds_at(time);
        let name = |(port, pin): (u8, u8)| format!("P{}{}", (b'A' + port) as char, pin);
        self.advance_can(now_s);
        // Bits that left a matrix on DOUT during this byte, by part.
        let mut overflow = Vec::new();
        for i in 0..self.spi_parts.len() {
            let part = self.spi_parts[i].clone();
            if part.sck == mn && part.mosi == kn {
                self.warnings.insert(format!(
                    "SPI: SCK and MOSI are swapped on {} ({} / {})",
                    part.id,
                    name(sck),
                    name(mosi)
                ));
            }
            if part.sck != kn || part.mosi != mn {
                continue;
            }
            let v = |n: usize| self.node_voltage(n);
            if v(part.vcc) - v(part.gnd) < part.vmin || v(part.cs) >= 0.3 * VDD {
                continue;
            }
            let dc_high = part.dc.is_some_and(|n| v(n) >= 0.5 * VDD);
            match self.devices.get_mut(&part.id) {
                Some(Device::Oled(o)) => {
                    if dc_high {
                        o.data(out);
                    } else {
                        o.command(out);
                    }
                }
                Some(Device::Matrix(m)) => overflow.push((part.id.clone(), m.byte(out))),
                Some(Device::Rfid(rfid)) => {
                    let r = rfid.exchange(now_s, out);
                    match (part.miso, miso_n) {
                        (Some(a), Some(b)) if a == b => {
                            reply &= r;
                            drivers.push(part.id.clone());
                        }
                        _ => {}
                    }
                }
                Some(Device::Baro(b)) => {
                    let r = b.exchange(out, now_s);
                    if let Some(w) = b.warning.take() {
                        self.warnings.insert(format!("{}: {w}", part.id));
                    }
                    match (r, part.miso, miso_n) {
                        (Some(r), Some(a), Some(b)) if a == b => {
                            reply &= r;
                            drivers.push(part.id.clone());
                        }
                        _ => {}
                    }
                }
                Some(Device::Tft(t)) => {
                    let r = t.byte(now_s, dc_high, out);
                    if let Some(w) = t.warning.take() {
                        self.warnings.insert(format!("{}: {w}", part.id));
                    }
                    match (r, part.miso, miso_n) {
                        (Some(r), Some(a), Some(b)) if a == b => {
                            reply &= r;
                            drivers.push(part.id.clone());
                        }
                        _ => {}
                    }
                }
                Some(Device::Sd(_)) | Some(Device::Can(_)) => {
                    let r = match self.devices.get_mut(&part.id) {
                        Some(Device::Sd(sd)) => sd.exchange(out),
                        Some(Device::Can(c)) => c.spi_byte(out, now_s),
                        _ => 0xFF,
                    };
                    match (part.miso, miso_n) {
                        (Some(a), Some(b)) if a == b => {
                            reply &= r;
                            drivers.push(part.id.clone());
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        if drivers.len() > 1 {
            self.warnings.insert(format!(
                "SPI: {} are selected at once and both drive MISO",
                drivers.join(" and ")
            ));
        }
        if drivers.is_empty() {
            reply = self.spi_wired_miso(mosi, miso, out);
        }
        self.forward_matrix_chain(kn, overflow);
        self.spi_shift_registers(kn, mn, out);
        // A 74HC595 whose STCP is on SCK latched: its outputs changed with
        // no pin edge, so solve again with the MCU's pins as they are.
        self.settle(time);
        reply
    }

    /// Solve again with the MCU's pins as they are: a device's outputs
    /// changed with no pin edge.
    fn settle(&mut self, time: Cycles) {
        if let Some(d) = self.drives.clone() {
            let mcu = self.mcu.len();
            self.update_inner(time, &d[..mcu]);
        }
    }

    /// Eight clocks of the hardware SPI on `sck` for the 74HC165s whose CP it
    /// is (they have no chip select). A chip whose DS is on another one's Q7
    /// takes the bit that leaves it, one on MOSI (`out`) the byte sent.
    /// `None`: there is no such chip; else what the one on `miso` sent.
    #[allow(clippy::type_complexity)]
    fn spi_load_registers(
        &mut self,
        sck: (u8, u8),
        out: Option<((u8, u8), u8)>,
        miso: Option<(u8, u8)>,
    ) -> Option<Option<(u8, String)>> {
        if self.load_parts.is_empty() {
            return None;
        }
        let kn = self.mcu_node(sck)?;
        let parts: Vec<LoadPart> = self
            .load_parts
            .iter()
            .filter(|p| p.cp == kn)
            .filter(|p| self.node_voltage(p.vcc) - self.node_voltage(p.gnd) >= HC165_VMIN)
            .cloned()
            .collect();
        if parts.is_empty() {
            return None;
        }
        let miso_n = miso.and_then(|p| self.mcu_node(p));
        let mosi = out.and_then(|(p, b)| Some((self.mcu_node(p)?, b)));
        let (_, cpol, cpha) = self
            .spi_clocks
            .get(&sck)
            .copied()
            .unwrap_or((1e6, false, false));
        // CPOL 0, CPHA 1: the rising edge that shifts comes before the
        // falling one that samples, so D7 has already gone.
        let late = !cpol && cpha;
        let mut reply = None;
        for i in (0..8).rev() {
            let q7: Vec<bool> = parts
                .iter()
                .map(|p| matches!(self.devices.get(&p.id), Some(Device::Load(x)) if x.q7()))
                .collect();
            let ds: Vec<bool> = parts
                .iter()
                .map(|p| match (parts.iter().position(|o| o.q7 == p.ds), mosi) {
                    (Some(k), _) => q7[k],
                    (_, Some((n, b))) if n == p.ds => b >> i & 1 != 0,
                    _ => self.node_voltage(p.ds) > VDD / 2.0,
                })
                .collect();
            for (k, p) in parts.iter().enumerate() {
                let Some(Device::Load(x)) = self.devices.get_mut(&p.id) else {
                    continue;
                };
                x.clock(ds[k]);
                if miso_n == Some(p.q7) {
                    let bit = if late { x.q7() } else { q7[k] };
                    let r = reply.get_or_insert((0, p.id.clone()));
                    r.0 = r.0 << 1 | bit as u8;
                }
            }
        }
        Some(reply)
    }

    /// What MISO brings when no device drives it: MOSI's own bits if the two
    /// are connected (a loopback jumper, also through a resistor), the level
    /// of a line held by a pull or a supply, and ones when it floats.
    fn spi_wired_miso(&mut self, mosi: (u8, u8), miso: Option<(u8, u8)>, out: u8) -> u8 {
        let at = |pin: (u8, u8)| self.mcu.iter().position(|(p, _)| *p == pin);
        let o = at(mosi);
        let (Some(i), Some(drives)) = (miso.and_then(at), self.drives.clone()) else {
            return 0xFF;
        };
        if o.is_some_and(|o| self.mcu[o].1 == self.mcu[i].1) {
            return out;
        }
        let mut level = |d: Drive| {
            let mut drives = drives.clone();
            if let Some(o) = o {
                drives[o] = d;
            }
            self.solution_for(&drives).inputs[i].unwrap_or(true)
        };
        let (ones, zeros) = (level(Drive::High), level(Drive::Low));
        (if ones { out } else { 0 }) | (if zeros { !out } else { 0 })
    }

    /// Hardware SPI into 74HC595s: SCK on SHCP, MOSI on DS (they have no
    /// chip select: every byte goes in). What leaves Q7' goes on, as a
    /// byte, into a chip whose DS is on that Q7' and whose SHCP is SCK.
    fn spi_shift_registers(&mut self, sck: usize, mosi: usize, out: u8) {
        let v = |s: &Self, n: usize| s.node_voltage(n);
        let mut queue: Vec<(usize, u8)> = Vec::new();
        let mut fed = BTreeSet::new();
        for (i, part) in self.shift_parts.iter().enumerate() {
            if part.shcp == sck && part.ds == mosi {
                queue.push((i, out));
            }
        }
        while let Some((i, byte)) = queue.pop() {
            if !fed.insert(i) {
                continue;
            }
            let part = self.shift_parts[i].clone();
            let powered = v(self, part.vcc) - v(self, part.gnd) >= HC595_VMIN;
            let mr = v(self, part.mr) > VDD / 2.0;
            let Some(Device::Shift(x)) = self.devices.get_mut(&part.id) else {
                continue;
            };
            if !powered || !mr {
                continue;
            }
            // STCP on SCK too: each clock edge also latches.
            let spill = if part.stcp == sck {
                x.byte_latching(byte)
            } else {
                x.byte(byte)
            };
            for (j, next) in self.shift_parts.iter().enumerate() {
                if next.ds == part.q7s && next.shcp == sck && !fed.contains(&j) {
                    queue.push((j, spill));
                }
            }
        }
    }

    /// Hardware SPI moves whole bytes without clock edges on the nets, so a
    /// MAX7219 whose DIN is another one's DOUT (and whose CLK is the same
    /// SCK) gets, as one byte, the eight bits that left the module before
    /// it during this byte — and passes its own overflow on down the chain.
    fn forward_matrix_chain(&mut self, sck: usize, mut queue: Vec<(String, u8)>) {
        // Each module once per byte, whatever loops the wiring has.
        let mut fed: BTreeSet<String> = queue.iter().map(|(id, _)| id.clone()).collect();
        while let Some((id, byte)) = queue.pop() {
            let Some(from) = self.matrix_parts.iter().find(|m| m.id == id) else {
                continue;
            };
            let dout = from.dout;
            let next: Vec<MatrixPart> = self
                .matrix_parts
                .iter()
                .filter(|m| m.din == dout && m.clk == sck && !fed.contains(&m.id))
                .cloned()
                .collect();
            for m in next {
                let v = |n: usize| self.node_voltage(n);
                if v(m.vcc) - v(m.gnd) < m.vmin || v(m.cs) >= 0.3 * VDD {
                    continue;
                }
                if let Some(Device::Matrix(d)) = self.devices.get_mut(&m.id) {
                    queue.push((m.id.clone(), d.byte(byte)));
                    fed.insert(m.id);
                }
            }
        }
    }

    /// What the TFT display in part `id` shows, RGB565 little-endian row by
    /// row (`width × height × 2` bytes, empty while it is not lit).
    pub fn tft_pixels(&self, id: &str) -> Option<Vec<u8>> {
        match self.devices.get(id) {
            Some(Device::Tft(t)) => Some(t.screen565()),
            _ => None,
        }
    }

    /// The powered card whose clock and command line are on the pins, and
    /// how many of the data lines in use reach it.
    fn sd_on(&mut self, time: Cycles, pins: &SdPins) -> Option<(&mut SdCard, bool, f64)> {
        let now = self.seconds_at(time);
        let (ck, cmd) = (self.mcu_node(pins.ck)?, self.mcu_node(pins.cmd)?);
        let name = |(port, pin): (u8, u8)| format!("P{}{}", (b'A' + port) as char, pin);
        if let Some(p) = self.sd_parts.iter().find(|p| p.ck == cmd && p.cmd == ck) {
            self.warnings.insert(format!(
                "SD: CLK and CMD are swapped on {} ({} / {})",
                p.id,
                name(pins.ck),
                name(pins.cmd)
            ));
        }
        let part = self.sd_parts.iter().find(|p| p.ck == ck && p.cmd == cmd)?;
        let volts = self.node_voltage(part.vcc) - self.node_voltage(part.gnd);
        if volts < SD_VMIN {
            return None;
        }
        if volts > 3.6 {
            self.warnings.insert(format!(
                "{}: an SD card takes 3.3 V, not {volts:.1} V",
                part.id
            ));
        }
        let lines = if pins.width == 1 { 1 } else { 4 };
        let whole =
            (0..lines).all(|i| pins.data[i].and_then(|p| self.mcu_node(p)) == Some(part.data[i]));
        let id = part.id.clone();
        match self.devices.get_mut(&id) {
            Some(Device::Sd(sd)) => Some((sd, whole, now)),
            _ => None,
        }
    }

    /// The I2S parts of `kind` (amplifier or microphone) on these clock
    /// and data pins that have power, with their supply voltage.
    fn i2s_on(&mut self, bus: &I2sBus, sd: (u8, u8), amp: bool) -> Vec<(I2sPart, f64)> {
        let nodes = (self.mcu_node(bus.ck), self.mcu_node(bus.ws));
        let ((Some(ck), Some(ws)), Some(data)) = (nodes, self.mcu_node(sd)) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for p in &self.i2s_parts {
            if matches!(self.devices.get(&p.id), Some(Device::Amp(_))) != amp {
                continue;
            }
            if p.ck == ws && p.ws == ck {
                let (a, b) = if amp { ("BCLK", "LRC") } else { ("SCK", "WS") };
                self.warnings
                    .insert(format!("I2S: {a} and {b} are swapped on {}", p.id));
            }
            let volts = self.node_voltage(p.vdd) - self.node_voltage(p.gnd);
            let low = if amp { AMP_VMIN } else { MIC_VMIN };
            if (p.ck, p.ws, p.data) == (ck, ws, data) && volts >= low {
                out.push((p.clone(), volts));
            }
        }
        for (p, _) in &out {
            if bus.early {
                self.warnings.insert(format!(
                    "{}: the bus is not set to the I2S Philips format, so its samples are one bit off",
                    p.id
                ));
            }
        }
        out
    }

    /// A transmitter put a channel's sample on `sd`.
    pub fn i2s_play(&mut self, time: Cycles, bus: &I2sBus, sd: (u8, u8), sample: i32) {
        let now = self.seconds_at(time);
        for (p, vdd) in self.i2s_on(bus, sd, true) {
            let ground = self.node_voltage(p.gnd);
            let [mode, gain] = p.set.map(|n| self.node_voltage(n) - ground);
            let mut mode = AmpMode::of(mode);
            if !amp_takes(bus.rate) {
                self.warnings.insert(format!(
                    "{}: {:.0} Hz is no sample rate of the MAX98357A (8, 16, 32, 44.1, 48, 88.2 or 96 kHz), so it stays silent",
                    p.id, bus.rate
                ));
                mode = AmpMode::Off;
            }
            let sample = if bus.early { sample << 1 } else { sample };
            if let Some(Device::Amp(a)) = self.devices.get_mut(&p.id) {
                let gain = amp_gain(gain / vdd);
                a.sample(now, bus.right, sample, bus.rate, AmpSet { mode, gain, vdd });
            }
        }
    }

    /// The sample a microphone puts on `sd` for the channel being moved.
    pub fn i2s_hear(&mut self, time: Cycles, bus: &I2sBus, sd: (u8, u8)) -> Option<i32> {
        let now = self.seconds_at(time);
        let mut heard = None;
        for (p, vdd) in self.i2s_on(bus, sd, false) {
            if vdd > 3.6 {
                self.warnings
                    .insert(format!("{}: an INMP441 takes 3.3 V, not {vdd:.1} V", p.id));
            }
            if bus.bits != 32 {
                self.warnings.insert(format!(
                    "{}: an INMP441 needs 64 clocks per frame: set the data format to 24 or 32 bits (or 16 bits in 32)",
                    p.id
                ));
                continue;
            }
            let right = self.node_voltage(p.set[0]) - self.node_voltage(p.gnd) > vdd / 2.0;
            if right != bus.right {
                continue;
            }
            if let Some(Device::Mic(m)) = self.devices.get_mut(&p.id) {
                let s = m.sample(now);
                heard = Some(if bus.early { (s as u32 >> 1) as i32 } else { s });
            }
        }
        heard
    }

    /// What the speakers played since the last call: part, frames per
    /// second, samples (full scale: 5.5 V on the speaker).
    pub fn sounds(&mut self) -> Vec<(String, f64, Vec<i16>)> {
        let mut out: Vec<_> = self
            .devices
            .iter_mut()
            .filter_map(|(id, d)| match d {
                Device::Amp(a) => a.take().map(|(rate, pcm)| (id.clone(), rate, pcm)),
                _ => None,
            })
            .collect();
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    /// The USB part whose data lines are on the pins `[D−, D+]`. A PC
    /// needs a common ground with the board, a keyboard its supply.
    fn usb_on(&mut self, lines: [(u8, u8); 2], pc: bool) -> Option<&mut Device> {
        let (dm, dp) = (self.mcu_node(lines[0])?, self.mcu_node(lines[1])?);
        if let Some(p) = self.usb_parts.iter().find(|p| p.dm == dp && p.dp == dm) {
            self.warnings
                .insert(format!("USB: D+ and D- are swapped on {}", p.id));
        }
        let kind = |p: &&UsbPart| {
            matches!(
                (self.devices.get(&p.id), pc),
                (Some(Device::UsbPc(_)), true) | (Some(Device::UsbKeyboard(_)), false)
            )
        };
        let part = self
            .usb_parts
            .iter()
            .filter(kind)
            .find(|p| p.plugged && p.dm == dm && p.dp == dp)?;
        let volts = self.node_voltage(part.vbus) - self.node_voltage(part.gnd);
        let (id, grounded) = (part.id.clone(), part.gnd == 0);
        if !grounded {
            self.warnings
                .insert(format!("USB: GND of {id} is not connected to the board"));
        }
        let dev = self.devices.get_mut(&id)?;
        if let Device::UsbKeyboard(k) = dev {
            k.power(grounded && volts >= USB_VMIN);
        }
        grounded.then_some(dev)
    }

    /// The next transaction of the PC on these lines.
    pub fn usb_host(
        &mut self,
        time: Cycles,
        lines: [(u8, u8); 2],
        answer: Option<Answer>,
    ) -> Option<(f64, Token)> {
        let now = self.seconds_at(time);
        match self.usb_on(lines, true) {
            Some(Device::UsbPc(pc)) => {
                // (Plugged in again: from the start.)
                let gone = pc.info(now).state == "unplugged";
                Some(pc.next(now, answer.filter(|_| !gone)))
            }
            _ => None,
        }
    }

    /// Whether a powered keyboard is on these lines.
    pub fn usb_device(&mut self, lines: [(u8, u8); 2]) -> bool {
        matches!(self.usb_on(lines, false), Some(Device::UsbKeyboard(k)) if k.powered)
    }

    /// Its answer to a transaction of the board.
    pub fn usb_token(&mut self, lines: [(u8, u8); 2], token: &Token) -> Answer {
        match self.usb_on(lines, false) {
            Some(Device::UsbKeyboard(k)) if k.powered => k.answer(token),
            _ => Answer::None,
        }
    }

    /// The USB parts, for the panel: the PC or keyboard of each.
    pub fn usb_ids(&self) -> Vec<String> {
        let usb = |d: &Device| matches!(d, Device::UsbPc(_) | Device::UsbKeyboard(_));
        let mut ids: Vec<_> = self
            .devices
            .iter()
            .filter(|(_, d)| usb(d))
            .map(|(id, _)| id.clone())
            .collect();
        ids.sort();
        ids
    }

    pub fn usb_part(&mut self, id: &str) -> Option<&mut Device> {
        self.devices.get_mut(id)
    }

    /// Seconds of simulated time at `time`.
    pub fn seconds(&self, time: Cycles) -> f64 {
        self.seconds_at(time)
    }

    /// A command on an SD bus.
    pub fn sd_command(&mut self, time: Cycles, pins: &SdPins, index: u8, arg: u32) -> SdAnswer {
        match self.sd_on(time, pins) {
            Some((sd, _, now)) => sd.native_command(index, arg, now),
            None => SdAnswer::None,
        }
    }

    /// The next block of a card on an SD bus (see [`SdCard::native_read`]).
    pub fn sd_read(
        &mut self,
        time: Cycles,
        pins: &SdPins,
        len: usize,
    ) -> Option<(Vec<u8>, bool, f64)> {
        let (sd, whole, _) = self.sd_on(time, pins)?;
        let (data, ok, delay) = sd.native_read(len, pins.width)?;
        Some((data, ok && whole, delay))
    }

    /// A block for the card on an SD bus.
    pub fn sd_write(&mut self, time: Cycles, pins: &SdPins, data: &[u8]) -> Option<(bool, f64)> {
        let (sd, whole, now) = self.sd_on(time, pins)?;
        if !whole {
            return Some((false, 0.0));
        }
        sd.native_write(data, pins.width, now)
    }

    /// The SD card in part `id` as a disk image.
    pub fn sd_image(&self, id: &str) -> Option<Vec<u8>> {
        match self.devices.get(id) {
            Some(Device::Sd(sd)) => Some(sd.image()),
            _ => None,
        }
    }

    /// The SD card in part `id` as just its blocks in use
    /// ([`SdCard::sparse`]): what the UI keeps between sessions.
    pub fn sd_snapshot(&self, id: &str) -> Option<Vec<u8>> {
        match self.devices.get(id) {
            Some(Device::Sd(sd)) => Some(sd.sparse()),
            _ => None,
        }
    }

    /// Put back what [`CircuitSim::sd_snapshot`] gave.
    pub fn sd_restore(&mut self, id: &str, snapshot: &[u8]) -> bool {
        match self.devices.get_mut(id) {
            Some(Device::Sd(sd)) => sd.load_sparse(snapshot),
            _ => false,
        }
    }

    /// Erase the SD card in part `id` (all zeros, no file system).
    pub fn sd_wipe(&mut self, id: &str) -> bool {
        match self.devices.get_mut(id) {
            Some(Device::Sd(sd)) => {
                sd.wipe();
                true
            }
            _ => false,
        }
    }

    /// Put a disk image into the SD card of part `id`.
    pub fn sd_load(&mut self, id: &str, image: &[u8]) -> bool {
        match self.devices.get_mut(id) {
            Some(Device::Sd(sd)) => {
                sd.load_image(image);
                true
            }
            _ => false,
        }
    }

    /// Voltage on an MCU pin (port 0 = A) from the present operating point,
    /// if the circuit connects anything to it (for the ADC).
    pub fn mcu_voltage(&self, port: u8, pin: u8) -> Option<f64> {
        let &(_, node) = self.mcu.iter().find(|(p, _)| *p == (port, pin))?;
        Some(self.node_voltage(node))
    }

    /// The pin an analog probe names: `"PA1"` (an MCU pin) or
    /// `"part.pin"` (`"pot.W"`).
    pub fn probe_pin(&self, name: &str) -> PinRef {
        match name.split_once('.') {
            Some((part, pin)) => PinRef::new(part, pin),
            None => PinRef::new(&self.board_id, name),
        }
    }

    /// Log the voltages of these pins (see [`CircuitSim::probe_pin`])
    /// whenever the operating point changes; the present values are logged
    /// at `time` at once. An empty list stops logging.
    pub fn set_voltage_probes(&mut self, names: &[String], time: Cycles) {
        self.voltage_probes = names.to_vec();
        self.voltage_last.clear();
        self.voltage_log.clear();
        if !self.windings.is_empty() {
            // Logs, and notes whether a probe moves with a motor.
            let now_s = self.seconds_at(time);
            self.refresh_windings(time, now_s, false);
        } else if !self.voltage_probes.is_empty() {
            self.log_voltages(time);
        }
    }

    /// Voltages of the probed pins (`None`: the pin is on no net).
    pub fn probe_voltages(&self) -> Vec<Option<f64>> {
        // Resolved each time: the board's id comes with the circuit.
        self.voltage_probes
            .iter()
            .map(|n| self.voltage(&self.probe_pin(n)))
            .collect()
    }

    fn log_voltages(&mut self, time: Cycles) {
        let v = self.probe_voltages();
        if v == self.voltage_last || self.voltage_log.len() >= VOLTAGE_LOG_MAX {
            return;
        }
        self.voltage_last.clone_from(&v);
        self.voltage_log.push((time, v));
    }

    /// The voltages logged since the last call: (time, one per probe) at
    /// each change of the operating point that changed one of them.
    pub fn take_voltage_log(&mut self) -> Vec<(Cycles, Vec<Option<f64>>)> {
        std::mem::take(&mut self.voltage_log)
    }

    /// Voltage of the net a pin is on (for probes), from the present
    /// operating point.
    pub fn voltage(&self, pin: &PinRef) -> Option<f64> {
        let node = *self.pin_nodes.get(&self.canonical(pin))?;
        Some(self.node_voltage(node))
    }
}

/// A prop that means "on": `true`, a non-zero number, or "1"/"true".
/// Hall lines the sensor lets go of must be pulled up (open collector):
/// warn about one that floats for a while (every pin floats for a moment
/// after reset, until the firmware sets it up).
fn hall_pull_ups(
    part: &BldcPart,
    b: &mut HallBldc,
    now: f64,
    sol: &Solution,
    mcu: &[((u8, u8), usize)],
    warnings: &mut BTreeSet<String>,
) {
    if part.sensorless {
        return;
    }
    for (k, &h) in part.halls.iter().enumerate() {
        let floats = b.powered
            && b.hall_output(k).is_none()
            && !sol.driven[h]
            && mcu.iter().any(|&(_, n)| n == h);
        let since = &mut b.float_since[k];
        if !floats {
            *since = None;
        } else if now - *since.get_or_insert(now) > 0.1 {
            warnings.insert(format!(
                "{}: hall output H{} floats when high — the sensors are open collector: enable the pin's pull-up (GPIO_PULLUP) or add 10 kΩ to 3V3",
                part.id,
                ["A", "B", "C"][k]
            ));
        }
    }
}

/// Shoot-through on the phases of a 3-phase bridge.
fn shoot_through_warnings(id: &str, shoot: [bool; 3], warnings: &mut BTreeSet<String>) {
    for (k, _) in shoot.iter().enumerate().filter(|(_, s)| **s) {
        let ph = ["A", "B", "C"][k];
        warnings.insert(format!(
            "{id}: INH{ph} and INL{ph} were on together (or one turned on less than {:.0} ns after the other turned off): shoot-through shorts the supply; insert dead time (TIM1 BDTR.DTG) and check the CHxN polarity",
            crate::tier9::SWITCH_OFF_TIME * 1e9
        ));
    }
}

/// Report a BLDC that stalled since the last look.
fn bldc_warnings(id: &str, b: &mut HallBldc, warnings: &mut BTreeSet<String>) {
    if !std::mem::take(&mut b.stall_new) {
        return;
    }
    if b.sensorless {
        warnings.insert(format!(
            "{id}: the motor has current but does not turn — the commutation is not in step with the rotor (sensorless: align, then ramp up slowly enough before following the back-EMF zero crossings), or the load is more than its torque"
        ));
    } else {
        warnings.insert(format!(
            "{id}: the motor has current but does not turn — the commutation does not match the hall sensors (check the table and which hall and phase goes where), or the load is more than its torque"
        ));
    }
}

/// Which 3-phase bridge output each BLDC phase sits on. Returns wiring
/// warnings.
fn link_bldcs(motors: &mut [BldcPart], bridges: &[PhaseBridgePart]) -> Vec<String> {
    let mut warnings = Vec::new();
    for m in motors {
        for k in 0..3 {
            m.links[k] = bridges.iter().find_map(|b| {
                b.out
                    .iter()
                    .position(|&o| o == m.phases[k])
                    .map(|o| (b.id.clone(), o))
            });
        }
        let linked = m.links.iter().filter(|l| l.is_some()).count();
        if linked > 0 && linked < 3 {
            warnings.push(format!(
                "{}: only {linked} of the phases U, V, W go to a bridge output — connect all three (OUTA, OUTB, OUTC)",
                m.id
            ));
        }
    }
    warnings
}

/// Report what a stepper did wrong since the last look.
fn stepper_warnings(id: &str, m: &mut BipolarStepper, warnings: &mut BTreeSet<String>) {
    if std::mem::take(&mut m.slipped) {
        warnings.insert(format!(
            "{id}: lost steps — the rotor fell a whole cycle behind the field (stepping faster than it can follow from rest: ramp the step rate up; or the load is more than its torque)"
        ));
    }
    if std::mem::take(&mut m.jitter) {
        warnings.insert(format!(
            "{id}: the coil field jumped by 180° from one step to the next — the rotor cannot tell which way to turn and jitters (check the step sequence and which pins drive which coil)"
        ));
    }
}

/// A driver's output pair: (part id, bridge, (first, second) node, pin names).
type OutputPair<'a> = (&'a str, usize, (usize, usize), [&'a str; 2]);

/// Find, for every coil of every bipolar stepper, the driver output pair
/// its two ends sit on (through the nets). Returns wiring warnings.
fn link_steppers(
    motors: &mut [StepperPart],
    drivers: &[DriverPart],
    bridges: &[BridgePart],
) -> Vec<String> {
    let pairs: Vec<OutputPair> = drivers
        .iter()
        .flat_map(|d| {
            [(0, ["1A", "1B"]), (1, ["2A", "2B"])]
                .map(|(k, names)| (d.id.as_str(), k, d.out[k], names))
        })
        .chain(bridges.iter().flat_map(|b| {
            [(0, ["OUT1", "OUT2"]), (1, ["OUT3", "OUT4"])]
                .map(|(k, names)| (b.id.as_str(), k, b.out[k], names))
        }))
        .collect();
    let mut warnings = Vec::new();
    for m in motors {
        for (k, coil) in ["A", "B"].iter().enumerate() {
            let (plus, minus) = m.coils[k];
            m.links[k] = pairs.iter().find_map(|&(id, bridge, (o1, o2), _)| {
                let sign = if (o1, o2) == (plus, minus) {
                    1.0
                } else if (o1, o2) == (minus, plus) {
                    -1.0
                } else {
                    return None;
                };
                Some(CoilLink {
                    driver: id.to_string(),
                    bridge,
                    sign,
                })
            });
            if m.links[k].is_some() || plus == minus {
                continue;
            }
            // One end on a driver output but the other elsewhere.
            let touched: Vec<String> = pairs
                .iter()
                .flat_map(|&(id, _, (o1, o2), names)| {
                    [(o1, names[0]), (o2, names[1])]
                        .into_iter()
                        .filter(|&(o, _)| o == plus || o == minus)
                        .map(move |(_, n)| format!("{id}.{n}"))
                })
                .collect();
            // One end through something else (a sense resistor) is fine
            // since the coils are in the solve (M28); both ends on outputs
            // of different pairs is a wiring mistake.
            if touched.len() >= 2 {
                warnings.push(format!(
                    "{}: coil {coil} ({coil}+/{coil}−) is not across one output pair (it is on {}) — put both ends of a coil on 1A/1B or 2A/2B (OUT1/OUT2 or OUT3/OUT4)",
                    m.id,
                    touched.join(", ")
                ));
            }
        }
    }
    warnings
}

fn truthy(v: &serde_json::Value) -> bool {
    match v {
        serde_json::Value::Bool(b) => *b,
        serde_json::Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
        serde_json::Value::String(s) => matches!(s.trim(), "1" | "true" | "on"),
        _ => false,
    }
}

/// Norton equivalent (voltage, resistance) of a pin drive.
/// The inputs of `sol` if they differ from those of `old`.
fn drive_source(d: Drive) -> Option<(f64, f64)> {
    match d {
        Drive::High => Some((VDD, R_ON)),
        Drive::Low => Some((0.0, R_ON)),
        Drive::PullUp => Some((VDD, R_PULL)),
        Drive::PullDown => Some((0.0, R_PULL)),
        Drive::Float => None,
    }
}

/// Solve `a x = b` (n×n, row-major) for each right-hand side `b` in
/// `bs` by Gaussian elimination with partial pivoting. The matrix is
/// diagonally dominant thanks to GMIN.
fn gauss_cols(a: &mut [f64], bs: &mut [Vec<f64>], n: usize) -> Vec<Vec<f64>> {
    for col in 0..n {
        let piv = (col..n)
            .max_by(|&i, &j| a[i * n + col].abs().total_cmp(&a[j * n + col].abs()))
            .unwrap();
        if piv != col {
            for k in 0..n {
                a.swap(piv * n + k, col * n + k);
            }
            for b in bs.iter_mut() {
                b.swap(piv, col);
            }
        }
        let d = a[col * n + col];
        if d.abs() < 1e-30 {
            continue;
        }
        for row in col + 1..n {
            let f = a[row * n + col] / d;
            if f == 0.0 {
                continue;
            }
            for k in col..n {
                a[row * n + k] -= f * a[col * n + k];
            }
            for b in bs.iter_mut() {
                b[row] -= f * b[col];
            }
        }
    }
    bs.iter()
        .map(|b| {
            let mut x = vec![0.0; n];
            for row in (0..n).rev() {
                let mut s = b[row];
                for k in row + 1..n {
                    s -= a[row * n + k] * x[k];
                }
                let d = a[row * n + row];
                x[row] = if d.abs() < 1e-30 { 0.0 } else { s / d };
            }
            x
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::netlist::PartInstance;

    fn part(id: &str, kind: &str, props: &[(&str, &str)]) -> PartInstance {
        PartInstance {
            id: id.into(),
            kind: kind.into(),
            props: props
                .iter()
                .map(|(k, v)| (k.to_string(), serde_json::Value::String(v.to_string())))
                .collect(),
        }
    }

    fn wire(a: (&str, &str), b: (&str, &str)) -> Wire {
        Wire {
            a: PinRef::new(a.0, a.1),
            b: PinRef::new(b.0, b.1),
        }
    }

    fn sim(parts: Vec<PartInstance>, wires: Vec<Wire>) -> CircuitSim {
        let mut parts = parts;
        parts.insert(0, part("mcu", BOARD_KIND, &[]));
        let mut signals = HashMap::new();
        signals.insert("D7".to_string(), "PA8".to_string());
        signals.insert("GND_1".to_string(), "GND".to_string());
        CircuitSim::new(
            &Circuit { parts, wires },
            &BusCatalog::default(),
            &signals,
            0,
        )
    }

    fn drives(s: &CircuitSim, f: impl Fn((u8, u8)) -> Drive) -> Vec<Drive> {
        s.mcu_pins().into_iter().map(f).collect()
    }

    fn visual<'a>(v: &'a [PartVisual], id: &str) -> &'a PartVisual {
        v.iter().find(|x| x.id == id).unwrap()
    }

    #[test]
    fn led_with_resistor_lights_and_dims_with_pwm() {
        // D7 → 220 Ω → LED → GND
        let mut s = sim(
            vec![
                part("r1", "resistor", &[("ohms", "220")]),
                part("led1", "led-5mm", &[("color", "red")]),
            ],
            vec![
                wire(("mcu", "D7"), ("r1", "1")),
                wire(("r1", "2"), ("led1", "A")),
                wire(("led1", "K"), ("mcu", "GND_1")),
            ],
        );
        assert!(s.mcu_pins().contains(&(0, 8)));
        let hi = drives(&s, |p| {
            if p == (0, 8) {
                Drive::High
            } else {
                Drive::Float
            }
        });
        let lo = drives(&s, |_| Drive::Float);
        s.update(0, &lo);
        s.end_frame(0, 0.0);
        // 25 % duty over a frame of 1000 cycles.
        for k in 0..10 {
            s.update(k * 100, &hi);
            s.update(k * 100 + 25, &lo);
        }
        let v = s.end_frame(1000, 1e-3);
        let b = visual(&v, "led1").brightness[0];
        // (3.3 − 1.9) / (40 + 220 + 15) = 5.1 mA: fully lit, × 25 %.
        assert!((b - 0.25).abs() < 0.01, "{b}");
        assert!(!visual(&v, "led1").overcurrent);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        assert_eq!(visual(&v, "LD2").brightness, vec![0.0]);
    }

    #[test]
    fn led_without_resistor_is_flagged() {
        let mut s = sim(
            vec![part("led1", "led-5mm", &[("color", "red")])],
            vec![
                wire(("mcu", "D7"), ("led1", "A")),
                wire(("led1", "K"), ("mcu", "GND")),
            ],
        );
        let hi = drives(&s, |p| {
            if p == (0, 8) {
                Drive::High
            } else {
                Drive::Float
            }
        });
        s.update(0, &hi);
        let v = s.end_frame(100, 1e-6);
        assert!(visual(&v, "led1").overcurrent);
        // Still lit, no change in drives: still flagged in later frames.
        let v = s.end_frame(200, 1e-6);
        assert!(visual(&v, "led1").overcurrent);
        assert!(
            s.warnings.iter().any(|w| w.starts_with("led1:")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn button_with_pull_up_reads_low_when_pressed() {
        // D7 (PA8, internal pull-up) — switch — GND
        let mut s = sim(
            vec![part("sw1", "tact-switch", &[])],
            vec![
                wire(("mcu", "D7"), ("sw1", "1a")),
                wire(("sw1", "2a"), ("mcu", "GND")),
            ],
        );
        let idx = s.mcu_pins().iter().position(|p| *p == (0, 8)).unwrap();
        let d = drives(&s, |p| {
            if p == (0, 8) {
                Drive::PullUp
            } else {
                Drive::Float
            }
        });
        assert_eq!(s.update(0, &d).unwrap()[idx], Some(true));
        assert!(s.set_pressed("sw1", true, 10));
        assert_eq!(s.update(10, &d).unwrap()[idx], Some(false));
        // Without a pull the input floats while released.
        s.set_pressed("sw1", false, 20);
        let f = drives(&s, |_| Drive::Float);
        assert_eq!(s.update(20, &f).unwrap()[idx], None);
    }

    #[test]
    fn board_b1_and_ld2() {
        let mut s = CircuitSim::new(
            &Circuit::default(),
            &BusCatalog::default(),
            &HashMap::new(),
            0,
        );
        let pins = s.mcu_pins();
        assert_eq!(pins, vec![(0, 5), (2, 13)]);
        let d = vec![Drive::High, Drive::Float];
        assert_eq!(s.update(0, &d), Some(vec![Some(true), Some(true)]));
        s.set_pressed("B1", true, 0);
        assert_eq!(s.update(0, &d), Some(vec![Some(true), Some(false)]));
        let v = s.end_frame(1, 1e-6);
        assert!(visual(&v, "LD2").brightness[0] > 0.3);
        assert!(visual(&v, "B1").pressed);
    }

    #[test]
    fn output_short_and_supply_short_warn() {
        let mut s = sim(
            vec![],
            vec![
                wire(("mcu", "D7"), ("mcu", "GND")),
                wire(("mcu", "3V3"), ("mcu", "GND_1")),
            ],
        );
        let d = drives(&s, |p| {
            if p == (0, 8) {
                Drive::High
            } else {
                Drive::Float
            }
        });
        s.update(0, &d);
        assert!(
            s.warnings.iter().any(|w| w.starts_with("PA8: output high")),
            "{:?}",
            s.warnings
        );
        assert!(
            s.warnings
                .iter()
                .any(|w| w.starts_with("short circuit: 3V3")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn passive_buzzer_frequency_and_rgb() {
        let mut s = sim(
            vec![
                part("bz", "buzzer-passive", &[]),
                part("rgb", "rgb-led", &[]),
                part("rr", "resistor", &[("ohms", "330")]),
            ],
            vec![
                wire(("mcu", "D7"), ("bz", "+")),
                wire(("bz", "-"), ("mcu", "GND")),
                wire(("mcu", "PB4"), ("rr", "1")),
                wire(("rr", "2"), ("rgb", "G")),
                wire(("rgb", "COM"), ("mcu", "GND")),
            ],
        );
        let tone = |high: bool| {
            drives(&s, |p| match p {
                (0, 8) => {
                    if high {
                        Drive::High
                    } else {
                        Drive::Low
                    }
                }
                (1, 4) => Drive::High,
                _ => Drive::Float,
            })
        };
        let (h, l) = (tone(true), tone(false));
        for k in 0..100u64 {
            s.update(k * 10, &h);
            s.update(k * 10 + 5, &l);
        }
        // 100 periods in 1 ms of "simulated time".
        let v = s.end_frame(1000, 1e-3);
        let bz = visual(&v, "bz");
        assert!(
            (bz.freq.unwrap() - 100_000.0).abs() < 2_000.0,
            "{:?}",
            bz.freq
        );
        let rgb = &visual(&v, "rgb").brightness;
        assert_eq!(rgb[0], 0.0);
        assert!(rgb[1] > 0.1 && rgb[2] == 0.0, "{rgb:?}");
    }

    #[test]
    fn rewiring_mid_frame_keeps_the_average() {
        // D7 → 220 Ω → LED → GND, on for the first half of a frame. Editing
        // the project (same circuit) halfway must not change the result.
        let parts = vec![
            part("mcu", BOARD_KIND, &[]),
            part("r1", "resistor", &[("ohms", "220")]),
            part("led1", "led-5mm", &[]),
        ];
        let wires = vec![
            wire(("mcu", "D7"), ("r1", "1")),
            wire(("r1", "2"), ("led1", "A")),
            wire(("led1", "K"), ("mcu", "GND")),
        ];
        let mut s = sim(parts[1..].to_vec(), wires.clone());
        let on = drives(&s, |p| {
            if p == (0, 8) {
                Drive::High
            } else {
                Drive::Float
            }
        });
        let off = drives(&s, |_| Drive::Float);
        s.end_frame(0, 0.0);
        s.update(0, &on);
        s.set_circuit(&Circuit { parts, wires }, 500);
        s.update(500, &off);
        let v = s.end_frame(1000, 1e-3);
        let b = visual(&v, "led1").brightness[0];
        assert!((b - 0.5).abs() < 0.01, "{b}");
    }

    #[test]
    fn unknown_resistance_warns_until_fixed() {
        let wires = vec![wire(("mcu", "D7"), ("r1", "1"))];
        let mut s = sim(
            vec![part("r1", "resistor", &[("ohms", "abc")])],
            wires.clone(),
        );
        assert!(
            s.warnings
                .iter()
                .any(|w| w.starts_with("r1: unknown resistance")),
            "{:?}",
            s.warnings
        );
        let mut parts = vec![
            part("mcu", BOARD_KIND, &[]),
            part("r1", "resistor", &[("ohms", "4k7")]),
        ];
        s.set_circuit(
            &Circuit {
                parts: parts.clone(),
                wires: wires.clone(),
            },
            0,
        );
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        parts[1] = part("r1", "resistor", &[("ohms", "")]);
        s.set_circuit(&Circuit { parts, wires }, 0);
        assert_eq!(s.warnings.len(), 1);
    }

    fn part_num(id: &str, kind: &str, props: &[(&str, f64)]) -> PartInstance {
        PartInstance {
            id: id.into(),
            kind: kind.into(),
            props: props
                .iter()
                .map(|(k, v)| (k.to_string(), serde_json::json!(v)))
                .collect(),
        }
    }

    fn settle(s: &mut CircuitSim) {
        let d = drives(s, |_| Drive::Float);
        s.update(0, &d);
    }

    #[test]
    fn potentiometer_divides_the_supply() {
        // 3V3 — pot — GND, wiper on A0 (PA0).
        let mut s = sim(
            vec![part_num("pot", "potentiometer", &[("position", 0.25)])],
            vec![
                wire(("mcu", "3V3"), ("pot", "2")),
                wire(("pot", "1"), ("mcu", "GND")),
                wire(("pot", "W"), ("mcu", "PA0")),
            ],
        );
        settle(&mut s);
        let v = s.mcu_voltage(0, 0).unwrap();
        assert!((v - 0.25 * VDD).abs() < 0.01, "{v}");
    }

    #[test]
    fn voltage_probes_log_each_change_of_the_operating_point() {
        // D7 → 220 Ω → LED → GND, probed at the resistor's far end and at
        // the MCU pin; a third probe names a pin on no net.
        let mut s = sim(
            vec![
                part("r1", "resistor", &[("ohms", "220")]),
                part("led1", "led-5mm", &[("color", "red")]),
            ],
            vec![
                wire(("mcu", "D7"), ("r1", "1")),
                wire(("r1", "2"), ("led1", "A")),
                wire(("led1", "K"), ("mcu", "GND_1")),
            ],
        );
        let hi = drives(&s, |p| {
            if p == (0, 8) {
                Drive::High
            } else {
                Drive::Float
            }
        });
        let lo = drives(&s, |p| {
            if p == (0, 8) {
                Drive::Low
            } else {
                Drive::Float
            }
        });
        s.update(0, &lo);
        s.set_voltage_probes(&["led1.A".into(), "PA8".into(), "PC3".into()], 10);
        // PWM: two changes per period; repeating a drive state logs nothing.
        for k in 1..=3 {
            s.update(k * 100, &hi);
            s.update(k * 100 + 25, &lo);
            s.update(k * 100 + 50, &lo);
        }
        let log = s.take_voltage_log();
        assert_eq!(log.len(), 7, "{log:?}");
        assert_eq!(log[0].0, 10);
        assert_eq!(log[1].0, 100);
        assert_eq!(log[2].0, 125);
        let (a_hi, pin_hi) = (log[1].1[0].unwrap(), log[1].1[1].unwrap());
        // The LED's forward voltage on its anode, the driver's drop on the pin.
        assert!((1.6..2.4).contains(&a_hi), "{a_hi}");
        assert!(pin_hi > 3.0 && pin_hi < VDD, "{pin_hi}");
        assert!(log[2].1[0].unwrap() < 0.1);
        assert_eq!(log[1].1[2], None, "PC3 is on no net");
        assert!(s.take_voltage_log().is_empty());
        s.set_voltage_probes(&[], 1000);
        s.update(1100, &hi);
        assert!(s.take_voltage_log().is_empty());
    }

    #[test]
    fn ldr_divider_follows_light() {
        // 3V3 — 10k — A1 — LDR — GND
        let make = |lux: f64| {
            let mut s = sim(
                vec![
                    part("r", "resistor", &[("ohms", "10k")]),
                    part_num("ldr", "ldr", &[("lux", lux)]),
                ],
                vec![
                    wire(("mcu", "3V3"), ("r", "1")),
                    wire(("r", "2"), ("mcu", "PA1")),
                    wire(("ldr", "1"), ("mcu", "PA1")),
                    wire(("ldr", "2"), ("mcu", "GND")),
                ],
            );
            settle(&mut s);
            s.mcu_voltage(0, 1).unwrap()
        };
        let (dark, bright) = (make(1.0), make(1000.0));
        // 1 lux ≈ 50 kΩ, 1000 lux ≈ 400 Ω against 10 kΩ.
        assert!(dark > 2.6 && bright < 0.2, "dark {dark}, bright {bright}");
    }

    #[test]
    fn temperature_sensor_needs_its_supply() {
        let make = |supply: &str, model: &str| {
            let mut p = part_num("t", "temp-sensor", &[("temp", 30.0)]);
            p.props.insert("model".into(), model.into());
            let mut s = sim(
                vec![p],
                vec![
                    wire(("mcu", supply), ("t", "VS")),
                    wire(("t", "GND"), ("mcu", "GND")),
                    wire(("t", "OUT"), ("mcu", "PA4")),
                ],
            );
            settle(&mut s);
            (s.mcu_voltage(0, 4).unwrap(), s.warnings.clone())
        };
        let (v, w) = make("3V3", "TMP36");
        assert!((v - 0.8).abs() < 0.01 && w.is_empty(), "{v} {w:?}");
        let (v, _) = make("5V", "LM35");
        assert!((v - 0.3).abs() < 0.01, "{v}");
        let (v, w) = make("3V3", "LM35");
        assert!(v < 0.01, "LM35 needs 4 V: {v}");
        assert!(w.iter().any(|w| w.starts_with("t: supply 3.3 V")), "{w:?}");
    }

    #[test]
    fn servo_follows_pulse_width_and_motor_follows_duty() {
        let mut s = sim(
            vec![part("sv", "servo", &[]), part("m", "dc-motor", &[])],
            vec![
                wire(("mcu", "5V"), ("sv", "V+")),
                wire(("sv", "GND"), ("mcu", "GND")),
                wire(("mcu", "PC7"), ("sv", "SIG")),
                wire(("mcu", "5V"), ("m", "VCC")),
                wire(("m", "GND"), ("mcu", "GND")),
                wire(("mcu", "PB4"), ("m", "IA")),
                wire(("mcu", "PB5"), ("m", "IB")),
            ],
        );
        let pins = s.mcu_pins();
        let at = |sig: bool, ia: bool| {
            pins.iter()
                .map(|&p| match p {
                    (2, 7) => {
                        if sig {
                            Drive::High
                        } else {
                            Drive::Low
                        }
                    }
                    (1, 4) => {
                        if ia {
                            Drive::High
                        } else {
                            Drive::Low
                        }
                    }
                    (1, 5) => Drive::Low,
                    _ => Drive::Float,
                })
                .collect::<Vec<_>>()
        };
        // 1 kHz cycles per "second" = 1000 cycles: 20 ms frames, pulses
        // of 2.0 ms (→ 135°) every 20 ms; IA at 50 % duty.
        let cps = 1000.0; // cycles per second in this test
        let mut t = 0u64;
        s.end_frame(0, 0.0);
        let mut angle = 0.0;
        for frame in 0..50 {
            for k in 0..20u64 {
                let base = t + k;
                s.update(base, &at(k < 2, k % 2 == 0));
            }
            t += 20;
            let v = s.end_frame(t, 20.0 / cps);
            let sv = visual(&v, "sv");
            angle = sv.angle.unwrap();
            assert!(!sv.unpowered);
            if frame == 49 {
                let m = visual(&v, "m");
                let rpm = m.rpm.unwrap();
                assert!((rpm - 0.5 * MOTOR_MAX_RPM).abs() < 5.0, "{rpm}");
            }
        }
        assert!((angle - 135.0).abs() < 1.0, "{angle}");
    }

    /// Let devices act on their own (relays, sensors) up to `until`.
    fn run_to(s: &mut CircuitSim, until: Cycles, d: &[Drive]) {
        while let Some(t) = s.next_event().filter(|&t| t <= until) {
            s.update(t, d);
        }
        s.update(until, d);
    }

    #[test]
    fn relay_contacts_switch_a_separately_powered_led() {
        // 5 V → COM; NO → 330 Ω → red LED; NC → 330 Ω → green LED; IN on D7.
        for trigger in ["low", "high"] {
            let mut s = sim(
                vec![
                    part("k1", "relay", &[("trigger", trigger)]),
                    part("rn", "resistor", &[("ohms", "330")]),
                    part("rc", "resistor", &[("ohms", "330")]),
                    part("on", "led-5mm", &[("color", "red")]),
                    part("off", "led-5mm", &[("color", "green")]),
                ],
                vec![
                    wire(("mcu", "5V"), ("k1", "VCC")),
                    wire(("k1", "GND"), ("mcu", "GND")),
                    wire(("mcu", "D7"), ("k1", "IN")),
                    wire(("mcu", "5V"), ("k1", "COM")),
                    wire(("k1", "NO"), ("rn", "1")),
                    wire(("rn", "2"), ("on", "A")),
                    wire(("k1", "NC"), ("rc", "1")),
                    wire(("rc", "2"), ("off", "A")),
                    wire(("on", "K"), ("mcu", "GND")),
                    wire(("off", "K"), ("mcu", "GND")),
                ],
            );
            let level = |high: bool| {
                drives(&s, |p| match (p, high) {
                    ((0, 8), true) => Drive::High,
                    ((0, 8), false) => Drive::Low,
                    _ => Drive::Float,
                })
            };
            let (idle, energise) = if trigger == "low" {
                (level(true), level(false))
            } else {
                (level(false), level(true))
            };
            let ms = |m: f64| (m * 16_000.0) as Cycles; // 16 MHz
            run_to(&mut s, ms(1.0), &idle);
            s.end_frame(ms(1.0), 0.001);
            run_to(&mut s, ms(5.0), &idle);
            let v = s.end_frame(ms(5.0), 0.004);
            assert!(visual(&v, "off").brightness[0] > 0.9, "{trigger}: NC lit");
            assert_eq!(visual(&v, "on").brightness[0], 0.0, "{trigger}");
            assert_eq!(visual(&v, "k1").on, Some(0.0), "coil LED off");
            assert_eq!(visual(&v, "k1").closed, Some(false));
            // Energise: the contacts move ~10 ms later.
            run_to(&mut s, ms(9.0), &energise);
            let v = s.end_frame(ms(9.0), 0.004);
            assert_eq!(visual(&v, "k1").on, Some(1.0), "{trigger}: coil LED on");
            assert_eq!(
                visual(&v, "k1").closed,
                Some(false),
                "{trigger}: not yet moved"
            );
            assert_eq!(visual(&v, "on").brightness[0], 0.0);
            run_to(&mut s, ms(22.0), &energise);
            s.end_frame(ms(22.0), 0.013);
            run_to(&mut s, ms(30.0), &energise);
            let v = s.end_frame(ms(30.0), 0.008);
            assert_eq!(visual(&v, "k1").closed, Some(true), "{trigger}: COM on NO");
            assert!(visual(&v, "on").brightness[0] > 0.9, "{trigger}: NO lit");
            assert_eq!(visual(&v, "off").brightness[0], 0.0, "{trigger}");
            // (5 − 1.9) / 345 Ω ≈ 9 mA through the contact, from 5 V.
            let i = (s.voltage(&PinRef::new("rn", "1")).unwrap()
                - s.voltage(&PinRef::new("on", "A")).unwrap())
                / 330.0;
            assert!((i - 0.009).abs() < 0.001, "{i}");
            // Released: back to NC after the release time.
            s.update(ms(30.0), &idle);
            run_to(&mut s, ms(40.0), &idle);
            s.end_frame(ms(40.0), 0.01);
            assert!(s.relay_clicks("k1") >= 5, "the contacts bounced");
            run_to(&mut s, ms(50.0), &idle);
            let v = s.end_frame(ms(50.0), 0.01);
            assert!(visual(&v, "off").brightness[0] > 0.9, "{trigger}: NC again");
            assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        }
    }

    #[test]
    fn relay_on_3v3_does_not_pull_in_and_warns() {
        let mut s = sim(
            vec![part("k1", "relay", &[])],
            vec![
                wire(("mcu", "3V3"), ("k1", "VCC")),
                wire(("k1", "GND"), ("mcu", "GND")),
                wire(("mcu", "D7"), ("k1", "IN")),
            ],
        );
        let low = drives(&s, |p| {
            if p == (0, 8) {
                Drive::Low
            } else {
                Drive::Float
            }
        });
        run_to(&mut s, 800_000, &low);
        let v = s.end_frame(800_000, 0.05);
        assert_eq!(visual(&v, "k1").closed, Some(false));
        assert!(visual(&v, "k1").unpowered);
        assert!(
            s.warnings
                .iter()
                .any(|w| w.contains("k1") && w.contains("3.75")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn hc05_drives_state_and_txd_and_finds_its_uart_pins() {
        let mut s = sim(
            vec![part("bt", "hc05", &[("baud", "9600")])],
            vec![
                wire(("mcu", "5V"), ("bt", "VCC")),
                wire(("bt", "GND"), ("mcu", "GND")),
                wire(("mcu", "PA9"), ("bt", "RXD")),
                wire(("mcu", "PA10"), ("bt", "TXD")),
                wire(("mcu", "PA8"), ("bt", "STATE")),
            ],
        );
        let d = drives(&s, |_| Drive::Float);
        s.update(0, &d);
        assert_eq!(
            s.uart_links(),
            vec![UartLink {
                id: "bt".into(),
                rxd: vec![(0, 9)],
                txd: vec![(0, 10)],
            }]
        );
        let level = |s: &CircuitSim, pin: &str| s.voltage(&PinRef::new("mcu", pin)).unwrap();
        assert!(level(&s, "PA10") > 3.0, "TXD idles high");
        assert!(level(&s, "PA8") < 0.5, "no phone: STATE low");
        let b = s.hc05("bt").unwrap();
        assert!(b.powered && !b.at_mode);
        assert_eq!(b.uart_baud(), 9600);
        b.connected = true;
        s.update(10, &d);
        assert!(level(&s, "PA8") > 3.0, "connected: STATE high");
        let v = s.end_frame(20, 0.0);
        assert_eq!(visual(&v, "bt").text.as_deref(), Some("connected"));
    }

    #[test]
    fn hc05_with_en_high_at_power_up_answers_at_commands_at_38400() {
        let mut s = sim(
            vec![part("bt", "hc05", &[])],
            vec![
                wire(("mcu", "5V"), ("bt", "VCC")),
                wire(("bt", "GND"), ("mcu", "GND")),
                wire(("mcu", "3V3"), ("bt", "EN")),
            ],
        );
        let d = drives(&s, |_| Drive::Float);
        s.update(0, &d);
        let b = s.hc05("bt").unwrap();
        assert!(b.at_mode);
        assert_eq!(b.uart_baud(), 38_400);
        for &c in b"AT\r\nAT+NAME?\r\nAT+UART=115200,0,0\r\nAT+FOO\r\n" {
            b.from_mcu(c, false);
        }
        let reply: Vec<u8> = b.to_mcu.drain(..).collect();
        assert_eq!(
            String::from_utf8(reply).unwrap(),
            "OK\r\n+NAME:HC-05\r\nOK\r\nOK\r\nERROR:(0)\r\n"
        );
        assert_eq!(b.baud, 115_200);
        assert!(!b.from_phone(b"x"), "no phone link in AT mode");
    }

    #[test]
    fn ohms_parse() {
        assert_eq!(parse_ohms(&"4.7k".into()), Some(4700.0));
        assert_eq!(parse_ohms(&"1M".into()), Some(1e6));
        assert_eq!(parse_ohms(&"4k7".into()), Some(4700.0));
        assert_eq!(parse_ohms(&"2M2".into()), Some(2.2e6));
        assert_eq!(parse_ohms(&"4R7".into()), Some(4.7));
        assert_eq!(parse_ohms(&"10 kΩ".into()), Some(10_000.0));
        assert_eq!(parse_ohms(&"330ohm".into()), Some(330.0));
        assert_eq!(parse_ohms(&"abc".into()), None);
        assert_eq!(parse_ohms(&"0".into()), None);
        assert_eq!(parse_ohms(&serde_json::json!(330)), Some(330.0));
        assert_eq!(parse_mcu_pin("PC13"), Some((2, 13)));
        assert_eq!(parse_mcu_pin("PB16"), None);
    }

    #[test]
    fn i2c_reaches_a_powered_module_with_pull_ups() {
        let wiring = |sda: &'static str| {
            vec![
                wire(("aht", "VCC"), ("mcu", "3V3")),
                wire(("aht", "GND"), ("mcu", "GND")),
                wire(("aht", "SCL"), ("mcu", "PB8")),
                wire(("aht", "SDA"), ("mcu", sda)),
                wire(("oled", "VCC"), ("mcu", "3V3")),
                wire(("oled", "GND"), ("mcu", "GND")),
                wire(("oled", "SCL"), ("mcu", "PB8")),
                wire(("oled", "SDA"), ("mcu", sda)),
            ]
        };
        let parts = || {
            vec![
                part("aht", "aht20", &[("temp", "30"), ("humidity", "60")]),
                part("oled", "oled-ssd1306", &[]),
            ]
        };
        let (scl, sda) = ((1, 8), (1, 9));
        let mut s = sim(parts(), wiring("PB9"));
        s.set_clock(0, 0.0, 1e6);
        let float = drives(&s, |_| Drive::Float);
        s.update(0, &float);
        assert!(s.i2c_start(0, scl, sda, 0x38, false), "AHT20 acks");
        assert!(s.i2c_write(0, scl, 0xAC));
        s.i2c_write(0, scl, 0x33);
        s.i2c_write(0, scl, 0x00);
        s.i2c_stop(0, scl);
        assert!(!s.i2c_start(10, scl, sda, 0x50, false), "nobody at 0x50");
        // 100 ms later the measurement is ready.
        assert!(s.i2c_start(100_000, scl, sda, 0x38, true));
        let d: Vec<u8> = (0..6).map(|_| s.i2c_read(100_000, scl)).collect();
        s.i2c_stop(100_000, scl);
        assert_eq!(d[0] & 0x80, 0);
        let t = (((d[3] as u32 & 0xF) << 16) | (d[4] as u32) << 8 | d[5] as u32) as f64
            / 1_048_576.0
            * 200.0
            - 50.0;
        assert!((t - 30.0).abs() < 0.01);

        // Draw on the OLED and see it in the frame.
        assert!(s.i2c_start(0, scl, sda, 0x3C, false));
        for b in [0x00, 0x8D, 0x14, 0xAF, 0x20, 0x00, 0xA1, 0xC8] {
            s.i2c_write(0, scl, b);
        }
        s.i2c_stop(0, scl);
        s.i2c_start(0, scl, sda, 0x3C, false);
        s.i2c_write(0, scl, 0x40);
        s.i2c_write(0, scl, 0xFF);
        s.i2c_stop(0, scl);
        let v = s.end_frame(200_000, 0.2);
        let screen = visual(&v, "oled").screen.clone().expect("display on");
        assert!(screen.starts_with("gA")); // first pixel (0x80…) lit
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);

        // Unpowered modules: their pull-ups do nothing, the bus stays low.
        let mut s = sim(
            parts(),
            wiring("PB9")
                .into_iter()
                .filter(|w| w.b.pin != "3V3")
                .collect(),
        );
        s.update(0, &drives(&s, |_| Drive::Float));
        assert!(!s.i2c_start(0, scl, sda, 0x38, false));
        assert!(
            s.warnings.iter().any(|w| w.contains("not pulled up")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn rtc_keeps_time_across_power_cycles() {
        let mut s = sim(
            vec![part("rtc", "rtc-ds3231", &[])],
            vec![
                wire(("rtc", "VCC"), ("mcu", "3V3")),
                wire(("rtc", "GND"), ("mcu", "GND")),
                wire(("rtc", "SCL"), ("mcu", "PB8")),
                wire(("rtc", "SDA"), ("mcu", "PB9")),
            ],
        );
        s.set_clock(0, 0.0, 1e6);
        s.update(0, &drives(&s, |_| Drive::Float));
        let v = s.end_frame(5_000_000, 5.0);
        assert_eq!(
            visual(&v, "rtc").text.as_deref(),
            Some("2026-01-01 00:00:05")
        );
        s.reset_time(0);
        s.set_clock(0, 0.0, 1e6);
        s.update(0, &drives(&s, |_| Drive::Float));
        let v = s.end_frame(2_000_000, 2.0);
        assert_eq!(
            visual(&v, "rtc").text.as_deref(),
            Some("2026-01-01 00:00:07")
        );
    }

    #[test]
    fn i2c_transfer_survives_an_unrelated_rebuild() {
        let mut s = sim(
            vec![part("aht", "aht20", &[]), part("sw", "tact-switch", &[])],
            vec![
                wire(("aht", "VCC"), ("mcu", "3V3")),
                wire(("aht", "GND"), ("mcu", "GND")),
                wire(("aht", "SCL"), ("mcu", "PB8")),
                wire(("aht", "SDA"), ("mcu", "PB9")),
            ],
        );
        let (scl, sda) = ((1, 8), (1, 9));
        s.update(0, &drives(&s, |_| Drive::Float));
        assert!(s.i2c_start(0, scl, sda, 0x38, false));
        assert!(s.i2c_write(0, scl, 0xAC));
        // B1 pressed mid-transfer: the circuit is rebuilt.
        s.set_pressed("B1", true, 10);
        s.update(10, &drives(&s, |_| Drive::Float));
        assert!(s.i2c_write(10, scl, 0x33), "still addressed");
    }

    #[test]
    fn mpu6050_on_i2c_follows_the_tilt_inputs() {
        let wires = vec![
            wire(("imu", "VCC"), ("mcu", "3V3")),
            wire(("imu", "GND"), ("mcu", "GND")),
            wire(("imu", "SCL"), ("mcu", "PB8")),
            wire(("imu", "SDA"), ("mcu", "PB9")),
        ];
        let imu = |roll: &str| part("imu", "mpu6050", &[("address", "0x69"), ("roll", roll)]);
        let mut s = sim(vec![imu("0")], wires.clone());
        let (scl, sda) = ((1, 8), (1, 9));
        s.update(0, &drives(&s, |_| Drive::Float));
        assert!(!s.i2c_start(0, scl, sda, 0x68, false), "AD0 high: 0x69");
        assert!(s.i2c_start(0, scl, sda, 0x69, false));
        s.i2c_write(0, scl, 0x6B);
        s.i2c_write(0, scl, 0x00);
        s.i2c_stop(0, scl);
        let read_ay = |s: &mut CircuitSim| {
            s.i2c_start(0, scl, sda, 0x69, false);
            s.i2c_write(0, scl, 0x3D);
            s.i2c_start(0, scl, sda, 0x69, true);
            let v = i16::from_be_bytes([s.i2c_read(0, scl), s.i2c_read(0, scl)]);
            s.i2c_stop(0, scl);
            v
        };
        assert_eq!(read_ay(&mut s), 0);
        // The slider moves: the chip stays awake, Y sees sin(roll).
        s.set_circuit(
            &Circuit {
                parts: vec![part("mcu", BOARD_KIND, &[]), imu("-30")],
                wires: wires.clone(),
            },
            0,
        );
        s.update(0, &drives(&s, |_| Drive::Float));
        assert_eq!(read_ay(&mut s), -8192);
        // A shake from the UI: extra acceleration (g) on top of gravity.
        s.set_circuit(
            &Circuit {
                parts: vec![
                    part("mcu", BOARD_KIND, &[]),
                    part(
                        "imu",
                        "mpu6050",
                        &[("address", "0x69"), ("roll", "-30"), ("ay", "0.75")],
                    ),
                ],
                wires,
            },
            0,
        );
        s.update(0, &drives(&s, |_| Drive::Float));
        assert_eq!(read_ay(&mut s), -8192 + 12288);
    }

    #[test]
    fn miso_without_a_device_reads_what_it_is_wired_to() {
        let byte = |parts: Vec<PartInstance>, wires: Vec<Wire>, pull: Drive| {
            let mut s = sim(parts, wires);
            let d = drives(&s, |p| if p == (0, 6) { pull } else { Drive::Float });
            s.update(0, &d);
            s.spi(1, (0, 5), (0, 7), Some((0, 6)), 0xA5)
        };
        let miso = |to: &str| vec![wire(("mcu", "PA6"), ("mcu", to))];
        assert_eq!(byte(vec![], miso("PA7"), Drive::Float), 0xA5, "loopback");
        assert_eq!(byte(vec![], miso("GND"), Drive::Float), 0x00);
        assert_eq!(byte(vec![], miso("3V3"), Drive::Float), 0xFF);
        assert_eq!(byte(vec![], vec![], Drive::Float), 0xFF, "floating");
        let through_1k = || {
            (
                vec![part("r", "resistor", &[("ohms", "1000")])],
                vec![
                    wire(("mcu", "PA7"), ("r", "1")),
                    wire(("r", "2"), ("mcu", "PA6")),
                ],
            )
        };
        let (p, w) = through_1k();
        assert_eq!(byte(p, w, Drive::PullDown), 0xA5, "through a resistor");
    }

    /// An RC522 on SPI1 (PA5/PA6/PA7), SDA on PB6, IRQ on PA8 and RST on
    /// PA9, powered from `supply`.
    fn rc522_sim(supply: &str) -> CircuitSim {
        sim(
            vec![part("rfid", "rfid-rc522", &[])],
            vec![
                wire(("rfid", "3V3"), ("mcu", supply)),
                wire(("rfid", "GND"), ("mcu", "GND")),
                wire(("rfid", "SCK"), ("mcu", "PA5")),
                wire(("rfid", "MISO"), ("mcu", "PA6")),
                wire(("rfid", "MOSI"), ("mcu", "PA7")),
                wire(("rfid", "SDA"), ("mcu", "PB6")),
                wire(("rfid", "IRQ"), ("mcu", "PA8")),
                wire(("rfid", "RST"), ("mcu", "PA9")),
            ],
        )
    }

    /// Drive SDA (PB6), RST (PA9: None = not driven) and pull PA8 up.
    fn rc522_pins(s: &mut CircuitSim, t: Cycles, cs_high: bool, rst: Option<bool>) {
        let level = |h: bool| if h { Drive::High } else { Drive::Low };
        let d = drives(s, |p| match p {
            (1, 6) => level(cs_high),
            (0, 9) => rst.map_or(Drive::Float, level),
            (0, 8) => Drive::PullUp,
            _ => Drive::Float,
        });
        s.update(t, &d);
    }

    /// One register access as the MFRC522 libraries do it: SDA low,
    /// address byte, data byte, SDA high. Returns the second MISO byte.
    fn rc522_access(s: &mut CircuitSim, t: &mut Cycles, addr_byte: u8, data: u8) -> u8 {
        let (sck, mosi, miso) = ((0, 5), (0, 7), Some((0, 6)));
        rc522_pins(s, *t, false, Some(true));
        s.spi(*t, sck, mosi, miso, addr_byte);
        let r = s.spi(*t + 16, sck, mosi, miso, data);
        rc522_pins(s, *t + 32, true, Some(true));
        *t += 48;
        r
    }

    #[test]
    fn rc522_answers_on_spi_and_a_placed_card_raises_irq() {
        use crate::rc522::*;
        let mut s = rc522_sim("3V3");
        let mut t = 0;
        rc522_pins(&mut s, t, true, Some(true));
        let rd = |s: &mut CircuitSim, t: &mut Cycles, a: u8| rc522_access(s, t, 0x80 | a << 1, 0);
        let wr = |s: &mut CircuitSim, t: &mut Cycles, a: u8, v: u8| {
            rc522_access(s, t, a << 1, v);
        };
        assert_eq!(rd(&mut s, &mut t, VERSION_REG), 0x92);
        // The address without the shift (a classic mistake) reads another
        // register: 0x37 >> 1 = 0x1B (reserved, 0).
        assert_eq!(rc522_access(&mut s, &mut t, 0x80 | VERSION_REG, 0), 0x00);
        // Not selected: nobody drives MISO.
        assert_eq!(
            s.spi(t, (0, 5), (0, 7), Some((0, 6)), 0x80 | VERSION_REG << 1),
            0xFF
        );
        // Antenna on, 100 % ASK, TAuto timer 25 ms, RxIEn on the IRQ pin.
        for (a, v) in [
            (TX_ASK, 0x40),
            (MODE, 0x3D),
            (T_MODE, 0x80),
            (T_PRESCALER, 0xA9),
            (T_RELOAD_H, 0x03),
            (T_RELOAD_L, 0xE8),
            (TX_CONTROL, 0x83),
            (COM_IEN, 0xA0),
            (COM_IRQ, 0x7F),
        ] {
            wr(&mut s, &mut t, a, v);
        }
        let v = s.end_frame(t, 0.01);
        assert_eq!(visual(&v, "rfid").on, Some(1.0), "field on");
        assert_eq!(visual(&v, "rfid").text.as_deref(), Some("none"));
        let irq = |s: &CircuitSim| s.mcu_voltage(0, 8).unwrap() > VDD / 2.0;
        assert!(irq(&s), "IRQ released, pulled up");
        set_props(&mut s, "rfid", &[("card", "1")], t);
        let v = s.end_frame(t, 0.01);
        assert_eq!(visual(&v, "rfid").text.as_deref(), Some("idle"));
        // REQA: 7 bits.
        wr(&mut s, &mut t, FIFO_DATA, 0x26);
        wr(&mut s, &mut t, BIT_FRAMING, 0x07);
        wr(&mut s, &mut t, COMMAND, CMD_TRANSCEIVE);
        wr(&mut s, &mut t, BIT_FRAMING, 0x87);
        let due = s.next_event().expect("the answer is scheduled");
        assert!(irq(&s));
        // ATQA arrives within about 0.4 ms (16 MHz cycles).
        let mut at = t;
        while irq(&s) && at < t + 16_000 {
            at = s.next_event().unwrap_or(at + 160).max(at + 1);
            rc522_pins(&mut s, at, true, Some(true));
        }
        assert!(!irq(&s), "IRQ low on RxIRq");
        assert!(at >= due && at - t > 16 * 100, "{} cycles", at - t);
        t = at + 16;
        assert_eq!(rd(&mut s, &mut t, FIFO_LEVEL), 2);
        assert_eq!(rd(&mut s, &mut t, FIFO_DATA), 0x04);
        assert_eq!(rd(&mut s, &mut t, FIFO_DATA), 0x00);
        let v = s.end_frame(t, 0.01);
        assert_eq!(visual(&v, "rfid").text.as_deref(), Some("ready"));
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        // NRSTPD low: hard power-down, MISO released, field off.
        rc522_pins(&mut s, t, false, Some(false));
        assert_eq!(
            s.spi(t, (0, 5), (0, 7), Some((0, 6)), 0x80 | VERSION_REG << 1),
            0xFF
        );
        let v = s.end_frame(t + 10, 0.01);
        assert_eq!(visual(&v, "rfid").on, Some(0.0));
        assert_eq!(visual(&v, "rfid").text.as_deref(), Some("off"));
        // RST left open: the module's pull-up keeps the chip running.
        let t = t + 100;
        let d = drives(&s, |p| match p {
            (1, 6) => Drive::Low,
            _ => Drive::Float,
        });
        s.update(t, &d);
        s.spi(t, (0, 5), (0, 7), Some((0, 6)), 0x80 | VERSION_REG << 1);
        assert_eq!(s.spi(t, (0, 5), (0, 7), Some((0, 6)), 0), 0x92);
    }

    #[test]
    fn rc522_on_5v_warns() {
        let mut s = rc522_sim("5V");
        rc522_pins(&mut s, 0, true, Some(true));
        assert!(
            s.warnings.iter().any(|w| w.contains("3.3 V")),
            "{:?}",
            s.warnings
        );
        let mut s = rc522_sim("3V3");
        rc522_pins(&mut s, 0, true, Some(true));
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    #[test]
    fn max7219_takes_spi_bytes_and_bit_banged_frames() {
        let mut s = sim(
            vec![part("mx", "max7219", &[("count", "2")])],
            vec![
                wire(("mx", "VCC"), ("mcu", "5V")),
                wire(("mx", "GND"), ("mcu", "GND")),
                wire(("mx", "CLK"), ("mcu", "PA5")),
                wire(("mx", "DIN"), ("mcu", "PA7")),
                wire(("mx", "CS"), ("mcu", "PB6")),
            ],
        );
        let (sck, mosi, cs) = ((0, 5), (0, 7), (1, 6));
        let set = |s: &mut CircuitSim, t: Cycles, clk: bool, din: bool, cs_high: bool| {
            let d = drives(s, |p| {
                let high = if p == sck {
                    clk
                } else if p == mosi {
                    din
                } else if p == cs {
                    cs_high
                } else {
                    return Drive::Float;
                };
                if high {
                    Drive::High
                } else {
                    Drive::Low
                }
            });
            s.update(t, &d);
        };
        // Hardware SPI: the clock and data pins are the peripheral's, CS
        // a GPIO.
        let spi_frames = |s: &mut CircuitSim, t: &mut Cycles, frames: [u16; 2]| {
            set(s, *t, false, false, false);
            for f in frames {
                s.spi(*t, sck, mosi, None, (f >> 8) as u8);
                s.spi(*t, sck, mosi, None, f as u8);
            }
            *t += 10;
            set(s, *t, false, false, true);
            *t += 10;
        };
        let mut t = 0;
        set(&mut s, t, false, false, true);
        for f in [
            [0x0C01, 0x0C01],
            [0x0B07, 0x0B07],
            [0x0A0F, 0x0A04],
            [0x0118, 0x0181],
        ] {
            spi_frames(&mut s, &mut t, f);
        }
        let v = s.end_frame(t, 0.01);
        let m = visual(&v, "mx").matrix.clone().unwrap();
        assert_eq!(m.rows.len(), 16);
        assert_eq!(
            (m.rows[0], m.rows[8]),
            (0x81, 0x18),
            "first frame → far module"
        );
        assert_eq!(m.intensity, [4, 15]);
        // Bit-banged: the same pins as GPIO outputs.
        for f in [0x0842u16, 0x0000] {
            for i in (0..16).rev() {
                let b = f >> i & 1 != 0;
                set(&mut s, t, false, b, false);
                set(&mut s, t + 1, true, b, false);
                t += 2;
            }
        }
        set(&mut s, t, false, false, true);
        let v = s.end_frame(t + 10, 0.01);
        let m = visual(&v, "mx").matrix.clone().unwrap();
        assert_eq!((m.rows[7], m.rows[15]), (0, 0x42));
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    #[test]
    fn separate_max7219_parts_chain_dout_to_din() {
        // Two parts: A on the MCU, B's DIN on A's DOUT, CLK and CS shared.
        let mut s = sim(
            vec![
                part("a", "max7219", &[("count", "1")]),
                part("b", "max7219", &[("count", "1")]),
            ],
            vec![
                wire(("a", "VCC"), ("mcu", "5V")),
                wire(("a", "GND"), ("mcu", "GND")),
                wire(("b", "VCC"), ("mcu", "5V")),
                wire(("b", "GND"), ("mcu", "GND")),
                wire(("a", "CLK"), ("mcu", "PA5")),
                wire(("a", "DIN"), ("mcu", "PA7")),
                wire(("a", "CS"), ("mcu", "PB6")),
                wire(("a", "DOUT"), ("b", "DIN")),
                wire(("b", "CLK"), ("a", "CLK")),
                wire(("b", "CS"), ("a", "CS")),
            ],
        );
        let (sck, mosi, cs) = ((0, 5), (0, 7), (1, 6));
        let set = |s: &mut CircuitSim, t: Cycles, clk: bool, din: bool, cs_high: bool| {
            let d = drives(s, |p| {
                let high = if p == sck {
                    clk
                } else if p == mosi {
                    din
                } else if p == cs {
                    cs_high
                } else {
                    return Drive::Float;
                };
                if high {
                    Drive::High
                } else {
                    Drive::Low
                }
            });
            s.update(t, &d);
        };
        let rows = |s: &mut CircuitSim, t: Cycles, id: &str| {
            let v = s.end_frame(t, 0.01);
            let m = visual(&v, id).matrix.clone().unwrap();
            (m.rows, m.intensity)
        };
        // Hardware SPI: frames for B first, then A's.
        let mut t = 0;
        set(&mut s, t, false, false, true);
        for f in [
            [0x0C01, 0x0C01],
            [0x0B07, 0x0B07],
            [0x0A02, 0x0A09],
            [0x0181, 0x0118],
        ] {
            set(&mut s, t, false, false, false);
            for w in f {
                s.spi(t, sck, mosi, None, (w >> 8) as u8);
                s.spi(t, sck, mosi, None, w as u8);
            }
            t += 10;
            set(&mut s, t, false, false, true);
            t += 10;
        }
        let (ra, ia) = rows(&mut s, t, "a");
        let (rb, ib) = rows(&mut s, t, "b");
        assert_eq!((ra[0], ia[0]), (0x18, 9), "A keeps the last frame");
        assert_eq!((rb[0], ib[0]), (0x81, 2), "B gets the one pushed through A");
        assert_eq!(ra.len(), 8);

        // Bit-banged: B samples A's DOUT on the shared CLK.
        for f in [0x0842u16, 0x0824] {
            for i in (0..16).rev() {
                let b = f >> i & 1 != 0;
                set(&mut s, t, false, b, false);
                set(&mut s, t + 1, true, b, false);
                t += 2;
            }
        }
        set(&mut s, t, false, false, false);
        set(&mut s, t + 1, false, false, true);
        t += 10;
        assert_eq!(rows(&mut s, t, "a").0[7], 0x24);
        assert_eq!(rows(&mut s, t, "b").0[7], 0x42);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);

        // `count` still chains inside a part: B with two modules.
        let mut s2 = sim(
            vec![
                part("a", "max7219", &[]),
                part("b", "max7219", &[("count", "2")]),
            ],
            vec![
                wire(("a", "VCC"), ("mcu", "5V")),
                wire(("a", "GND"), ("mcu", "GND")),
                wire(("b", "VCC"), ("mcu", "5V")),
                wire(("b", "GND"), ("mcu", "GND")),
                wire(("a", "CLK"), ("mcu", "PA5")),
                wire(("a", "DIN"), ("mcu", "PA7")),
                wire(("a", "CS"), ("mcu", "PB6")),
                wire(("a", "DOUT"), ("b", "DIN")),
                wire(("b", "CLK"), ("a", "CLK")),
                wire(("b", "CS"), ("a", "CS")),
            ],
        );
        set(&mut s2, 0, false, false, true);
        set(&mut s2, 1, false, false, false);
        for w in [0x0C01u16, 0x0C01, 0x0C01] {
            s2.spi(2, sck, mosi, None, (w >> 8) as u8);
            s2.spi(2, sck, mosi, None, w as u8);
        }
        set(&mut s2, 3, false, false, true);
        set(&mut s2, 4, false, false, false);
        for w in [0x0133u16, 0x0122, 0x0111] {
            s2.spi(5, sck, mosi, None, (w >> 8) as u8);
            s2.spi(5, sck, mosi, None, w as u8);
        }
        set(&mut s2, 6, false, false, true);
        set(&mut s2, 7, false, false, false);
        for w in [0x0B07u16, 0x0B07, 0x0B07] {
            s2.spi(8, sck, mosi, None, (w >> 8) as u8);
            s2.spi(8, sck, mosi, None, w as u8);
        }
        set(&mut s2, 9, false, false, true);
        let (rb, _) = rows(&mut s2, 20, "b");
        assert_eq!((rb[0], rb[8]), (0x22, 0x33), "far module of B: first frame");
        assert_eq!(rows(&mut s2, 20, "a").0[0], 0x11);
    }

    #[test]
    fn ir_receiver_output_carries_the_remote_frames() {
        let mut s = sim(
            vec![part("ir", "ir-receiver", &[])],
            vec![
                wire(("ir", "VCC"), ("mcu", "3V3")),
                wire(("ir", "GND"), ("mcu", "GND")),
                wire(("ir", "OUT"), ("mcu", "PA10")),
            ],
        );
        s.set_clock(0, 0.0, 1e6);
        let float = drives(&s, |_| Drive::Float);
        let level = |s: &CircuitSim, inputs: &[Option<bool>]| {
            let i = s.mcu_pins().iter().position(|&p| p == (0, 10)).unwrap();
            inputs[i]
        };
        let inputs = s.update(0, &float).unwrap();
        assert_eq!(level(&s, &inputs), Some(true), "idle high (pull-up)");
        assert_eq!(s.next_event(), None);
        s.set_pressed("ir:5", true, 1000);
        // Follow the output's changes: 9 ms low, 4.5 ms high, …
        let mut changes = Vec::new();
        while let Some(t) = s.next_event() {
            if t > 1000 + 90_000 {
                break;
            }
            if let Some(i) = s.update(t, &float) {
                changes.push((t - 1000, level(&s, &i)));
            }
        }
        assert_eq!(changes[0], (0, Some(false)));
        assert_eq!(changes[1], (9000, Some(true)));
        assert_eq!(changes[2], (13_500, Some(false)));
        assert_eq!(changes.len(), 68);
        s.set_pressed("ir:5", false, 100_000);
        let v = s.end_frame(100_000, 0.1);
        assert_eq!(visual(&v, "ir").text.as_deref(), Some("0x40"));
        assert_eq!(s.next_event(), None, "released before the repeat");
    }

    // ------------------------------------------------------------- M19

    /// Drives the listed MCU pins (`Some(level)` push-pull, `None` released
    /// open-drain), the rest float.
    fn pins(s: &mut CircuitSim, t: Cycles, levels: &[((u8, u8), Option<bool>)]) {
        let d = drives(s, |p| match levels.iter().find(|(q, _)| *q == p) {
            Some((_, Some(true))) => Drive::High,
            Some((_, Some(false))) => Drive::Low,
            _ => Drive::Float,
        });
        s.update(t, &d);
    }

    /// Eight LEDs (with 330 Ω each) on Q0–Q7 of `sr`, named `{sr}l0`….
    fn led_bar(sr: &str, parts: &mut Vec<PartInstance>, wires: &mut Vec<Wire>) {
        for i in 0..8 {
            let (r, l) = (format!("{sr}r{i}"), format!("{sr}l{i}"));
            parts.push(part(&r, "resistor", &[("ohms", "330")]));
            parts.push(part(&l, "led-5mm", &[("color", "red")]));
            wires.push(wire((sr, &format!("Q{i}")), (&r, "1")));
            wires.push(wire((&r, "2"), (&l, "A")));
            wires.push(wire((&l, "K"), ("mcu", "GND")));
        }
    }

    fn lit(v: &[PartVisual], sr: &str) -> u8 {
        (0..8).fold(0, |a, i| {
            let b = visual(v, &format!("{sr}l{i}")).brightness[0];
            a | ((b > 0.5) as u8) << i
        })
    }

    fn hc595_circuit(oe: Option<&str>) -> CircuitSim {
        let mut parts = vec![part("sa", "hc595", &[]), part("sb", "hc595", &[])];
        let mut wires = Vec::new();
        for sr in ["sa", "sb"] {
            wires.push(wire((sr, "VCC"), ("mcu", "3V3")));
            wires.push(wire((sr, "GND"), ("mcu", "GND")));
            wires.push(wire((sr, "MR"), ("mcu", "3V3")));
            wires.push(wire((sr, "SHCP"), ("mcu", "PA5")));
            wires.push(wire((sr, "STCP"), ("mcu", "PB6")));
            if let Some(oe) = oe {
                wires.push(wire((sr, "OE"), ("mcu", oe)));
            }
            led_bar(sr, &mut parts, &mut wires);
        }
        wires.push(wire(("sa", "DS"), ("mcu", "PA7")));
        // Cascade: sb's DS on sa's Q7'.
        wires.push(wire(("sa", "Q7S"), ("sb", "DS")));
        sim(parts, wires)
    }

    const SCK: (u8, u8) = (0, 5);
    const MOSI: (u8, u8) = (0, 7);
    const LATCH: (u8, u8) = (1, 6);

    #[test]
    fn hc595_bit_banged_chain_lights_leds_through_resistors() {
        let mut s = hc595_circuit(Some("GND"));
        let mut t = 0;
        let put = |s: &mut CircuitSim, t: &mut Cycles, clk, ds, st| {
            pins(
                s,
                *t,
                &[(SCK, Some(clk)), (MOSI, Some(ds)), (LATCH, Some(st))],
            );
            *t += 10;
        };
        put(&mut s, &mut t, false, false, false);
        // 16 bits, MSB first: 0x81 for the far chip, then 0x3C for the near.
        for w in [0x81u8, 0x3C] {
            for i in (0..8).rev() {
                let b = w >> i & 1 != 0;
                put(&mut s, &mut t, false, b, false);
                put(&mut s, &mut t, true, b, false);
            }
        }
        put(&mut s, &mut t, false, false, false);
        let v = s.end_frame(t, 0.01);
        assert_eq!((lit(&v, "sa"), lit(&v, "sb")), (0, 0), "not latched yet");
        put(&mut s, &mut t, false, false, true);
        // The outputs stay lit while the MCU does nothing more.
        let v = s.end_frame(t + 100_000, 0.01);
        let v2 = s.end_frame(t + 200_000, 0.01);
        assert_eq!((lit(&v2, "sa"), lit(&v2, "sb")), (0x3C, 0x81));
        let reg = visual(&v, "sa").register.clone().unwrap();
        assert_eq!((reg.shift, reg.latch, reg.enabled), (0x3C, 0x3C, true));
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    #[test]
    fn hc595_takes_hardware_spi_bytes_down_the_chain() {
        let mut s = hc595_circuit(Some("PA8"));
        // OE on a GPIO: low enables.
        let idle = |s: &mut CircuitSim, t, st, oe| {
            pins(
                s,
                t,
                &[
                    (SCK, Some(false)),
                    (MOSI, Some(false)),
                    (LATCH, Some(st)),
                    ((0, 8), Some(oe)),
                ],
            );
        };
        idle(&mut s, 0, false, false);
        s.spi(10, SCK, MOSI, None, 0x0F);
        s.spi(20, SCK, MOSI, None, 0xA5);
        idle(&mut s, 30, true, false);
        let v = s.end_frame(1000, 0.01);
        assert_eq!((lit(&v, "sa"), lit(&v, "sb")), (0xA5, 0x0F));
        // OE high: every LED goes dark, the register keeps its contents.
        idle(&mut s, 3000, true, true);
        s.end_frame(3001, 0.01);
        let v = s.end_frame(4000, 0.01);
        assert_eq!((lit(&v, "sa"), lit(&v, "sb")), (0, 0));
        assert_eq!(visual(&v, "sb").register.clone().unwrap().latch, 0x0F);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    #[test]
    fn hc595_with_stcp_on_sck_latches_hardware_spi_bytes() {
        // One chip, SHCP and STCP both on SCK: no separate latch pin.
        let mut parts = vec![part("sa", "hc595", &[])];
        let mut wires = vec![
            wire(("sa", "VCC"), ("mcu", "3V3")),
            wire(("sa", "GND"), ("mcu", "GND")),
            wire(("sa", "MR"), ("mcu", "3V3")),
            wire(("sa", "OE"), ("mcu", "GND")),
            wire(("sa", "SHCP"), ("mcu", "PA5")),
            wire(("sa", "STCP"), ("mcu", "PA5")),
            wire(("sa", "DS"), ("mcu", "PA7")),
        ];
        led_bar("sa", &mut parts, &mut wires);
        let mut s = sim(parts, wires);
        pins(&mut s, 0, &[(SCK, Some(false)), (MOSI, Some(false))]);
        s.spi(10, SCK, MOSI, None, 0xF0);
        s.spi(20, SCK, MOSI, None, 0x0F);
        let v = s.end_frame(1000, 0.01);
        // The outputs are one clock behind the shift register.
        assert_eq!(visual(&v, "sa").register.clone().unwrap().shift, 0x0F);
        assert_eq!(lit(&v, "sa"), 0x07);
    }

    #[test]
    fn hc595_with_oe_floating_warns_and_keeps_the_outputs_off() {
        let mut s = hc595_circuit(None);
        pins(
            &mut s,
            0,
            &[
                (SCK, Some(false)),
                (MOSI, Some(false)),
                (LATCH, Some(false)),
            ],
        );
        s.spi(10, SCK, MOSI, None, 0xFF);
        pins(
            &mut s,
            20,
            &[(SCK, Some(false)), (MOSI, Some(false)), (LATCH, Some(true))],
        );
        s.end_frame(21, 0.01);
        let v = s.end_frame(1000, 0.01);
        assert_eq!(lit(&v, "sa"), 0);
        assert!(
            s.warnings
                .iter()
                .any(|w| w.contains("sa: OE is not connected")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn tm1637_acks_on_dio_and_shows_the_digits() {
        let mut s = sim(
            vec![part("tm", "tm1637", &[])],
            vec![
                wire(("tm", "VCC"), ("mcu", "3V3")),
                wire(("tm", "GND"), ("mcu", "GND")),
                wire(("tm", "CLK"), ("mcu", "PA10")),
                wire(("tm", "DIO"), ("mcu", "PB3")),
            ],
        );
        s.set_clock(0, 0.0, 1e9); // one cycle per ns
        let (clk, dio) = ((0u8, 10u8), (1u8, 3u8));
        let mut t = 0;
        // Open drain: low or released (the module pulls up).
        let mut put = |s: &mut CircuitSim, c: bool, d: bool| -> Option<bool> {
            t += 5_000;
            let d = s.update(
                t,
                &drives(s, |p| match p {
                    p if p == clk && !c => Drive::Low,
                    p if p == dio && !d => Drive::Low,
                    _ => Drive::Float,
                }),
            );
            let _ = d;
            s.mcu_voltage(1, 3).map(|v| v > VDD / 2.0)
        };
        let mut acks = Vec::new();
        let mut transfer = |s: &mut CircuitSim, bytes: &[u8], acks: &mut Vec<bool>| {
            put(s, true, true);
            put(s, true, false);
            for &b in bytes {
                for i in 0..8 {
                    put(s, false, b >> i & 1 != 0);
                    put(s, true, b >> i & 1 != 0);
                }
                // Released for the ACK: the chip holds DIO low.
                acks.push(put(s, false, true) == Some(false));
                put(s, true, true);
                put(s, false, false);
            }
            put(s, true, false);
            put(s, true, true);
        };
        transfer(&mut s, &[0x40], &mut acks);
        transfer(&mut s, &[0xC0, 0x3F, 0x86, 0x5B, 0x4F], &mut acks);
        transfer(&mut s, &[0x8F], &mut acks);
        assert_eq!(acks, [true; 7]);
        let v = s.end_frame(1_000_000_000, 0.01);
        let d = visual(&v, "tm").digits.clone().unwrap();
        assert_eq!(d.segments, [0x3F, 0x86, 0x5B, 0x4F]);
        assert_eq!((d.brightness, d.on), (7, true));
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    fn pir_sim(supply: &str, props: &[(&str, &str)]) -> CircuitSim {
        let mut s = sim(
            vec![part("pir", "pir", props)],
            vec![
                wire(("pir", "VCC"), ("mcu", supply)),
                wire(("pir", "GND"), ("mcu", "GND")),
                wire(("pir", "OUT"), ("mcu", "PA8")),
            ],
        );
        s.set_clock(0, 0.0, 1000.0); // one cycle per ms
        s
    }

    fn set_props(s: &mut CircuitSim, id: &str, props: &[(&str, &str)], t: Cycles) {
        let mut c = s.circuit.clone();
        let p = c.parts.iter_mut().find(|p| p.id == id).unwrap();
        for (k, v) in props {
            p.props
                .insert(k.to_string(), serde_json::Value::String(v.to_string()));
        }
        s.set_circuit(&c, t);
    }

    #[test]
    fn pir_output_follows_motion_after_the_warm_up() {
        let mut s = pir_sim("5V", &[("delay", "2"), ("warmup", "1")]);
        let input = |s: &CircuitSim| s.mcu_voltage(0, 8).unwrap() > VDD / 2.0;
        let d = drives(&s, |_| Drive::Float);
        s.update(0, &d);
        set_props(&mut s, "pir", &[("motion", "1")], 500);
        run_to(&mut s, 900, &d);
        assert!(!input(&s), "warming up");
        run_to(&mut s, 1000, &d);
        assert!(input(&s), "OUT high at 3.3 V");
        assert!((s.mcu_voltage(0, 8).unwrap() - VDD).abs() < 0.05);
        set_props(&mut s, "pir", &[("motion", "0")], 1500);
        run_to(&mut s, 3400, &d);
        assert!(input(&s), "retrigger: 2 s after the motion ended");
        run_to(&mut s, 3600, &d);
        assert!(!input(&s));
        let v = s.end_frame(3700, 0.01);
        assert_eq!(visual(&v, "pir").text.as_deref(), Some("block"));
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    #[test]
    fn pir_on_3v3_warns_and_detects_nothing() {
        let mut s = pir_sim("3V3", &[("warmup", "0"), ("motion", "1")]);
        let d = drives(&s, |_| Drive::PullDown);
        run_to(&mut s, 2000, &d);
        assert!(s.mcu_voltage(0, 8).unwrap() < 0.5);
        assert!(
            s.warnings.iter().any(|w| w.contains("4.5–20 V")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn plant_pot_moisture_rises_while_its_pump_runs() {
        let mut s = sim(
            vec![part("pot", "plant-pot", &[("moisture", "20")])],
            vec![
                wire(("pot", "VCC"), ("mcu", "5V")),
                wire(("pot", "GND"), ("mcu", "GND")),
                wire(("pot", "PUMP"), ("mcu", "PA8")),
                wire(("pot", "AO"), ("mcu", "PA0")),
            ],
        );
        s.set_clock(0, 0.0, 1000.0);
        let off = drives(&s, |_| Drive::Float);
        let on = drives(&s, |p| {
            if p == (0, 8) {
                Drive::High
            } else {
                Drive::Float
            }
        });
        run_to(&mut s, 1000, &off);
        let dry = s.mcu_voltage(0, 0).unwrap();
        assert!((dry - 2.486).abs() < 0.01, "{dry}");
        run_to(&mut s, 4000, &on);
        let wet = s.mcu_voltage(0, 0).unwrap();
        assert!((dry - wet - 0.016 * 22.8).abs() < 0.02, "{dry} {wet}");
        let v = s.end_frame(4000, 0.01);
        assert!((visual(&v, "pot").value.unwrap() - 42.4).abs() < 1.0);
        // Moving the slider sets the soil; other edits leave it.
        set_props(&mut s, "pot", &[("disturb", "1")], 4000);
        let v = s.end_frame(4001, 0.01);
        assert!((visual(&v, "pot").value.unwrap() - 42.4).abs() < 1.0);
        set_props(&mut s, "pot", &[("moisture", "80")], 4002);
        let v = s.end_frame(4003, 0.01);
        assert_eq!(visual(&v, "pot").value, Some(80.0));
    }

    #[test]
    fn pca9685_turns_the_servos_on_its_channels() {
        let mut s = sim(
            vec![
                part("drv", "pca9685", &[]),
                part("a", "servo", &[]),
                part("b", "servo", &[]),
            ],
            vec![
                wire(("drv", "VCC"), ("mcu", "3V3")),
                wire(("drv", "GND"), ("mcu", "GND")),
                wire(("drv", "V+"), ("mcu", "5V")),
                wire(("drv", "SCL"), ("mcu", "PB8")),
                wire(("drv", "SDA"), ("mcu", "PB9")),
                wire(("a", "SIG"), ("drv", "PWM0")),
                wire(("a", "V+"), ("mcu", "5V")),
                wire(("a", "GND"), ("mcu", "GND")),
                wire(("b", "SIG"), ("drv", "PWM3")),
                wire(("b", "V+"), ("mcu", "5V")),
                wire(("b", "GND"), ("mcu", "GND")),
            ],
        );
        s.set_clock(0, 0.0, 1e6);
        let d = drives(&s, |_| Drive::Float);
        s.update(0, &d);
        let (scl, sda) = ((1, 8), (1, 9));
        // 0.5 ms (0°) on channel 0, 2.5 ms (180°) on channel 3, at 50 Hz.
        let frames: [&[u8]; 5] = [
            &[0x00, 0x10],
            &[0xFE, 121],
            &[0x00, 0x20],
            &[0x06, 0, 0, 102, 0],
            &[0x12, 0, 0, 0x00, 0x02],
        ];
        for f in frames {
            assert!(s.i2c_start(0, scl, sda, 0x40, false));
            for &b in f {
                assert!(s.i2c_write(0, scl, b));
            }
            s.i2c_stop(0, scl);
        }
        s.end_frame(0, 0.0);
        let mut angles = (0.0, 0.0);
        for k in 1..=50u64 {
            run_to(&mut s, k * 20_000, &d);
            let v = s.end_frame(k * 20_000, 0.02);
            angles = (
                visual(&v, "a").angle.unwrap(),
                visual(&v, "b").angle.unwrap(),
            );
        }
        assert!(angles.0 < 2.0 && angles.1 > 176.0, "{angles:?}");
    }

    #[test]
    fn powering_up_again_forgets_the_last_programs_warnings() {
        let mut s = sim(vec![], vec![wire(("mcu", "PA9"), ("mcu", "GND"))]);
        let high = drives(&s, |_| Drive::High);
        s.update(0, &high);
        run_to(&mut s, 1000, &high);
        s.end_frame(1000, 0.01);
        assert!(!s.warnings.is_empty());
        s.reset_time(2000);
        assert!(s.warnings.is_empty());
        let float = drives(&s, |_| Drive::Float);
        s.update(2000, &float);
        s.end_frame(3000, 0.01);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        // The same mistake is reported again.
        s.update(3000, &high);
        s.end_frame(4000, 0.01);
        assert!(!s.warnings.is_empty());
    }

    #[test]
    fn ina219_measures_the_fan_on_its_shunt() {
        let mut s = sim(
            vec![part("cur", "ina219", &[]), part("fan", "fan-5v", &[])],
            vec![
                wire(("cur", "VCC"), ("mcu", "3V3")),
                wire(("cur", "GND"), ("mcu", "GND")),
                wire(("cur", "VIN+"), ("mcu", "5V")),
                wire(("cur", "VIN-"), ("fan", "+")),
                wire(("fan", "-"), ("mcu", "GND")),
            ],
        );
        s.set_clock(0, 0.0, 1000.0);
        let d = drives(&s, |_| Drive::Float);
        s.update(0, &d);
        run_to(&mut s, 1000, &d);
        let v = s.end_frame(1000, 0.01);
        let ma = visual(&v, "cur").value.unwrap();
        assert!((ma - 99.8).abs() < 1.0, "{ma}");
        assert_eq!(visual(&v, "fan").on, Some(1.0));
    }

    #[test]
    fn robot_drives_and_reports_its_line_sensors() {
        let pins = [
            ("VCC", "5V"),
            ("GND", "GND"),
            ("L_IA", "PA8"),
            ("L_IB", "PA9"),
            ("R_IA", "PA10"),
            ("R_IB", "PA11"),
            ("S1", "PC0"),
            ("S3", "PC2"),
            ("ENC_L", "PB4"),
        ];
        let mut s = sim(
            vec![part("car", "robot-car", &[])],
            pins.iter()
                .map(|&(a, b)| wire(("car", a), ("mcu", b)))
                .collect(),
        );
        s.set_clock(0, 0.0, 10_000.0);
        let d = drives(&s, |p| match p {
            (0, 8) | (0, 10) => Drive::High,
            (0, _) => Drive::Low,
            _ => Drive::Float,
        });
        s.update(0, &d);
        run_to(&mut s, 5_000, &d);
        let v = s.end_frame(5_000, 0.5);
        let r = visual(&v, "car").robot.clone().unwrap();
        assert!(r.x > 72.0 && !r.hit, "{r:?}");
        assert_eq!(r.line, 4);
        assert!(s.mcu_voltage(2, 2).unwrap() > 3.0, "S3 sees black");
        assert!(s.mcu_voltage(2, 0).unwrap() < 0.3, "S1 sees white");
    }

    #[test]
    fn comparator_modules_pull_their_output_low() {
        let level = |kind: &str, props: &[(&str, &str)], pin: &str| {
            let mut s = sim(
                vec![part("m", kind, props)],
                vec![
                    wire(("m", "VCC"), ("mcu", "5V")),
                    wire(("m", "GND"), ("mcu", "GND")),
                    wire(("m", pin), ("mcu", "PA0")),
                ],
            );
            let d = drives(&s, |_| Drive::Float);
            s.update(0, &d);
            s.mcu_voltage(0, 0).unwrap()
        };
        assert!((level("gas-mq2", &[("ppm", "0")], "AO") - 0.3).abs() < 0.05);
        assert!((level("gas-mq2", &[("ppm", "10000")], "AO") - 3.0).abs() < 0.1);
        assert!(level("gas-mq2", &[("ppm", "2000")], "DO") < 0.1);
        assert!(level("ir-obstacle", &[("distance", "50")], "DO") > 4.0);
        assert!(level("ir-obstacle", &[("distance", "5")], "DO") < 0.1);
        assert!(level("touch-ttp223", &[], "DO") < 0.1);
    }

    #[test]
    fn joystick_pots_divide_the_supply_and_the_switch_pulls_sw_low() {
        let mk = |props: &[(&str, &str)]| {
            sim(
                vec![part("js", "joystick", props)],
                vec![
                    wire(("js", "+5V"), ("mcu", "3V3")),
                    wire(("js", "GND"), ("mcu", "GND")),
                    wire(("js", "VRx"), ("mcu", "PA0")),
                    wire(("js", "VRy"), ("mcu", "PA1")),
                    wire(("js", "SW"), ("mcu", "PA8")),
                ],
            )
        };
        let mut s = mk(&[("x", "0.25"), ("y", "1")]);
        let d = drives(&s, |p| {
            if p == (0, 8) {
                Drive::PullUp
            } else {
                Drive::Float
            }
        });
        let inputs = s.update(0, &d).unwrap();
        assert!((s.mcu_voltage(0, 0).unwrap() - 0.825).abs() < 0.01);
        assert!((s.mcu_voltage(0, 1).unwrap() - VDD).abs() < 0.01);
        let sw = s.mcu_pins().iter().position(|&p| p == (0, 8)).unwrap();
        assert_eq!(inputs[sw], Some(true));
        let mut s = mk(&[("sw", "1")]);
        let inputs = s.update(0, &d).unwrap();
        assert_eq!(inputs[sw], Some(false), "pressed: SW to GND");
        assert!((s.mcu_voltage(0, 0).unwrap() - VDD / 2.0).abs() < 0.01);
    }

    #[test]
    fn bmp280_forgets_its_settings_without_supply() {
        // VCC from a GPIO, so the test can cut it.
        let mut s = sim(
            vec![part("baro", "bmp280", &[])],
            vec![
                wire(("baro", "VCC"), ("mcu", "PA0")),
                wire(("baro", "GND"), ("mcu", "GND")),
                wire(("baro", "SCL"), ("mcu", "PB8")),
                wire(("baro", "SDA"), ("mcu", "PB9")),
            ],
        );
        let vcc = (0, 0);
        let (scl, sda) = ((1, 8), (1, 9));
        let ctrl = |s: &mut CircuitSim| match s.devices.get("baro") {
            Some(Device::Baro(b)) => b.ctrl_meas,
            _ => panic!("no BMP280"),
        };
        pins(&mut s, 0, &[(vcc, Some(true))]);
        s.end_frame(10, 0.01);
        assert!(s.i2c_start(20, scl, sda, 0x76, false));
        s.i2c_write(20, scl, 0xF4);
        s.i2c_write(20, scl, 0x27); // normal mode
        s.i2c_stop(20, scl);
        s.end_frame(30, 0.01);
        assert_eq!(ctrl(&mut s), 0x27);
        // Power off for a frame, then on again: back to sleep.
        pins(&mut s, 40, &[(vcc, Some(false))]);
        s.end_frame(50, 0.01);
        pins(&mut s, 60, &[(vcc, Some(true))]);
        s.end_frame(70, 0.01);
        assert_eq!(ctrl(&mut s), 0);
    }

    #[test]
    fn bmp280_answers_on_its_sdo_address() {
        let mut s = sim(
            vec![part(
                "baro",
                "bmp280",
                &[("address", "0x77"), ("pressure", "900")],
            )],
            vec![
                wire(("baro", "VCC"), ("mcu", "3V3")),
                wire(("baro", "GND"), ("mcu", "GND")),
                wire(("baro", "SCL"), ("mcu", "PB8")),
                wire(("baro", "SDA"), ("mcu", "PB9")),
            ],
        );
        settle(&mut s);
        let (scl, sda) = ((1, 8), (1, 9));
        assert!(!s.i2c_start(0, scl, sda, 0x76, false));
        assert!(s.i2c_start(0, scl, sda, 0x77, false));
        s.i2c_write(0, scl, 0xD0);
        assert!(s.i2c_start(0, scl, sda, 0x77, true));
        assert_eq!(s.i2c_read(0, scl), 0x58);
        s.i2c_stop(0, scl);
        match s.devices.get("baro") {
            Some(Device::Baro(b)) => assert_eq!(b.pressure, 90_000.0),
            _ => panic!("no BMP280"),
        }
        // Reading the data in sleep mode warns.
        s.i2c_start(0, scl, sda, 0x77, false);
        s.i2c_write(0, scl, 0xF7);
        s.i2c_start(0, scl, sda, 0x77, true);
        assert_eq!(s.i2c_read(0, scl), 0x80);
        s.i2c_stop(0, scl);
        assert!(
            s.warnings
                .iter()
                .any(|w| w.contains("baro: BMP280: data read before")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn bme280_answers_on_spi_once_csb_goes_low() {
        let mut s = sim(
            vec![part(
                "bme",
                "bme280",
                &[("humidity", "40"), ("address", "0x76")],
            )],
            vec![
                wire(("bme", "VCC"), ("mcu", "3V3")),
                wire(("bme", "GND"), ("mcu", "GND")),
                wire(("bme", "SCL"), ("mcu", "PB13")),
                wire(("bme", "SDA"), ("mcu", "PB15")),
                wire(("bme", "SDO"), ("mcu", "PB14")),
                wire(("bme", "CSB"), ("mcu", "PB12")),
            ],
        );
        // (Not on D13: LD2 would hold an I2C line down.)
        let (sck, mosi, csb) = ((1, 13), (1, 15), (1, 12));
        let miso = Some((1, 14));
        let cs = |s: &mut CircuitSim, t, high| {
            pins(
                s,
                t,
                &[(sck, Some(false)), (mosi, Some(false)), (csb, Some(high))],
            );
        };
        cs(&mut s, 0, true);
        // Not selected: SDO floats on its pull-down.
        assert_eq!(s.spi(5, sck, mosi, miso, 0xD0), 0);
        cs(&mut s, 10, false);
        s.spi(20, sck, mosi, miso, 0xD0);
        assert_eq!(s.spi(30, sck, mosi, miso, 0), 0x60);
        cs(&mut s, 40, true);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        // I2C on the same lines no longer reaches it.
        pins(&mut s, 50, &[(csb, Some(true))]);
        assert!(!s.i2c_start(60, sck, mosi, 0x76, false));
        assert!(
            s.warnings.iter().any(|w| w.contains("CSB went low")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn bmp280_takes_its_address_from_sdo() {
        let mut s = sim(
            vec![part("baro", "bmp280", &[])],
            vec![
                wire(("baro", "VCC"), ("mcu", "3V3")),
                wire(("baro", "GND"), ("mcu", "GND")),
                wire(("baro", "SCL"), ("mcu", "PB8")),
                wire(("baro", "SDA"), ("mcu", "PB9")),
                wire(("baro", "SDO"), ("mcu", "3V3")),
            ],
        );
        settle(&mut s);
        assert!(!s.i2c_start(0, (1, 8), (1, 9), 0x76, false));
        assert!(s.i2c_start(0, (1, 8), (1, 9), 0x77, false));
    }

    /// Two 74HC165s: `a` nearest the MCU (Q7 on PA6), `b` feeding its DS;
    /// CP on PA5, PL on PB6; the inputs at `high` tied to 3V3, others to GND.
    fn hc165_circuit(high: [u8; 2]) -> CircuitSim {
        let mut wires = vec![
            wire(("a", "Q7"), ("mcu", "PA6")),
            wire(("b", "Q7"), ("a", "DS")),
            wire(("b", "DS"), ("mcu", "GND")),
        ];
        for (id, v) in ["a", "b"].into_iter().zip(high) {
            for (pin, to) in [
                ("VCC", "3V3"),
                ("GND", "GND"),
                ("CE", "GND"),
                ("CP", "PA5"),
                ("PL", "PB6"),
            ] {
                wires.push(wire((id, pin), ("mcu", to)));
            }
            for i in 0..8 {
                let to = if v >> i & 1 != 0 { "3V3" } else { "GND" };
                wires.push(wire((id, &format!("D{i}")), ("mcu", to)));
            }
        }
        wires.push(wire(("probe", "1"), ("mcu", "PA7")));
        sim(
            vec![
                part("a", "hc165", &[]),
                part("b", "hc165", &[]),
                part("probe", "resistor", &[]),
            ],
            wires,
        )
    }

    #[test]
    fn hc165_chain_reads_by_bit_banging_and_by_spi() {
        let miso = Some((0, 6));
        let mut s = hc165_circuit([0xB2, 0x4D]);
        let mut t = 0;
        let mut put = |s: &mut CircuitSim, clk, pl| {
            t += 100;
            pins(
                s,
                t,
                &[(SCK, Some(clk)), (MOSI, Some(false)), (LATCH, Some(pl))],
            );
            s.mcu_voltage(0, 6).is_some_and(|v| v > VDD / 2.0)
        };
        put(&mut s, false, true);
        put(&mut s, false, false);
        let mut level = put(&mut s, false, true);
        let mut v = 0u16;
        for _ in 0..16 {
            v = v << 1 | level as u16;
            put(&mut s, true, true);
            level = put(&mut s, false, true);
        }
        assert_eq!(v, 0xB24D);
        // Hardware SPI, mode 0: the same bytes.
        put(&mut s, false, false);
        put(&mut s, false, true);
        assert_eq!(s.spi(9000, SCK, MOSI, miso, 0), 0xB2);
        assert_eq!(s.spi(9010, SCK, MOSI, miso, 0), 0x4D);
        assert_eq!(s.spi(9020, SCK, MOSI, miso, 0), 0, "DS of the far one");
        // Mode 1 samples after the shift: one bit late.
        put(&mut s, false, false);
        put(&mut s, false, true);
        s.spi_clock(SCK, 1e6, false, true);
        assert_eq!(s.spi(9500, SCK, MOSI, miso, 0), 0xB2 << 1);
        // A receive-only master.
        put(&mut s, false, false);
        put(&mut s, false, true);
        s.spi_clock(SCK, 1e6, false, false);
        assert_eq!(s.spi_rx(9600, SCK, miso), 0xB2);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        let v = s.end_frame(10_000, 0.01);
        let reg = visual(&v, "a").register.clone().unwrap();
        assert_eq!((reg.latch, reg.shift, reg.enabled), (0xB2, 0x4D, true));
    }

    #[test]
    fn hc165_names_the_inputs_that_float() {
        let mut s = sim(
            vec![part("sr", "hc165", &[])],
            vec![
                wire(("sr", "VCC"), ("mcu", "3V3")),
                wire(("sr", "GND"), ("mcu", "GND")),
                wire(("sr", "D0"), ("mcu", "GND")),
                wire(("sr", "Q7"), ("mcu", "PA6")),
            ],
        );
        settle(&mut s);
        let w = s.warnings.iter().cloned().collect::<Vec<_>>().join("\n");
        assert!(w.contains("sr: D1, D2, D3, D4, D5, D6, D7 not connected"));
        assert!(w.contains("CE is not connected") && w.contains("PL is not connected"));
    }

    #[test]
    fn neopixel_bits_past_a_strip_go_to_the_part_on_its_dout() {
        let mut s = sim(
            vec![
                part("strip", "neopixel-strip", &[("count", "2")]),
                part("ring", "neopixel-ring", &[("count", "3")]),
            ],
            vec![
                wire(("strip", "VCC"), ("mcu", "5V")),
                wire(("strip", "GND"), ("mcu", "GND")),
                wire(("strip", "DIN"), ("mcu", "PA8")),
                wire(("ring", "VCC"), ("mcu", "5V")),
                wire(("ring", "GND"), ("mcu", "GND")),
                wire(("strip", "DOUT"), ("ring", "DIN")),
            ],
        );
        s.set_clock(0, 0.0, 1e9);
        let mut t = 1_000;
        let level = |s: &mut CircuitSim, t: Cycles, h: bool| {
            let d = drives(s, |_| if h { Drive::High } else { Drive::Low });
            s.update(t, &d);
        };
        level(&mut s, 0, false);
        // Five LEDs' worth of GRB: two for the strip, three for the ring.
        let colours = [0x00FF00u32, 0x0000FF, 0xFF0000, 0x101010, 0x0000AA];
        for c in colours {
            for i in (0..24).rev() {
                let one = c >> i & 1 != 0;
                level(&mut s, t, true);
                level(&mut s, t + if one { 800 } else { 400 }, false);
                t += 1250;
            }
        }
        let v = s.end_frame(t + 100_000, 0.01);
        assert_eq!(visual(&v, "strip").leds, [0xFF0000, 0x0000FF]);
        assert_eq!(visual(&v, "ring").leds, [0x00FF00, 0x101010, 0x0000AA]);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    // ------------------------------------------------------------ M21

    const MHZ: f64 = 16e6;

    fn at(t: f64) -> Cycles {
        (t * MHZ) as Cycles
    }

    /// An A4988 on PA0 (STEP), PA1 (DIR), PA4 (EN) with RST on SLP, VDD
    /// from 3V3, a 12 V supply on VMOT and a NEMA17 on its outputs
    /// (`swap_a`: coil A the other way round; `vmot`: wire the supply).
    fn a4988_sim(swap_a: bool, vmot: bool, props: &[(&str, &str)]) -> CircuitSim {
        let (ap, am) = if swap_a { ("A-", "A+") } else { ("A+", "A-") };
        let mut wires = vec![
            wire(("mcu", "PA0"), ("drv", "STEP")),
            wire(("mcu", "PA1"), ("drv", "DIR")),
            wire(("mcu", "PA4"), ("drv", "EN")),
            wire(("drv", "RST"), ("drv", "SLP")),
            wire(("mcu", "3V3"), ("drv", "VDD")),
            wire(("mcu", "GND"), ("drv", "GND")),
            wire(("bat", "-"), ("mcu", "GND")),
            wire(("drv", "1A"), ("mot", ap)),
            wire(("drv", "1B"), ("mot", am)),
            wire(("drv", "2A"), ("mot", "B+")),
            wire(("drv", "2B"), ("mot", "B-")),
        ];
        if vmot {
            wires.push(wire(("bat", "+"), ("drv", "VMOT")));
        }
        sim(
            vec![
                part("drv", "a4988", props),
                part("mot", "stepper-nema17", &[]),
                part("bat", "battery", &[("voltage", "12")]),
            ],
            wires,
        )
    }

    /// `n` STEP pulses (2 µs high) every `period` s from `t`; DIR, EN as given.
    fn step_pulses(s: &mut CircuitSim, t: &mut f64, n: u32, period: f64, dir: bool, en: bool) {
        for _ in 0..n {
            let lv = |step: bool| {
                [
                    ((0, 0), Some(step)),
                    ((0, 1), Some(dir)),
                    ((0, 4), Some(en)),
                ]
            };
            pins(s, at(*t), &lv(true));
            pins(s, at(*t + 2e-6), &lv(false));
            *t += period;
        }
    }

    fn motor(s: &mut CircuitSim, t: f64, id: &str) -> PartVisual {
        visual(&s.end_frame(at(t), 0.02), id).clone()
    }

    #[test]
    fn a4988_steps_the_nema17_through_the_nets() {
        let mut s = a4988_sim(false, true, &[]);
        let mut t = 0.01;
        step_pulses(&mut s, &mut t, 1, 0.01, true, false);
        t += 0.2;
        let start = motor(&mut s, t, "mot").motor.unwrap().steps;
        // 100 full steps (MS pins pulled low) at 400 steps/s.
        step_pulses(&mut s, &mut t, 100, 1.0 / 400.0, true, false);
        t += 0.2;
        let mv = motor(&mut s, t, "mot").motor.unwrap();
        assert!(
            (mv.steps - start - 100.0).abs() < 0.05,
            "{}",
            mv.steps - start
        );
        assert_eq!(mv.lost, 0);
        let d = motor(&mut s, t, "drv").motor.unwrap();
        assert_eq!(d.state, "on");
        assert_eq!(d.micro, 1);
        assert_eq!(d.steps, 101.0);
        // Both coils at 70.7 % on the full-step (45°) positions.
        assert!((mv.coils[0].abs() - 0.707).abs() < 0.01, "{:?}", mv.coils);
        // DIR low: back.
        step_pulses(&mut s, &mut t, 40, 1.0 / 400.0, false, false);
        t += 0.2;
        assert!((motor(&mut s, t, "mot").motor.unwrap().steps - start - 60.0).abs() < 0.05);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    #[test]
    fn a_swapped_coil_turns_the_stepper_the_other_way() {
        let mut s = a4988_sim(true, true, &[]);
        let mut t = 0.01;
        step_pulses(&mut s, &mut t, 1, 0.01, true, false);
        t += 0.2;
        let start = motor(&mut s, t, "mot").motor.unwrap().steps;
        step_pulses(&mut s, &mut t, 100, 1.0 / 400.0, true, false);
        t += 0.2;
        assert!((motor(&mut s, t, "mot").motor.unwrap().steps - start - -100.0).abs() < 0.05);
    }

    #[test]
    fn a4988_without_vmot_or_with_en_high_does_not_move_it() {
        let mut s = a4988_sim(false, false, &[]);
        let mut t = 0.01;
        step_pulses(&mut s, &mut t, 50, 1.0 / 400.0, true, false);
        t += 0.2;
        assert!(motor(&mut s, t, "mot").motor.unwrap().steps.abs() < 0.6);
        assert_eq!(motor(&mut s, t, "drv").motor.unwrap().state, "no-vmot");
        assert!(
            s.warnings.iter().any(|w| w.starts_with("drv: VMOT is")),
            "{:?}",
            s.warnings
        );
        // EN high: the outputs are off, the shaft turns freely by hand.
        let mut s = a4988_sim(false, true, &[]);
        let mut t = 0.01;
        step_pulses(&mut s, &mut t, 50, 1.0 / 400.0, true, true);
        t += 0.2;
        let d = motor(&mut s, t, "drv").motor.unwrap();
        assert_eq!(d.state, "disabled");
        assert_eq!(d.coils, [0.0, 0.0]);
        assert!(motor(&mut s, t, "mot").motor.unwrap().steps.abs() < 0.6);
        set_props(&mut s, "mot", &[("turn", "36")], at(t));
        t += 0.3;
        assert!((motor(&mut s, t, "mot").motor.unwrap().steps - 20.0).abs() < 0.6);
        // Enabled again it holds: a turn by hand springs back.
        let lv = [
            ((0, 0), Some(false)),
            ((0, 1), Some(true)),
            ((0, 4), Some(false)),
        ];
        pins(&mut s, at(t), &lv);
        t += 0.3;
        let held = motor(&mut s, t, "mot").motor.unwrap().steps;
        set_props(&mut s, "mot", &[("turn", "37.8")], at(t));
        t += 0.3;
        assert!((motor(&mut s, t, "mot").motor.unwrap().steps - held).abs() < 0.05);
    }

    #[test]
    fn a4988_microsteps_reset_and_short_pulses() {
        // MS1 and MS2 high: eighth steps. 80 pulses = 10 full steps.
        let mut s = a4988_sim(false, true, &[]);
        let mut c = s.circuit.clone();
        c.wires.push(wire(("mcu", "3V3"), ("drv", "MS1")));
        c.wires.push(wire(("mcu", "3V3"), ("drv", "MS2")));
        s.set_circuit(&c, 0);
        let mut t = 0.01;
        step_pulses(&mut s, &mut t, 1, 0.01, true, false);
        t += 0.2;
        let start = motor(&mut s, t, "mot").motor.unwrap().steps;
        step_pulses(&mut s, &mut t, 80, 1.0 / 3200.0, true, false);
        t += 0.2;
        assert!((motor(&mut s, t, "mot").motor.unwrap().steps - start - 10.0).abs() < 0.05);
        assert_eq!(motor(&mut s, t, "drv").text.as_deref(), Some("1/8"));
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        // A 0.5 µs STEP pulse.
        let lv = |step| {
            [
                ((0, 0), Some(step)),
                ((0, 1), Some(true)),
                ((0, 4), Some(false)),
            ]
        };
        pins(&mut s, at(t), &lv(true));
        pins(&mut s, at(t) + 8, &lv(false));
        assert!(
            s.warnings
                .iter()
                .any(|w| w.contains("STEP pulse only 0.50 µs")),
            "{:?}",
            s.warnings
        );
        // RST not connected: it floats, the driver stays in reset.
        let mut s = a4988_sim(false, true, &[]);
        let mut c = s.circuit.clone();
        c.wires.retain(|w| w.a.pin != "RST");
        s.set_circuit(&c, 0);
        let mut t = 0.01;
        step_pulses(&mut s, &mut t, 20, 1.0 / 400.0, true, false);
        t += 0.2;
        assert_eq!(motor(&mut s, t, "drv").motor.unwrap().state, "reset");
        assert!(motor(&mut s, t, "mot").motor.unwrap().steps.abs() < 0.6);
        assert!(
            s.warnings
                .iter()
                .any(|w| w.contains("RST is not connected")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn coil_across_two_bridges_warns_and_drv8825_has_32nd_steps() {
        let mut s = a4988_sim(false, true, &[("model", "DRV8825")]);
        let mut c = s.circuit.clone();
        for w in &mut c.wires {
            if w.a.pin == "1B" {
                w.b.pin = "B+".into();
            } else if w.a.pin == "2A" {
                w.b.pin = "A-".into();
            }
        }
        s.set_circuit(&c, 0);
        assert!(
            s.warnings
                .iter()
                .any(|w| w.starts_with("mot: coil A") && w.contains("drv.1A")),
            "{:?}",
            s.warnings
        );
        // DRV8825, M0–M2 high: 1/32.
        let mut s = a4988_sim(false, true, &[("model", "DRV8825")]);
        let mut c = s.circuit.clone();
        for ms in ["MS1", "MS2", "MS3"] {
            c.wires.push(wire(("mcu", "3V3"), ("drv", ms)));
        }
        s.set_circuit(&c, 0);
        let mut t = 0.01;
        step_pulses(&mut s, &mut t, 1, 0.01, true, false);
        t += 0.2;
        let start = motor(&mut s, t, "mot").motor.unwrap().steps;
        step_pulses(&mut s, &mut t, 320, 1.0 / 6400.0, true, false);
        t += 0.2;
        assert!((motor(&mut s, t, "mot").motor.unwrap().steps - start - 10.0).abs() < 0.05);
        assert_eq!(motor(&mut s, t, "drv").motor.unwrap().micro, 32);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    #[test]
    fn stepping_too_fast_loses_steps_with_a_warning() {
        let mut s = a4988_sim(false, true, &[]);
        let mut t = 0.01;
        step_pulses(&mut s, &mut t, 1, 0.01, true, false);
        t += 0.2;
        step_pulses(&mut s, &mut t, 400, 1.0 / 2000.0, true, false);
        let m = motor(&mut s, t, "mot").motor.unwrap();
        assert!(m.lost > 0 && m.stalled, "{m:?}");
        assert!(
            s.warnings.iter().any(|w| w.starts_with("mot: lost steps")),
            "{:?}",
            s.warnings
        );
    }

    /// An L298N on PA0, PA1, PA4, PA6 (IN1–IN4), ENA/ENB on PB0/PB1 (or
    /// jumpers), 12 V on 12V, a NEMA17 on OUT1–OUT4.
    fn l298n_sim(jumpers: &str) -> CircuitSim {
        sim(
            vec![
                part("br", "l298n", &[("jumpers", jumpers)]),
                part("mot", "stepper-nema17", &[]),
                part("bat", "battery", &[("voltage", "12")]),
            ],
            vec![
                wire(("mcu", "PA0"), ("br", "IN1")),
                wire(("mcu", "PA1"), ("br", "IN2")),
                wire(("mcu", "PA4"), ("br", "IN3")),
                wire(("mcu", "PA6"), ("br", "IN4")),
                wire(("mcu", "PB0"), ("br", "ENA")),
                wire(("mcu", "PB1"), ("br", "ENB")),
                wire(("bat", "+"), ("br", "12V")),
                wire(("bat", "-"), ("br", "GND")),
                wire(("br", "GND"), ("mcu", "GND")),
                wire(("br", "OUT1"), ("mot", "A+")),
                wire(("br", "OUT2"), ("mot", "A-")),
                wire(("br", "OUT3"), ("mot", "B+")),
                wire(("br", "OUT4"), ("mot", "B-")),
            ],
        )
    }

    const IN_PINS: [(u8, u8); 4] = [(0, 0), (0, 1), (0, 4), (0, 6)];

    /// IN1–IN4 from the bits of `pattern`, ENA/ENB as given.
    fn coils(s: &mut CircuitSim, t: f64, pattern: u8, en: [bool; 2]) {
        let mut lv: Vec<((u8, u8), Option<bool>)> = IN_PINS
            .iter()
            .enumerate()
            .map(|(i, &p)| (p, Some(pattern >> i & 1 != 0)))
            .collect();
        lv.push(((1, 0), Some(en[0])));
        lv.push(((1, 1), Some(en[1])));
        pins(s, at(t), &lv);
    }

    #[test]
    fn l298n_half_steps_turn_the_stepper_and_a_wrong_order_jitters() {
        // Half steps A+, A+B+, B+, A−B+, A−, A−B−, B−, A+B− (IN1 = bit 0).
        const HALF: [u8; 8] = [
            0b0001, 0b0101, 0b0100, 0b0110, 0b0010, 0b1010, 0b1000, 0b1001,
        ];
        let mut s = l298n_sim("off");
        let mut t = 0.01;
        coils(&mut s, t, HALF[0], [true; 2]);
        t += 0.2;
        let start = motor(&mut s, t, "mot").motor.unwrap().steps;
        for k in 1..=80 {
            coils(&mut s, t, HALF[k % 8], [true; 2]);
            t += 0.004;
        }
        t += 0.2;
        let m = motor(&mut s, t, "mot").motor.unwrap();
        assert!(
            (m.steps - start - 40.0).abs() < 0.05,
            "80 half steps: {}",
            m.steps - start
        );
        assert_eq!(m.lost, 0);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        // 50 % PWM on ENA/ENB: the coil current averages to about half.
        for _ in 0..200 {
            coils(&mut s, t, HALF[0], [true; 2]);
            coils(&mut s, t + 0.0001, HALF[0], [false; 2]);
            t += 0.0002;
        }
        let m = motor(&mut s, t, "mot").motor.unwrap();
        assert!((m.coils[0] - 0.5).abs() < 0.1, "{:?}", m.coils);
        // IN1, IN2, IN3, IN4 one after the other (A+, A−, B+, B−): the field
        // jumps 180° and the rotor jitters.
        let wrong = [0b0001, 0b0010, 0b0100, 0b1000];
        let start = motor(&mut s, t, "mot").motor.unwrap().steps;
        for k in 0..40 {
            coils(&mut s, t, wrong[k % 4], [true; 2]);
            t += 0.01;
        }
        let m = motor(&mut s, t, "mot").motor.unwrap();
        assert!((m.steps - start).abs() < 20.0, "{}", m.steps - start);
        assert!(
            s.warnings.iter().any(|w| w.contains("jumped by 180°")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn l298n_jumpers_enable_the_bridges_and_ignore_ena() {
        let mut s = l298n_sim("on");
        coils(&mut s, 0.01, 0b0001, [false; 2]);
        let m = motor(&mut s, 0.3, "mot").motor.unwrap();
        assert!((m.coils[0] - 1.0).abs() < 0.01, "{:?}", m.coils);
        assert!(
            s.warnings.iter().any(|w| w.contains("ENA jumper is on")),
            "{:?}",
            s.warnings
        );
    }

    fn esc_sim(volts: &str) -> CircuitSim {
        sim(
            vec![
                part("esc", "esc-bldc", &[("kv", "1000")]),
                part("bat", "battery", &[("voltage", volts)]),
            ],
            vec![
                wire(("mcu", "PA0"), ("esc", "SIG")),
                wire(("esc", "GND"), ("mcu", "GND")),
                wire(("bat", "+"), ("esc", "BAT+")),
                wire(("bat", "-"), ("esc", "GND")),
            ],
        )
    }

    fn servo_pulses(s: &mut CircuitSim, t: &mut f64, secs: f64, us: f64) {
        let end = *t + secs;
        while *t < end {
            pins(s, at(*t), &[((0, 0), Some(true))]);
            pins(s, at(*t + us * 1e-6), &[((0, 0), Some(false))]);
            *t += 0.02;
        }
    }

    #[test]
    fn esc_arms_on_minimum_throttle_and_spins_up() {
        let mut s = esc_sim("11.1");
        let mut t = 0.01;
        servo_pulses(&mut s, &mut t, 0.5, 1000.0);
        assert_eq!(motor(&mut s, t, "esc").motor.unwrap().state, "arming");
        servo_pulses(&mut s, &mut t, 0.7, 1000.0);
        let v = motor(&mut s, t, "esc");
        assert_eq!(v.motor.as_ref().unwrap().state, "armed");
        assert_eq!(v.motor.unwrap().beeps, 2);
        servo_pulses(&mut s, &mut t, 2.5, 1600.0);
        let v = motor(&mut s, t, "esc");
        assert!((v.rpm.unwrap() - 0.6 * 11100.0).abs() < 50.0, "{:?}", v.rpm);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        // Signal lost.
        t += 0.6;
        assert_eq!(motor(&mut s, t, "esc").motor.unwrap().state, "failsafe");
        assert!(s.warnings.iter().any(|w| w.contains("failsafe")));
        // Without a battery (here: 3 V) it is off.
        let mut s = esc_sim("3");
        let mut t = 0.01;
        servo_pulses(&mut s, &mut t, 1.5, 1000.0);
        let v = motor(&mut s, t, "esc");
        assert!(v.unpowered);
        assert_eq!(v.motor.unwrap().state, "off");
    }

    /// A BLDC on a 3-phase bridge: INHA/INLA/INHB/INLB/INHC/INLC on
    /// PB0–PB5, halls A/B/C on PA8/PA9/PA10 (pull-ups from the MCU), 12 V.
    fn bldc_sim() -> CircuitSim {
        let mut wires = vec![
            wire(("bat", "+"), ("br", "PVDD")),
            wire(("bat", "-"), ("mcu", "GND")),
            wire(("br", "GND"), ("mcu", "GND")),
            wire(("mot", "GND"), ("mcu", "GND")),
            wire(("mcu", "5V"), ("mot", "VCC")),
            wire(("br", "OUTA"), ("mot", "U")),
            wire(("br", "OUTB"), ("mot", "V")),
            wire(("br", "OUTC"), ("mot", "W")),
            wire(("mot", "HA"), ("mcu", "PA8")),
            wire(("mot", "HB"), ("mcu", "PA9")),
            wire(("mot", "HC"), ("mcu", "PA10")),
        ];
        for (i, n) in ["INHA", "INLA", "INHB", "INLB", "INHC", "INLC"]
            .iter()
            .enumerate()
        {
            wires.push(wire(("mcu", &format!("PB{i}")), ("br", n)));
        }
        sim(
            vec![
                part("br", "bridge-3ph", &[]),
                part("mot", "bldc-hall", &[]),
                part("bat", "battery", &[("voltage", "12")]),
            ],
            wires,
        )
    }

    /// Run a six-step controller against the circuit for `secs`: on every
    /// circuit event it reads the halls and drives the bridge from the
    /// table; `pull_up`: the hall pins have their pull-ups.
    fn commutate(s: &mut CircuitSim, t: &mut f64, secs: f64, swap_ab: bool, pull_up: bool) {
        use crate::tier9::COMMUTATION;
        let end = *t + secs;
        let mut now = at(*t);
        let hall = |s: &CircuitSim, pin: u8| s.mcu_voltage(0, pin).is_some_and(|v| v > VDD / 2.0);
        let code_of = |s: &CircuitSim| {
            let (a, b, c) = (hall(s, 8), hall(s, 9), hall(s, 10));
            let (a, b) = if swap_ab { (b, a) } else { (a, b) };
            a as u8 | (b as u8) << 1 | (c as u8) << 2
        };
        let mut last: Option<Vec<Drive>> = None;
        loop {
            // The halls as they are now (an edge may be due), then the
            // bridge from the table, until they agree.
            let last = last.get_or_insert_with(|| {
                drives(s, |p| match p {
                    (0, 8..=10) if pull_up => Drive::PullUp,
                    _ => Drive::Float,
                })
            });
            s.update(now, last);
            for _ in 0..3 {
                let code = code_of(s);
                let mut on = [false; 6];
                if let Some(&(_, (h, l))) = COMMUTATION.iter().find(|x| x.0 == code) {
                    on[2 * h] = true;
                    on[2 * l + 1] = true;
                }
                let d = drives(s, |p| match p {
                    (1, i @ 0..=5) => {
                        if on[i as usize] {
                            Drive::High
                        } else {
                            Drive::Low
                        }
                    }
                    (0, 8..=10) if pull_up => Drive::PullUp,
                    _ => Drive::Float,
                });
                s.update(now, &d);
                *last = d;
                if code_of(s) == code {
                    break;
                }
            }
            // The next hall edge, or a look every millisecond; a few µs of
            // interrupt latency.
            let next = s
                .next_event()
                .map_or(now + at(1e-3), |e| e + 50)
                .min(now + at(1e-3));
            if next > at(end) {
                break;
            }
            now = next.max(now + 1);
        }
        *t = end;
    }

    #[test]
    fn bldc_on_a_3_phase_bridge_follows_its_hall_sensors() {
        let mut s = bldc_sim();
        let mut t = 0.01;
        commutate(&mut s, &mut t, 1.0, false, true);
        let v = motor(&mut s, t, "mot");
        let rpm = v.rpm.unwrap();
        assert!(rpm > 3000.0 && rpm < 3600.0, "{rpm}");
        assert!(!v.motor.unwrap().stalled);
        assert_eq!(v.text.as_deref().map(str::len), Some(3));
        let br = motor(&mut s, t, "br").motor.unwrap();
        assert_eq!(
            br.coils.iter().filter(|c| c.abs() > 0.5).count(),
            2,
            "{:?}",
            br.coils
        );
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    #[test]
    fn bldc_with_halls_mixed_up_stalls_and_without_pull_ups_warns() {
        let mut s = bldc_sim();
        let mut t = 0.01;
        commutate(&mut s, &mut t, 1.0, true, true);
        let v = motor(&mut s, t, "mot");
        assert!(v.rpm.unwrap().abs() < 300.0, "{:?}", v.rpm);
        assert!(v.motor.unwrap().stalled);
        assert!(
            s.warnings.iter().any(|w| w.contains("does not turn")),
            "{:?}",
            s.warnings
        );
        let mut s = bldc_sim();
        let mut t = 0.01;
        commutate(&mut s, &mut t, 0.05, false, false);
        motor(&mut s, t, "mot");
        motor(&mut s, t + 0.2, "mot");
        assert!(
            s.warnings.iter().any(|w| w.contains("floats when high")),
            "{:?}",
            s.warnings
        );
        // Both switches of a phase on: shoot-through.
        let d = drives(&s, |p| match p {
            (1, 0) | (1, 1) => Drive::High,
            _ => Drive::Float,
        });
        s.update(at(0.2), &d);
        assert!(
            !s.warnings.iter().any(|w| w.contains("shoot-through")),
            "not for an overlap of no time yet"
        );
        // A millisecond later: the display frame sees it still on.
        let br = motor(&mut s, 0.201, "br").motor.unwrap();
        assert!(br.shoot_through);
        assert!(
            s.warnings.iter().any(|w| w.contains("shoot-through")),
            "{:?}",
            s.warnings
        );
    }

    // ------------------------------------------------- M23: PWM on the bridge

    /// Six-step with PWM, as TIM1 does it: the phase to the supply chops
    /// at `duty` of a `period` with its low side the complement (`dead`
    /// time between them; `invert_low`: the low side's polarity wrong),
    /// the phase to ground on. The table is read at each period start.
    fn commutate_pwm(
        s: &mut CircuitSim,
        t: &mut f64,
        secs: f64,
        duty: f64,
        dead: f64,
        invert_low: bool,
    ) {
        use crate::tier9::COMMUTATION;
        let period = 50e-6;
        let hall = |s: &CircuitSim, pin: u8| s.mcu_voltage(0, pin).is_some_and(|v| v > VDD / 2.0);
        let end = *t + secs;
        let mut start = *t;
        while start < end {
            let code = hall(s, 8) as u8 | (hall(s, 9) as u8) << 1 | (hall(s, 10) as u8) << 2;
            let (h, l) = COMMUTATION
                .iter()
                .find(|x| x.0 == code)
                .map_or((9, 9), |x| x.1);
            // (time, high-side on, its low side on) through one period.
            let on = duty * period;
            let steps = [
                (0.0, false, false),
                (dead, true, false),
                (on, false, false),
                (on + dead, false, true),
            ];
            for (dt, hi, lo) in steps {
                let lo = lo ^ invert_low;
                let d = drives(s, |p| match p {
                    (1, i @ 0..=5) => {
                        let (ph, low) = (i as usize / 2, i % 2 == 1);
                        let level = if ph == h {
                            if low {
                                lo
                            } else {
                                hi
                            }
                        } else {
                            ph == l && low
                        };
                        if level {
                            Drive::High
                        } else {
                            Drive::Low
                        }
                    }
                    (0, 8..=10) => Drive::PullUp,
                    _ => Drive::Float,
                });
                s.update(at(start + dt), &d);
            }
            start += period;
        }
        *t = end;
    }

    #[test]
    fn bridge_averages_pwm_so_the_bldc_speed_follows_the_duty() {
        let rpm_at = |duty: f64| {
            let mut s = bldc_sim();
            let mut t = 0.01;
            commutate_pwm(&mut s, &mut t, 0.6, duty, 500e-9, false);
            let frame = s.end_frame(at(t), 0.6);
            let v = visual(&frame, "mot").clone();
            let br = visual(&frame, "br").motor.clone().unwrap();
            assert!(s.warnings.is_empty(), "{:?}", s.warnings);
            assert!(!br.shoot_through);
            (v.rpm.unwrap(), br)
        };
        let (slow, _) = rpm_at(0.25);
        let (half, br) = rpm_at(0.5);
        let (fast, _) = rpm_at(0.9);
        assert!(
            slow > 300.0 && slow < half && half < fast,
            "{slow} {half} {fast}"
        );
        // Speed about proportional to the duty (no-load 3300 rpm at 12 V).
        assert!((half - 0.5 * 3300.0).abs() < 400.0, "{half}");
        assert!((fast - 0.9 * 3300.0).abs() < 400.0, "{fast}");
        // The duty bars: each high side chops at 50 % for a third of the
        // time and its low side the rest of those periods; each low side is
        // also on for a third.
        assert_eq!(br.duty.len(), 6);
        for k in 0..3 {
            assert!(br.duty[k] > 0.0 && br.duty[k] < 0.5, "{:?}", br.duty);
            assert!(br.duty[3 + k] > br.duty[k], "{:?}", br.duty);
        }
    }

    #[test]
    fn a_chopping_phase_in_its_dead_time_stays_on_the_low_diode() {
        let mut s = bldc_sim();
        let mut t = 0.01;
        commutate_pwm(&mut s, &mut t, 0.1, 0.5, 500e-9, false);
        let k = s.phase_out["br"]
            .0
            .iter()
            .position(|d| matches!(d, PhaseDrive::Duty(_)))
            .expect("a chopping phase");
        // Both of its switches off, as in the dead time after the high
        // side: the motor current goes on through the low side's diode, so
        // the output is at ground (not floating at the star point).
        let mut d = s.drives.clone().unwrap()[..s.mcu.len()].to_vec();
        let pins = s.mcu_pins();
        for (i, p) in pins.iter().enumerate() {
            if *p == (1, 2 * k as u8) || *p == (1, 2 * k as u8 + 1) {
                d[i] = Drive::Low;
            }
        }
        s.update(at(t) + 2, &d);
        let out = ["br.OUTA", "br.OUTB", "br.OUTC"][k];
        assert_eq!(s.legs[k], Drive::Low);
        assert!(probe(&s, out).abs() < 0.5, "{}", probe(&s, out));
    }

    #[test]
    fn overlapping_switches_warn_of_shoot_through_and_dead_time_does_not() {
        // No dead time: the low side turns on as the high side turns off —
        // faster than the switch turns off.
        let mut s = bldc_sim();
        let mut t = 0.01;
        commutate_pwm(&mut s, &mut t, 0.02, 0.5, 0.0, false);
        let shoot = |s: &CircuitSim| s.warnings.iter().any(|w| w.contains("shoot-through"));
        assert!(shoot(&s), "{:?}", s.warnings);
        let br = motor(&mut s, t, "br").motor.unwrap();
        assert!(br.shoot_through);
        // 100 ns is shorter than the switch's turn-off time too.
        let mut s = bldc_sim();
        let mut t = 0.01;
        commutate_pwm(&mut s, &mut t, 0.02, 0.5, 100e-9, false);
        assert!(shoot(&s));
        // The low side's polarity inverted: on together with the high side.
        let mut s = bldc_sim();
        let mut t = 0.01;
        commutate_pwm(&mut s, &mut t, 0.02, 0.5, 500e-9, true);
        assert!(shoot(&s), "{:?}", s.warnings);
        // 500 ns of dead time: fine, and the frame says so.
        let mut s = bldc_sim();
        let mut t = 0.01;
        commutate_pwm(&mut s, &mut t, 0.05, 0.5, 500e-9, false);
        assert!(!shoot(&s), "{:?}", s.warnings);
        assert!(!motor(&mut s, t, "br").motor.unwrap().shoot_through);
    }

    #[test]
    fn a_bridge_whose_pwm_stops_lets_the_motor_coast() {
        let mut s = bldc_sim();
        let mut t = 0.01;
        commutate_pwm(&mut s, &mut t, 0.3, 0.6, 500e-9, false);
        let before = motor(&mut s, t, "mot").rpm.unwrap();
        assert!(before > 1000.0, "{before}");
        // Every input low (a break): one wake-up a PWM period later
        // finds the phases static — no more current.
        let d = drives(&s, |p| match p {
            (0, 8..=10) => Drive::PullUp,
            (1, 0..=5) => Drive::Low,
            _ => Drive::Float,
        });
        s.update(at(t), &d);
        let wake = s.next_event().expect("a wake-up for the stopped PWM");
        assert!(wake <= at(t + 60e-6), "{wake}");
        s.update(wake, &d);
        let v = motor(&mut s, t + 0.2, "mot");
        assert!(v.motor.unwrap().coils.iter().all(|c| c.abs() < 1e-9));
        let after = v.rpm.unwrap();
        assert!(
            after > 0.0 && after < before,
            "coasting down: {before} → {after}"
        );
    }

    #[test]
    fn a_bridge_whose_pwm_stops_wakes_the_simulation_to_let_go() {
        // Only a bridge: nothing else would look at it again.
        let mut s = sim(
            vec![
                part("br", "bridge-3ph", &[]),
                part("bat", "battery", &[("voltage", "12")]),
            ],
            vec![
                wire(("bat", "+"), ("br", "PVDD")),
                wire(("bat", "-"), ("mcu", "GND")),
                wire(("br", "GND"), ("mcu", "GND")),
                wire(("mcu", "PB0"), ("br", "INHA")),
            ],
        );
        let level = |s: &CircuitSim, on: bool| {
            drives(s, |p| match p {
                (1, 0) if on => Drive::High,
                (1, 0) => Drive::Low,
                _ => Drive::Float,
            })
        };
        let mut t = 0.01;
        for _ in 0..4 {
            let on = level(&s, true);
            s.update(at(t), &on);
            let off = level(&s, false);
            s.update(at(t + 15e-6), &off);
            t += 50e-6;
        }
        let duty = |s: &CircuitSim| match s.phase_out["br"].0[0] {
            PhaseDrive::Duty(d) => d,
            d => panic!("{d:?}"),
        };
        assert!((299..=301).contains(&duty(&s)), "{}", duty(&s));
        // No more edges: a wake-up just after the next one is overdue.
        let wake = s.next_event().expect("a wake-up for the stopped PWM");
        assert!(wake > at(t) && wake <= at(t + 20e-6), "{wake} vs {}", at(t));
        assert!((299..=301).contains(&duty(&s)));
        let off = level(&s, false);
        s.update(wake, &off);
        assert_eq!(s.phase_out["br"].0[0], PhaseDrive::Float);
        assert_eq!(s.next_event(), None);
    }

    // ------------------------------------- M28: windings in the nodal solve

    fn probe(s: &CircuitSim, name: &str) -> f64 {
        s.voltage(&s.probe_pin(name)).unwrap()
    }

    #[test]
    fn driver_outputs_show_their_voltage_and_the_mcu_reads_it() {
        // L298N, jumpers on, IN1 high: OUT1 at 12 V less one switch's drop
        // at the coil's current, OUT2 at one switch's drop above ground.
        let mut s = l298n_sim("off");
        let mut c = s.circuit.clone();
        // OUT1 through a 10 k / 4.7 k divider to PA7.
        c.parts.push(part("r1", "resistor", &[("ohms", "10k")]));
        c.parts.push(part("r2", "resistor", &[("ohms", "4.7k")]));
        c.wires.push(wire(("br", "OUT1"), ("r1", "1")));
        c.wires.push(wire(("r1", "2"), ("mcu", "PA7")));
        c.wires.push(wire(("mcu", "PA7"), ("r2", "1")));
        c.wires.push(wire(("r2", "2"), ("mcu", "GND")));
        s.set_circuit(&c, 0);
        coils(&mut s, 0.01, 0b0001, [true; 2]);
        let i = 12.0 / (STEPPER_COIL_R + 2.0 * L298N_R_ON);
        assert!((probe(&s, "br.OUT1") - (12.0 - i * L298N_R_ON)).abs() < 0.05);
        assert!((probe(&s, "br.OUT2") - i * L298N_R_ON).abs() < 0.05);
        assert!((probe(&s, "mot.A+") - probe(&s, "br.OUT1")).abs() < 1e-9);
        let pa7 = s.mcu_pins().iter().position(|&p| p == (0, 7)).unwrap();
        let level = |s: &mut CircuitSim, pattern: u8, t: f64| {
            let mut lv: Vec<((u8, u8), Option<bool>)> = IN_PINS
                .iter()
                .enumerate()
                .map(|(i, &p)| (p, Some(pattern >> i & 1 != 0)))
                .collect();
            lv.push(((1, 0), Some(true)));
            lv.push(((1, 1), Some(true)));
            let d = drives(s, |p| match lv.iter().find(|(q, _)| *q == p) {
                Some((_, Some(true))) => Drive::High,
                Some((_, Some(false))) => Drive::Low,
                _ => Drive::Float,
            });
            s.update(at(t), &d);
            s.inputs_now[pa7]
        };
        assert_eq!(level(&mut s, 0b0001, 0.02), Some(true), "OUT1 high");
        // IN1 low, IN2 high: OUT1 low, the coil the other way.
        assert_eq!(level(&mut s, 0b0010, 0.03), Some(false));
        assert!(probe(&s, "br.OUT1") < 1.5, "{}", probe(&s, "br.OUT1"));
        assert!(probe(&s, "br.OUT2") > 10.5);
        // An analog probe logs each change.
        s.set_voltage_probes(&["br.OUT1".to_string()], at(0.03));
        level(&mut s, 0b0001, 0.04);
        let log = s.take_voltage_log();
        assert_eq!(log.len(), 2, "{log:?}");
        assert!(log[0].1[0].unwrap() < 1.5 && log[1].1[0].unwrap() > 10.5);
        // A 3-phase bridge: OUTA high, OUTB low, OUTC off.
        let mut s = bldc_sim();
        let d = drives(&s, |p| match p {
            (1, 0) | (1, 3) => Drive::High,
            (1, _) => Drive::Low,
            (0, 8..=10) => Drive::PullUp,
            _ => Drive::Float,
        });
        s.update(at(0.01), &d);
        // Standing: the stall current through two phases, two switches and
        // the supply's own resistance.
        let i = 12.0 / (2.0 * BLDC_R + 2.0 * BRIDGE_R_ON + R_SUPPLY);
        let (a, b, c) = (
            probe(&s, "br.OUTA"),
            probe(&s, "br.OUTB"),
            probe(&s, "br.OUTC"),
        );
        assert!(
            (a - (12.0 - i * (R_SUPPLY + BRIDGE_R_ON))).abs() < 1e-3,
            "{a}"
        );
        assert!((b - i * BRIDGE_R_ON).abs() < 1e-3, "{b}");
        // OUTC floats at the star point, half way.
        assert!((c - (a + b) / 2.0).abs() < 1e-3, "{c}");
        assert!(
            !s.warnings.iter().any(|w| w.contains("short")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn editing_a_series_resistor_with_the_drive_held_changes_the_coil_current() {
        // The motors' coefficients are solved again after a circuit edit
        // even when the windings and the drive key stay the same.
        let mut s = l298n_sim("off");
        let mut c = s.circuit.clone();
        c.parts.push(part("rs", "resistor", &[("ohms", "25")]));
        for w in &mut c.wires {
            if w.b.pin == "A+" {
                w.b = PinRef::new("rs", "1");
            }
        }
        c.wires.push(wire(("rs", "2"), ("mot", "A+")));
        s.set_circuit(&c, 0);
        coils(&mut s, 0.01, 0b0101, [true; 2]);
        let m = motor(&mut s, 0.3, "mot").motor.unwrap();
        let with_25 = 12.0 / (STEPPER_COIL_R + 25.0 + 2.0 * L298N_R_ON) / STEPPER_RATED;
        assert!((m.coils[0] - with_25).abs() < 0.02, "{:?}", m.coils);
        for p in &mut c.parts {
            if p.id == "rs" {
                p.props.insert("ohms".into(), "75".into());
            }
        }
        s.set_circuit(&c, at(0.3));
        coils(&mut s, 0.31, 0b0101, [true; 2]);
        let m = motor(&mut s, 0.6, "mot").motor.unwrap();
        let with_75 = 12.0 / (STEPPER_COIL_R + 75.0 + 2.0 * L298N_R_ON) / STEPPER_RATED;
        assert!(
            (m.coils[0] - with_75).abs() < 0.02,
            "{:?} vs {with_75}",
            m.coils
        );
        // The probes agree: the drop across it is I × 75 Ω.
        let drop = probe(&s, "rs.1") - probe(&s, "rs.2");
        assert!(
            (drop - m.coils[0] * STEPPER_RATED * 75.0).abs() < 0.05,
            "{drop}"
        );
    }

    #[test]
    fn a_series_resistor_limits_the_coil_current() {
        // Coil A through 25 Ω: 12 V over 25 + 25 + 2 × 2.5 Ω.
        let mut s = l298n_sim("off");
        let mut c = s.circuit.clone();
        c.parts.push(part("rs", "resistor", &[("ohms", "25")]));
        for w in &mut c.wires {
            if w.b.pin == "A+" {
                w.b = PinRef::new("rs", "1");
            }
        }
        c.wires.push(wire(("rs", "2"), ("mot", "A+")));
        s.set_circuit(&c, 0);
        coils(&mut s, 0.01, 0b0101, [true; 2]);
        let m = motor(&mut s, 0.3, "mot").motor.unwrap();
        let with_r = 12.0 / (2.0 * STEPPER_COIL_R + 2.0 * L298N_R_ON) / STEPPER_RATED;
        assert!(
            (m.coils[0] - with_r).abs() < 0.02,
            "{:?} vs {with_r}",
            m.coils
        );
        assert!((m.coils[1] - 1.0).abs() < 0.02, "{:?}", m.coils);
        // The drop across it shows: I × 25 Ω.
        let drop = probe(&s, "rs.1") - probe(&s, "rs.2");
        assert!(
            (drop - with_r * STEPPER_RATED * 25.0).abs() < 0.05,
            "{drop}"
        );
        // No wiring warning: one end through a resistor is a circuit.
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        // And it still steps (half steps, slowly: less torque).
        const HALF: [u8; 8] = [
            0b0001, 0b0101, 0b0100, 0b0110, 0b0010, 0b1010, 0b1000, 0b1001,
        ];
        let mut t = 0.3;
        let start = motor(&mut s, t, "mot").motor.unwrap().steps;
        for k in 1..=40 {
            coils(&mut s, t, HALF[(k + 1) % 8], [true; 2]);
            t += 0.01;
        }
        t += 0.2;
        let m = motor(&mut s, t, "mot").motor.unwrap();
        assert!((m.steps - start - 20.0).abs() < 0.1, "{}", m.steps - start);
        // Stepping again and let go (both enables low): the open coils
        // show their back-EMF across them as the rotor turns on.
        for k in 0..12 {
            coils(&mut s, t, HALF[(k + 3) % 8], [true; 2]);
            t += 0.004;
        }
        coils(&mut s, t, HALF[7], [false; 2]);
        let (e, w) = {
            let m = &s.steppers["mot"];
            (m.emf_at(s.seconds_at(at(t))), m.omega)
        };
        assert!(w.abs() > 1.0, "{w}");
        for (k, (p, n)) in [("mot.A+", "mot.A-"), ("mot.B+", "mot.B-")]
            .iter()
            .enumerate()
        {
            let across = probe(&s, p) - probe(&s, n);
            assert!(
                (across - e[k]).abs() < 1e-3 + 0.01 * e[k].abs(),
                "{across} vs {e:?}"
            );
        }
        assert!(e[0].abs().max(e[1].abs()) > 0.05, "{e:?}");
        // Without the resistor (the plain L298N) the coil gets 1.0.
        let mut s = l298n_sim("off");
        coils(&mut s, 0.01, 0b0101, [true; 2]);
        let m = motor(&mut s, 0.3, "mot").motor.unwrap();
        assert!((m.coils[0] - 1.0).abs() < 0.02, "{:?}", m.coils);
    }

    #[test]
    fn a_floating_phase_shows_the_back_emf_on_top_of_the_star_point() {
        let mut s = bldc_sim();
        let mut t = 0.01;
        commutate(&mut s, &mut t, 0.5, false, true);
        assert!(motor(&mut s, t, "mot").rpm.unwrap() > 2500.0);
        // Look at it between hall edges: one phase high, one low, one off.
        let mut seen = 0;
        let mut signs = BTreeSet::new();
        for _ in 0..200 {
            t += 0.37e-3;
            let d = s.drives.clone().unwrap()[..s.mcu.len()].to_vec();
            s.update(at(t), &d);
            let st = &s.phase_out["br"].0;
            let Some(w) = st.iter().position(|d| *d == PhaseDrive::Float) else {
                continue;
            };
            let Some(Device::Bldc(b)) = s.devices.get("mot") else {
                panic!()
            };
            let e = b.emf_at(s.seconds_at(at(t)));
            let names = ["br.OUTA", "br.OUTB", "br.OUTC"];
            let (u, v) = ((w + 1) % 3, (w + 2) % 3);
            // V(W) − mean of the driven two = e_W − (e_U + e_V)/2.
            let mid = (probe(&s, names[u]) + probe(&s, names[v])) / 2.0;
            let got = probe(&s, names[w]) - mid;
            let want = e[w] - (e[u] + e[v]) / 2.0;
            assert!((got - want).abs() < 0.05, "{got} vs {want}");
            signs.insert(got > 0.0);
            seen += 1;
        }
        assert!(seen > 100);
        assert_eq!(signs.len(), 2, "it crosses zero");
        // Let go: every phase floats, a virtual neutral (3 × 10 kΩ) shows
        // each phase's back-EMF.
        let mut c = s.circuit.clone();
        for (k, ph) in ["U", "V", "W"].iter().enumerate() {
            let id = format!("rn{k}");
            c.parts.push(part(&id, "resistor", &[("ohms", "10k")]));
            c.wires.push(wire(("mot", ph), (&id, "1")));
            c.wires.push(wire((&id, "2"), ("rn0", "2")));
        }
        s.set_circuit(&c, at(t));
        let off = drives(&s, |p| match p {
            (0, 8..=10) => Drive::PullUp,
            (1, _) => Drive::Low,
            _ => Drive::Float,
        });
        s.update(at(t), &off);
        t += 1e-3;
        s.update(at(t), &off);
        s.set_voltage_probes(&["mot.U".into(), "rn0.2".into()], at(t));
        let Some(Device::Bldc(b)) = s.devices.get("mot") else {
            panic!()
        };
        let e = b.emf_at(s.seconds_at(at(t)));
        let u = probe(&s, "mot.U") - probe(&s, "rn0.2");
        assert!(e[0].abs() > 0.5, "{e:?}");
        assert!((u - e[0]).abs() < 0.01 * e[0].abs() + 1e-3, "{u} vs {e:?}");
        // While it coasts the probe is sampled without anything changing:
        // every 20 µs (the halls change only every few hundred µs).
        let step = (EMF_PROBE_INTERVAL * MHZ) as Cycles + 1;
        let mut now = at(t);
        for _ in 0..20 {
            let next = s.next_event().expect("a sample of the moving probe");
            assert!(next > now && next <= now + step, "{next} after {now}");
            s.update(next, &off);
            now = next;
        }
        let log = s.take_voltage_log();
        assert!(
            log.len() >= 20 && log[0].1[0] != log[1].1[0],
            "{}",
            log.len()
        );
    }

    #[test]
    fn a4988_outputs_drive_each_coil_one_way_at_the_regulated_current() {
        let mut s = a4988_sim(false, true, &[]);
        let mut t = 0.01;
        step_pulses(&mut s, &mut t, 1, 0.01, true, false);
        t += 0.2;
        // One full step from home (45°) to 135°: coil 1 at −70.7 %, coil 2
        // at +70.7 %.
        let m = motor(&mut s, t, "mot").motor.unwrap();
        assert!(m.coils[0] < -0.6 && m.coils[1] > 0.6, "{:?}", m.coils);
        let (i1, i2) = (-m.coils[0] * STEPPER_RATED, m.coils[1] * STEPPER_RATED);
        let vmot = probe(&s, "drv.VMOT");
        assert!(vmot > 11.9);
        // Coil 1 driven backwards: 1A to GND, 1B to VMOT, each through
        // the switch's resistance at the regulated current.
        let (a1, b1) = (probe(&s, "drv.1A"), probe(&s, "drv.1B"));
        assert!((a1 - i1 * A4988_R_ON).abs() < 1e-3, "{a1}");
        assert!((b1 - (vmot - i1 * A4988_R_ON)).abs() < 1e-3, "{b1} {vmot}");
        // Coil 2 forwards: 2A to VMOT, 2B to GND.
        let (a2, b2) = (probe(&s, "drv.2A"), probe(&s, "drv.2B"));
        assert!((a2 - (vmot - i2 * A4988_R_ON)).abs() < 1e-3, "{a2}");
        assert!((b2 - i2 * A4988_R_ON).abs() < 1e-3, "{b2}");
        // Two more steps (315°): both turned round.
        step_pulses(&mut s, &mut t, 2, 0.01, true, false);
        t += 0.2;
        let m = motor(&mut s, t, "mot").motor.unwrap();
        assert!(m.coils[0] > 0.6 && m.coils[1] < -0.6, "{:?}", m.coils);
        assert!(probe(&s, "drv.1A") > 11.5 && probe(&s, "drv.1B") < 0.5);
        assert!(probe(&s, "drv.2A") < 0.5 && probe(&s, "drv.2B") > 11.5);
        // Disabled: the outputs let go.
        step_pulses(&mut s, &mut t, 1, 0.01, true, true);
        t += 0.2;
        motor(&mut s, t, "mot");
        assert!((probe(&s, "drv.1A") - probe(&s, "drv.1B")).abs() < 1e-3);
    }

    /// A sensorless BLDC on a 3-phase bridge (INH/INL on PB0–PB5), each
    /// phase through 10 k / 2.2 k to PA1, PA4, PC1, and a virtual neutral
    /// (10 k from each of those) on PC0.
    fn sensorless_sim() -> CircuitSim {
        let mut parts = vec![
            part("br", "bridge-3ph", &[]),
            part("mot", "bldc", &[]),
            part("bat", "battery", &[("voltage", "12")]),
        ];
        let mut wires = vec![
            wire(("bat", "+"), ("br", "PVDD")),
            wire(("bat", "-"), ("mcu", "GND")),
            wire(("br", "GND"), ("mcu", "GND")),
        ];
        for (i, n) in ["INHA", "INLA", "INHB", "INLB", "INHC", "INLC"]
            .iter()
            .enumerate()
        {
            wires.push(wire(("mcu", &format!("PB{i}")), ("br", n)));
        }
        for (out, ph, pin) in [
            ("OUTA", "U", "PA1"),
            ("OUTB", "V", "PA4"),
            ("OUTC", "W", "PC1"),
        ] {
            let (a, b, n) = (format!("{ph}1"), format!("{ph}2"), format!("{ph}n"));
            parts.push(part(&a, "resistor", &[("ohms", "10k")]));
            parts.push(part(&b, "resistor", &[("ohms", "2.2k")]));
            parts.push(part(&n, "resistor", &[("ohms", "10k")]));
            wires.push(wire(("br", out), ("mot", ph)));
            wires.push(wire(("br", out), (&a, "1")));
            wires.push(wire((&a, "2"), (&b, "1")));
            wires.push(wire((&b, "2"), ("mcu", "GND")));
            wires.push(wire((&a, "2"), ("mcu", pin)));
            wires.push(wire((&a, "2"), (&n, "1")));
            wires.push(wire((&n, "2"), ("mcu", "PC0")));
        }
        sim(parts, wires)
    }

    /// The firmware's sensorless six-step (`hal-bldc-sensorless`) in Rust:
    /// 20 kHz PWM on the high side (`duty`), the floating phase and the
    /// neutral read at the middle of the on-time, a commutation half a step
    /// after each zero crossing; aligned and ramped open loop first.
    /// Returns (commutations, crossings) in closed loop and, for each
    /// crossing, the floating phase's back-EMF over its amplitude then.
    fn sensorless_run(s: &mut CircuitSim, secs: f64, duty: f64) -> (u32, u32, Vec<f64>) {
        const HIGH: [usize; 6] = [0, 1, 1, 2, 2, 0];
        const LOW: [usize; 6] = [2, 2, 0, 0, 1, 1];
        const FLOAT: [usize; 6] = [1, 0, 2, 1, 0, 2];
        const RISING: [bool; 6] = [true, false, true, false, true, false];
        const SENSE: [(u8, u8); 3] = [(0, 1), (0, 4), (2, 1)];
        let period = 50e-6;
        let (mut step, mut comm_at, mut step_len) = (0usize, 0.0, 0.02);
        let mut ramp = 0.02;
        let mut due: Option<f64> = None;
        let mut zc_seen = false;
        let (mut comms, mut zcs, mut emf_at_zc) = (0, 0, Vec::new());
        let mut t = 0.0;
        let align = 0.5;
        let mut closed = false;
        while t < secs {
            // The bridge for this period: on for duty × period, the low
            // side the complement, 500 ns of dead time between them.
            let dead = 500e-9;
            let phases = [
                (0.0, false, false),
                (dead, true, false),
                (duty * period, false, false),
                (duty * period + dead, false, true),
            ];
            for (dt, on, comp) in phases {
                let d = drives(s, |p| match p {
                    (1, i @ 0..=5) => {
                        let (ph, low) = (i as usize / 2, i % 2 == 1);
                        let level = if ph == HIGH[step] {
                            if low {
                                comp
                            } else {
                                on
                            }
                        } else {
                            ph == LOW[step] && low
                        };
                        if level {
                            Drive::High
                        } else {
                            Drive::Low
                        }
                    }
                    _ => Drive::Float,
                });
                s.update(at(t + dt), &d);
                if !on {
                    continue;
                }
                // Middle of the on-time: sample.
                let ts = t + duty * period / 2.0;
                s.refresh(at(ts));
                let v = |p: (u8, u8)| s.mcu_voltage(p.0, p.1).unwrap();
                let diff = v(SENSE[FLOAT[step]]) - v((2, 0));
                let since = ts - comm_at;
                if closed && !zc_seen && since > step_len / 4.0 && (diff > 0.0) == RISING[step] {
                    zc_seen = true;
                    zcs += 1;
                    due = Some(ts + since);
                    let Some(Device::Bldc(b)) = s.devices.get("mot") else {
                        panic!()
                    };
                    let e = b.emf_at(s.seconds_at(at(ts)));
                    let amp = e.iter().map(|x| x.abs()).fold(0.0, f64::max);
                    emf_at_zc.push(e[FLOAT[step]] / amp);
                }
            }
            t += period;
            if t < align {
                continue;
            }
            let next = due.get_or_insert(t + ramp);
            if t >= *next {
                step = (step + 1) % 6;
                step_len = (3.0 * step_len + (t - comm_at)) / 4.0;
                comm_at = t;
                zc_seen = false;
                due = None;
                if closed {
                    comms += 1;
                } else {
                    ramp *= 31.0 / 32.0;
                    closed = ramp <= 0.004;
                }
            }
        }
        (comms, zcs, emf_at_zc)
    }

    #[test]
    fn sensorless_bldc_runs_on_its_back_emf_zero_crossings() {
        let mut s = sensorless_sim();
        let (comms, zcs, emf) = sensorless_run(&mut s, 2.5, 0.5);
        let v = motor(&mut s, 2.5, "mot");
        let rpm = v.rpm.unwrap();
        // Half the supply: about half the no-load speed.
        assert!(rpm > 1300.0 && rpm < 1900.0, "{rpm}");
        assert!(comms > 300, "{comms}");
        // Every commutation came from a crossing.
        assert!(zcs + 2 >= comms, "{zcs} crossings, {comms} commutations");
        // After the hand-over from the ramp (the rotor lags the open-loop
        // field then), each crossing is found within a sample of the real
        // one: the floating phase's back-EMF is then near zero.
        let worst = emf[5..].iter().map(|e| e.abs()).fold(0.0, f64::max);
        assert!(worst < 0.1, "{worst}");
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        // No sensorless part: the hall motor's halls are not needed.
        assert!(motor(&mut s, 2.5, "mot").text.is_none());
    }

    #[test]
    fn thermocouples_answer_spi_receive_only_and_bit_banged_reads() {
        use crate::thermocouple::{decode_max31855, decode_max6675};
        let mut s = sim(
            vec![
                part("k", "max6675", &[("temp", "100")]),
                part("j", "max31855", &[("temp", "300"), ("ambient", "22")]),
                part("x", "max31855", &[("unplugged", "1")]),
            ],
            vec![
                wire(("k", "VCC"), ("mcu", "3V3")),
                wire(("k", "GND"), ("mcu", "GND_1")),
                wire(("k", "SCK"), ("mcu", "PA5")),
                wire(("k", "SO"), ("mcu", "PA6")),
                wire(("k", "CS"), ("mcu", "PB6")),
                wire(("j", "VIN"), ("mcu", "3V3")),
                wire(("j", "GND"), ("mcu", "GND_1")),
                wire(("j", "CLK"), ("mcu", "PA5")),
                wire(("j", "DO"), ("mcu", "PA6")),
                wire(("j", "CS"), ("mcu", "PC7")),
                wire(("x", "VIN"), ("mcu", "3V3")),
                wire(("x", "GND"), ("mcu", "GND_1")),
                wire(("x", "CLK"), ("mcu", "PA5")),
                wire(("x", "DO"), ("mcu", "PA6")),
                wire(("x", "CS"), ("mcu", "PB10")),
            ],
        );
        let (sck, miso) = ((0, 5), (0, 6));
        let pins = s.mcu_pins();
        let so = pins.iter().position(|&p| p == miso).unwrap();
        // Levels of SCK (None: the SPI peripheral's) and the three CS lines.
        let set = |s: &mut CircuitSim, t: Cycles, clk: Option<bool>, sel: Option<(u8, u8)>| {
            let d = drives(s, |p| {
                let high = match p {
                    (0, 5) => match clk {
                        Some(c) => c,
                        None => return Drive::Float,
                    },
                    (1, 6) | (2, 7) | (1, 10) => sel != Some(p),
                    _ => return Drive::Float,
                };
                if high {
                    Drive::High
                } else {
                    Drive::Low
                }
            });
            s.update(t, &d)
        };
        let ms = |m: f64| (m * 16e3) as Cycles;
        set(&mut s, 0, None, None);
        // Hardware SPI, 2-line (MOSI is not wired) at 2.625 MHz, mode 0.
        s.spi_clock(sck, 2.625e6, false, false);
        let read = |s: &mut CircuitSim, t: Cycles, cs: (u8, u8), n: usize, rx: bool| {
            set(s, t, None, Some(cs));
            let w = (0..n).fold(0u32, |a, _| {
                let b = if rx {
                    s.spi_rx(t, sck, Some(miso))
                } else {
                    s.spi(t, sck, (0, 7), Some(miso), 0)
                };
                a << 8 | b as u32
            });
            set(s, t + 100, None, None);
            w
        };
        let k = read(&mut s, ms(300.0), (1, 6), 2, false);
        let (c, open) = decode_max6675(k as u16);
        assert!(!open && (c - 100.5).abs() < 0.3, "{k:04X}");
        // Receive-only: MAX31855, 32 bits.
        let (hot, cold, f) = decode_max31855(read(&mut s, ms(310.0), (2, 7), 4, true));
        assert_eq!((cold, f), (22.0, 0));
        // (E(300) − E(22)) / 41.276 µV/°C + 22: the straight line reads low.
        assert_eq!(hot, 296.5);
        let w = read(&mut s, ms(320.0), (1, 10), 4, true);
        assert_eq!((w & 7, w >> 16 & 1), (1, 1), "open: OC and the fault bit");
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        // The part shows the word the next read gives.
        let v = s.end_frame(ms(330.0), 0.01);
        assert_eq!(
            visual(&v, "k").text.as_deref(),
            Some(&*format!("{:04X}", k & !1))
        );
        // Bit-banged: SCK as a GPIO, SO read on the rising edges.
        let mut t = ms(600.0);
        let mut level = set(&mut s, t, Some(false), Some((1, 6))).unwrap();
        let mut bits = 0u32;
        for _ in 0..16 {
            if let Some(l) = set(&mut s, t + 10, Some(true), Some((1, 6))) {
                level = l;
            }
            bits = bits << 1 | level[so].unwrap_or(true) as u32;
            if let Some(l) = set(&mut s, t + 20, Some(false), Some((1, 6))) {
                level = l;
            }
            t += 20;
        }
        assert_eq!(bits & !1, k & !1, "{bits:04X}");
        // Too soon after the last read: the conversion was stopped.
        set(&mut s, t + 10, None, None);
        read(&mut s, t + ms(50.0), (1, 6), 2, false);
        assert!(
            s.warnings
                .iter()
                .any(|w| w.starts_with("k: read 50 ms after CS went high")),
            "{:?}",
            s.warnings
        );
    }
    /// M35: two MCP2515 modules on SPI1 (CS PB6 and PB0), INT of `b` on
    /// PA10, CANH to CANH and CANL to CANL.
    fn can_pair(props: &[(&str, &str)]) -> CircuitSim {
        let mut w = vec![];
        for (id, cs) in [("a", "PB6"), ("b", "PB0")] {
            w.extend([
                wire((id, "VCC"), ("mcu", "5V")),
                wire((id, "GND"), ("mcu", "GND")),
                wire((id, "SCK"), ("mcu", "PA5")),
                wire((id, "SI"), ("mcu", "PA7")),
                wire((id, "SO"), ("mcu", "PA6")),
                wire((id, "CS"), ("mcu", cs)),
            ]);
        }
        w.extend([
            wire(("b", "INT"), ("mcu", "PA10")),
            wire(("a", "CANH"), ("b", "CANH")),
            wire(("a", "CANL"), ("b", "CANL")),
        ]);
        sim(
            vec![
                part("a", "can-mcp2515", props),
                part("b", "can-mcp2515", props),
            ],
            w,
        )
    }

    /// The MCU's drives with `low` (if any) of the two CS pins low.
    fn can_drives(s: &CircuitSim, low: Option<(u8, u8)>) -> Vec<Drive> {
        drives(s, |p| match p {
            (1, 6) | (1, 0) if Some(p) == low => Drive::Low,
            (1, 6) | (1, 0) => Drive::High,
            (0, 10) => Drive::PullUp,
            _ => Drive::Float,
        })
    }

    /// CS `cs` low, the bytes, CS high; returns what came back on MISO.
    fn can_spi(s: &mut CircuitSim, t: &mut Cycles, cs: (u8, u8), bytes: &[u8]) -> Vec<u8> {
        let d = can_drives(s, Some(cs));
        s.update(*t, &d);
        let out = bytes
            .iter()
            .map(|&b| s.spi(*t, (0, 5), (0, 7), Some((0, 6)), b))
            .collect();
        *t += 100;
        let d = can_drives(s, None);
        s.update(*t, &d);
        *t += 100;
        out
    }

    /// Both modules at 125 kbit/s (8 MHz), any message into RXB0 with its
    /// interrupt, normal mode.
    fn can_setup(s: &mut CircuitSim, t: &mut Cycles) {
        for cs in [(1, 6), (1, 0)] {
            can_spi(s, t, cs, &[0xC0]);
            can_spi(s, t, cs, &[0x02, 0x28, 0x85, 0xB1, 0x01, 0x01]);
            can_spi(s, t, cs, &[0x02, 0x60, 0x60]);
            can_spi(s, t, cs, &[0x05, 0x0F, 0xE0, 0x00]);
            assert_eq!(can_spi(s, t, cs, &[0x03, 0x0E, 0])[2], 0x00, "normal mode");
        }
    }

    /// Run the circuit's own events up to `until`.
    fn can_run(s: &mut CircuitSim, t: &mut Cycles, until: Cycles) {
        let d = can_drives(s, None);
        while let Some(e) = s.next_event() {
            if e > until {
                break;
            }
            *t = e;
            s.update(e, &d);
        }
        *t = until.max(*t);
        s.update(*t, &d);
    }

    #[test]
    fn mcp2515_modules_send_frames_over_the_bus() {
        let mut s = can_pair(&[]);
        let (ca, cb) = ((1, 6), (1, 0));
        let mut t = 0;
        let pa10 = s.mcu_pins().iter().position(|&p| p == (0, 10)).unwrap();
        can_setup(&mut s, &mut t);
        s.set_line_probes(&["a.CANH".into(), "b.CANL".into(), "PA1".into()]);
        assert_eq!(s.line_levels(), [Some(true), Some(true), None]);
        assert_eq!(s.inputs_now[pa10], Some(true), "INT idles high");
        // a: ID 0x123, 2 bytes, then RTS.
        can_spi(&mut s, &mut t, ca, &[0x40, 0x24, 0x60, 0, 0, 2, 0xCA, 0xFE]);
        can_spi(&mut s, &mut t, ca, &[0x81]);
        assert!(s.next_event().is_some_and(|e| e > t));
        // At 16 MHz: 11 bits to join, then about 60 bits of 8 µs.
        can_run(&mut s, &mut t, 16_000_000 / 100);
        assert_eq!(s.inputs_now[pa10], Some(false), "INT low");
        let rx = can_spi(&mut s, &mut t, cb, &[0x90, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(rx[1..], [0x24, 0x60, 0, 0, 2, 0xCA, 0xFE]);
        assert_eq!(
            s.inputs_now[pa10],
            Some(true),
            "READ RX BUFFER cleared RX0IF"
        );
        // a got its TX0IF, TXREQ is clear.
        assert_eq!(can_spi(&mut s, &mut t, ca, &[0xA0, 0])[1], 0x08);
        let edges = s.take_line_edges(t);
        assert!(edges.len() > 20, "{}", edges.len());
        assert!(edges.iter().any(|e| e.1 == 0) && edges.iter().any(|e| e.1 == 1));
        assert!(!edges[0].2, "SOF is dominant");
        // SOF 11 bits after the last mode change (8 µs bits at 16 MHz).
        let sof = edges[0].0;
        assert!(sof > 11.0 * 8e-6, "{sof}");
        let v = s.end_frame(t, 0.01);
        let text = visual(&v, "b").text.clone().unwrap();
        assert!(
            text.starts_with("normal 125 kbit/s error-active TEC 0 REC 0 TX 0 RX 1"),
            "{text}"
        );
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
    }

    #[test]
    fn mcp2515_without_termination_gets_no_ack() {
        let mut s = can_pair(&[("term", "off")]);
        assert!(
            s.warnings
                .iter()
                .any(|w| w.contains("no 120 Ω termination")),
            "{:?}",
            s.warnings
        );
        let mut t = 0;
        can_setup(&mut s, &mut t);
        can_spi(&mut s, &mut t, (1, 6), &[0x40, 0x24, 0x60, 0, 0, 1, 0x55]);
        can_spi(&mut s, &mut t, (1, 6), &[0x81]);
        can_run(&mut s, &mut t, 16_000_000 / 100);
        // TXERR, TXREQ still set (retransmitting), TEC up; b got nothing.
        let ctrl = can_spi(&mut s, &mut t, (1, 6), &[0x03, 0x30, 0])[2];
        assert_eq!(ctrl & 0x18, 0x18, "{ctrl:#x}");
        let tec = can_spi(&mut s, &mut t, (1, 6), &[0x03, 0x1C, 0])[2];
        assert!(tec >= 8, "{tec}");
        assert_eq!(can_spi(&mut s, &mut t, (1, 0), &[0xA0, 0])[1] & 1, 0);
    }

    #[test]
    fn mcp2515_wiring_faults_are_warned() {
        let mut s = can_pair(&[]);
        assert!(s.warnings.is_empty(), "{:?}", s.warnings);
        // CANH to CANL.
        let mut c = s.circuit.clone();
        c.wires
            .retain(|w| !(w.a.pin == "CANH" || w.a.pin == "CANL"));
        c.wires.push(wire(("a", "CANH"), ("b", "CANL")));
        c.wires.push(wire(("a", "CANL"), ("b", "CANH")));
        s.set_circuit(&c, 0);
        assert!(
            s.warnings.iter().any(|w| w.contains("CANH is wired to")),
            "{:?}",
            s.warnings
        );
        // 3.3 V supply: the transceiver does not work.
        let mut c = s.circuit.clone();
        for w in &mut c.wires {
            if w.b.pin == "5V" {
                w.b.pin = "3V3".into();
            }
        }
        s.set_circuit(&c, 0);
        let d = can_drives(&s, None);
        s.update(10, &d);
        assert!(
            s.warnings
                .iter()
                .any(|w| w.contains("TJA1050 transceiver needs 5 V")),
            "{:?}",
            s.warnings
        );
    }

    #[test]
    fn a_switch_with_bounce_chatters_and_settles() {
        let mut p = part("sw1", "tact-switch", &[]);
        p.props.insert("bounce".into(), "on".into());
        let mut s = sim(
            vec![p],
            vec![
                wire(("mcu", "PA10"), ("sw1", "1a")),
                wire(("sw1", "2a"), ("mcu", "GND")),
            ],
        );
        let drives = |s: &CircuitSim| vec![Drive::PullUp; s.mcu_pins().len()];
        let at = s.mcu_pins().iter().position(|&p| p == (0, 10)).unwrap();
        s.set_clock(0, 0.0, 84e6);
        let d = drives(&s);
        assert_eq!(s.update(0, &d).unwrap()[at], Some(true));
        let mut t = 0;
        for pressed in [true, false] {
            s.set_pressed("sw1", pressed, t);
            let mut last = s.update(t, &d).unwrap()[at];
            assert_eq!(last, Some(!pressed), "the first touch counts");
            let start = t;
            let mut edges = 0;
            while let Some(e) = s.next_event() {
                t = e;
                let now = s.update(t, &d).map_or(last, |v| v[at]);
                edges += (now != last) as u32;
                last = now;
            }
            assert_eq!(last, Some(!pressed), "it settles");
            assert!(edges >= 2 && edges % 2 == 0, "{edges} more edges");
            assert!(t - start < 84_000 * 5, "within 5 ms");
            t += 84_000 * 20;
        }
    }

    #[test]
    fn switch_pins_that_nothing_holds_are_found() {
        let mut s = sim(
            vec![
                part("sw1", "tact-switch", &[]),
                part("kp", "keypad-4x4", &[]),
            ],
            vec![
                wire(("mcu", "PA10"), ("sw1", "1a")),
                wire(("sw1", "2a"), ("mcu", "3V3")),
                wire(("mcu", "PB4"), ("kp", "R1")),
                wire(("mcu", "PB5"), ("kp", "C2")),
            ],
        );
        let pins = s.mcu_pins();
        let mut d = vec![Drive::Float; pins.len()];
        d[pins.iter().position(|&p| p == (1, 4)).unwrap()] = Drive::Low;
        s.update(0, &d);
        assert_eq!(s.floating_switch_pins("sw1"), [(0, 10)]);
        assert_eq!(s.floating_switch_pins("kp:2"), [(1, 5)]);
        assert!(s.floating_switch_pins("B1").is_empty());
        d[pins.iter().position(|&p| p == (0, 10)).unwrap()] = Drive::PullDown;
        s.update(1, &d);
        assert!(s.floating_switch_pins("sw1").is_empty());
    }
}
