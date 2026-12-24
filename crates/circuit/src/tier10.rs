//! Tier 10 devices (M40): smart home and robot parts.
//!
//! I2C chips (BH1750 light meter, INA219 current monitor, AT24C32 EEPROM,
//! PCA9685 servo driver), an HX711 load-cell amplifier, and three "rigs"
//! that close the loop around a controller: a gear motor with a quadrature
//! encoder, slow processes (a plant pot, a heated box, a water tank) and a
//! two-wheeled robot that drives on a small table with a line and walls.

use std::f64::consts::{PI, TAU};
use std::sync::OnceLock;

use crate::devices::{I2cDevice, Seconds, Sonar};

/// Supply the 5 V rigs need.
pub const RIG_VMIN: f64 = 4.0;
/// Supply an HX711 board needs.
pub const HX711_VMIN: f64 = 2.6;

// -------------------------------------------------------------- BH1750

/// BH1750FVI ambient light sensor: opcodes in, a 16-bit count out.
#[derive(Debug, Clone)]
pub struct Bh1750 {
    pub address: u8,
    pub lux: f64,
    /// Current measurement mode (0x10, 0x11, 0x13, 0x20, …), if any.
    mode: Option<u8>,
    ready_at: Seconds,
    data: u16,
    next: usize,
}

impl Bh1750 {
    pub fn new(address: u8, lux: f64) -> Self {
        Self {
            address,
            lux,
            mode: None,
            ready_at: 0.0,
            data: 0,
            next: 0,
        }
    }

    fn time(mode: u8) -> Seconds {
        // L-resolution 16 ms, H-resolution (and H2) 120 ms.
        if mode & 3 == 3 {
            0.016
        } else {
            0.120
        }
    }

    fn sample(&mut self, now: Seconds) {
        let Some(mode) = self.mode else { return };
        if now < self.ready_at {
            return;
        }
        let counts = self.lux.max(0.0) * 1.2 * if mode & 3 == 1 { 2.0 } else { 1.0 };
        let counts = counts.min(65535.0) as u16;
        // L-resolution mode counts in steps of 4 lx.
        self.data = if mode & 3 == 3 { counts & !3 } else { counts };
        if mode & 0x20 != 0 {
            self.mode = None; // one-time: powers down
        } else {
            self.ready_at = now + Self::time(mode);
        }
    }
}

impl I2cDevice for Bh1750 {
    fn address(&self) -> u8 {
        self.address
    }
    fn start(&mut self, _read: bool, now: Seconds) {
        self.sample(now);
        self.next = 0;
    }
    fn write(&mut self, byte: u8, now: Seconds) -> bool {
        match byte {
            0x00 => self.mode = None,
            0x07 => self.data = 0,
            0x10 | 0x11 | 0x13 | 0x20 | 0x21 | 0x23 => {
                self.mode = Some(byte);
                self.ready_at = now + Self::time(byte);
            }
            _ => {}
        }
        true
    }
    fn read(&mut self, _now: Seconds) -> u8 {
        let b = self.data.to_be_bytes()[self.next & 1];
        self.next += 1;
        b
    }
    fn stop(&mut self, _now: Seconds) {}
}

// -------------------------------------------------------------- INA219

/// INA219 current/power monitor with the usual 0.1 Ω shunt.
#[derive(Debug, Clone)]
pub struct Ina219 {
    pub address: u8,
    config: u16,
    calibration: u16,
    /// Averaged shunt and bus voltage (V), and the values since `since`.
    pub shunt: f64,
    pub bus: f64,
    present: (f64, f64),
    since: Seconds,
    pointer: u8,
    count: usize,
    high: u8,
}

/// Shunt resistor of the module (Ω).
pub const INA219_SHUNT: f64 = 0.1;
/// Averaging time (s): a PWM-driven load reads as its mean.
const INA219_TAU: f64 = 0.01;

impl Ina219 {
    pub fn new(address: u8) -> Self {
        Self {
            address,
            config: 0x399F,
            calibration: 0,
            shunt: 0.0,
            bus: 0.0,
            present: (0.0, 0.0),
            since: 0.0,
            pointer: 0,
            count: 0,
            high: 0,
        }
    }

    /// The circuit's voltages from `now` on.
    pub fn observe(&mut self, now: Seconds, shunt: f64, bus: f64) {
        self.settle(now);
        self.present = (shunt, bus);
    }

    pub fn settle(&mut self, now: Seconds) {
        let k = 1.0 - (-(now - self.since).max(0.0) / INA219_TAU).exp();
        self.shunt += (self.present.0 - self.shunt) * k;
        self.bus += (self.present.1 - self.bus) * k;
        self.since = now;
    }

    pub fn milliamps(&self) -> f64 {
        self.shunt / INA219_SHUNT * 1e3
    }

    fn register(&self, r: u8) -> u16 {
        // Shunt: 10 µV per bit; the gain (PG) sets where it clips.
        let clip = 4000.0 * f64::from(1u32 << (self.config >> 11 & 3));
        let shunt = (self.shunt / 10e-6).round().clamp(-clip, clip) as i32;
        let bus = (self.bus.clamp(0.0, 32.0) / 4e-3).round() as i32;
        let current = shunt * i32::from(self.calibration) / 4096;
        match r {
            0 => self.config,
            1 => shunt as i16 as u16,
            2 => (bus << 3) as u16 | 0b10,
            3 => (current.abs() * bus / 5000).min(65535) as u16,
            4 => current.clamp(-32768, 32767) as i16 as u16,
            5 => self.calibration,
            _ => 0,
        }
    }
}

