//! GPIO ports (RM0368 §8).

use simucleo_core::Cycles;

/// A change of a pin's driven level, for the GUI, waveform view and tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PinEvent {
    pub time: Cycles,
    /// Port index: 0 = A, 1 = B, … 7 = H.
    pub port: u8,
    pub pin: u8,
    /// Driven level, or `None` when the pin stops being an output.
    pub level: Option<bool>,
}

/// How the chip drives a pin, as an external circuit sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PinDrive {
    High,
    Low,
    PullUp,
    PullDown,
    Float,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PinMode {
    Input,
    Output,
    Alternate,
    Analog,
}

#[derive(Debug, Clone)]
pub struct Gpio {
    pub port: u8,
    pub moder: u32,
    pub otyper: u32,
    pub ospeedr: u32,
    pub pupdr: u32,
    pub odr: u32,
    pub lckr: u32,
    pub afr: [u32; 2],
    /// Levels applied from outside (buttons, external circuit). Bit n = pin n.
    pub external: u16,
    /// Pins with something driving them from outside; others float.
    pub external_driven: u16,
    /// Levels driven by peripherals on alternate-function pins (timer
    /// outputs); only pins in `af_driven` are driven.
    pub af_out: u16,
    pub af_driven: u16,
    /// An output that takes the pin over whatever its mode (the RTC's on
    /// PC13): pin and level.
    pub forced: Option<(u8, Option<bool>)>,
    /// Steps of the LCKR key sequence done, and the pins it locked.
    lock_step: u8,
    locked: u16,
}

impl Gpio {
    pub fn new(port: u8) -> Self {
        // Reset values: PA13/PA14/PA15 and PB3/PB4 are debug pins.
        let (moder, ospeedr, pupdr) = match port {
            0 => (0xA800_0000, 0x0C00_0000, 0x6400_0000),
            1 => (0x0000_0280, 0x0000_00C0, 0x0000_0100),
            _ => (0, 0, 0),
        };
        Self {
            port,
            moder,
            otyper: 0,
            ospeedr,
            pupdr,
            odr: 0,
            lckr: 0,
            afr: [0; 2],
            external: 0,
            external_driven: 0,
            af_out: 0,
            af_driven: 0,
            forced: None,
            lock_step: 0,
            locked: 0,
        }
    }

    /// Alternate function number selected for `pin` (AFRL/AFRH).
    pub fn af(&self, pin: u8) -> u8 {
        ((self.afr[pin as usize / 8] >> (4 * (pin % 8))) & 0xF) as u8
    }

    pub fn mode(&self, pin: u8) -> PinMode {
        match (self.moder >> (2 * pin)) & 3 {
            0 => PinMode::Input,
            1 => PinMode::Output,
            2 => PinMode::Alternate,
            _ => PinMode::Analog,
        }
    }

    /// Level the MCU drives on `pin`: a GPIO output, or a peripheral
    /// output on an alternate-function pin.
    pub fn driven(&self, pin: u8) -> Option<bool> {
        if let Some((_, level)) = self.forced.filter(|f| f.0 == pin) {
            return level;
        }
        let high = match self.mode(pin) {
            PinMode::Output => self.odr & (1 << pin) != 0,
            PinMode::Alternate if self.af_driven & (1 << pin) != 0 => self.af_out & (1 << pin) != 0,
            _ => return None,
        };
        // Open-drain outputs only drive low.
        if self.otyper & (1 << pin) != 0 && high {
            return None;
        }
        Some(high)
    }

    /// Electrical drive of `pin`: the output driver if it drives, else the
    /// pull resistor (analog pins have none).
    pub fn drive(&self, pin: u8) -> PinDrive {
        match self.driven(pin) {
            Some(true) => PinDrive::High,
            Some(false) => PinDrive::Low,
            None if self.mode(pin) == PinMode::Analog => PinDrive::Float,
            None => match (self.pupdr >> (2 * pin)) & 3 {
                1 => PinDrive::PullUp,
                2 => PinDrive::PullDown,
                _ => PinDrive::Float,
            },
        }
    }

    /// Level seen on the pin (IDR).
    pub fn level(&self, pin: u8) -> bool {
        if let Some(l) = self.driven(pin) {
            return l;
        }
        if self.external_driven & (1 << pin) != 0 {
            return self.external & (1 << pin) != 0;
        }
        // Floating: follow the pull resistor, default low.
        (self.pupdr >> (2 * pin)) & 3 == 1
    }

    /// Levels of all 16 pins (bit n = pin n), as IDR shows them.
    pub fn levels(&self) -> u16 {
        (0..16)
            .filter(|p| self.level(*p))
            .fold(0, |acc, p| acc | (1 << p))
    }

    fn idr(&self) -> u32 {
        self.levels() as u32
    }

