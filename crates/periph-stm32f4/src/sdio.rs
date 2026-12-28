//! SDIO host (RM0368 §21): the command path, the data path with its
//! 32-word FIFO, DMA requests with the SDIO as flow controller, and the
//! card's side as commands and blocks ([`SdBus`]).
//!
//! A command takes its 48 bits, the card's answer and the gap between them
//! at the SDIO_CK rate; data takes its bits on 1, 4 or 8 lines, a FIFO word
//! at a time, so a CPU that is too slow overruns or underruns the FIFO
//! (unless HWFC_EN stops the clock). Not modelled: MMC stream mode, SDIO
//! card interrupts and read wait, CE-ATA.

use std::collections::VecDeque;

use simucleo_core::sched::Scheduler;
use simucleo_core::Cycles;

use crate::wire::Pin;
use crate::Event;

// STA
pub const CCRCFAIL: u32 = 1 << 0;
pub const DCRCFAIL: u32 = 1 << 1;
pub const CTIMEOUT: u32 = 1 << 2;
pub const DTIMEOUT: u32 = 1 << 3;
pub const TXUNDERR: u32 = 1 << 4;
pub const RXOVERR: u32 = 1 << 5;
pub const CMDREND: u32 = 1 << 6;
pub const CMDSENT: u32 = 1 << 7;
pub const DATAEND: u32 = 1 << 8;
pub const DBCKEND: u32 = 1 << 10;
const CMDACT: u32 = 1 << 11;
const TXACT: u32 = 1 << 12;
/// Flags ICR clears.
const CLEARABLE: u32 = 0x00C0_07FF;
// CMD
const CPSMEN: u32 = 1 << 10;
// CLKCR
const CLKEN: u32 = 1 << 8;
const BYPASS: u32 = 1 << 10;
const HWFC: u32 = 1 << 14;
// DCTRL
const DTEN: u32 = 1 << 0;
const TO_HOST: u32 = 1 << 1;
const DMAEN: u32 = 1 << 3;

const FIFO: usize = 32;

/// The lines of the bus as far as they are routed.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SdLines {
    pub ck: Pin,
    pub cmd: Pin,
    pub data: [Option<Pin>; 4],
    /// Data lines in use: 1, 4 or 8.
    pub width: u8,
    /// SDIO_CK in Hz.
    pub hz: f64,
}

/// What the card answers to a command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SdReply {
    /// Nothing (CMD0, or no card).
    None,
    /// R1, R6, R7: 48 bits with the command's number.
    Short(u32),
    /// R3: 48 bits without number and CRC.
    Ocr(u32),
    /// R2: CID or CSD.
    Long([u32; 4]),
}

/// The card on the bus.
pub trait SdBus {
    fn command(&mut self, index: u8, arg: u32) -> SdReply;
    /// The next block it sends (`None`: nothing to send) and whether its
    /// CRC is right, with the time (s) it takes to come.
    fn read_block(&mut self, len: usize) -> Option<(Vec<u8>, bool, f64)>;
    /// A block for it: whether it took it (`None`: no answer), and the time
    /// (s) it is busy with it.
    fn write_block(&mut self, data: &[u8]) -> Option<(bool, f64)>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Path {
    Idle,
    /// Waiting for the card's start bit.
    WaitRead,
    Read,
    /// Waiting for data in the FIFO.
    WaitSend,
    Send,
    /// The card is busy with the last block.
    Busy,
}

#[derive(Debug, Clone)]
pub struct Sdio {
    pub power: u32,
    pub clkcr: u32,
    arg: u32,
    cmd: u32,
    /// The flag the answer on its way will set.
    answer: u32,
    respcmd: u32,
    resp: [u32; 4],
    dtimer: u32,
    dlen: u32,
    pub dctrl: u32,
    dcount: u32,
    sta: u32,
    mask: u32,
    fifo: VecDeque<u32>,
    path: Path,
    /// The block on the lines, and how far it is.
    block: Vec<u8>,
    pos: usize,
    crc_ok: bool,
    /// Bytes the FIFO has yet to be given for this transfer.
    to_feed: u32,
    pub cmd_gen: u32,
    pub gen: u32,
}

impl Default for Sdio {
    fn default() -> Self {
        Self {
            power: 0,
            clkcr: 0,
            arg: 0,
            cmd: 0,
            answer: 0,
            respcmd: 0,
            resp: [0; 4],
            dtimer: 0,
            dlen: 0,
            dctrl: 0,
            dcount: 0,
            sta: 0,
            mask: 0,
            fifo: VecDeque::new(),
            path: Path::Idle,
            block: Vec::new(),
            pos: 0,
            crc_ok: true,
            to_feed: 0,
            cmd_gen: 0,
            gen: 0,
        }
    }
}

/// The time and rates an operation needs.
#[derive(Debug, Clone, Copy)]
pub struct SdClock {
    pub now: Cycles,
    pub hclk: u32,
    /// SDIO_CK in Hz, 0: stopped.
    pub ck: f64,
}

impl SdClock {
    fn after(&self, clocks: f64) -> Cycles {
        self.now + (clocks * self.hclk as f64 / self.ck).ceil().max(1.0) as Cycles
    }
}

impl Sdio {
    pub fn reset(&mut self) {
        let (gen, cmd_gen) = (self.gen + 1, self.cmd_gen + 1);
        *self = Self {
            gen,
            cmd_gen,
            ..Self::default()
        };
    }

