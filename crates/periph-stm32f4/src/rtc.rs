//! Real-time clock (RM0368 §17) in the backup domain: calendar in BCD with
//! 12/24 hour format, the shadow registers' read lock, alarms A and B with
//! masks and subseconds, the periodic wake-up timer, both calibrations, the
//! 50/60 Hz reference, the shift register, the timestamp and tamper 1
//! inputs and the alarm or calibration output on PC13, and twenty backup
//! registers. It counts RTCCLK (LSE, LSI or HSE / RTCPRE), whatever
//! HCLK does, and goes on through resets and the low-power modes.
//!
//! The coarse calibration is spread over its 64 minutes. RTC_AF2 (tamper 2,
//! or tamper 1 and timestamp with TAMP1INSEL and TSINSEL) has no pin on the
//! F401.

use simucleo_core::Cycles;

// CR
const TSEDGE: u32 = 1 << 3;
const REFCKON: u32 = 1 << 4;
const BYPSHAD: u32 = 1 << 5;
const FMT: u32 = 1 << 6;
const DCE: u32 = 1 << 7;
const ALRAE: u32 = 1 << 8;
const WUTE: u32 = 1 << 10;
const TSE: u32 = 1 << 11;
const ALRAIE: u32 = 1 << 12;
const WUTIE: u32 = 1 << 14;
const TSIE: u32 = 1 << 15;
const ADD1H: u32 = 1 << 16;
const SUB1H: u32 = 1 << 17;
const COSEL: u32 = 1 << 19;
const POL: u32 = 1 << 20;
const COE: u32 = 1 << 23;
// ISR
const INITS: u32 = 1 << 4;
const RSF: u32 = 1 << 5;
const INITF: u32 = 1 << 6;
const INIT: u32 = 1 << 7;
pub const ALRAF: u32 = 1 << 8;
pub const WUTF: u32 = 1 << 10;
pub const TSF: u32 = 1 << 11;
const TSOVF: u32 = 1 << 12;
pub const TAMP1F: u32 = 1 << 13;
/// Flags software clears by writing 0.
const FLAGS: u32 = 0x3F00;

/// EXTI lines the RTC drives, as bits of [`Rtc::lines`].
pub const EXTI_LINES: [u8; 3] = [17, 21, 22];

fn bcd(v: u32) -> u32 {
    (v / 10) << 4 | (v % 10)
}

fn unbcd(v: u32) -> u32 {
    (v >> 4) * 10 + (v & 0xF)
}

fn days_in_month(year: u32, month: u32) -> u32 {
    match month {
        4 | 6 | 9 | 11 => 30,
        2 if year.is_multiple_of(4) => 29,
        2 => 28,
        _ => 31,
    }
}

#[derive(Debug, Clone)]
pub struct Rtc {
    cr: u32,
    isr: u32,
    prer: u32,
    wutr: u32,
    calibr: u32,
    alarm: [u32; 2],
    alarm_ss: [u32; 2],
    calr: u32,
    tafcr: u32,
    /// Timestamp: time, date, subseconds.
    ts: [u32; 3],
    pub bkp: [u32; 20],
    /// The calendar: years since 2000, month and day from 1, Monday = 1.
    year: u32,
    month: u32,
    day: u32,
    weekday: u32,
    /// Seconds since midnight.
    secs: u32,
    /// RTCCLK ticks into the current second (a shift can make it negative).
    sub: i64,
    /// Level of PC13, and RTCCLK ticks until the tamper filter accepts it.
    pin: bool,
    tamper_left: Option<u64>,
    /// RTCCLK ticks until the wake-up timer's next period.
    wut_left: u64,
    /// WPR: 0 locked, 1 first key seen, 2 unlocked.
    key: u8,
    /// Date (and time) frozen by a read until DR is read.
    locked_tr: Option<u32>,
    locked_dr: Option<u32>,
    /// RTCCLK in Hz (0: stopped) and HCLK.
    hz: u32,
    hclk: u32,
    /// The time the counters are at, and the rest of a tick (in units of
    /// 1 / (HCLK · 2^20) RTCCLK ticks).
    at: Cycles,
    rest: u128,
    pub gen: u32,
}

