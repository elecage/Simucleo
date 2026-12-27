//! ADC1 (RM0368 §11): 12-bit successive-approximation converter.
//!
//! Modelled: power (ADON), regular group (SQR1–3) with single, scan and
//! continuous modes, software start and external triggers (EXTEN, EXTSEL:
//! timer TRGO and compare outputs, EXTI11), per-channel sampling time (SMPR) and
//! resolution (RES) in the conversion timing, data alignment, EOC/OVR flags
//! and interrupts, EOCS, the analog watchdog on the regular group, and the
//! internal channels (temperature sensor, VREFINT, VBAT/4). The voltage of
//! channels 0–15 comes from the pins (the external circuit). The bus
//! serves the DMA request (after every conversion with CR2.DMA); with CR2.DDS = 0 there are
//! none after the last transfer ([`Adc::dma_last`]). The injected group
//! (JSQR, JDR1–4 with the offsets JOFR1–4, software and external triggers,
//! JAUTO) interrupts a regular conversion, which starts over afterwards.
//! Discontinuous mode (DISCEN/DISCNUM, JDISCEN) stops after each part of
//! the sequence until the next trigger.

use simucleo_core::sched::Scheduler;
use simucleo_core::Cycles;

use crate::rcc::Clocks;

// SR
pub const AWD: u32 = 1 << 0;
pub const EOC: u32 = 1 << 1;
pub const JEOC: u32 = 1 << 2;
pub const JSTRT: u32 = 1 << 3;
pub const STRT: u32 = 1 << 4;
pub const OVR: u32 = 1 << 5;
// CR1
const AWDIE: u32 = 1 << 6;
const EOCIE: u32 = 1 << 5;
const JEOCIE: u32 = 1 << 7;
const SCAN: u32 = 1 << 8;
const JAUTO: u32 = 1 << 10;
const DISCEN: u32 = 1 << 11;
const JDISCEN: u32 = 1 << 12;
const JAWDEN: u32 = 1 << 22;
const AWDSGL: u32 = 1 << 9;
const AWDEN: u32 = 1 << 23;
const OVRIE: u32 = 1 << 26;
// CR2
const ADON: u32 = 1 << 0;
const CONT: u32 = 1 << 1;
const DMA: u32 = 1 << 8;
const DDS: u32 = 1 << 9;
const EOCS: u32 = 1 << 10;
const ALIGN: u32 = 1 << 11;
const JSWSTART: u32 = 1 << 22;
const SWSTART: u32 = 1 << 30;
// CCR
const TSVREFE: u32 = 1 << 23;
const VBATE: u32 = 1 << 22;

/// Sampling time in ADC clock cycles for SMPx = 0…7.
const SAMPLE_CYCLES: [u32; 8] = [3, 15, 28, 56, 84, 112, 144, 480];

/// Pin of each external channel 0–15: (port, pin).
pub const CHANNEL_PINS: [(u8, u8); 16] = [
    (0, 0),
    (0, 1),
    (0, 2),
    (0, 3),
    (0, 4),
    (0, 5),
    (0, 6),
    (0, 7),
    (1, 0),
    (1, 1),
    (2, 0),
    (2, 1),
    (2, 2),
    (2, 3),
    (2, 4),
    (2, 5),
];

/// Reference voltage (VREF+ = VDDA = 3.3 V on the Nucleo).
pub const VREF: f64 = 3.3;
/// Internal reference voltage (datasheet typical).
pub const VREFINT: f64 = 1.21;
/// The internal sensor at a die temperature in °C: V25 = 0.76 V,
/// 2.5 mV/°C (datasheet typical).
pub fn sensor_volts(celsius: f64) -> f64 {
    0.76 + 0.0025 * (celsius - 25.0)
}

/// 12-bit code of a voltage at VDDA = 3.3 V.
pub fn code12(volts: f64) -> u32 {
    (volts / VREF * 4096.0).floor().clamp(0.0, 4095.0) as u32
}

/// What CR2.EXTSEL or JEXTSEL selects to start a group (RM0368 tables 65
/// and 66), timers as indices in [`crate::timer::TIMERS`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trigger {
    /// A timer's compare output (channel 0–3).
    Compare(usize, usize),
    Trgo(usize),
    /// EXTI line 11 (regular) or 15 (injected).
    Exti(u8),
}