impl I2cDevice for Ina219 {
    fn address(&self) -> u8 {
        self.address
    }
    fn start(&mut self, _read: bool, now: Seconds) {
        self.settle(now);
        self.count = 0;
    }
    fn write(&mut self, byte: u8, _now: Seconds) -> bool {
        match self.count {
            0 => self.pointer = byte,
            1 => self.high = byte,
            2 => {
                let v = u16::from(self.high) << 8 | u16::from(byte);
                match self.pointer {
                    0 if v & 0x8000 != 0 => {
                        self.config = 0x399F;
                        self.calibration = 0;
                    }
                    0 => self.config = v,
                    // Bit 0 of the calibration is always 0.
                    5 => self.calibration = v & !1,
                    _ => {}
                }
            }
            _ => {}
        }
        self.count += 1;
        true
    }
    fn read(&mut self, _now: Seconds) -> u8 {
        let b = self.register(self.pointer).to_be_bytes()[self.count & 1];
        self.count += 1;
        b
    }
    fn stop(&mut self, _now: Seconds) {}
}

// ------------------------------------------------------------- AT24C32

const EEPROM_SIZE: usize = 4096;
const EEPROM_PAGE: usize = 32;
/// Self-timed write cycle (s): the chip does not answer meanwhile.
const EEPROM_WRITE: f64 = 0.005;

/// AT24C32 4 KB EEPROM: two address bytes, 32-byte pages.
#[derive(Debug, Clone)]
pub struct Eeprom {
    pub address: u8,
    pub data: Vec<u8>,
    pointer: usize,
    count: usize,
    page: Vec<(usize, u8)>,
    busy_until: Seconds,
    /// Bytes written so far (shown on the part).
    pub writes: u32,
}

impl Eeprom {
    pub fn new(address: u8) -> Self {
        Self {
            address,
            data: vec![0xFF; EEPROM_SIZE],
            pointer: 0,
            count: 0,
            page: Vec::new(),
            busy_until: 0.0,
            writes: 0,
        }
    }

    /// Power off and on: the contents stay.
    pub fn power_cycle(&mut self) {
        (self.count, self.busy_until) = (0, 0.0);
        self.page.clear();
    }

    pub fn busy(&self, now: Seconds) -> bool {
        now < self.busy_until
    }
}

impl I2cDevice for Eeprom {
    fn address(&self) -> u8 {
        self.address
    }
    fn start(&mut self, _read: bool, _now: Seconds) {
        // A repeated START after the address drops a write in progress.
        self.count = 0;
        self.page.clear();
    }
    fn write(&mut self, byte: u8, _now: Seconds) -> bool {
        match self.count {
            0 => self.pointer = usize::from(byte) << 8 & (EEPROM_SIZE - 1),
            1 => self.pointer |= usize::from(byte),
            _ => {
                self.page.push((self.pointer, byte));
                // The address wraps inside the page.
                let base = self.pointer & !(EEPROM_PAGE - 1);
                self.pointer = base | (self.pointer + 1) & (EEPROM_PAGE - 1);
            }
        }
        self.count += 1;
        true
    }
    fn read(&mut self, _now: Seconds) -> u8 {
        let b = self.data[self.pointer];
        self.pointer = (self.pointer + 1) % EEPROM_SIZE;
        b
    }
    fn stop(&mut self, now: Seconds) {
        if self.page.is_empty() {
            return;
        }
        for (a, b) in self.page.drain(..) {
            self.data[a] = b;
            self.writes += 1;
        }
        self.busy_until = now + EEPROM_WRITE;
    }
}

// ------------------------------------------------------------- PCA9685

/// PCA9685 16-channel 12-bit PWM driver (servo board).
#[derive(Debug, Clone)]
pub struct Pca9685 {
    pub address: u8,
    regs: [u8; 256],
    pointer: u8,
    count: usize,
    now: Seconds,
    /// When the PWM counter was last at 0 (the oscillator started).
    origin: Seconds,
}

impl Pca9685 {
    pub fn new(address: u8) -> Self {
        let mut regs = [0u8; 256];
        regs[0x00] = 0x11; // asleep, all-call
        regs[0x01] = 0x04;
        regs[0xFE] = 0x1E;
        for ch in 0..16 {
            regs[0x09 + 4 * ch] = 0x10; // full off
        }
        Self {
            address,
            regs,
            pointer: 0,
            count: 0,
            now: 0.0,
            origin: 0.0,
        }
    }

    pub fn asleep(&self) -> bool {
        self.regs[0] & 0x10 != 0
    }

    /// PWM period (s) from the prescaler (25 MHz oscillator).
    pub fn period(&self) -> f64 {
        4096.0 * (f64::from(self.regs[0xFE].max(3)) + 1.0) / 25e6
    }

    /// (ON, OFF) counts of a channel, full on and full off resolved.
    fn counts(&self, ch: usize) -> Result<(f64, f64), bool> {
        let r = &self.regs[0x06 + 4 * ch..0x0A + 4 * ch];
        if r[3] & 0x10 != 0 {
            return Err(false);
        }
        if r[1] & 0x10 != 0 {
            return Err(true);
        }
        let on = u16::from(r[1] & 0xF) << 8 | u16::from(r[0]);
        let off = u16::from(r[3] & 0xF) << 8 | u16::from(r[2]);
        if on == off {
            return Err(false);
        }
        Ok((f64::from(on), f64::from(off)))
    }