impl Default for Rtc {
    fn default() -> Self {
        Self {
            cr: 0,
            isr: 0,
            prer: 0x007F_00FF,
            wutr: 0xFFFF,
            calibr: 0,
            alarm: [0; 2],
            alarm_ss: [0; 2],
            calr: 0,
            tafcr: 0,
            ts: [0; 3],
            bkp: [0; 20],
            year: 0,
            month: 1,
            day: 1,
            weekday: 1,
            secs: 0,
            sub: 0,
            pin: false,
            tamper_left: None,
            wut_left: 0,
            key: 0,
            locked_tr: None,
            locked_dr: None,
            hz: 0,
            hclk: 16_000_000,
            at: 0,
            rest: 0,
            gen: 0,
        }
    }
}

impl Rtc {
    /// The clock runs (RTCEN with a ready source).
    pub fn running(&self) -> bool {
        self.hz != 0
    }

    fn prescalers(&self) -> (i64, i64) {
        (
            ((self.prer >> 16) & 0x7F) as i64 + 1,
            (self.prer & 0x7FFF) as i64 + 1,
        )
    }

    /// RTCCLK ticks in a second of the calendar.
    fn second(&self) -> i64 {
        let (a, s) = self.prescalers();
        a * s
    }

    /// Ticks per HCLK cycle as a fraction: RTCCLK corrected by the smooth
    /// calibration, over HCLK · 2^20.
    fn rate(&self) -> (u128, u128) {
        let cal = (1 << 20) + if self.calr & 1 << 15 != 0 { 512 } else { 0 };
        let mut cal = (cal - (self.calr & 0x1FF) as u128) * 15;
        if self.cr & DCE != 0 {
            // Each step adds 4 of the 983 040 ck_apre cycles in 64 minutes,
            // or takes 2 of them away (DCS).
            let steps = (self.calibr & 0x1F) as u128;
            if self.calibr & 1 << 7 == 0 {
                cal += 64 * steps;
            } else {
                cal -= 32 * steps;
            }
        }
        (self.hz as u128 * cal, (self.hclk.max(1) as u128 * 15) << 20)
    }

    /// Year, month, day, hour, minute, second for display.
    pub fn calendar(&self) -> [u32; 6] {
        let s = self.secs;
        let date = [2000 + self.year, self.month, self.day];
        [date[0], date[1], date[2], s / 3600, s / 60 % 60, s % 60]
    }

    /// The clocks changed (or the calendar starts, or stops).
    pub fn set_clock(&mut self, hz: u32, hclk: u32, now: Cycles) {
        self.sync(now);
        self.rest = self.rest * hclk.max(1) as u128 / self.hclk.max(1) as u128;
        (self.hz, self.hclk) = (hz, hclk);
        self.gen = self.gen.wrapping_add(1);
    }

    /// Bring the counters to `now`.
    pub fn sync(&mut self, now: Cycles) {
        let gone = now.saturating_sub(self.at);
        self.at = self.at.max(now);
        if self.hz == 0 || gone == 0 {
            return;
        }
        let (num, den) = self.rate();
        let units = gone as u128 * num + self.rest;
        let ticks = (units / den) as u64;
        self.rest = units % den;
        if ticks == 0 {
            return;
        }
        if self.cr & WUTE != 0 {
            if ticks >= self.wut_left {
                self.isr |= WUTF;
                let over = ticks - self.wut_left;
                let period = self.wut_period();
                self.wut_left = period - over % period;
            } else {
                self.wut_left -= ticks;
            }
        }
        if let Some(left) = self.tamper_left {
            self.tamper_left = left.checked_sub(ticks).filter(|&l| l > 0);
            if self.tamper_left.is_none() {
                self.tampered();
            }
        }
        if self.isr & INIT != 0 {
            return; // the calendar is stopped
        }
        let before = self.sub.div_euclid(self.prescalers().0);
        self.sub += ticks as i64;
        let seconds = self.sub.div_euclid(self.second());
        if seconds > 0 {
            self.sub -= seconds * self.second();
            self.add_seconds(seconds as u64);
        }
        let step = self.sub.div_euclid(self.prescalers().0);
        if seconds > 0 || step != before {
            for i in 0..2 {
                if self.cr & (ALRAE << i) != 0 && self.alarm_matches(i, seconds > 0) {
                    self.isr |= ALRAF << i;
                }
            }
        }
    }