#[derive(Debug, Clone)]
pub struct Adc {
    pub sr: u32,
    pub cr1: u32,
    pub cr2: u32,
    pub smpr: [u32; 2],
    pub jofr: [u32; 4],
    pub htr: u32,
    pub ltr: u32,
    pub sqr: [u32; 3],
    pub jsqr: u32,
    pub dr: u32,
    pub jdr: [u32; 4],
    pub ccr: u32,
    /// Position in the regular sequence of the conversion in progress.
    seq_pos: u32,
    /// Regular conversions done since the trigger (discontinuous mode).
    part: u32,
    /// Position in the injected sequence, and whether it is being converted.
    jpos: u32,
    injecting: bool,
    /// A regular conversion was interrupted by the injected group.
    interrupted: bool,
    /// DDS = 0 and the DMA made its last transfer: no more requests until
    /// CR2.DMA is set again.
    dma_over: bool,
    /// DR holds a regular result nobody has read. Not EOC, which with
    /// EOCS = 0 only comes at the end of the sequence.
    unread: bool,
    /// Channel being converted, if any.
    pub converting: Option<u8>,
    /// Bumped to invalidate scheduled conversions.
    pub gen: u32,
    /// Die temperature for the internal sensor, °C.
    pub die_temp: f64,
    /// The bus clock (RCC ADC1EN) is off: a conversion in progress waits.
    pub gated: bool,
}

impl Default for Adc {
    fn default() -> Self {
        Self {
            sr: 0,
            cr1: 0,
            cr2: 0,
            smpr: [0; 2],
            jofr: [0; 4],
            htr: 0x0FFF,
            ltr: 0,
            sqr: [0; 3],
            jsqr: 0,
            dr: 0,
            jdr: [0; 4],
            ccr: 0,
            seq_pos: 0,
            part: 0,
            jpos: 0,
            injecting: false,
            interrupted: false,
            dma_over: false,
            unread: false,
            converting: None,
            gen: 0,
            die_temp: 25.0,
            gated: false,
        }
    }
}

/// What the bus must do after a register write.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdcAction {
    None,
    /// Start converting the first channel of the regular sequence.
    Start,
    /// Conversions were cancelled (ADON cleared).
    Stop,
}

impl Adc {
    /// Reset, keeping the die temperature (an environment setting).
    pub fn reset(&mut self) {
        let (gen, die_temp, gated) = (self.gen.wrapping_add(1), self.die_temp, self.gated);
        *self = Self::default();
        self.gen = gen;
        self.die_temp = die_temp;
        self.gated = gated;
    }

    /// The external trigger of the regular group, if one is enabled
    /// (EXTEN).
    pub fn trigger(&self) -> Option<Trigger> {
        use Trigger::*;
        if (self.cr2 >> 28) & 3 == 0 {
            return None;
        }
        Some(match (self.cr2 >> 24) & 15 {
            0 => Compare(0, 0),
            1 => Compare(0, 1),
            2 => Compare(0, 2),
            3 => Compare(1, 1),
            4 => Compare(1, 2),
            5 => Compare(1, 3),
            6 => Trgo(1),
            7 => Compare(2, 0),
            8 => Trgo(2),
            9 => Compare(3, 3),
            10 => Compare(4, 0),
            11 => Compare(4, 1),
            12 => Compare(4, 2),
            15 => Exti(11),
            // TIM8, which the F401 does not have.
            _ => return None,
        })
    }

    /// The external trigger of the injected group, if one is enabled
    /// (JEXTEN).
    pub fn injected_trigger(&self) -> Option<Trigger> {
        use Trigger::*;
        if (self.cr2 >> 20) & 3 == 0 {
            return None;
        }
        Some(match (self.cr2 >> 16) & 15 {
            0 => Compare(0, 3),
            1 => Trgo(0),
            2 => Compare(1, 0),
            3 => Trgo(1),
            4 => Compare(2, 1),
            5 => Compare(2, 3),
            6 => Compare(3, 0),
            7 => Compare(3, 1),
            8 => Compare(3, 2),
            9 => Trgo(3),
            10 => Compare(4, 3),
            11 => Trgo(4),
            15 => Exti(15),
            _ => return None,
        })
    }

