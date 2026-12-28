//! I2S mode of SPI2 and SPI3 (RM0368 §20.4) and their I2S2ext/I2S3ext
//! blocks for the second direction.
//!
//! Data moves one DR word (16 bits) at a time: a channel of 24 or 32 data
//! bits takes two. The master's word clock paces everybody on the lines:
//! at the start of a word each transmitter loads its shift register, at its
//! end each receiver takes what is on its data line. A master with nothing
//! to send stops its clock; a slave with nothing to send repeats itself
//! (UDR). A slave set to another channel length than the master loses the
//! frame (FRE), one set to another standard gets its bits one place off.

use crate::spi::{Spi, BSY, FRE, OVR, RXNE, TXE};

const I2SMOD: u32 = 1 << 11;
const I2SE: u32 = 1 << 10;
const MASTER: u32 = 1 << 9;
const RECEIVE: u32 = 1 << 8;
const CKPOL: u32 = 1 << 3;
const MCKOE: u32 = 1 << 9;
const ODD: u32 = 1 << 8;
/// SR: the channel the data belongs to (0: left); a slave had nothing.
pub const CHSIDE: u32 = 1 << 2;
pub const UDR: u32 = 1 << 3;

/// How the data lies in a channel (I2SCFGR.I2SSTD).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standard {
    Philips,
    Msb,
    Lsb,
    Pcm,
}

/// Where the word being moved lies in the frame.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Place {
    pub right: bool,
    /// The second word of a 32-bit channel.
    pub second: bool,
}

/// I2S state beside the registers it shares with the SPI.
#[derive(Debug, Clone, Default)]
pub struct I2sState {
    /// The word being moved now.
    pub place: Place,
    /// The master's clock runs.
    pub running: bool,
    /// A slave that has seen a frame begin.
    synced: bool,
    /// Last bit of the previous word, for a slave of the other standard.
    last_bit: u16,
}

impl Spi {
    pub fn i2s_mode(&self) -> bool {
        self.i2scfgr & I2SMOD != 0
    }

    pub fn i2s_on(&self) -> bool {
        self.i2scfgr & (I2SMOD | I2SE) == I2SMOD | I2SE
    }

    pub fn i2s_master(&self) -> bool {
        self.i2scfgr & MASTER != 0
    }

    pub fn i2s_sends(&self) -> bool {
        self.i2scfgr & RECEIVE == 0
    }

    pub fn i2s_ck_high(&self) -> bool {
        self.i2scfgr & CKPOL != 0
    }

    pub fn i2s_standard(&self) -> Standard {
        match self.i2scfgr >> 4 & 3 {
            0 => Standard::Philips,
            1 => Standard::Msb,
            2 => Standard::Lsb,
            _ => Standard::Pcm,
        }
    }

    fn data_bits(&self) -> u32 {
        [16, 24, 32, 16][(self.i2scfgr >> 1 & 3) as usize]
    }

    /// Bit clocks per channel.
    pub fn channel_bits(&self) -> u32 {
        if self.data_bits() == 16 && self.i2scfgr & 1 == 0 {
            16
        } else {
            32
        }
    }

    /// DR words per channel.
    pub fn channel_words(&self) -> u32 {
        self.data_bits().div_ceil(16)
    }

    /// Bit clock (Hz) from the I2S clock.
    pub fn i2s_bit_hz(&self, i2sclk: f64) -> f64 {
        let div = 2 * (self.i2spr & 0xFF) + (self.i2spr & ODD != 0) as u32;
        let mck = match (self.i2spr & MCKOE != 0, self.channel_bits()) {
            (false, _) => 1,
            (true, 16) => 8,
            (true, _) => 4,
        };
        i2sclk / (div.max(1) * mck) as f64
    }

    /// The master clock (Hz) it puts out, 0: none.
    pub fn i2s_mck_hz(&self, i2sclk: f64) -> f64 {
        if self.i2s_on() && self.i2s_master() && self.i2spr & MCKOE != 0 {
            self.i2s_bit_hz(i2sclk) * if self.channel_bits() == 16 { 8.0 } else { 4.0 }
        } else {
            0.0
        }
    }

    /// Whether a master can start or go on with a word.
    pub fn i2s_ready(&self) -> bool {
        self.i2s_on() && self.i2s_master() && (!self.i2s_sends() || self.tx_buf.is_some())
    }

    /// A word begins at `place` of the master's frame.
    pub fn i2s_begin(&mut self, place: Place) {
        if !self.i2s_master() && !self.i2s.synced {
            if place != Place::default() {
                return; // a slave joins with the left channel
            }
            self.i2s.synced = true;
        }
        self.i2s.place = place;
        self.sr |= BSY;
        if !self.i2s_sends() {
            return;
        }
        match self.tx_buf.take() {
            Some(w) => self.shift = Some(w),
            None => self.sr |= UDR,
        }
        // CHSIDE tells which channel the next word written is for.
        let next_right = place.right != (place.second || self.channel_words() == 1);
        self.sr = self.sr & !CHSIDE | TXE | if next_right { CHSIDE } else { 0 };
    }

    /// What it puts on its data line in this word, if it is a transmitter.
    pub fn i2s_word(&self) -> Option<u16> {
        (self.i2s_on() && self.i2s_sends() && (self.i2s_master() || self.i2s.synced))
            .then(|| self.shift.unwrap_or(0))
    }

    /// The word is over; `line` is what was on the data line.
    pub fn i2s_end(&mut self, line: u16, master: &Spi) {
        self.sr &= !BSY;
        if !self.i2s_master() && !self.i2s.synced {
            return;
        }
        if !self.i2s_master() && self.channel_bits() != master.channel_bits() {
            self.sr |= FRE;
        }
        if self.i2s_sends() {
            return;
        }
        let mut word = line;
        let early = |s: Standard| s != Standard::Philips;
        match (early(self.i2s_standard()), early(master.i2s_standard())) {
            (false, true) => word = line << 1,
            (true, false) => word = line >> 1 | self.i2s.last_bit << 15,
            _ => {}
        }
        self.i2s.last_bit = line & 1;
        if self.data_bits() == 24 && self.i2s.place.second && self.i2s_standard() != Standard::Lsb {
            word &= 0xFF00;
        }
        if self.sr & RXNE != 0 {
            self.sr |= OVR;
            return;
        }
        self.rx = word;
        let side = if self.i2s.place.right { CHSIDE } else { 0 };
        self.sr = self.sr & !CHSIDE | RXNE | side;
    }

    /// The word after `place`.
    pub fn i2s_next(&self) -> Place {
        let Place { right, second } = self.i2s.place;
        if second || self.channel_words() == 1 {
            Place {
                right: !right,
                second: false,
            }
        } else {
            Place {
                right,
                second: true,
            }
        }
    }

    /// The channel's bits on the line as a 32-bit sample, full scale.
    pub fn i2s_sample(&self, first: u16, second: u16) -> i32 {
        let both = (first as u32) << 16 | second as u32;
        match (self.i2s_standard(), self.data_bits()) {
            (Standard::Lsb, 24) => (both << 8) as i32,
            _ => both as i32,
        }
    }

    /// The word a device's sample makes on the line at `place`.
    pub fn i2s_line(&self, sample: i32) -> u16 {
        let bits = match (self.i2s_standard(), self.data_bits()) {
            (Standard::Lsb, 24) => sample as u32 >> 8,
            _ => sample as u32,
        };
        if self.i2s.place.second {
            bits as u16
        } else {
            (bits >> 16) as u16
        }
    }
}