    fn add_seconds(&mut self, n: u64) {
        let total = self.secs as u64 + n;
        self.secs = (total % 86_400) as u32;
        for _ in 0..total / 86_400 {
            self.weekday = self.weekday % 7 + 1;
            self.day += 1;
            if self.day > days_in_month(self.year, self.month) {
                self.day = 1;
                self.month += 1;
                if self.month > 12 {
                    self.month = 1;
                    self.year = (self.year + 1) % 100;
                }
            }
        }
    }

    fn tr(&self) -> u32 {
        let (h, m, s) = (self.secs / 3600, self.secs / 60 % 60, self.secs % 60);
        let (h, pm) = if self.cr & FMT != 0 {
            ((h + 11) % 12 + 1, (h >= 12) as u32)
        } else {
            (h, 0)
        };
        pm << 22 | bcd(h) << 16 | bcd(m) << 8 | bcd(s)
    }

    fn dr(&self) -> u32 {
        bcd(self.year) << 16 | self.weekday << 13 | bcd(self.month) << 8 | bcd(self.day)
    }

    fn ssr(&self) -> u32 {
        let (a, s) = self.prescalers();
        (s - 1 - self.sub.div_euclid(a)) as u32 & 0xFFFF
    }

    fn set_tr(&mut self, v: u32) {
        let mut h = unbcd((v >> 16) & 0x3F);
        if self.cr & FMT != 0 {
            h = h % 12 + if v & 1 << 22 != 0 { 12 } else { 0 };
        }
        self.secs = (h * 3600 + unbcd((v >> 8) & 0x7F) * 60 + unbcd(v & 0x7F)) % 86_400;
    }

    fn set_dr(&mut self, v: u32) {
        self.year = unbcd((v >> 16) & 0xFF) % 100;
        self.weekday = ((v >> 13) & 7).max(1);
        self.month = unbcd((v >> 8) & 0x1F).clamp(1, 12);
        self.day = unbcd(v & 0x3F).clamp(1, 31);
    }

    /// Whether alarm `i` matches now; `second`: a second has just begun.
    fn alarm_matches(&self, i: usize, second: bool) -> bool {
        let a = self.alarm[i];
        let on = |msk: u32| a & msk == 0;
        let tr = self.tr();
        let mask = if on(1 << 7) { 0x7F } else { 0 }
            | if on(1 << 15) { 0x7F00 } else { 0 }
            | if on(1 << 23) { 0x7F_0000 } else { 0 };
        if (a ^ tr) & mask != 0 {
            return false;
        }
        if on(1 << 31) {
            let want = (a >> 24) & 0x3F;
            let have = if a & 1 << 30 != 0 {
                self.weekday
            } else {
                bcd(self.day)
            };
            if want != have {
                return false;
            }
        }
        match self.ss_mask(i) {
            None => second,
            Some(m) => (self.ssr() ^ self.alarm_ss[i]) & m == 0,
        }
    }

    /// The subsecond bits alarm `i` compares (MASKSS), if any.
    fn ss_mask(&self, i: usize) -> Option<u32> {
        let n = (self.alarm_ss[i] >> 24) & 0xF;
        (n != 0).then_some((1 << n) - 1)
    }