    /// An edge of the injected trigger. Returns whether a conversion starts.
    pub fn injected_edge(&mut self, rising: bool) -> bool {
        let wanted = if rising { 1 } else { 2 };
        (self.cr2 >> 20) & wanted != 0 && self.start_injected()
    }

    /// Start the injected group (or its next part), interrupting a regular
    /// conversion.
    fn start_injected(&mut self) -> bool {
        if self.cr2 & ADON == 0 || self.gated || self.injecting {
            return false;
        }
        self.interrupted = self.converting.is_some();
        self.injecting = true;
        self.sr |= JSTRT;
        true
    }

    /// Conversions in the injected sequence.
    fn injected_length(&self) -> u32 {
        if self.cr1 & SCAN == 0 {
            1
        } else {
            ((self.jsqr >> 20) & 3) + 1
        }
    }

    /// Channel at position `i` of the injected sequence: it ends with JSQ4.
    fn injected_channel(&self, i: u32) -> u8 {
        let first = 3 - ((self.jsqr >> 20) & 3);
        ((self.jsqr >> (5 * (first + i).min(3))) & 0x1F) as u8
    }

    /// Start the regular sequence, or its next part in discontinuous mode.
    /// While injected channels are converted it only waits for them. Returns
    /// whether a conversion starts now.
    fn start_regular(&mut self) -> bool {
        let waits = self.injecting && !self.interrupted;
        if self.converting.is_some() && !waits {
            return false; // busy: the trigger is ignored
        }
        if self.cr1 & DISCEN == 0 {
            self.seq_pos = 0;
        }
        self.part = 0;
        self.sr |= STRT;
        self.interrupted |= waits;
        !waits
    }

    /// The DMA request line.
    pub fn dma_request(&self) -> bool {
        self.cr2 & DMA != 0 && self.unread && !self.dma_over
    }

    /// The DMA stream made the last transfer of its block.
    pub fn dma_last(&mut self) {
        self.dma_over = self.cr2 & DDS == 0;
    }

    /// An edge of the selected trigger. Returns whether a conversion starts:
    /// EXTEN takes this edge, and the converter is on, idle and not stopped
    /// by an overrun.
    pub fn trigger_edge(&mut self, rising: bool) -> bool {
        let wanted = if rising { 1 } else { 2 };
        if (self.cr2 >> 28) & wanted == 0
            || self.cr2 & ADON == 0
            || self.gated
            || self.sr & OVR != 0
        {
            return false;
        }
        self.start_regular()
    }

    /// Number of conversions in the regular sequence.
    fn length(&self) -> u32 {
        if self.cr1 & SCAN == 0 {
            1
        } else {
            ((self.sqr[0] >> 20) & 0xF) + 1
        }
    }

    /// Channel at position `i` (0-based) of the regular sequence.
    fn sequence(&self, i: u32) -> u8 {
        // SQR3 holds SQ1–6, SQR2 SQ7–12, SQR1 SQ13–16; 5 bits each.
        let (reg, slot) = match i {
            0..=5 => (2, i),
            6..=11 => (1, i - 6),
            _ => (0, i - 12),
        };
        ((self.sqr[reg] >> (5 * slot)) & 0x1F) as u8
    }

    fn resolution_bits(&self) -> u32 {
        [12, 10, 8, 6][((self.cr1 >> 24) & 3) as usize]
    }

    /// ADC kernel clock: PCLK2 / 2, 4, 6 or 8 (ADCPRE).
    pub fn adc_clock(&self, clocks: &Clocks) -> u32 {
        clocks.pclk2 / (2 * (((self.ccr >> 16) & 3) + 1))
    }