    /// SDIO_CK (Hz) from the 48 MHz clock.
    pub fn ck_hz(&self, sdioclk: f64) -> f64 {
        if self.power & 3 != 3 || self.clkcr & CLKEN == 0 {
            0.0
        } else if self.clkcr & BYPASS != 0 {
            sdioclk
        } else {
            sdioclk / ((self.clkcr & 0xFF) + 2) as f64
        }
    }

    pub fn width(&self) -> u8 {
        match self.clkcr >> 11 & 3 {
            1 => 4,
            2 => 8,
            _ => 1,
        }
    }

    pub fn irq_line(&self) -> bool {
        self.status() & self.mask != 0
    }

    fn block_len(&self) -> usize {
        1 << (self.dctrl >> 4 & 0xF).min(14)
    }

    fn sending(&self) -> bool {
        matches!(self.path, Path::WaitSend | Path::Send | Path::Busy)
    }

    pub fn dma_request(&self) -> bool {
        if self.dctrl & (DTEN | DMAEN) != DTEN | DMAEN {
            return false;
        }
        if self.dctrl & TO_HOST != 0 {
            // A burst of four, or the rest.
            self.fifo.len() >= 4 || self.path == Path::Idle && !self.fifo.is_empty()
        } else {
            self.sending() && self.to_feed > 0 && self.fifo.len() + 4 <= FIFO
        }
    }

    /// The DMA has moved everything: as flow controller, end its transfer.
    pub fn dma_finished(&mut self) -> bool {
        let done = self.dctrl & (DTEN | DMAEN) == DTEN | DMAEN
            && if self.dctrl & TO_HOST != 0 {
                self.path == Path::Idle && self.fifo.is_empty()
            } else {
                self.to_feed == 0
            };
        if done {
            self.dctrl &= !DMAEN;
        }
        done
    }

    fn status(&self) -> u32 {
        let n = self.fifo.len();
        let mut s = self.sta;
        let flag = |on: bool, bit: u32| if on { 1 << bit } else { 0 };
        if self.sending() {
            s |= TXACT
                | flag(n <= FIFO / 2, 14)
                | flag(n == FIFO, 16)
                | flag(n == 0, 18)
                | flag(n > 0, 20);
        } else {
            s |= flag(self.path != Path::Idle, 13)
                | flag(n >= FIFO / 2, 15)
                | flag(n == FIFO, 17)
                | flag(n == 0, 19)
                | flag(n > 0, 21);
        }
        s
    }

    pub fn peek(&self, offset: u32) -> u32 {
        match offset {
            0x00 => self.power,
            0x04 => self.clkcr,
            0x08 => self.arg,
            0x0C => self.cmd,
            0x10 => self.respcmd,
            0x14..=0x20 => self.resp[(offset as usize - 0x14) / 4],
            0x24 => self.dtimer,
            0x28 => self.dlen,
            0x2C => self.dctrl,
            0x30 => self.dcount,
            0x34 => self.status(),
            0x3C => self.mask,
            0x48 => self.to_feed.div_ceil(4),
            0x80..=0xFC => self.fifo.front().copied().unwrap_or(0),
            _ => 0,
        }
    }

    pub fn read(&mut self, offset: u32) -> u32 {
        let v = self.peek(offset);
        if offset >= 0x80 && !self.sending() {
            self.fifo.pop_front();
        }
        v
    }