    /// Pulse width of a channel (µs).
    pub fn pulse_us(&self, ch: usize) -> f64 {
        let p = self.period() * 1e6;
        if self.asleep() {
            return 0.0;
        }
        match self.counts(ch) {
            Ok((on, off)) => (off - on).rem_euclid(4096.0) / 4096.0 * p,
            Err(full) => {
                if full {
                    p
                } else {
                    0.0
                }
            }
        }
    }

    pub fn advance(&mut self, now: Seconds) {
        self.now = now;
    }

    pub fn output(&self, ch: usize) -> bool {
        if self.asleep() {
            return false;
        }
        match self.counts(ch) {
            Ok((on, off)) => {
                // A tick of slack: `now` may sit just before an edge.
                let c = (((self.now - self.origin) / self.period()).fract() * 4096.0 + 0.01)
                    .rem_euclid(4096.0);
                if on < off {
                    c >= on && c < off
                } else {
                    c >= on || c < off
                }
            }
            Err(full) => full,
        }
    }

    pub fn next(&self) -> Option<Seconds> {
        if self.asleep() {
            return None;
        }
        let p = self.period();
        let phase = ((self.now - self.origin) / p).fract() * 4096.0;
        (0..16)
            .filter_map(|ch| self.counts(ch).ok())
            .flat_map(|(on, off)| [on, off])
            .map(|c| {
                let d = (c - phase).rem_euclid(4096.0);
                // An edge being taken now: the next one is a period away.
                if d < 0.02 {
                    d + 4096.0
                } else {
                    d
                }
            })
            .min_by(f64::total_cmp)
            .map(|d| self.now + d / 4096.0 * p)
    }

    fn set(&mut self, reg: u8, v: u8, now: Seconds) {
        match reg {
            0x00 => {
                let slept = self.asleep();
                // RESTART (bit 7) reads back 0 once written.
                self.regs[0] = v & 0x7F;
                if slept && !self.asleep() {
                    self.origin = now;
                }
            }
            // The prescaler only takes a value while asleep.
            0xFE => {
                if self.asleep() {
                    self.regs[0xFE] = v.max(3);
                }
            }
            0xFA..=0xFD => {
                for ch in 0..16 {
                    self.regs[usize::from(reg - 0xFA) + 0x06 + 4 * ch] = v;
                }
            }
            _ => self.regs[usize::from(reg)] = v,
        }
    }
}

impl I2cDevice for Pca9685 {
    fn address(&self) -> u8 {
        self.address
    }
    fn start(&mut self, _read: bool, now: Seconds) {
        self.now = now;
        self.count = 0;
    }
    fn write(&mut self, byte: u8, now: Seconds) -> bool {
        if self.count == 0 {
            self.pointer = byte;
        } else {
            self.set(self.pointer, byte, now);
            if self.regs[0] & 0x20 != 0 {
                self.pointer = self.pointer.wrapping_add(1);
            }
        }
        self.count += 1;
        true
    }
    fn read(&mut self, _now: Seconds) -> u8 {
        let b = self.regs[usize::from(self.pointer)];
        if self.regs[0] & 0x20 != 0 {
            self.pointer = self.pointer.wrapping_add(1);
        }
        b
    }
    fn stop(&mut self, _now: Seconds) {}
}

// --------------------------------------------------------------- HX711

/// Counts per gram (5 kg cell, gain 128) and the untared zero.
pub const HX711_PER_GRAM: f64 = 420.0;
pub const HX711_ZERO: f64 = 84_210.0;

/// HX711 24-bit load-cell ADC: DT goes low when a conversion is ready;
/// 24 SCK pulses clock it out, 1–3 more pick the next channel and gain.
#[derive(Debug, Clone)]
pub struct Hx711 {
    pub grams: f64,
    powered: bool,
    sck: bool,
    sck_rise: Seconds,
    ready_at: Seconds,
    ready: bool,
    shift: u32,
    pulses: u32,
    dt: bool,
    noise: u32,
}

impl Hx711 {
    /// 10 conversions a second (RATE tied low, as on the usual board).
    const PERIOD: f64 = 0.1;

    pub fn new(grams: f64) -> Self {
        Self {
            grams,
            powered: false,
            sck: false,
            sck_rise: 0.0,
            ready_at: f64::INFINITY,
            ready: false,
            shift: 0,
            pulses: 0,
            dt: true,
            noise: 0x2545_F491,
        }
    }

    pub fn raw(&mut self) -> i32 {
        // A few counts of noise, repeatable (xorshift).
        self.noise ^= self.noise << 13;
        self.noise ^= self.noise >> 17;
        self.noise ^= self.noise << 5;
        let n = f64::from(self.noise % 41) - 20.0;
        (HX711_ZERO + self.grams * HX711_PER_GRAM + n).clamp(-8_388_608.0, 8_388_607.0) as i32
    }

    fn finish(&mut self, now: Seconds) {
        // After 25–27 pulses the next conversion starts.
        self.ready = false;
        self.dt = true;
        self.pulses = 0;
        self.ready_at = now + Self::PERIOD;
    }

    pub fn pins(&mut self, now: Seconds, powered: bool, sck: bool) {
        if !powered || !self.powered {
            if powered {
                // Settling after power-up: 400 ms.
                self.ready_at = now + 0.4;
            }
            (self.powered, self.sck, self.ready, self.dt) = (powered, sck, false, true);
            self.pulses = 0;
            return;
        }
        self.advance(now);
        if sck == self.sck {
            return;
        }
        self.sck = sck;
        if sck {
            self.sck_rise = now;
            if self.ready {
                self.pulses += 1;
                if self.pulses <= 24 {
                    self.dt = self.shift >> (24 - self.pulses) & 1 != 0;
                } else {
                    self.dt = true;
                }
            }
        } else if now - self.sck_rise > 60e-6 {
            // SCK high for over 60 µs powers the chip down; it starts anew.
            self.finish(now);
            self.ready_at = now + 0.4;
        } else if self.pulses >= 27 {
            self.finish(now);
        }
    }