    /// One conversion of `ch` in core clock cycles: sampling time plus one
    /// ADC clock per bit of resolution.
    pub fn conversion_cycles(&self, ch: u8, clocks: &Clocks) -> Cycles {
        let smp = if ch >= 10 {
            (self.smpr[0] >> (3 * (ch as u32 - 10))) & 7
        } else {
            (self.smpr[1] >> (3 * ch as u32)) & 7
        };
        let adc_cycles = SAMPLE_CYCLES[smp as usize] + self.resolution_bits();
        let per = clocks.hclk as f64 / self.adc_clock(clocks).max(1) as f64;
        ((adc_cycles as f64 * per).ceil() as Cycles).max(1)
    }

    /// Voltage of an internal channel (16 = temperature, 17 = VREFINT,
    /// 18 = VBAT/4), or `None` for external channels or disabled sensors.
    pub fn internal_voltage(&self, ch: u8) -> Option<f64> {
        match ch {
            16 if self.ccr & TSVREFE != 0 => Some(sensor_volts(self.die_temp)),
            17 if self.ccr & TSVREFE != 0 => Some(VREFINT),
            // VBAT is tied to 3V3 on the Nucleo; the bridge divides by 4.
            18 if self.ccr & VBATE != 0 => Some(VREF / 4.0),
            16..=18 => Some(0.0),
            _ => None,
        }
    }

    /// Code for a voltage at the configured resolution and alignment.
    pub fn code(&self, volts: f64) -> u32 {
        let full = code12(volts);
        let bits = self.resolution_bits();
        let v = full >> (12 - bits);
        if self.cr2 & ALIGN != 0 {
            // Left aligned: MSB at bit 15.
            v << (16 - bits)
        } else {
            v
        }
    }

    /// Interrupt request line.
    pub fn irq_line(&self) -> bool {
        (self.sr & EOC != 0 && self.cr1 & EOCIE != 0)
            || (self.sr & JEOC != 0 && self.cr1 & JEOCIE != 0)
            || (self.sr & OVR != 0 && self.cr1 & OVRIE != 0)
            || (self.sr & AWD != 0 && self.cr1 & AWDIE != 0)
    }

    pub fn read(&mut self, offset: u32) -> u32 {
        match offset {
            0x00 => self.sr,
            0x04 => self.cr1,
            0x08 => self.cr2,
            0x0C => self.smpr[0],
            0x10 => self.smpr[1],
            0x14..=0x20 => self.jofr[((offset - 0x14) / 4) as usize],
            0x24 => self.htr,
            0x28 => self.ltr,
            0x2C..=0x34 => self.sqr[((offset - 0x2C) / 4) as usize],
            0x38 => self.jsqr,
            0x3C..=0x48 => self.jdr[((offset - 0x3C) / 4) as usize],
            0x4C => {
                // Reading DR clears EOC.
                self.sr &= !EOC;
                self.unread = false;
                self.dr
            }
            // Common registers.
            0x300 => self.sr & 0x3F, // CSR mirrors ADC1's flags
            0x304 => self.ccr,
            _ => 0,
        }
    }

    pub fn peek(&self, offset: u32) -> u32 {
        match offset {
            0x4C => self.dr,
            _ => self.clone().read(offset),
        }
    }

    pub fn write(&mut self, offset: u32, value: u32, lanes: u32) -> AdcAction {
        let merge = |old: u32| (old & !lanes) | (value & lanes);
        match offset {
            // rc_w0 flags
            0x00 => {
                self.sr &= (value | !lanes) | !0x3F;
                self.unread &= (value | !lanes) & EOC != 0;
            }
            0x04 => self.cr1 = merge(self.cr1),
            0x08 => {
                let was_on = self.cr2 & ADON != 0;
                let v = merge(self.cr2);
                self.cr2 = v & !SWSTART & !JSWSTART; // start bits read as 0
                if v & DMA == 0 {
                    self.dma_over = false;
                }
                if was_on && self.cr2 & ADON == 0 {
                    self.converting = None;
                    self.sr &= !(STRT | JSTRT);
                    (self.seq_pos, self.jpos) = (0, 0);
                    (self.injecting, self.interrupted) = (false, false);
                    self.gen = self.gen.wrapping_add(1);
                    return AdcAction::Stop;
                }
                // SWSTART only starts a powered converter that is idle.
                if v & lanes & SWSTART != 0 && self.cr2 & ADON != 0 && self.start_regular() {
                    return AdcAction::Start;
                }
                if v & lanes & JSWSTART != 0 && self.start_injected() {
                    return AdcAction::Start;
                }
            }
            0x0C => self.smpr[0] = merge(self.smpr[0]) & 0x07FF_FFFF,
            0x10 => self.smpr[1] = merge(self.smpr[1]) & 0x3FFF_FFFF,
            0x14..=0x20 => {
                let i = ((offset - 0x14) / 4) as usize;
                self.jofr[i] = merge(self.jofr[i]) & 0xFFF;
            }
            0x24 => self.htr = merge(self.htr) & 0xFFF,
            0x28 => self.ltr = merge(self.ltr) & 0xFFF,
            0x2C..=0x34 => {
                let i = ((offset - 0x2C) / 4) as usize;
                self.sqr[i] = merge(self.sqr[i]);
            }
            0x38 => self.jsqr = merge(self.jsqr),
            0x304 => self.ccr = merge(self.ccr) & 0x00C3_EF00,
            _ => {}
        }
        AdcAction::None
    }