    pub fn read(&self, offset: u32) -> u32 {
        match offset {
            0x00 => self.moder,
            0x04 => self.otyper,
            0x08 => self.ospeedr,
            0x0C => self.pupdr,
            0x10 => self.idr(),
            0x14 => self.odr,
            0x18 => 0, // BSRR is write-only
            0x1C => self.lckr,
            0x20 => self.afr[0],
            0x24 => self.afr[1],
            _ => 0,
        }
    }

    /// Register write; returns pin level changes caused by it.
    pub fn write(
        &mut self,
        offset: u32,
        value: u32,
        lanes: u32,
        time: Cycles,
        events: &mut Vec<PinEvent>,
    ) {
        let before: Vec<Option<bool>> = (0..16).map(|p| self.driven(p)).collect();
        let merge = |old: u32| (old & !lanes) | (value & lanes);
        // `n` bits a pin; locked pins keep theirs.
        let locked = self.locked;
        let config = |old: u32, n: u32, first: u32| {
            let keep = (0..32 / n)
                .filter(|p| p + first < 16 && locked >> (p + first) & 1 != 0)
                .fold(0, |m, p| m | ((1 << n) - 1) << (p * n));
            old & keep | merge(old) & !keep
        };
        match offset {
            0x00 => self.moder = config(self.moder, 2, 0),
            0x04 => self.otyper = config(self.otyper, 1, 0) & 0xFFFF,
            0x08 => self.ospeedr = config(self.ospeedr, 2, 0),
            0x0C => self.pupdr = config(self.pupdr, 2, 0),
            0x14 => self.odr = merge(self.odr) & 0xFFFF,
            0x18 => {
                let v = value & lanes;
                let set = v & 0xFFFF;
                let reset = (v >> 16) & !set;
                self.odr = (self.odr | set) & !reset;
            }
            0x1C if self.locked == 0 => {
                // LCKK written 1, 0, 1 with the same pins locks them until
                // a reset.
                const LCKK: u32 = 1 << 16;
                let v = value & lanes;
                let same = v & 0xFFFF == self.lckr & 0xFFFF;
                self.lock_step = match (self.lock_step, v & LCKK != 0) {
                    (1, false) if same => 2,
                    (2, true) if same => 3,
                    (_, true) => 1,
                    _ => 0,
                };
                self.lckr = v & 0xFFFF;
                if self.lock_step == 3 {
                    self.locked = v as u16;
                    self.lckr |= LCKK;
                }
            }
            0x20 => self.afr[0] = config(self.afr[0], 4, 0),
            0x24 => self.afr[1] = config(self.afr[1], 4, 8),
            _ => {}
        }
        for (pin, old) in before.into_iter().enumerate() {
            let new = self.driven(pin as u8);
            if new != old {
                events.push(PinEvent {
                    time,
                    port: self.port,
                    pin: pin as u8,
                    level: new,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bsrr_and_events() {
        let mut g = Gpio::new(0);
        let mut ev = Vec::new();
        g.write(0x00, 1 << 10, u32::MAX, 0, &mut ev); // PA5 output
        assert_eq!(
            ev,
            vec![PinEvent {
                time: 0,
                port: 0,
                pin: 5,
                level: Some(false)
            }]
        );
        ev.clear();
        g.write(0x18, 1 << 5, u32::MAX, 7, &mut ev);
        assert_eq!(
            ev,
            vec![PinEvent {
                time: 7,
                port: 0,
                pin: 5,
                level: Some(true)
            }]
        );
        assert_eq!(g.read(0x10) & (1 << 5), 1 << 5);
        ev.clear();
        g.write(0x18, (1 << 21) | (1 << 5), u32::MAX, 8, &mut ev); // set wins
        assert!(ev.is_empty());
        g.write(0x18, 1 << 21, u32::MAX, 9, &mut ev);
        assert_eq!(ev[0].level, Some(false));
    }

    #[test]
    fn inputs_follow_pulls_and_external_levels() {
        let mut g = Gpio::new(2);
        assert!(!g.level(13));
        g.pupdr = 1 << 26; // pull-up on PC13
        assert!(g.level(13));
        g.external_driven = 1 << 13;
        g.external = 0;
        assert!(!g.level(13), "button pressed pulls PC13 low");
    }

    #[test]
    fn the_lock_sequence_freezes_the_configuration() {
        let mut g = Gpio::new(2);
        let mut ev = Vec::new();
        let mut w = |g: &mut Gpio, o, v| g.write(o, v, u32::MAX, 0, &mut ev);
        w(&mut g, 0x00, 1 << 10);
        for v in [1 << 16 | 1 << 5, 1 << 5, 1 << 16 | 1 << 5] {
            assert_eq!(g.read(0x1C) & 1 << 16, 0);
            w(&mut g, 0x1C, v);
        }
        assert_eq!(g.read(0x1C), 1 << 16 | 1 << 5);
        w(&mut g, 0x00, 0b1111 << 10);
        assert_eq!(g.read(0x00), 0b1101 << 10, "pin 5 stays an output");
        w(&mut g, 0x14, 1 << 5);
        assert_eq!(g.driven(5), Some(true), "its level is not locked");
    }
}
