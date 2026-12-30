//! Parts on an I2S bus: the MAX98357A class-D amplifier with its speaker
//! and the INMP441 microphone. The bus gives and takes whole samples (one
//! per channel, full scale 32 bits).

use std::f64::consts::{SQRT_2, TAU};

/// Lowest supplies: MAX98357A 2.5 V, INMP441 1.62 V.
pub const AMP_VMIN: f64 = 2.5;
pub const MIC_VMIN: f64 = 1.62;
/// Highest supply of the amplifier: full scale of what the page plays.
pub const AMP_VMAX: f64 = 5.5;
/// Seconds of sound kept for the page.
const KEEP: f64 = 1.0;

/// Which channel the amplifier plays, by the voltage on SD_MODE.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AmpMode {
    Off,
    /// (left + right) / 2
    Both,
    Right,
    Left,
}

impl AmpMode {
    pub fn of(volts: f64) -> Self {
        match volts {
            v if v < 0.16 => Self::Off,
            v if v < 0.77 => Self::Both,
            v if v < 1.4 => Self::Right,
            _ => Self::Left,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Both => "both",
            Self::Right => "right",
            Self::Left => "left",
        }
    }
}

/// Gain (dB) by the voltage on GAIN_SLOT, a share of VDD: tied to VDD,
/// over 100 kΩ to VDD, open, over 100 kΩ to GND, tied to GND.
pub fn amp_gain(share: f64) -> f64 {
    match share {
        s if s > 0.9 => 6.0,
        s if s > 0.6 => 3.0,
        s if s > 0.4 => 9.0,
        s if s > 0.1 => 15.0,
        _ => 12.0,
    }
}

/// The frame rates the MAX98357A locks to.
pub fn amp_takes(rate: f64) -> bool {
    [8e3, 16e3, 32e3, 44.1e3, 48e3, 88.2e3, 96e3]
        .iter()
        .any(|r| (rate / r - 1.0).abs() < 0.03)
}

#[derive(Debug, Clone, Default)]
pub struct Max98357 {
    left: f64,
    /// Slow average, taken off: the amplifier passes no direct voltage.
    dc: f64,
    /// Speaker voltage as a share of [`AMP_VMAX`], for the page.
    pcm: Vec<i16>,
    rate: f64,
    // The frame's loudness, clipping and pitch.
    sum: f64,
    count: u32,
    clipped: bool,
    peak: f64,
    old_peak: f64,
    below: bool,
    rises: u32,
    last_rise: f64,
    /// The last rise of the frame before.
    base_rise: f64,
}

/// How the amplifier is set by its pins and its supply.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AmpSet {
    pub mode: AmpMode,
    /// dB
    pub gain: f64,
    pub vdd: f64,
}

/// What the speaker did in a display frame.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Heard {
    /// Effective voltage on the speaker.
    pub volts: f64,
    pub freq: Option<f64>,
    pub clipped: bool,
}

impl Max98357 {
    /// One channel's sample at time `t` (s); the right one ends the frame.
    pub fn sample(&mut self, t: f64, right: bool, sample: i32, rate: f64, set: AmpSet) {
        let AmpSet { mode, gain, vdd } = set;
        let x = sample as f64 / 2f64.powi(31);
        if !right {
            self.left = x;
            return;
        }
        let x = match mode {
            AmpMode::Off => 0.0,
            AmpMode::Both => (self.left + x) / 2.0,
            AmpMode::Right => x,
            AmpMode::Left => self.left,
        };
        self.rate = rate;
        self.dc += (x - self.dc) * (TAU * 3.7 / rate).min(1.0);
        // Full scale is 2.1 dBV, plus the gain.
        let volts = (x - self.dc) * SQRT_2 * 10f64.powf((2.1 + gain) / 20.0);
        self.clipped |= volts.abs() > vdd;
        let volts = volts.clamp(-vdd, vdd);
        if self.pcm.len() < (rate * KEEP) as usize {
            self.pcm
                .push((volts / AMP_VMAX * 32767.0).clamp(-32767.0, 32767.0) as i16);
        }
        self.sum += volts * volts;
        self.count += 1;
        self.peak = self.peak.max(volts.abs());
        let edge = (self.old_peak * 0.2).max(0.001);
        if volts < -edge {
            self.below = true;
        } else if volts > edge && std::mem::take(&mut self.below) {
            self.rises += 1;
            self.last_rise = t;
        }
    }

    /// Close the display frame at `t` (s).
    pub fn end_frame(&mut self, t: f64) -> Heard {
        let out = Heard {
            volts: (self.sum / self.count.max(1) as f64).sqrt(),
            // (The base may lie long ago: then the count tells nothing.)
            freq: (self.rises > 0 && self.last_rise - self.base_rise < 0.5)
                .then_some(self.rises as f64 / (self.last_rise - self.base_rise)),
            clipped: self.clipped,
        };
        if self.rises > 0 || t - self.base_rise > 0.5 {
            self.base_rise = if self.rises > 0 { self.last_rise } else { -1.0 };
        }
        self.old_peak = self.peak;
        (self.sum, self.count, self.rises) = (0.0, 0, 0);
        (self.clipped, self.peak) = (false, 0.0);
        out
    }