    /// Begin the conversion at the current sequence position.
    pub fn begin(&mut self, now: Cycles, clocks: &Clocks, sched: &mut Scheduler<crate::Event>) {
        let ch = if self.injecting {
            self.injected_channel(self.jpos)
        } else {
            self.sequence(self.seq_pos)
        };
        self.converting = Some(ch);
        self.gen = self.gen.wrapping_add(1);
        let at = now + self.conversion_cycles(ch, clocks);
        sched.schedule_at(at, crate::Event::Adc { gen: self.gen });
    }

    /// The conversion in progress finished with the input at `volts`.
    /// Returns whether another conversion follows (call `begin` again).
    pub fn complete(&mut self, volts: f64) -> bool {
        let Some(ch) = self.converting.take() else {
            return false;
        };
        if self.injecting {
            return self.complete_injected(ch, volts);
        }
        let code = self.code(volts);
        // Overrun: a result that nobody read is lost (detected when DMA
        // or EOCS is used, RM0368 §11.8.2).
        if self.unread && self.cr2 & (DMA | EOCS) != 0 {
            self.sr |= OVR;
            self.sr &= !STRT;
            return false;
        }
        self.dr = code;
        self.unread = true;
        self.watchdog(AWDEN, ch, volts);
        let last = self.seq_pos + 1 >= self.length();
        if self.cr2 & EOCS != 0 || last {
            self.sr |= EOC;
        }
        self.part += 1;
        if !last {
            self.seq_pos += 1;
            // Discontinuous mode: DISCNUM + 1 conversions a trigger.
            self.cr1 & DISCEN == 0 || self.part <= (self.cr1 >> 13) & 7
        } else if self.cr1 & JAUTO != 0 {
            // The injected group follows by itself.
            self.seq_pos = 0;
            self.injecting = true;
            self.interrupted = self.cr2 & CONT != 0;
            true
        } else if self.cr2 & CONT != 0 {
            self.seq_pos = 0;
            true
        } else {
            self.seq_pos = 0;
            false
        }
    }

    /// The analog watchdog on a group (`enable`: AWDEN or JAWDEN).
    fn watchdog(&mut self, enable: u32, ch: u8, volts: f64) {
        if self.cr1 & enable != 0 && (self.cr1 & AWDSGL == 0 || ch as u32 == self.cr1 & 0x1F) {
            let raw = (volts / VREF * 4096.0).floor().clamp(0.0, 4095.0) as u32;
            if raw > self.htr || raw < self.ltr {
                self.sr |= AWD;
            }
        }
    }