    /// Ticks until alarm `i` can match next.
    fn alarm_ticks(&self, i: usize) -> i64 {
        let (a, s) = self.prescalers();
        let Some(mask) = self.ss_mask(i) else {
            return self.second() - self.sub;
        };
        let step = self.sub.div_euclid(a);
        let found = (step + 1..=step + s).find(|k| {
            let ss = (s - 1 - k.rem_euclid(s)) as u32;
            (ss ^ self.alarm_ss[i]) & mask == 0
        });
        found.unwrap_or(step + s) * a - self.sub
    }

    fn wut_period(&self) -> u64 {
        let n = (self.wutr & 0xFFFF) as u64 + 1;
        match self.cr & 7 {
            k @ 0..=3 => n * (16 >> k),
            4 | 5 => n * self.second() as u64,
            _ => (n + 0x1_0000) * self.second() as u64,
        }
    }

    /// When a flag next changes by itself (after [`Rtc::sync`]).
    pub fn deadline(&self) -> Option<Cycles> {
        if self.hz == 0 {
            return None;
        }
        let wut = (self.cr & WUTE != 0).then_some(self.wut_left);
        let alarms = (0..2)
            .filter(|i| self.cr & (ALRAE << i) != 0 && self.isr & INIT == 0)
            .map(|i| self.alarm_ticks(i).max(1) as u64);
        let ticks = wut
            .into_iter()
            .chain(alarms)
            .chain(self.tamper_left)
            .chain(self.output_edge())
            .min()?;
        let (num, den) = self.rate();
        let units = ticks as u128 * den - self.rest;
        Some(self.at + units.div_ceil(num) as Cycles)
    }

    /// Interrupt requests on the EXTI lines [`EXTI_LINES`].
    pub fn lines(&self) -> [bool; 3] {
        let on = |flags: u32, ie: u32| self.isr & flags != 0 && ie != 0;
        [
            on(ALRAF, self.cr & ALRAIE) || on(ALRAF << 1, self.cr & ALRAIE << 1),
            on(TSF, self.cr & TSIE) || on(TAMP1F, self.tafcr & 1 << 2),
            on(WUTF, self.cr & WUTIE),
        ]
    }

    /// RTCCLK ticks of half a period of the calibration output.
    fn half_period(&self) -> i64 {
        if self.cr & COSEL != 0 {
            self.second() / 2
        } else {
            32
        }
    }

    /// Ticks until the calibration output changes.
    fn output_edge(&self) -> Option<u64> {
        let on = self.cr & COE != 0 && self.isr & INIT == 0;
        let half = self.half_period().max(1);
        on.then(|| (half - self.sub.rem_euclid(half)) as u64)
    }

    /// The output on PC13, when it is on: 512 Hz or 1 Hz (COE), or an alarm
    /// or wake-up flag (OSEL). `Some(None)`: open drain, not pulling low.
    pub fn output(&self) -> Option<Option<bool>> {
        let flag = match self.cr >> 21 & 3 {
            _ if self.cr & COE != 0 => {
                let high = self.sub.div_euclid(self.half_period().max(1)) % 2 == 0;
                return Some(Some(high));
            }
            0 => return None,
            1 => ALRAF,
            2 => ALRAF << 1,
            _ => WUTF,
        };
        let high = (self.isr & flag != 0) == (self.cr & POL == 0);
        let push_pull = self.tafcr & 1 << 18 != 0;
        Some((push_pull || !high).then_some(high))
    }

    fn timestamp(&mut self) {
        if self.isr & TSF != 0 {
            self.isr |= TSOVF;
        } else {
            self.isr |= TSF;
            self.ts = [self.tr(), self.dr() & 0xFFFF, self.ssr()];
        }
    }

    fn tampered(&mut self) {
        self.isr |= TAMP1F;
        self.bkp = [0; 20];
        if self.tafcr & 1 << 7 != 0 {
            self.timestamp(); // TAMPTS
        }
    }