    pub fn advance(&mut self, now: Seconds) {
        if !self.powered {
            return;
        }
        // The extra pulses stopped at 25 or 26.
        if self.pulses >= 25 && !self.sck && now - self.sck_rise > 30e-6 {
            self.finish(self.sck_rise);
        }
        if !self.ready && now + 1e-12 >= self.ready_at {
            self.shift = self.raw() as u32 & 0xFF_FFFF;
            (self.ready, self.dt, self.pulses) = (true, false, 0);
        }
    }

    pub fn output(&self) -> Option<bool> {
        self.powered.then_some(self.dt)
    }

    pub fn next(&self) -> Option<Seconds> {
        (self.powered && !self.ready).then_some(self.ready_at)
    }
}

// ----------------------------------------------------------- gear motor

/// A geared DC motor's shaft (rad/s, rad) behind an H-bridge.
#[derive(Debug, Clone, Default)]
pub struct Wheel {
    pub omega: f64,
    pub theta: f64,
}

impl Wheel {
    /// Speed heads for `target` with time constant `tau` over `dt`.
    fn step(&mut self, target: f64, tau: f64, dt: f64) {
        let k = (-dt / tau).exp();
        let d = self.omega - target;
        self.theta += target * dt + d * tau * (1.0 - k);
        self.omega = target + d * k;
    }
}

/// Gear motor with a driver and a quadrature hall encoder (11 pulses per
/// motor turn, 1:30 gearbox: 330 pulses, 1320 edges per output turn).
#[derive(Debug, Clone)]
pub struct GearMotor {
    pub wheel: Wheel,
    /// Load torque, 0–1 of the stall torque.
    pub load: f64,
    pub powered: bool,
    drive: f64,
    time: Seconds,
    count: i64,
}

impl GearMotor {
    pub const EDGES: f64 = 1320.0;
    /// No-load speed at 5 V (rad/s): 200 rpm.
    const FREE: f64 = 200.0 / 60.0 * TAU;
    const TAU_M: f64 = 0.08;

    pub fn new(load: f64) -> Self {
        Self {
            wheel: Wheel::default(),
            load,
            powered: false,
            drive: 0.0,
            time: 0.0,
            count: 0,
        }
    }

    fn target(&self) -> f64 {
        let t = self.drive * Self::FREE;
        // The load slows it; it does not turn it backwards.
        let drop = self.load.clamp(0.0, 1.0) * Self::FREE;
        t.signum() * (t.abs() - drop * t.abs().min(1.0)).max(0.0)
    }

    pub fn advance(&mut self, now: Seconds) {
        let dt = now - self.time;
        if dt > 0.0 {
            let t = self.target();
            self.wheel.step(t, Self::TAU_M, dt);
            self.time = now;
        }
        self.count = (self.wheel.theta / TAU * Self::EDGES).floor() as i64;
    }

    pub fn rebase(&mut self) {
        self.time = 0.0;
        self.wheel.omega = 0.0;
        self.drive = 0.0;
    }

    pub fn inputs(&mut self, now: Seconds, powered: bool, ia: bool, ib: bool) {
        self.advance(now);
        self.powered = powered;
        self.drive = if powered {
            f64::from(u8::from(ia)) - f64::from(u8::from(ib))
        } else {
            0.0
        };
    }

    /// Encoder channels A (0) and B (1): B lags A by a quarter forwards.
    pub fn output(&self, ch: usize) -> Option<bool> {
        let q = self.count.rem_euclid(4);
        self.powered.then_some(if ch == 0 {
            q == 1 || q == 2
        } else {
            q == 2 || q == 3
        })
    }

    pub fn next(&self) -> Option<Seconds> {
        let w = self.wheel.omega;
        let t = self.target();
        if w.abs() < 0.02 && t == 0.0 {
            return None;
        }
        let q = TAU / Self::EDGES;
        let fast = w.abs().max(0.3 * t.abs()).max(0.5);
        // The distance to the next edge at the faster of the two speeds:
        // never late by more than a small part of an edge.
        let up = q * (self.count + 1) as f64 - self.wheel.theta;
        let down = self.wheel.theta - q * self.count as f64;
        let d = if w > 0.0 || (w == 0.0 && t > 0.0) {
            up
        } else {
            down
        };
        Some(self.time + (d / fast).clamp(5e-6, 0.002) + 1e-7)
    }

    pub fn rpm(&self) -> f64 {
        self.wheel.omega / TAU * 60.0
    }
}

// ------------------------------------------------------ slow processes

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessKind {
    /// PUMP waters the soil; the output is a capacitive probe.
    Plant,
    /// HEAT and FAN act on the air temperature; the output is a TMP36.
    HeatBox,
    /// IN (pump) and OUT (valve) act on the level; the output is 0–3 V.
    Tank,
}

/// A process to control: a first-order store with two actuators.
#[derive(Debug, Clone)]
pub struct Process {
    pub kind: ProcessKind,
    /// Soil moisture %, temperature °C, level %.
    pub value: f64,
    /// The `value` prop last taken (moving its slider sets the state).
    prop: f64,
    pub ambient: f64,
    pub disturbed: bool,
    pub powered: bool,
    on: [bool; 2],
    /// Averages of the inputs over the present tick.
    acc: [f64; 2],
    pub duty: [f64; 2],
    since: Seconds,
    tick: Seconds,
}