    /// An injected conversion finished: its result less the offset, sign
    /// extended. Returns whether another conversion follows.
    fn complete_injected(&mut self, ch: u8, volts: f64) -> bool {
        let i = self.jpos as usize;
        self.jdr[i] = (self.code(volts).wrapping_sub(self.jofr[i])) & 0xFFFF;
        self.watchdog(JAWDEN, ch, volts);
        self.jpos += 1;
        let last = self.jpos >= self.injected_length();
        if last {
            self.jpos = 0;
            self.sr |= JEOC;
        } else if self.cr1 & JDISCEN == 0 {
            return true;
        }
        self.injecting = false;
        // The regular conversion it interrupted starts over.
        std::mem::take(&mut self.interrupted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clocks() -> Clocks {
        Clocks {
            sysclk: 84_000_000,
            hclk: 84_000_000,
            pclk1: 42_000_000,
            pclk2: 84_000_000,
            tim_apb1: 84_000_000,
            tim_apb2: 84_000_000,
        }
    }

    #[test]
    fn codes_and_alignment() {
        let mut a = Adc::default();
        assert_eq!(a.code(0.0), 0);
        assert_eq!(a.code(3.3), 4095);
        assert_eq!(a.code(1.65), 2048);
        a.cr1 = 2 << 24; // 8-bit
        assert_eq!(a.code(1.65), 128);
        a.cr2 = ALIGN;
        assert_eq!(a.code(1.65), 128 << 8);
    }

    #[test]
    fn conversion_time_follows_prescaler_and_sampling() {
        // PCLK2 84 MHz / 4 = 21 MHz ADC clock; 3 + 12 cycles → 60 core cycles.
        let mut a = Adc {
            ccr: 1 << 16,
            ..Default::default()
        };
        assert_eq!(a.conversion_cycles(0, &clocks()), 60);
        a.smpr[1] = 7 << 3; // channel 1: 480 cycles
        assert_eq!(a.conversion_cycles(1, &clocks()), (480 + 12) * 4);
    }

    #[test]
    fn scan_sequence_sets_eoc_at_the_end() {
        let mut a = Adc::default();
        let mut sched = Scheduler::new();
        a.write(0x04, SCAN, u32::MAX);
        a.write(0x2C, 1 << 20, u32::MAX); // L = 1: two conversions
        a.write(0x34, 3 | (16 << 5), u32::MAX); // ch3, ch16
        a.write(0x304, TSVREFE, u32::MAX);
        assert_eq!(a.write(0x08, ADON, u32::MAX), AdcAction::None);
        assert_eq!(a.write(0x08, ADON | SWSTART, u32::MAX), AdcAction::Start);
        a.begin(0, &clocks(), &mut sched);
        assert_eq!(a.converting, Some(3));
        assert!(a.complete(1.0));
        assert_eq!(a.sr & EOC, 0, "EOC at the end of the sequence (EOCS = 0)");
        a.begin(100, &clocks(), &mut sched);
        assert_eq!(a.converting, Some(16));
        let v = a.internal_voltage(16).unwrap();
        assert!((v - 0.76).abs() < 1e-9);
        assert!(!a.complete(v));
        assert_eq!(a.sr & EOC, EOC);
        assert_eq!(a.read(0x4C), a.code(0.76));
        assert_eq!(a.sr & EOC, 0, "reading DR clears EOC");
    }

    #[test]
    fn overrun_with_eocs() {
        let mut a = Adc::default();
        let mut sched = Scheduler::new();
        a.write(0x08, ADON | CONT | EOCS, u32::MAX);
        a.write(0x08, ADON | CONT | EOCS | SWSTART, u32::MAX);
        a.begin(0, &clocks(), &mut sched);
        assert!(a.complete(1.0));
        a.begin(10, &clocks(), &mut sched);
        assert!(!a.complete(2.0), "DR not read: overrun stops conversions");
        assert_eq!(a.sr & OVR, OVR);
    }

    #[test]
    fn the_injected_group_interrupts_a_regular_conversion() {
        let mut a = Adc::default();
        let mut sched = Scheduler::new();
        a.write(0x04, SCAN, u32::MAX);
        a.write(0x34, 5, u32::MAX); // regular: channel 5
        a.write(0x38, 1 << 20 | 2 << 10 | 3 << 15, u32::MAX); // injected: 2, 3
        a.write(0x18, 100, u32::MAX); // JOFR2
        a.write(0x08, ADON, u32::MAX);
        assert_eq!(a.write(0x08, ADON | SWSTART, u32::MAX), AdcAction::Start);
        a.begin(0, &clocks(), &mut sched);
        assert_eq!(a.converting, Some(5));
        assert_eq!(a.write(0x08, ADON | JSWSTART, u32::MAX), AdcAction::Start);
        a.begin(10, &clocks(), &mut sched);
        assert_eq!(a.converting, Some(2));
        assert!(a.complete(1.65));
        a.begin(20, &clocks(), &mut sched);
        assert_eq!(a.converting, Some(3));
        assert_eq!(a.sr & JEOC, 0);
        assert!(a.complete(0.0), "the regular conversion starts over");
        assert_eq!(a.sr & (JEOC | EOC), JEOC);
        assert_eq!(a.read(0x3C), 2048);
        assert_eq!(a.read(0x40), 0xFFFF - 99, "0 less the offset 100");
        a.begin(30, &clocks(), &mut sched);
        assert_eq!(a.converting, Some(5));
        assert!(!a.complete(3.3));
        assert_eq!(a.read(0x4C), 4095);
        // A regular start meanwhile waits for the injected group.
        assert_eq!(a.write(0x08, ADON | JSWSTART, u32::MAX), AdcAction::Start);
        a.begin(40, &clocks(), &mut sched);
        assert_eq!(a.write(0x08, ADON | SWSTART, u32::MAX), AdcAction::None);
        assert!(a.complete(0.0));
        a.begin(50, &clocks(), &mut sched);
        assert!(a.complete(0.0));
        a.begin(60, &clocks(), &mut sched);
        assert_eq!(a.converting, Some(5));
    }

    #[test]
    fn jauto_and_discontinuous_mode() {
        let mut a = Adc::default();
        let mut sched = Scheduler::new();
        a.write(0x04, SCAN | JAUTO, u32::MAX);
        a.write(0x34, 5, u32::MAX);
        a.write(0x38, 7 << 15, u32::MAX);
        a.write(0x08, ADON, u32::MAX);
        a.write(0x08, ADON | SWSTART, u32::MAX);
        a.begin(0, &clocks(), &mut sched);
        assert!(a.complete(1.0));
        a.begin(1, &clocks(), &mut sched);
        assert_eq!(a.converting, Some(7));
        assert!(!a.complete(1.0));
        // Three channels, two a trigger.
        a.write(0x04, SCAN | DISCEN | 1 << 13, u32::MAX);
        a.write(0x2C, 2 << 20, u32::MAX);
        a.write(0x34, 1 | 2 << 5 | 3 << 10, u32::MAX);
        let mut seen = vec![];
        for _ in 0..3 {
            assert_eq!(a.write(0x08, ADON | SWSTART, u32::MAX), AdcAction::Start);
            loop {
                a.begin(2, &clocks(), &mut sched);
                seen.push(a.converting.unwrap());
                if !a.complete(1.0) {
                    break;
                }
            }
            seen.push(99);
        }
        assert_eq!(seen, [1, 2, 99, 3, 99, 1, 2, 99]);
    }

    #[test]
    fn dma_takes_every_conversion_of_a_scan_even_with_eoc_at_its_end() {
        let mut a = Adc::default();
        let mut sched = Scheduler::new();
        a.write(0x04, SCAN, u32::MAX);
        a.write(0x2C, 1 << 20, u32::MAX); // two conversions
        a.write(0x34, 3 | 4 << 5, u32::MAX);
        a.write(0x08, ADON, u32::MAX);
        a.write(0x08, ADON | DMA | SWSTART, u32::MAX);
        a.begin(0, &clocks(), &mut sched);
        assert!(a.complete(1.0));
        assert_eq!(a.sr & EOC, 0);
        assert!(a.dma_request());
        a.read(0x4C);
        assert!(!a.dma_request());
        a.begin(0, &clocks(), &mut sched);
        a.complete(1.0);
        assert!(a.dma_request() && a.sr & EOC != 0);
    }

    #[test]
    fn without_dds_the_dma_requests_end_with_the_block() {
        let mut a = Adc::default();
        for (dds, again) in [(0, false), (DDS, true)] {
            a.write(0x08, ADON, u32::MAX);
            a.write(0x08, ADON | DMA | dds, u32::MAX);
            a.unread = true;
            assert!(a.dma_request());
            a.dma_last();
            assert_eq!(a.dma_request(), again);
        }
    }
}