    /// With a filter (TAMPFLT) tamper 1 needs its level for 2, 4 or 8
    /// samples; start or stop counting them.
    fn filter_tamper(&mut self) {
        let samples = 1u64 << (self.tafcr >> 11 & 3);
        let on = self.tafcr & (1 | 1 << 16) == 1 && samples > 1;
        let active = on && self.pin == (self.tafcr & 2 != 0);
        self.tamper_left = active.then(|| samples * (0x8000 >> (self.tafcr >> 8 & 7)));
    }

    /// PC13 (RTC_AF1) changed level: timestamp and tamper 1.
    pub fn pin_edge(&mut self, rising: bool, now: Cycles) {
        self.sync(now);
        self.pin = rising;
        if self.cr & TSE != 0 && self.tafcr & 1 << 17 == 0 && rising == (self.cr & TSEDGE == 0) {
            self.timestamp();
        }
        if self.tafcr >> 11 & 3 != 0 {
            self.filter_tamper();
        } else if self.tafcr & (1 | 1 << 16) == 1 && rising == (self.tafcr & 2 == 0) {
            self.tampered();
        }
    }

    /// An edge of the mains reference on RTC_REFIN: a second that ends
    /// within 7 ck_apre periods of it ends with it.
    pub fn reference_edge(&mut self, now: Cycles) {
        self.sync(now);
        if self.cr & REFCKON == 0 || self.isr & INIT != 0 {
            return;
        }
        let window = 7 * self.prescalers().0;
        if self.sub <= window {
            self.sub = 0;
        } else if self.second() - self.sub <= window {
            self.sub = 0;
            self.add_seconds(1);
        }
    }

    /// Register value without the read lock.
    pub fn peek(&self, offset: u32) -> u32 {
        match offset {
            0x00 => self.tr(),
            0x04 => self.dr(),
            0x08 => self.cr,
            0x0C => {
                let write = |enable: u32, flag: u32| if self.cr & enable == 0 { flag } else { 0 };
                let inits = if self.year != 0 { INITS } else { 0 };
                self.isr | inits | write(ALRAE, 1) | write(ALRAE << 1, 2) | write(WUTE, 4)
            }
            0x10 => self.prer,
            0x14 => self.wutr,
            0x18 => self.calibr,
            0x1C | 0x20 => self.alarm[(offset as usize - 0x1C) / 4],
            0x28 => self.ssr(),
            0x30..=0x38 => self.ts[(offset as usize - 0x30) / 4],
            0x3C => self.calr,
            0x40 => self.tafcr,
            0x44 | 0x48 => self.alarm_ss[(offset as usize - 0x44) / 4],
            0x50..=0x9C => self.bkp[(offset as usize - 0x50) / 4],
            _ => 0,
        }
    }

    /// A read by the CPU at `now`: reading SSR or TR freezes what comes
    /// after it until DR is read, so that the three belong together.
    pub fn read(&mut self, offset: u32, now: Cycles) -> u32 {
        self.sync(now);
        if self.running() && self.isr & INIT == 0 {
            // The shadow registers follow within two RTCCLK periods.
            self.isr |= RSF;
        }
        let v = self.peek(offset);
        if self.cr & BYPSHAD != 0 {
            return v;
        }
        match offset {
            0x28 => {
                self.locked_tr.get_or_insert(self.tr());
                self.locked_dr.get_or_insert(self.dr());
                v
            }
            0x00 => {
                self.locked_dr.get_or_insert(self.dr());
                self.locked_tr.unwrap_or(v)
            }
            0x04 => {
                self.locked_tr = None;
                self.locked_dr.take().unwrap_or(v)
            }
            _ => v,
        }
    }