    pub fn write(
        &mut self,
        offset: u32,
        value: u32,
        t: SdClock,
        sched: &mut Scheduler<Event>,
        bus: &mut dyn SdBus,
    ) {
        match offset {
            0x00 => self.power = value & 3,
            0x04 => self.clkcr = value & 0x7FFF,
            0x08 => self.arg = value,
            0x0C => {
                self.cmd = value & 0x7FFF;
                self.cmd_gen = self.cmd_gen.wrapping_add(1);
                self.sta &= !CMDACT;
                if value & CPSMEN != 0 && t.ck > 0.0 {
                    self.sta |= CMDACT;
                    let gen = self.cmd_gen;
                    sched.schedule_at(t.after(48.0), Event::SdioCommand { gen });
                }
            }
            0x24 => self.dtimer = value,
            0x28 => self.dlen = value & 0x01FF_FFFF,
            0x2C => {
                let start = value & DTEN != 0;
                self.dctrl = value & 0xFFF;
                self.gen = self.gen.wrapping_add(1);
                self.path = Path::Idle;
                if start {
                    self.dcount = self.dlen;
                    self.fifo.clear();
                    self.block.clear();
                    if value & TO_HOST != 0 {
                        self.path = Path::WaitRead;
                        self.wait_read(t, sched, bus);
                    } else {
                        self.to_feed = self.dlen;
                        self.path = Path::WaitSend;
                    }
                }
            }
            0x38 => self.sta &= !(value & CLEARABLE),
            0x3C => self.mask = value & 0x00FF_FFFF,
            0x80..=0xFC if self.sending() && self.fifo.len() < FIFO => {
                self.fifo.push_back(value);
                self.to_feed = self.to_feed.saturating_sub(4);
                self.send(t, sched);
            }
            _ => {}
        }
    }

    fn data_event(&mut self, at: Cycles, sched: &mut Scheduler<Event>) {
        self.gen = self.gen.wrapping_add(1);
        sched.schedule_at(at, Event::SdioData { gen: self.gen });
    }

    /// Clocks of a FIFO word.
    fn word(&self) -> f64 {
        32.0 / self.width() as f64
    }

    /// Take the block the card has to send, or wait until DTIMER runs out.
    fn wait_read(&mut self, t: SdClock, sched: &mut Scheduler<Event>, bus: &mut dyn SdBus) {
        if t.ck <= 0.0 {
            return;
        }
        let at = if let Some((data, ok, delay)) = bus.read_block(self.block_len()) {
            self.block = data;
            self.pos = 0;
            self.crc_ok = ok;
            self.path = Path::Read;
            t.after(self.word() + delay * t.ck)
        } else {
            t.after(self.dtimer.max(1) as f64)
        };
        self.data_event(at, sched);
    }

    /// Start sending once there is data.
    fn send(&mut self, t: SdClock, sched: &mut Scheduler<Event>) {
        if self.path == Path::WaitSend && !self.fifo.is_empty() && t.ck > 0.0 {
            self.path = Path::Send;
            self.block.clear();
            self.data_event(t.after(self.word() + 2.0), sched);
        }
    }

    /// The command is through, and the answer.
    pub fn command_done(&mut self, t: SdClock, sched: &mut Scheduler<Event>, bus: &mut dyn SdBus) {
        if self.sta & CMDACT == 0 || t.ck <= 0.0 {
            return;
        }
        if self.cmd & CPSMEN != 0 {
            // Its bits are out: now the card answers.
            self.cmd &= !CPSMEN;
            let index = (self.cmd & 0x3F) as u8;
            let reply = bus.command(index, self.arg);
            let wait = self.cmd >> 6 & 3;
            let (clocks, flag) = match (wait, reply) {
                (0 | 2, _) => (1.0, CMDSENT),
                (_, SdReply::None) => (64.0, CTIMEOUT),
                (1, SdReply::Short(v)) => {
                    self.respcmd = index as u32;
                    self.resp[0] = v;
                    (56.0, CMDREND)
                }
                (1, SdReply::Ocr(v)) => {
                    // No CRC in this answer: the check fails.
                    self.respcmd = 0x3F;
                    self.resp[0] = v;
                    (56.0, CCRCFAIL)
                }
                (3, SdReply::Long(v)) => {
                    self.respcmd = 0x3F;
                    self.resp = v;
                    (144.0, CMDREND)
                }
                _ => (56.0, CCRCFAIL), // the wrong length
            };
            self.answer = flag;
            let gen = self.cmd_gen;
            sched.schedule_at(t.after(clocks), Event::SdioCommand { gen });
            return;
        }
        self.sta = self.sta & !CMDACT | self.answer;
        if self.path == Path::WaitRead {
            self.wait_read(t, sched, bus);
        }
    }

