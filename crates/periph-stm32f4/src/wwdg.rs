//! Window watchdog (WWDG, RM0368 §16): a 7-bit down-counter on PCLK1 /
//! 4096 / 2^WDGTB. It resets the chip when it passes from 0x40 to 0x3F, or
//! when the software reloads it while it is still above the window. EWIF
//! (and the early wake-up interrupt) come at 0x40, one step before.

use simucleo_core::Cycles;

const WDGA: u32 = 1 << 7;
const EWI: u32 = 1 << 9;

#[derive(Debug, Clone)]
pub struct Wwdg {
    /// WDGA (once set, only a reset clears it).
    active: bool,
    cfr: u32,
    ewif: bool,
    /// The counter as of `at`.
    t: u32,
    at: Cycles,
    /// Core cycles per 4096 PCLK1.
    unit: u64,
    /// Its clock is off (WWDGEN, or Stop mode).
    gated: bool,
    pub gen: u32,
}

impl Default for Wwdg {
    fn default() -> Self {
        Self {
            active: false,
            cfr: 0x7F,
            ewif: false,
            t: 0x7F,
            at: 0,
            unit: 4096,
            gated: true,
            gen: 0,
        }
    }
}

impl Wwdg {
    pub fn running(&self) -> bool {
        self.active
    }

    fn step(&self) -> u64 {
        self.unit << ((self.cfr >> 7) & 3)
    }

    /// Bring the counter to `now`.
    fn sync(&mut self, now: Cycles) {
        if self.gated {
            self.at = now;
            return;
        }
        let n = now.saturating_sub(self.at) / self.step();
        self.at += n * self.step();
        let before = self.t;
        self.t = if self.active {
            self.t.saturating_sub(n as u32)
        } else {
            before.wrapping_sub(n as u32) & 0x7F
        };
        if self.active && before > 0x40 && self.t <= 0x40 {
            self.ewif = true;
        }
    }

    /// The counter ran out (T6 is clear while it is active).
    pub fn expired(&mut self, now: Cycles) -> bool {
        self.sync(now);
        self.active && self.t & 0x40 == 0
    }

    /// When EWIF or the reset comes.
    pub fn deadline(&self) -> Option<Cycles> {
        if !self.active || self.gated {
            return None;
        }
        let left = if self.t > 0x40 { self.t - 0x40 } else { 1 };
        Some(self.at + left as u64 * self.step())
    }

    pub fn irq_line(&self) -> bool {
        self.ewif && self.cfr & EWI != 0
    }

    pub fn set_clock(&mut self, hclk: u32, pclk1: u32, gated: bool, now: Cycles) {
        self.sync(now);
        self.unit = 4096 * (hclk.max(1) / pclk1.max(1)).max(1) as u64;
        self.gated = gated;
        self.gen = self.gen.wrapping_add(1);
    }

    pub fn read(&self, offset: u32, now: Cycles) -> u32 {
        let mut w = self.clone();
        w.sync(now);
        match offset {
            0x00 => w.t | if w.active { WDGA } else { 0 },
            0x04 => w.cfr,
            0x08 => w.ewif as u32,
            _ => 0,
        }
    }

    /// Returns whether the write resets the chip.
    pub fn write(&mut self, offset: u32, value: u32, lanes: u32, now: Cycles) -> bool {
        self.sync(now);
        let mut reset = false;
        match offset {
            0x00 if lanes & 0xFF != 0 => {
                let early = self.active && self.t > self.cfr & 0x7F;
                self.active |= value & WDGA != 0;
                self.t = value & 0x7F;
                self.at = now;
                reset = early || (self.active && self.t & 0x40 == 0);
            }
            0x04 => {
                // EWI can only be cleared by a reset.
                let v = (self.cfr & !lanes) | (value & lanes);
                self.cfr = v & 0x3FF | self.cfr & EWI;
            }
            0x08 if value & lanes & 1 == 0 && lanes & 1 != 0 => self.ewif = false,
            _ => {}
        }
        self.gen = self.gen.wrapping_add(1);
        reset
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at_42mhz() -> Wwdg {
        let mut w = Wwdg::default();
        w.set_clock(84_000_000, 42_000_000, false, 0);
        w
    }

    #[test]
    fn it_warns_one_step_before_the_reset() {
        let mut w = at_42mhz();
        let step = 2 * 4096 * 8;
        w.write(0x04, EWI | 3 << 7 | 0x7F, u32::MAX, 0);
        assert!(!w.write(0x00, WDGA | 0x7F, u32::MAX, 0));
        let ewi = w.deadline().unwrap();
        assert_eq!(ewi, 63 * step);
        assert!(!w.expired(ewi));
        assert!(w.irq_line());
        let end = w.deadline().unwrap();
        assert_eq!(end, 64 * step); // 49.93 ms
        assert!(w.expired(end));
    }

    #[test]
    fn a_reload_above_the_window_resets() {
        let mut w = at_42mhz();
        w.write(0x04, 0x50, u32::MAX, 0);
        w.write(0x00, WDGA | 0x7F, u32::MAX, 0);
        let step = 2 * 4096;
        assert!(w.clone().write(0x00, 0x7F, u32::MAX, 46 * step));
        assert!(!w.write(0x00, 0x7F, u32::MAX, 47 * step));
        assert_eq!(w.deadline(), Some((47 + 63) * step));
        assert!(w.write(0x00, WDGA | 0x3F, u32::MAX, 100 * step));
    }
}