    /// A write with the backup domain open (PWR_CR.DBP).
    pub fn write(&mut self, offset: u32, value: u32, lanes: u32, now: Cycles) {
        self.sync(now);
        let merge = |old: u32| (old & !lanes) | (value & lanes);
        match offset {
            0x24 => {
                self.key = match (self.key, value & 0xFF) {
                    (_, 0xCA) => 1,
                    (1, 0x53) => 2,
                    _ => 0,
                };
                return;
            }
            0x40 => {
                self.tafcr = merge(self.tafcr) & 0x0007_FFFF;
                self.filter_tamper();
                return;
            }
            0x50..=0x9C => {
                let b = &mut self.bkp[(offset as usize - 0x50) / 4];
                *b = merge(*b);
                return;
            }
            0x0C => {
                // Flags clear without the key; INIT needs it.
                self.isr &= (value | !lanes) | !(FLAGS | RSF);
                if self.key == 2 && lanes & INIT != 0 {
                    let init = value & INIT != 0;
                    if self.isr & INIT != 0 && !init {
                        self.sub = 0;
                        self.rest = 0;
                        (self.locked_tr, self.locked_dr) = (None, None);
                    }
                    self.isr = self.isr & !(INIT | INITF) | if init { INIT | INITF } else { 0 };
                }
            }
            _ if self.key != 2 => return,
            0x00 if self.isr & INIT != 0 => self.set_tr(merge(self.tr())),
            0x04 if self.isr & INIT != 0 => self.set_dr(merge(self.dr())),
            0x10 if self.isr & INIT != 0 => self.prer = merge(self.prer) & 0x007F_7FFF,
            0x08 => {
                let old = self.cr;
                let v = merge(old);
                self.cr = v & 0x00FC_FFFF;
                let hour = |s: u32, h: u32| (s + h * 3600) % 86_400;
                if v & ADD1H != 0 {
                    self.secs = hour(self.secs, 1);
                }
                if v & SUB1H != 0 {
                    self.secs = hour(self.secs, 23);
                }
                if v & WUTE != 0 && old & WUTE == 0 {
                    self.wut_left = self.wut_period();
                    if v & 4 != 0 {
                        // Counts the calendar's seconds: the first is short.
                        self.wut_left -= self.sub.max(0) as u64;
                    }
                }
            }
            0x14 if self.cr & WUTE == 0 => self.wutr = merge(self.wutr) & 0xFFFF,
            0x18 => self.calibr = merge(self.calibr) & 0x9F,
            0x1C | 0x20 | 0x44 | 0x48 => {
                let i = ((offset >> 2) & 1 ^ 1) as usize;
                if self.cr & (ALRAE << i) == 0 || self.isr & INIT != 0 {
                    if offset < 0x24 {
                        self.alarm[i] = merge(self.alarm[i]);
                    } else {
                        self.alarm_ss[i] = merge(self.alarm_ss[i]) & 0x0F00_7FFF;
                    }
                }
            }
            0x2C => {
                // Delay by SUBFS, advance by ADD1S.
                let v = value & lanes;
                self.sub -= (v & 0x7FFF) as i64 * self.prescalers().0;
                if v >> 31 != 0 {
                    self.sub += self.second();
                }
                if self.sub >= self.second() {
                    self.sub -= self.second();
                    self.add_seconds(1);
                }
            }
            0x3C => self.calr = merge(self.calr) & 0xE1FF,
            _ => {}
        }
        self.gen = self.gen.wrapping_add(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HCLK: u32 = 84_000_000;
    const S: Cycles = HCLK as Cycles;

    fn running() -> Rtc {
        let mut r = Rtc::default();
        r.set_clock(32_768, HCLK, 0);
        r.write(0x24, 0xCA, 0xFF, 0);
        r.write(0x24, 0x53, 0xFF, 0);
        r
    }

    fn set(r: &mut Rtc, tr: u32, dr: u32, now: Cycles) {
        r.write(0x0C, INIT, u32::MAX, now);
        r.write(0x00, tr, u32::MAX, now);
        r.write(0x04, dr, u32::MAX, now);
        r.write(0x0C, 0, u32::MAX, now);
    }

    #[test]
    fn the_calendar_carries_into_the_next_year_and_leap_days() {
        let mut r = running();
        set(&mut r, 0x23_5958, 0x27_0000 | 5 << 13 | 0x1231, 0);
        assert_eq!(r.read(0x00, 2 * S - 1), 0x23_5959);
        assert_eq!(r.read(0x04, 2 * S - 1), 0x27_0000 | 5 << 13 | 0x1231);
        assert_eq!(r.read(0x00, 2 * S), 0);
        assert_eq!(r.read(0x04, 2 * S), 0x28_0000 | 6 << 13 | 0x0101);
        set(&mut r, 0x23_5959, 0x28_0000 | 1 << 13 | 0x0228, 2 * S);
        assert_eq!(r.read(0x04, 3 * S + 9) & 0x1FFF, 0x0229);
        assert_ne!(r.read(0x0C, 3 * S + 9) & (INITS | RSF), 0);
    }

    #[test]
    fn time_stays_frozen_until_the_date_is_read() {
        let mut r = running();
        assert_eq!(r.read(0x28, 0), 255);
        assert_eq!(r.read(0x00, 5 * S), 0, "SSR locked TR");
        assert_eq!(r.read(0x00, 6 * S), 0);
        r.read(0x04, 6 * S);
        assert_eq!(r.read(0x00, 7 * S), 7);
        assert_eq!(r.read(0x28, 7 * S + S / 2), 127);
    }

    #[test]
    fn writes_need_the_key_and_init_mode() {
        let mut r = running();
        r.write(0x00, 0x12_0000, u32::MAX, 0);
        assert_eq!(r.peek(0x00), 0, "not in INIT mode");
        r.write(0x24, 0xFF, 0xFF, 0);
        r.write(0x08, FMT, u32::MAX, 0);
        assert_eq!(r.peek(0x08), 0, "locked");
        r.write(0x50, 0xBEEF, u32::MAX, 0);
        assert_eq!(r.peek(0x50), 0xBEEF, "no key for the backup registers");
    }

    #[test]
    fn twelve_hour_format() {
        let mut r = running();
        r.write(0x08, FMT, u32::MAX, 0);
        set(&mut r, 1 << 22 | 0x11_5959, 0x2101, 0);
        assert_eq!(r.secs, 86_399);
        r.sync(S);
        assert_eq!(r.peek(0x00), 0x12_0000, "12:00:00 AM");
    }

    #[test]
    fn alarms_match_the_fields_that_are_not_masked() {
        let mut r = running();
        // Every minute at :30, then with a subsecond.
        r.write(0x1C, 1 << 31 | 1 << 23 | 1 << 15 | 0x30, u32::MAX, 0);
        r.write(0x08, ALRAE | ALRAIE, u32::MAX, 0);
        let mut fired = vec![];
        while let Some(at) = r.deadline().filter(|&d| d <= 100 * S) {
            r.sync(at);
            if r.lines()[0] {
                fired.push(at / S);
                r.write(0x0C, !(ALRAF | INIT), u32::MAX, at);
            }
        }
        assert_eq!(fired, [30, 90]);
        r.write(0x08, 0, u32::MAX, 100 * S);
        r.write(0x1C, 0x8080_8080, u32::MAX, 100 * S);
        r.write(0x44, 15 << 24 | 127, u32::MAX, 100 * S);
        r.write(0x08, ALRAE, u32::MAX, 100 * S);
        assert_eq!(r.deadline(), Some(100 * S + S / 2));
        r.sync(100 * S + S / 2);
        assert_ne!(r.peek(0x0C) & ALRAF, 0);
    }

    #[test]
    fn the_wakeup_timer_is_periodic() {
        let mut r = running();
        r.write(0x14, 2047, u32::MAX, 0); // RTCCLK / 16: 1 s
        r.write(0x08, WUTE | WUTIE, u32::MAX, 0);
        assert_eq!(r.deadline(), Some(S));
        r.sync(S);
        assert_eq!(r.lines(), [false, false, true]);
        assert_eq!(r.deadline(), Some(2 * S));
        r.write(0x08, 0, u32::MAX, S);
        r.write(0x14, 4, u32::MAX, S);
        r.write(0x08, WUTE | 4, u32::MAX, S); // five calendar seconds
        assert_eq!(r.deadline(), Some(6 * S));
    }

    #[test]
    fn outputs_follow_a_flag_or_the_prescalers() {
        let mut r = running();
        assert_eq!(r.output(), None);
        r.write(0x14, 2047, u32::MAX, 0);
        r.write(0x08, WUTE | 3 << 21 | POL, u32::MAX, 0);
        assert_eq!(r.output(), Some(None), "open drain, not active");
        r.sync(S);
        assert_eq!(r.output(), Some(Some(false)));
        r.write(0x40, 1 << 18, u32::MAX, S);
        r.write(0x0C, !(WUTF | INIT), u32::MAX, S);
        assert_eq!(r.output(), Some(Some(true)), "push-pull");
        r.write(0x08, COE, u32::MAX, S);
        let mut edges = 0;
        while let Some(at) = r.deadline().filter(|&t| t <= 2 * S) {
            let before = r.output();
            r.sync(at);
            edges += (r.output() != before) as u32;
        }
        assert_eq!(edges, 1024, "512 Hz");
        r.write(0x08, COE | COSEL, u32::MAX, 2 * S);
        assert_eq!(r.deadline(), Some(2 * S + S / 2));
    }

    #[test]
    fn filtered_tamper_reference_and_coarse_calibration() {
        let mut r = running();
        r.write(0x50, 7, u32::MAX, 0);
        // Low for four samples at 128 Hz, with a timestamp.
        r.pin_edge(true, 0);
        r.write(0x40, 1 | 7 << 8 | 2 << 11 | 1 << 7, u32::MAX, 0);
        r.pin_edge(false, S);
        r.pin_edge(true, S + S / 64);
        r.pin_edge(false, 2 * S);
        assert_eq!(r.deadline(), Some(2 * S + S / 32));
        r.sync(2 * S + S / 32);
        assert_eq!((r.peek(0x50), r.peek(0x30)), (0, 2));
        // The reference pulls a clock that is 10 ms behind to the second.
        r.write(0x40, 0, u32::MAX, 3 * S);
        r.write(0x08, REFCKON, u32::MAX, 3 * S);
        r.reference_edge(4 * S - S / 100);
        assert_eq!((r.secs, r.ssr()), (4, 255));
        r.reference_edge(4 * S + S / 2);
        assert_eq!(r.ssr(), 125, "too far off");
        // +126 ppm is ck_apre · 2^-20 · 132 at 31 steps: 0.5 s in 4096 s.
        let mut r = running();
        r.write(0x18, 31, u32::MAX, 0);
        r.write(0x08, DCE, u32::MAX, 0);
        r.sync(40_960 * S);
        assert_eq!(r.secs, 40_965);
    }

    #[test]
    fn timestamp_tamper_shift_and_calibration() {
        let mut r = running();
        r.write(0x08, TSE | TSEDGE, u32::MAX, 0);
        r.pin_edge(false, 3 * S);
        assert_eq!((r.peek(0x30), r.peek(0x34)), (3, 1 << 13 | 0x0101));
        r.pin_edge(false, 4 * S);
        assert_eq!(r.peek(0x30), 3);
        assert_ne!(r.peek(0x0C) & TSOVF, 0);
        r.write(0x50, 7, u32::MAX, 4 * S);
        r.write(0x40, 1 | 2, u32::MAX, 4 * S);
        r.pin_edge(false, 5 * S);
        assert_eq!(r.peek(0x50), 0, "the tamper event erases them");
        r.write(0x2C, 1 << 31, u32::MAX, 5 * S);
        assert_eq!(r.peek(0x00), 6);
        // 512 pulses more in 2^20.
        r.write(0x3C, 1 << 15, u32::MAX, 5 * S);
        r.sync(5 * S + 2048 * S);
        assert_eq!(r.secs, 6 + 2049);
    }
}