    /// The word on the data lines is through, or a wait is over.
    pub fn data_done(&mut self, t: SdClock, sched: &mut Scheduler<Event>, bus: &mut dyn SdBus) {
        if t.ck <= 0.0 {
            return;
        }
        match self.path {
            Path::WaitRead => {
                self.sta |= DTIMEOUT;
                self.path = Path::Idle;
            }
            Path::Read => {
                if self.fifo.len() == FIFO {
                    if self.clkcr & HWFC != 0 {
                        return self.data_event(t.after(self.word()), sched);
                    }
                    self.sta |= RXOVERR;
                    self.path = Path::Idle;
                    return;
                }
                let mut w = [0; 4];
                for (i, b) in w.iter_mut().enumerate() {
                    *b = self.block.get(self.pos + i).copied().unwrap_or(0);
                }
                self.pos += 4;
                self.dcount = self.dcount.saturating_sub(4);
                self.fifo.push_back(u32::from_le_bytes(w));
                if self.pos < self.block.len() {
                    return self.data_event(t.after(self.word()), sched);
                }
                self.end_block(self.crc_ok, 0.0, t, sched);
                if self.path == Path::WaitRead {
                    self.wait_read(t, sched, bus);
                }
            }
            Path::Send => {
                let Some(w) = self.fifo.pop_front() else {
                    if self.clkcr & HWFC != 0 {
                        return self.data_event(t.after(self.word()), sched);
                    }
                    self.sta |= TXUNDERR;
                    self.path = Path::Idle;
                    return;
                };
                self.block.extend(w.to_le_bytes());
                self.dcount = self.dcount.saturating_sub(4);
                if self.block.len() < self.block_len() {
                    return self.data_event(t.after(self.word()), sched);
                }
                let block = std::mem::take(&mut self.block);
                let (ok, busy) = bus.write_block(&block).unwrap_or((false, 0.0));
                self.end_block(ok, busy, t, sched);
            }
            Path::Busy => {
                self.path = Path::WaitSend;
                self.send(t, sched);
            }
            Path::Idle | Path::WaitSend => {}
        }
    }