    /// The sound since the last call, with its rate.
    pub fn take(&mut self) -> Option<(f64, Vec<i16>)> {
        (!self.pcm.is_empty()).then(|| (self.rate, std::mem::take(&mut self.pcm)))
    }
}

/// Frames the microphone is silent after power-up (2^18 clocks) and after
/// the clock had stopped (2^14).
const MIC_START: u32 = 4096;
const MIC_WAKE: u32 = 256;

#[derive(Debug, Clone)]
pub struct Inmp441 {
    /// The tone it hears: Hz and dB SPL.
    pub freq: f64,
    pub level: f64,
    phase: f64,
    last: f64,
    waiting: u32,
    noise: u32,
}

impl Default for Inmp441 {
    fn default() -> Self {
        Self {
            freq: 440.0,
            level: 60.0,
            phase: 0.0,
            last: -1.0,
            waiting: MIC_START,
            noise: 0x2545_F491,
        }
    }
}

impl Inmp441 {
    pub fn power_off(&mut self) {
        self.waiting = MIC_START;
    }

    /// Clocked within the last tenth of a second.
    pub fn runs(&self, t: f64) -> bool {
        self.waiting == 0 && (0.0..0.1).contains(&(t - self.last))
    }

    /// Its 24-bit sample at time `t` (s), in the upper bits.
    pub fn sample(&mut self, t: f64) -> i32 {
        let dt = t - self.last;
        self.last = t;
        if !(0.0..0.001).contains(&dt) {
            self.waiting = self.waiting.max(MIC_WAKE);
        } else {
            self.phase = (self.phase + self.freq * dt).fract();
        }
        if self.waiting > 0 {
            self.waiting -= 1;
            return 0;
        }
        // Full scale is a sine of 120 dB SPL (-26 dBFS at 94 dB); a quiet
        // room gives 35 dB of noise.
        let amp = |db: f64| 10f64.powf((db - 120.0) / 20.0);
        self.noise ^= self.noise << 13;
        self.noise ^= self.noise >> 17;
        self.noise ^= self.noise << 5;
        let noise = self.noise as f64 / u32::MAX as f64 * 2.0 - 1.0;
        let x = amp(self.level) * (TAU * self.phase).sin() + amp(35.0) * noise;
        ((x.clamp(-1.0, 1.0) * 8_388_607.0) as i32) << 8
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn play(amp: &mut Max98357, mode: AmpMode, gain: f64, seconds: f64) -> Heard {
        let rate = 48_000.0;
        for i in 0..(rate * seconds) as usize {
            let t = i as f64 / rate;
            let vdd = 5.0;
            let set = AmpSet { mode, gain, vdd };
            let s = |hz: f64| ((TAU * hz * t).sin() * 0.5 * 2f64.powi(31)) as i32;
            amp.sample(t, false, s(440.0), rate, set);
            amp.sample(t, true, s(1000.0), rate, set);
        }
        amp.end_frame(seconds)
    }

    #[test]
    fn the_amplifier_plays_the_channel_sd_mode_names() {
        let heard = |mode| play(&mut Max98357::default(), mode, 9.0, 0.2);
        let left = heard(AmpMode::Left);
        assert!((left.freq.unwrap() - 440.0).abs() < 4.0, "{left:?}");
        // -9.03 dBFS (a sine at half scale) + 2.1 dBV + 9 dB, and 3.01 dB
        // as full scale is a sine's.
        assert!((left.volts - 1.794).abs() < 0.03, "{left:?}");
        assert!(!left.clipped);
        let right = heard(AmpMode::Right);
        assert!((right.freq.unwrap() - 1000.0).abs() < 8.0, "{right:?}");
        assert_eq!(heard(AmpMode::Off).volts, 0.0);
        assert!(play(&mut Max98357::default(), AmpMode::Left, 15.0, 0.1).clipped);
    }

    #[test]
    fn the_microphone_wakes_up_and_hears_the_tone() {
        let mut mic = Inmp441 {
            level: 94.0,
            ..Default::default()
        };
        let at = |i: usize| i as f64 / 48_000.0;
        assert!((0..MIC_START as usize).all(|i| mic.sample(at(i)) == 0));
        let peak = (4096..9000).map(|i| mic.sample(at(i))).max().unwrap();
        let dbfs = 20.0 * (peak as f64 / 2f64.powi(31)).log10();
        assert!((dbfs + 26.0).abs() < 0.2, "{dbfs}");
        assert!(mic.runs(at(9000)) && !mic.runs(1.0));
    }
}