impl Process {
    pub const TICK: f64 = 0.05;

    pub fn new(kind: ProcessKind, value: f64, ambient: f64) -> Self {
        Self {
            kind,
            value,
            prop: value,
            ambient,
            disturbed: false,
            powered: false,
            on: [false; 2],
            acc: [0.0; 2],
            duty: [0.0; 2],
            since: 0.0,
            tick: 0.0,
        }
    }

    pub fn configure(&mut self, value: f64, ambient: f64, disturbed: bool) {
        if value != self.prop {
            (self.prop, self.value) = (value, value);
        }
        self.ambient = ambient;
        self.disturbed = disturbed;
    }

    /// The machine was reset: time starts again, the process goes back to
    /// where its slider is.
    pub fn restart(&mut self) {
        let (amb, dis) = (self.ambient, self.disturbed);
        *self = Self::new(self.kind, self.prop, amb);
        self.disturbed = dis;
    }

    pub fn inputs(&mut self, now: Seconds, powered: bool, on: [bool; 2]) {
        self.accumulate(now);
        self.powered = powered;
        self.on = on.map(|x| x && powered);
    }

    fn accumulate(&mut self, now: Seconds) {
        let dt = (now - self.since).max(0.0);
        for k in 0..2 {
            if self.on[k] {
                self.acc[k] += dt;
            }
        }
        self.since = now;
    }

    pub fn next(&self) -> Option<Seconds> {
        Some(self.tick + Self::TICK)
    }

    /// One tick is due: the state moves on. Returns whether it was.
    pub fn advance(&mut self, now: Seconds) -> bool {
        if now + 1e-9 < self.tick + Self::TICK {
            return false;
        }
        self.accumulate(now);
        let dt = now - self.tick;
        self.duty = self.acc.map(|a| (a / dt).clamp(0.0, 1.0));
        self.acc = [0.0; 2];
        self.tick = now;
        let [u1, u2] = self.duty;
        let dis = if self.disturbed { 1.0 } else { 0.0 };
        match self.kind {
            ProcessKind::Plant => {
                // Watering: 8 %/s; drying 0.4 %/s (hours in reality), six
                // times as fast in the sun.
                self.value += (8.0 * u1 - 0.4 * (1.0 + 5.0 * dis)) * dt;
                self.value = self.value.clamp(0.0, 100.0);
            }
            ProcessKind::HeatBox => {
                // Full heat settles 60 °C above ambient (τ 20 s); the fan
                // and an open lid carry the heat off faster.
                let loss = 1.0 + 3.0 * u2 + 4.0 * dis;
                let end = self.ambient + 60.0 * u1 / loss;
                self.value = end + (self.value - end) * (-dt * loss / 20.0).exp();
            }
            ProcessKind::Tank => {
                self.value += (6.0 * u1 - 5.0 * u2 - 3.0 * dis) * dt;
                self.value = self.value.clamp(0.0, 100.0);
            }
        }
        true
    }

    /// Voltage of the sensor output.
    pub fn volts(&self) -> f64 {
        match self.kind {
            ProcessKind::Plant => soil_volts(self.value),
            ProcessKind::HeatBox => (0.5 + 0.01 * self.value).max(0.0),
            ProcessKind::Tank => 0.03 * self.value,
        }
    }
}

/// Capacitive soil probe: 2.8 V in dry soil, 1.2 V in water.
pub fn soil_volts(percent: f64) -> f64 {
    2.8 - 0.016 * percent.clamp(0.0, 100.0)
}

// --------------------------------------------------------------- robot

/// The tables the robot drives on (cm); the drawing uses the same file.
#[derive(Debug, serde::Deserialize)]
pub struct Tables {
    pub width: f64,
    pub height: f64,
    #[serde(rename = "lineWidth")]
    pub line_width: f64,
    pub tracks: std::collections::HashMap<String, Track>,
}

#[derive(Debug, serde::Deserialize)]
pub struct Track {
    /// A closed black line.
    pub line: Vec<[f64; 2]>,
    /// Boxes standing on the table: x0, y0, x1, y1.
    pub walls: Vec<[f64; 4]>,
    pub start: [f64; 3],
}

pub fn tables() -> &'static Tables {
    static T: OnceLock<Tables> = OnceLock::new();
    T.get_or_init(|| {
        serde_json::from_str(include_str!("../../../web/src/parts/robot-tracks.json"))
            .expect("robot-tracks.json")
    })
}

/// Half the size of the box a student can put on the table (cm).
pub const BOX_HALF: f64 = 4.0;

/// Two-wheeled robot: L9110S-style driver inputs, five line sensors, an
/// ultrasonic sensor and slotted-disc wheel encoders (20 slots a turn).
#[derive(Debug, Clone)]
pub struct Robot {
    pub track: String,
    /// cm, cm, degrees (0 = right, clockwise positive: y points down).
    pub x: f64,
    pub y: f64,
    pub heading: f64,
    placed: [f64; 3],
    /// A movable box (centre), off the table when negative.
    pub obstacle: [f64; 2],
    /// Direction the ultrasonic sensor looks (degrees from the front).
    pub look: f64,
    pub sonar: Sonar,
    pub wheels: [Wheel; 2],
    drive: [f64; 2],
    /// Bit k = line sensor S(k+1) sees black, S1 leftmost.
    pub line: u8,
    pub hit: bool,
    pub powered: bool,
    trig: bool,
    time: Seconds,
    seen: Seconds,
}