    /// A block and its CRC (or the card's word on it) are through.
    fn end_block(&mut self, ok: bool, busy: f64, t: SdClock, sched: &mut Scheduler<Event>) {
        if !ok {
            self.sta |= DCRCFAIL;
            self.path = Path::Idle;
            return;
        }
        self.sta |= DBCKEND;
        if self.dcount == 0 {
            self.sta |= DATAEND;
            self.path = Path::Idle;
        } else if self.path == Path::Read {
            self.path = Path::WaitRead;
        } else {
            self.path = Path::Busy;
            self.data_event(t.after(20.0 + busy * t.ck), sched);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A card that sends 0, 1, 2 … and keeps what it gets.
    #[derive(Default)]
    struct Card {
        left: u32,
        got: Vec<u8>,
    }

    impl SdBus for Card {
        fn command(&mut self, index: u8, arg: u32) -> SdReply {
            match index {
                0 | 1 => SdReply::None,
                2 => SdReply::Long([1, 2, 3, 4]),
                41 => SdReply::Ocr(0x80FF_8000),
                _ => SdReply::Short(arg + 1),
            }
        }
        fn read_block(&mut self, len: usize) -> Option<(Vec<u8>, bool, f64)> {
            self.left = self.left.checked_sub(1)?;
            Some(((0..len).map(|i| i as u8).collect(), true, 0.0))
        }
        fn write_block(&mut self, data: &[u8]) -> Option<(bool, f64)> {
            self.got.extend(data);
            Some((true, 0.0))
        }
    }

    struct Rig {
        s: Sdio,
        card: Card,
        sched: Scheduler<Event>,
        now: Cycles,
    }

    impl Rig {
        fn new() -> Self {
            let mut r = Rig {
                s: Sdio::default(),
                card: Card::default(),
                sched: Scheduler::new(),
                now: 0,
            };
            r.w(0x00, 3);
            r.w(0x04, CLKEN | 1 << 11); // 24 MHz, four lines
            r
        }
        fn clock(&self) -> SdClock {
            SdClock {
                now: self.now,
                hclk: 84_000_000,
                ck: self.s.ck_hz(48e6),
            }
        }
        fn w(&mut self, off: u32, v: u32) {
            let t = self.clock();
            self.s.write(off, v, t, &mut self.sched, &mut self.card);
        }
        /// The next event; false when there is none.
        fn step(&mut self) -> bool {
            let Some(at) = self.sched.next_deadline() else {
                return false;
            };
            self.sched.advance_to(at);
            self.now = at;
            let t = self.clock();
            while let Some((_, ev)) = self.sched.pop_due() {
                let (s, card) = (&mut self.s, &mut self.card);
                match ev {
                    Event::SdioCommand { gen } if gen == s.cmd_gen => {
                        s.command_done(t, &mut self.sched, card)
                    }
                    Event::SdioData { gen } if gen == s.gen => {
                        s.data_done(t, &mut self.sched, card)
                    }
                    _ => {}
                }
            }
            true
        }
        fn command(&mut self, cmd: u32) -> u32 {
            self.w(0x38, 0xFFFF);
            self.w(0x08, 7);
            self.w(0x0C, cmd | CPSMEN);
            while self.step() {}
            self.s.peek(0x34) & 0xFF
        }
    }

    #[test]
    fn commands_and_the_forms_of_their_answers() {
        let mut r = Rig::new();
        assert_eq!(r.command(0), CMDSENT);
        assert_eq!(r.command(13 | 1 << 6), CMDREND);
        assert_eq!((r.s.peek(0x10), r.s.peek(0x14)), (13, 8));
        // 48 + 56 clocks of 24 MHz.
        let from = r.now;
        r.command(13 | 1 << 6);
        assert_eq!(r.now - from, 364);
        assert_eq!(r.command(2 | 3 << 6), CMDREND);
        assert_eq!(r.s.peek(0x20), 4);
        assert_eq!(r.command(41 | 1 << 6), CCRCFAIL, "R3 has no CRC");
        assert_eq!(r.command(1 | 1 << 6), CTIMEOUT);
    }

    #[test]
    fn reading_fills_the_fifo_and_overruns_it() {
        let mut r = Rig::new();
        r.w(0x24, 1000);
        r.w(0x28, 64);
        r.card.left = 2;
        r.w(0x2C, DTEN | TO_HOST | 5 << 4); // two blocks of 32 bytes
        while r.step() {}
        let sta = r.s.peek(0x34);
        assert_eq!(sta & 0x3FFF, DBCKEND | DATAEND);
        assert_eq!(r.s.read(0x80), 0x0302_0100);
        assert_eq!(r.s.fifo.len(), 15);
        // 512 bytes are more than the FIFO holds.
        r.w(0x38, 0xFFFF);
        r.w(0x28, 512);
        r.card.left = 1;
        r.w(0x2C, DTEN | TO_HOST | 9 << 4);
        while r.step() {}
        assert_eq!(r.s.peek(0x34) & 0x3FFF, RXOVERR);
        // Nothing comes: DTIMER.
        r.w(0x38, 0xFFFF);
        r.w(0x2C, DTEN | TO_HOST | 9 << 4);
        let from = r.now;
        while r.step() {}
        assert_eq!(r.s.peek(0x34) & 0x3FFF, DTIMEOUT);
        assert_eq!(r.now - from, 3500);
    }

    #[test]
    fn sending_takes_what_the_fifo_has() {
        let mut r = Rig::new();
        r.w(0x28, 16);
        r.w(0x2C, DTEN | 3 << 4);
        assert!(!r.step(), "waits for data");
        for v in [0x0403_0201, 0x0807_0605, 0x0C0B_0A09, 0x100F_0E0D] {
            r.w(0x80, v);
        }
        while r.step() {}
        assert_eq!(r.card.got, (1..=16).collect::<Vec<u8>>());
        assert_eq!(r.s.peek(0x34) & 0x3FFF, DBCKEND | DATAEND);
        r.w(0x38, 0xFFFF);
        r.w(0x2C, DTEN | 3 << 4);
        r.w(0x80, 1);
        while r.step() {}
        assert_eq!(r.s.peek(0x34) & 0x3FFF, TXUNDERR);
    }
}