impl Robot {
    pub const RADIUS: f64 = 8.0;
    const WHEEL_R: f64 = 3.3;
    const BASE: f64 = 12.0;
    /// 120 rpm without load.
    const FREE: f64 = 2.0 * TAU;
    const TAU_M: f64 = 0.1;
    const STEP: f64 = 0.001;
    const SLOTS: f64 = 20.0;

    pub fn new(track: &str, placed: [f64; 3]) -> Self {
        let mut r = Self {
            track: track.into(),
            x: placed[0],
            y: placed[1],
            heading: placed[2],
            placed,
            obstacle: [-50.0; 2],
            look: 0.0,
            sonar: Sonar::new(400.0),
            wheels: Default::default(),
            drive: [0.0; 2],
            line: 0,
            hit: false,
            powered: false,
            trig: false,
            time: 0.0,
            seen: 0.0,
        };
        r.look_down();
        r
    }

    /// The part's props: where it was put, the table, the box.
    pub fn configure(&mut self, track: &str, placed: [f64; 3], obstacle: [f64; 2], look: f64) {
        if track != self.track || placed != self.placed {
            self.track = track.into();
            self.placed = placed;
            [self.x, self.y, self.heading] = placed;
            self.wheels.iter_mut().for_each(|w| w.omega = 0.0);
            self.hit = false;
        }
        self.obstacle = obstacle;
        self.look = look;
        self.look_down();
    }

    /// Reset: back to where it was put.
    pub fn restart(&mut self) {
        let (track, placed) = (self.track.clone(), self.placed);
        let (o, l) = (self.obstacle, self.look);
        *self = Self::new(&track, placed);
        self.configure(&track, placed, o, l);
    }

    fn boxes(&self) -> Vec<[f64; 4]> {
        let mut b = tables()
            .tracks
            .get(&self.track)
            .map_or_else(Vec::new, |t| t.walls.clone());
        let [x, y] = self.obstacle;
        if x >= 0.0 && y >= 0.0 {
            b.push([x - BOX_HALF, y - BOX_HALF, x + BOX_HALF, y + BOX_HALF]);
        }
        b
    }

    fn blocked(&self, x: f64, y: f64) -> bool {
        let (w, h, r) = (tables().width, tables().height, Self::RADIUS);
        if x < r || y < r || x > w - r || y > h - r {
            return true;
        }
        self.boxes().iter().any(|b| {
            let (dx, dy) = (x - x.clamp(b[0], b[2]), y - y.clamp(b[1], b[3]));
            dx * dx + dy * dy < r * r
        })
    }

    /// Distance the ultrasonic sensor measures (cm).
    pub fn range(&self) -> f64 {
        // A cone of ±12°: the nearest of a few rays.
        [-12.0, -6.0, 0.0, 6.0, 12.0]
            .map(|a| self.ray(self.heading + self.look + a))
            .into_iter()
            .fold(400.0, f64::min)
            .max(2.0)
    }

    fn ray(&self, deg: f64) -> f64 {
        let (s, c) = (deg * PI / 180.0).sin_cos();
        let (ls, lc) = ((self.heading + self.look) * PI / 180.0).sin_cos();
        // The sensor sits on the edge of the body.
        let (ox, oy) = (self.x + Self::RADIUS * lc, self.y + Self::RADIUS * ls);
        let t = tables();
        let mut best = 400.0f64;
        for (o, d, max) in [(ox, c, t.width), (oy, s, t.height)] {
            if d > 1e-9 {
                best = best.min((max - o) / d);
            } else if d < -1e-9 {
                best = best.min(-o / d);
            }
        }
        for b in self.boxes() {
            let (mut t0, mut t1) = (0.0f64, f64::INFINITY);
            for (o, d, lo, hi) in [(ox, c, b[0], b[2]), (oy, s, b[1], b[3])] {
                if d.abs() < 1e-9 {
                    if o < lo || o > hi {
                        t1 = -1.0;
                    }
                } else {
                    let (a, z) = ((lo - o) / d, (hi - o) / d);
                    t0 = t0.max(a.min(z));
                    t1 = t1.min(a.max(z));
                }
            }
            if t0 <= t1 {
                best = best.min(t0);
            }
        }
        best.max(0.0)
    }

    /// Where line sensor k (0–4, left to right) looks at the table.
    fn sensor_at(&self, k: usize) -> (f64, f64) {
        let (s, c) = (self.heading * PI / 180.0).sin_cos();
        let (f, l) = (7.0, (k as f64 - 2.0) * 2.0);
        (self.x + f * c - l * s, self.y + f * s + l * c)
    }

    fn look_down(&mut self) {
        let t = tables();
        let line = t.tracks.get(&self.track).map_or(&[][..], |t| &t.line);
        self.line = (0..5).fold(0, |m, k| {
            let (px, py) = self.sensor_at(k);
            let black = (0..line.len()).any(|i| {
                let (a, b) = (line[i], line[(i + 1) % line.len()]);
                let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
                let len2 = dx * dx + dy * dy;
                let u = if len2 > 0.0 {
                    (((px - a[0]) * dx + (py - a[1]) * dy) / len2).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let (ex, ey) = (a[0] + u * dx - px, a[1] + u * dy - py);
                ex * ex + ey * ey < (t.line_width / 2.0).powi(2)
            });
            m | u8::from(black) << k
        });
    }

    pub fn inputs(&mut self, now: Seconds, powered: bool, lv: [bool; 4], trig: bool) {
        self.advance(now);
        self.powered = powered;
        let b = |x: bool| f64::from(u8::from(x));
        self.drive = if powered {
            [b(lv[0]) - b(lv[1]), b(lv[2]) - b(lv[3])]
        } else {
            [0.0; 2]
        };
        if powered && trig != self.trig {
            if trig {
                self.sonar.distance_cm = self.range();
            }
            self.sonar.trig(now, trig);
        }
        self.trig = trig;
    }

    pub fn moving(&self) -> bool {
        // Small: a short PWM pulse barely moves a wheel, but many add up.
        self.drive != [0.0; 2] || self.wheels.iter().any(|w| w.omega.abs() > 1e-6)
    }

    pub fn advance(&mut self, now: Seconds) {
        self.sonar.advance(now);
        if !self.moving() {
            self.wheels.iter_mut().for_each(|w| w.omega = 0.0);
            self.time = now;
            return;
        }
        while now - self.time > 1e-12 {
            let dt = (now - self.time).min(Self::STEP);
            let before = [self.wheels[0].theta, self.wheels[1].theta];
            for k in 0..2 {
                let target = self.drive[k] * Self::FREE;
                self.wheels[k].step(target, Self::TAU_M, dt);
            }
            let l = (self.wheels[0].theta - before[0]) * Self::WHEEL_R;
            let r = (self.wheels[1].theta - before[1]) * Self::WHEEL_R;
            let turn = (l - r) / Self::BASE;
            let mid = self.heading * PI / 180.0 + turn / 2.0;
            let fwd = (l + r) / 2.0;
            let (nx, ny) = (self.x + fwd * mid.cos(), self.y + fwd * mid.sin());
            self.heading = (self.heading + turn * 180.0 / PI).rem_euclid(360.0);
            // Against a wall it turns on the spot; the wheels slip.
            self.hit = self.blocked(nx, ny);
            if !self.hit {
                (self.x, self.y) = (nx, ny);
            }
            self.time += dt;
        }
        if now - self.seen >= Self::STEP - 1e-9 {
            self.seen = now;
            self.look_down();
        }
    }

    /// Outputs: 0–4 line sensors S1–S5 (high on black), 5 ECHO, 6–7 the
    /// left and right wheel encoders.
    pub fn output(&self, i: usize) -> Option<bool> {
        self.powered.then(|| match i {
            0..=4 => self.line >> i & 1 != 0,
            5 => self.sonar.echo,
            _ => (self.wheels[(i - 6).min(1)].theta / TAU * Self::SLOTS).rem_euclid(1.0) < 0.5,
        })
    }

    pub fn next(&self) -> Option<Seconds> {
        let step = self.moving().then_some(self.time + Self::STEP);
        [step, self.sonar.next()]
            .into_iter()
            .flatten()
            .min_by(f64::total_cmp)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(d: &mut dyn I2cDevice, bytes: &[u8], now: f64) {
        d.start(false, now);
        for &b in bytes {
            assert!(d.write(b, now));
        }
        d.stop(now);
    }
    fn read(d: &mut dyn I2cDevice, reg: &[u8], n: usize, now: f64) -> Vec<u8> {
        if !reg.is_empty() {
            d.start(false, now);
            for &b in reg {
                d.write(b, now);
            }
        }
        d.start(true, now);
        let v = (0..n).map(|_| d.read(now)).collect();
        d.stop(now);
        v
    }

    #[test]
    fn bh1750_counts_one_point_two_per_lux_after_its_measurement_time() {
        let mut b = Bh1750::new(0x23, 500.0);
        write(&mut b, &[0x01], 0.0);
        write(&mut b, &[0x10], 0.0);
        assert_eq!(read(&mut b, &[], 2, 0.05), [0, 0], "not measured yet");
        assert_eq!(read(&mut b, &[], 2, 0.13), 600u16.to_be_bytes());
        b.lux = 10.0;
        assert_eq!(read(&mut b, &[], 2, 0.26), 12u16.to_be_bytes());
    }

    #[test]
    fn ina219_reads_shunt_bus_and_calibrated_current() {
        let mut d = Ina219::new(0x40);
        // 200 mA through 0.1 Ω, 5 V bus.
        d.observe(0.0, 0.02, 5.0);
        // Calibration 4096: 0.1 mA per bit.
        write(&mut d, &[0x05, 0x10, 0x00], 0.5);
        assert_eq!(read(&mut d, &[0x01], 2, 1.0), 2000u16.to_be_bytes());
        assert_eq!(
            read(&mut d, &[0x02], 2, 1.0),
            (1250u16 << 3 | 2).to_be_bytes()
        );
        assert_eq!(read(&mut d, &[0x04], 2, 1.0), 2000u16.to_be_bytes());
        // Power: 2 mW per bit.
        assert_eq!(read(&mut d, &[0x03], 2, 1.0), 500u16.to_be_bytes());
    }

    #[test]
    fn eeprom_writes_a_page_is_busy_and_wraps() {
        let mut e = Eeprom::new(0x57);
        write(&mut e, &[0x00, 0x1E, 1, 2, 3], 0.0);
        assert!(e.busy(0.004) && !e.busy(0.006));
        assert_eq!(read(&mut e, &[0x00, 0x1E], 2, 0.01), [1, 2]);
        assert_eq!(
            read(&mut e, &[0x00, 0x00], 1, 0.01),
            [3],
            "wrapped in the page"
        );
        e.power_cycle();
        assert_eq!(e.data[0x1E], 1);
    }

    #[test]
    fn pca9685_puts_out_servo_pulses() {
        let mut p = Pca9685::new(0x40);
        write(&mut p, &[0xFE, 121], 0.0); // 50 Hz
        write(&mut p, &[0x00, 0x20], 0.001);
        write(&mut p, &[0x06, 0, 0, 51, 1], 0.001); // channel 0: 307 counts
        assert!((p.period() - 0.02).abs() < 2e-5, "{}", p.period());
        assert!((p.pulse_us(0) - 1498.0).abs() < 5.0, "{}", p.pulse_us(0));
        // Follow the edges for a second: 50 pulses, high 7.5 % of it.
        let (mut t, mut rises, mut high, mut was) = (0.001, 0, 0.0, false);
        while t < 1.0 {
            p.advance(t);
            let (now, next) = (p.output(0), p.next().unwrap());
            assert!(next > t);
            rises += u32::from(now && !was);
            if now {
                high += next - t;
            }
            (was, t) = (now, next);
        }
        assert!((49..=51).contains(&rises), "{rises}");
        assert!((high - 0.075).abs() < 0.003, "{high}");
        assert!(!p.output(1));
        // The prescaler is locked while it runs.
        write(&mut p, &[0xFE, 30], 1.0);
        assert!((p.period() - 0.02).abs() < 2e-5);
    }

    #[test]
    fn hx711_clocks_out_a_reading() {
        let mut h = Hx711::new(100.0);
        h.pins(0.0, true, false);
        h.advance(0.1);
        assert_eq!(h.output(), Some(true), "settling");
        let mut read = |t0: f64| {
            h.advance(t0);
            assert_eq!(h.output(), Some(false), "ready");
            let (mut v, mut t) = (0u32, t0);
            for i in 0..25 {
                h.pins(t, true, true);
                if i < 24 {
                    v = v << 1 | u32::from(h.output().unwrap());
                }
                h.pins(t + 1e-6, true, false);
                t += 2e-6;
            }
            h.advance(t + 1e-4);
            assert_eq!(h.output(), Some(true), "busy again");
            v as f64
        };
        for t in [0.5, 0.7] {
            let v = read(t);
            assert!((v - (HX711_ZERO + 42_000.0)).abs() <= 21.0, "{v}");
        }
    }

    #[test]
    fn gear_motor_reaches_speed_and_counts_in_quadrature() {
        let mut m = GearMotor::new(0.0);
        m.inputs(0.0, true, true, false);
        let (mut a, mut edges) = (m.output(0), 0);
        let mut order = Vec::new();
        while let Some(t) = m.next().filter(|&t| t < 1.0) {
            m.advance(t);
            if m.output(0) != a {
                a = m.output(0);
                edges += 1;
                order.push(m.output(0) == m.output(1));
            }
        }
        assert!((m.rpm() - 200.0).abs() < 1.0, "{}", m.rpm());
        // About (1 s − τ) at 200 rpm: 3.07 turns, 660 A edges a turn.
        assert!((1990..=2060).contains(&edges), "{edges}");
        assert!(order.iter().all(|&same| !same), "B lags A forwards");
        m.load = 0.25;
        m.advance(2.0);
        assert!((m.rpm() - 150.0).abs() < 1.0, "{}", m.rpm());
        m.inputs(2.0, true, false, false);
        m.advance(3.0);
        assert!(m.next().is_none(), "at rest");
    }

    #[test]
    fn processes_follow_their_actuators() {
        let run = |p: &mut Process, on: [bool; 2], s: f64| {
            let t0 = p.tick;
            p.inputs(t0, true, on);
            while p.tick < t0 + s {
                let t = p.next().unwrap();
                p.advance(t);
            }
        };
        let mut p = Process::new(ProcessKind::Plant, 20.0, 25.0);
        run(&mut p, [true, false], 5.0);
        assert!((p.value - 58.0).abs() < 1.0, "{}", p.value);
        let mut b = Process::new(ProcessKind::HeatBox, 25.0, 25.0);
        run(&mut b, [true, false], 100.0);
        assert!((b.value - 85.0).abs() < 1.0, "{}", b.value);
        run(&mut b, [false, true], 20.0);
        assert!(b.value < 28.0, "{}", b.value);
        assert!((b.volts() - 0.77).abs() < 0.03);
    }

    #[test]
    fn robot_sees_the_line_and_the_walls_and_drives() {
        let start = tables().tracks["oval"].start;
        let mut r = Robot::new("oval", start);
        assert_eq!(r.line, 0b00100, "the middle sensor is on the line");
        r.inputs(0.0, true, [true, false, true, false], false);
        r.advance(0.5);
        assert!(r.x > start[0] + 10.0 && (r.y - start[1]).abs() < 0.01);
        // The right wheel alone turns it left (counter-clockwise: up).
        r.inputs(0.5, true, [false, false, true, false], false);
        r.advance(1.0);
        assert!(r.heading > 180.0, "{}", r.heading);

        // 20 kHz PWM at 20 %: starts from rest, at a fifth of the speed.
        let mut r = Robot::new("oval", start);
        for k in 0..20_000 {
            let t = f64::from(k) * 50e-6;
            r.inputs(t, true, [true, false, true, false], false);
            r.inputs(t + 10e-6, true, [false; 4], false);
        }
        let speed = r.wheels[0].omega / Robot::FREE;
        assert!((speed - 0.2).abs() < 0.02, "{speed}");

        let mut r = Robot::new("room", [16.0, 28.0, 0.0]);
        // The box from x = 34: 10 cm in front of the bumper.
        assert!((r.range() - 10.0).abs() < 0.1, "{}", r.range());
        r.inputs(0.0, true, [true, false, true, false], false);
        r.advance(2.0);
        assert!(r.hit && r.x < 26.1, "stopped at the box: {}", r.x);
    }
}
