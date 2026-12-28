//! DMA1/DMA2 (RM0368 §9): eight streams each, a channel selector per
//! stream routing one peripheral request to it.
//!
//! The controller only keeps registers and stream state; the bus moves the
//! data (through the same register paths the CPU uses, so reading a
//! peripheral's DR has its usual side effects) whenever a stream's request
//! is active. Modelled: peripheral-to-memory, memory-to-peripheral and
//! memory-to-memory, increments, data sizes, the FIFO with its threshold,
//! packing and bursts, direct mode, circular and double-buffer modes,
//! half/complete flags and interrupts, stream priorities, the peripheral
//! as flow controller (SDIO), disabling a stream mid-transfer. An unmapped
//! address gives TEIF, a FIFO threshold that is no multiple of the burst
//! FEIF. A peripheral's request is served at once; memory-to-memory
//! transfers take (about) the bus cycles they need.

// SxCR
pub const EN: u32 = 1 << 0;
const DMEIE: u32 = 1 << 1;
const TEIE: u32 = 1 << 2;
const HTIE: u32 = 1 << 3;
const TCIE: u32 = 1 << 4;
const CIRC: u32 = 1 << 8;
const PINC: u32 = 1 << 9;
const MINC: u32 = 1 << 10;
const PFCTRL: u32 = 1 << 5;
const PINCOS: u32 = 1 << 15;
const DBM: u32 = 1 << 18;
const CT: u32 = 1 << 19;
// Stream flags (shifted per stream in LISR/HISR)
pub const FEIF: u32 = 1 << 0;
pub const DMEIF: u32 = 1 << 2;
pub const TEIF: u32 = 1 << 3;
pub const HTIF: u32 = 1 << 4;
pub const TCIF: u32 = 1 << 5;
// SxFCR
const DMDIS: u32 = 1 << 2;
const FEIE: u32 = 1 << 7;
/// Bytes a stream's FIFO holds.
const FIFO: u32 = 16;

/// Bit offset of a stream's flags in LISR/HISR.
const FLAG_SHIFT: [u32; 4] = [0, 6, 16, 22];

/// A peripheral DMA request line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Request {
    UsartTx(u8),
    UsartRx(u8),
    SpiTx(u8),
    Sdio,
    SpiRx(u8),
    /// I2C index 0–2.
    I2cTx(u8),
    I2cRx(u8),
    Adc1,
    /// Timer index in [`crate::timer::TIMERS`], update event.
    TimUp(u8),
    /// Timer index and channel 0–3.
    TimCh(u8, u8),
    /// Timer index, trigger event.
    TimTrig(u8),
    /// Timer index, commutation event.
    TimCom(u8),
}

use Request::*;

/// (stream, channel) → request, DMA1 (RM0368 table 28). USART index 0 =
/// USART1, 1 = USART2, 2 = USART6; SPI index 0 = SPI1 …; timer index as
/// in [`crate::timer::TIMERS`] (0 TIM1, 1 TIM2, 2 TIM3, 3 TIM4, 4 TIM5).
const DMA1_MAP: &[(u8, u8, Request)] = &[
    (0, 0, SpiRx(2)),
    (2, 0, SpiRx(2)),
    (3, 0, SpiRx(1)),
    (4, 0, SpiTx(1)),
    // (SPIs 4 and 5 are I2S2ext and I2S3ext.)
    (2, 2, SpiRx(5)),
    (4, 2, SpiTx(4)),
    (5, 2, SpiTx(5)),
    (0, 3, SpiRx(5)),
    (3, 3, SpiRx(4)),
    (5, 0, SpiTx(2)),
    (7, 0, SpiTx(2)),
    (0, 1, I2cRx(0)),
    (1, 1, I2cRx(2)),
    (5, 1, I2cRx(0)),
    (6, 1, I2cTx(0)),
    (7, 1, I2cTx(0)),
    (2, 3, I2cRx(2)),
    (4, 3, I2cTx(2)),
    (5, 6, I2cTx(2)),
    (2, 7, I2cRx(1)),
    (3, 7, I2cRx(1)),
    (7, 7, I2cTx(1)),
    (0, 2, TimCh(3, 0)),
    (3, 2, TimCh(3, 1)),
    (6, 2, TimUp(3)),
    (7, 2, TimCh(3, 2)),
    (1, 3, TimUp(1)),
    (1, 3, TimCh(1, 2)),
    (5, 3, TimCh(1, 0)),
    (6, 3, TimCh(1, 1)),
    (6, 3, TimCh(1, 3)),
    (7, 3, TimUp(1)),
    (7, 3, TimCh(1, 3)),
    (5, 4, UsartRx(1)),
    (6, 4, UsartTx(1)),
    (2, 5, TimUp(2)),
    (4, 5, TimCh(2, 0)),
    (4, 5, TimTrig(2)),
    (5, 5, TimCh(2, 1)),
    (7, 5, TimCh(2, 2)),
    (2, 5, TimCh(2, 3)),
    (0, 6, TimCh(4, 2)),
    (0, 6, TimUp(4)),
    (1, 6, TimCh(4, 3)),
    (1, 6, TimTrig(4)),
    (2, 6, TimCh(4, 0)),
    (3, 6, TimCh(4, 3)),
    (3, 6, TimTrig(4)),
    (4, 6, TimCh(4, 1)),
    (6, 6, TimUp(4)),
];

/// DMA2 (RM0368 table 29).
const DMA2_MAP: &[(u8, u8, Request)] = &[
    (0, 0, Adc1),
    (4, 0, Adc1),
    (0, 3, SpiRx(0)),
    (2, 3, SpiRx(0)),
    (3, 3, SpiTx(0)),
    (3, 4, Sdio),
    (6, 4, Sdio),
    (5, 3, SpiTx(0)),
    (0, 4, SpiRx(3)),
    (1, 4, SpiTx(3)),
    (2, 4, UsartRx(0)),
    (5, 4, UsartRx(0)),
    (7, 4, UsartTx(0)),
    (1, 5, UsartRx(2)),
    (2, 5, UsartRx(2)),
    (3, 5, SpiRx(3)),
    (4, 5, SpiTx(3)),
    (6, 5, UsartTx(2)),
    (7, 5, UsartTx(2)),
    (0, 6, TimTrig(0)),
    (1, 6, TimCh(0, 0)),
    (2, 6, TimCh(0, 1)),
    (3, 6, TimCh(0, 0)),
    (4, 6, TimCh(0, 3)),
    (4, 6, TimTrig(0)),
    (4, 6, TimCom(0)),
    (5, 6, TimUp(0)),
    (6, 6, TimCh(0, 2)),
];

#[derive(Debug, Clone, Default)]
pub struct Stream {
    pub cr: u32,
    pub ndtr: u32,
    pub par: u32,
    pub m0ar: u32,
    pub m1ar: u32,
    pub fcr: u32,
    /// Items at the start of the block (for HT and circular reload).
    total: u32,
    /// Current peripheral and memory pointers.
    pub pa: u32,
    pub ma: u32,
    /// The FIFO: `level` bytes, oldest first.
    fifo: [u8; FIFO as usize],
    level: u32,
    /// Stopped with data in the FIFO that is still to be written.
    pub stopped: bool,
}

/// The bus as a stream's two ports see it.
pub trait Port {
    fn read(&mut self, addr: u32, bytes: u32) -> Option<u32>;
    fn write(&mut self, addr: u32, bytes: u32, value: u32) -> Option<()>;
}

impl Stream {
    pub fn enabled(&self) -> bool {
        self.cr & EN != 0
    }

    pub fn channel(&self) -> u8 {
        ((self.cr >> 25) & 7) as u8
    }

    /// 0 peripheral → memory, 1 memory → peripheral, 2 memory → memory.
    pub fn dir(&self) -> u32 {
        (self.cr >> 6) & 3
    }

    /// Bytes per item (PSIZE).
    pub fn item(&self) -> u32 {
        1 << ((self.cr >> 11) & 3).min(2)
    }

    /// Direct mode: no threshold, no packing, no bursts. (Not possible
    /// between memories.)
    fn direct(&self) -> bool {
        self.fcr & DMDIS == 0 && self.dir() != 2
    }

    /// Bytes per memory access (MSIZE; PSIZE in direct mode).
    fn memory_item(&self) -> u32 {
        if self.direct() {
            self.item()
        } else {
            1 << ((self.cr >> 13) & 3).min(2)
        }
    }

    /// Beats of a burst: PBURST (`shift` 21) or MBURST (23).
    fn burst(&self, shift: u32) -> u32 {
        if self.direct() {
            1
        } else {
            [1, 4, 8, 16][((self.cr >> shift) & 3) as usize]
        }
    }

    fn threshold(&self) -> u32 {
        if self.direct() {
            self.item()
        } else {
            ((self.fcr & 3) + 1) * 4
        }
    }

    /// Bursts that do not fit the FIFO threshold (RM0368 table 48).
    fn bad_fifo(&self) -> bool {
        let memory = self.burst(23) * self.memory_item();
        let peripheral = self.burst(21) * self.item();
        !self.direct()
            && (peripheral > FIFO || self.burst(23) > 1 && !self.threshold().is_multiple_of(memory))
    }

    fn memory_base(&self) -> u32 {
        if self.cr & DBM != 0 && self.cr & CT != 0 {
            self.m1ar
        } else {
            self.m0ar
        }
    }

    fn push(&mut self, value: u32, bytes: u32) {
        let at = self.level as usize;
        self.fifo[at..at + bytes as usize].copy_from_slice(&value.to_le_bytes()[..bytes as usize]);
        self.level += bytes;
    }

    fn pop(&mut self, bytes: u32) -> u32 {
        let mut v = [0; 4];
        v[..bytes as usize].copy_from_slice(&self.fifo[..bytes as usize]);
        self.fifo.copy_within(bytes as usize.., 0);
        self.level -= bytes;
        u32::from_le_bytes(v)
    }

    /// Whether the stream would load its FIFO from memory now.
    pub fn wants_data(&self) -> bool {
        self.enabled() && self.dir() == 1 && self.level == 0 && self.ndtr > 0
    }

    /// Memory to peripheral: fill the FIFO (one item in direct mode).
    pub fn refill(&mut self, port: &mut dyn Port) -> Option<()> {
        let left = |s: &Self| (s.ndtr * s.item()).saturating_sub(s.level);
        let full = if self.direct() { self.item() } else { FIFO };
        while left(self) > 0 && self.level < full {
            let size = self.memory_item();
            let size = if size > left(self) { 1 } else { size };
            if self.level + size > full {
                break;
            }
            let v = port.read(self.ma, size)?;
            self.push(v, size);
            if self.cr & MINC != 0 {
                self.ma = self.ma.wrapping_add(size);
            }
        }
        Some(())
    }

    /// To memory: write the FIFO's whole items (`all`: the rest as well).
    fn drain(&mut self, all: bool, port: &mut dyn Port) -> Option<()> {
        while self.level > 0 {
            let size = self.memory_item();
            let size = if size <= self.level {
                size
            } else if all {
                1
            } else {
                break;
            };
            let v = self.pop(size);
            port.write(self.ma, size, v)?;
            if self.cr & MINC != 0 {
                self.ma = self.ma.wrapping_add(size);
            }
        }
        Some(())
    }

    /// One item passed the peripheral port. Returns HTIF at the half.
    fn count(&mut self) -> u32 {
        if self.cr & PINC != 0 {
            let four = self.cr & PINCOS != 0 && !self.direct() && self.burst(21) == 1;
            self.pa = self.pa.wrapping_add(if four { 4 } else { self.item() });
        }
        self.ndtr -= 1;
        if self.ndtr == self.total / 2 && self.total > 1 {
            HTIF
        } else {
            0
        }
    }

    /// The block is through: start the next one, or stop.
    fn block_end(&mut self) -> u32 {
        if self.cr & (CIRC | DBM) != 0 {
            self.ndtr = self.total;
            if self.cr & DBM != 0 {
                self.cr ^= CT;
            }
            self.pa = self.par;
            self.ma = self.memory_base();
        } else {
            self.cr &= !EN;
        }
        TCIF
    }

    /// Serve one request: an item, or a burst of them. Returns the flags
    /// it sets; `None`: a bus error.
    pub fn serve(&mut self, port: &mut dyn Port) -> Option<u32> {
        let item = self.item();
        let mut flags = 0;
        for _ in 0..self.burst(21).min(self.ndtr) {
            if self.dir() == 1 {
                if self.level < item {
                    self.refill(port)?;
                }
                let v = self.pop(item);
                port.write(self.pa, item, v)?;
            } else {
                if self.level + item > FIFO {
                    self.drain(false, port)?;
                }
                let v = port.read(self.pa, item)?;
                self.push(v, item);
            }
            flags |= self.count();
        }
        if self.dir() != 1 && (self.ndtr == 0 || self.level >= self.threshold()) {
            self.drain(self.ndtr == 0, port)?;
        }
        if self.ndtr == 0 {
            flags |= self.block_end();
        }
        if self.enabled() && self.dir() == 1 && self.level <= self.threshold() {
            self.refill(port)?;
        }
        Some(flags)
    }

    /// Stopped by software: what the FIFO holds still goes to memory.
    pub fn flush(&mut self, port: &mut dyn Port) -> Option<u32> {
        self.stopped = false;
        self.drain(true, port)?;
        Some(0)
    }

    /// The peripheral, as the flow controller, says that was all.
    pub fn peripheral_end(&mut self, port: &mut dyn Port) -> Option<u32> {
        self.drain(true, port)?;
        self.level = 0;
        self.cr &= !EN;
        Some(TCIF)
    }

    /// Bus cycles (about) that 16 bytes between memories take: 3 for a
    /// single access, 2 more than its beats for a burst.
    pub fn copy_cycles(&self) -> u64 {
        let cost = |size: u32, burst: u32| {
            let beats = FIFO / size;
            (beats + 2 * beats.div_ceil(burst)) as u64
        };
        cost(self.item(), self.burst(21)) + cost(self.memory_item(), self.burst(23))
    }

    /// SxFCR.FS.
    fn fifo_status(&self) -> u32 {
        match self.level {
            0 => 4,
            FIFO => 5,
            n => n / 4,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Dma {
    /// 0 = DMA1, 1 = DMA2.
    pub index: u8,
    pub streams: [Stream; 8],
    /// LISR (streams 0–3) and HISR (4–7).
    pub isr: [u32; 2],
    /// A memory-to-memory transfer's next step is scheduled.
    pub copying: bool,
    pub gen: u32,
}

impl Dma {
    pub fn new(index: u8) -> Self {
        let mut d = Self {
            index,
            streams: Default::default(),
            isr: [0; 2],
            copying: false,
            gen: 0,
        };
        for s in &mut d.streams {
            s.fcr = 0x21;
        }
        d
    }

    pub fn reset(&mut self) {
        let gen = self.gen.wrapping_add(1);
        *self = Self::new(self.index);
        self.gen = gen;
    }

    pub fn irqs(&self) -> [u16; 8] {
        if self.index == 0 {
            [11, 12, 13, 14, 15, 16, 17, 47]
        } else {
            [56, 57, 58, 59, 60, 68, 69, 70]
        }
    }

    /// The requests a stream's channel selects (some channels OR two
    /// requests, e.g. TIM3_CH4/TIM3_UP).
    pub fn requests(&self, stream: usize) -> impl Iterator<Item = Request> + 'static {
        let map = if self.index == 0 { DMA1_MAP } else { DMA2_MAP };
        let ch = self.streams[stream].channel();
        map.iter()
            .filter(move |&&(s, c, _)| s as usize == stream && c == ch)
            .map(|&(_, _, r)| r)
    }

    /// Of the streams for which `active` holds, the one the arbiter lets
    /// go first: the highest priority (PL), then the lowest number.
    pub fn arbitrate(&self, active: impl Fn(usize) -> bool) -> Option<usize> {
        (0..8)
            .filter(|&i| self.streams[i].enabled() && active(i))
            .max_by_key(|&i| ((self.streams[i].cr >> 16) & 3, 7 - i))
    }

    /// Whether the peripheral, not NDTR, ends the stream's transfer.
    pub fn peripheral_flow(&self, stream: usize) -> bool {
        self.streams[stream].cr & PFCTRL != 0
    }

    /// Put stream `i` back after it was served (`flags`; `None`: a bus
    /// error).
    pub fn served(&mut self, i: usize, stream: Stream, flags: Option<u32>) {
        self.streams[i] = stream;
        if flags.is_none() {
            self.streams[i].cr &= !EN;
        }
        self.set_flags(i, flags.unwrap_or(TEIF));
    }

    pub fn flags(&self, stream: usize) -> u32 {
        (self.isr[stream / 4] >> FLAG_SHIFT[stream % 4]) & 0x3D
    }

    fn set_flags(&mut self, stream: usize, f: u32) {
        self.isr[stream / 4] |= f << FLAG_SHIFT[stream % 4];
    }

    /// Interrupt request line of each stream.
    pub fn irq_lines(&self) -> [bool; 8] {
        std::array::from_fn(|i| {
            let s = &self.streams[i];
            let f = self.flags(i);
            (f & TCIF != 0 && s.cr & TCIE != 0)
                || (f & HTIF != 0 && s.cr & HTIE != 0)
                || (f & TEIF != 0 && s.cr & TEIE != 0)
                || (f & DMEIF != 0 && s.cr & DMEIE != 0)
                || (f & FEIF != 0 && s.fcr & FEIE != 0)
        })
    }

    pub fn read(&self, offset: u32) -> u32 {
        match offset {
            0x00 => self.isr[0],
            0x04 => self.isr[1],
            0x08 | 0x0C => 0,
            0x10..=0xCF => {
                let s = &self.streams[((offset - 0x10) / 0x18) as usize];
                match (offset - 0x10) % 0x18 {
                    0x00 => s.cr,
                    0x04 => s.ndtr,
                    0x08 => s.par,
                    0x0C => s.m0ar,
                    0x10 => s.m1ar,
                    _ => (s.fcr & !0x38) | s.fifo_status() << 3,
                }
            }
            _ => 0,
        }
    }

    pub fn write(&mut self, offset: u32, value: u32, lanes: u32) {
        let merge = |old: u32| (old & !lanes) | (value & lanes);
        match offset {
            0x08 | 0x0C => {
                // Write 1 to clear.
                self.isr[((offset - 0x08) / 4) as usize] &= !(value & lanes & 0x0F7D_0F7D);
            }
            0x10..=0xCF => {
                let i = ((offset - 0x10) / 0x18) as usize;
                let s = &mut self.streams[i];
                let reg = (offset - 0x10) % 0x18;
                if reg == 0 {
                    let v = merge(s.cr) & 0x0FEF_FFFF;
                    if s.enabled() {
                        // While enabled only EN (and CT in double buffer
                        // mode) can change.
                        if v & EN == 0 {
                            s.cr &= !EN;
                            s.stopped = s.dir() != 1 && s.level > 0;
                            if s.ndtr != 0 {
                                // Stopped by software: TCIF signals it.
                                self.set_flags(i, TCIF);
                            }
                        }
                        return;
                    }
                    s.cr = v;
                    if v & EN != 0 {
                        s.total = s.ndtr;
                        s.pa = s.par;
                        s.ma = s.memory_base();
                        s.level = 0;
                        if s.ndtr == 0 && s.cr & PFCTRL == 0 {
                            s.cr &= !EN;
                        }
                        let copy = s.dir() == 2;
                        if s.bad_fifo() {
                            s.cr &= !EN;
                            self.set_flags(i, FEIF);
                        } else if copy && self.index == 0 {
                            // DMA1's peripheral port does not reach memories.
                            s.cr &= !EN;
                            self.set_flags(i, TEIF);
                        }
                    }
                    return;
                }
                if s.enabled() {
                    // Registers are locked while the stream runs (except
                    // the idle memory address in double buffer mode).
                    if reg == 0x0C && s.cr & CT != 0 {
                        s.m0ar = merge(s.m0ar);
                    } else if reg == 0x10 && s.cr & CT == 0 {
                        s.m1ar = merge(s.m1ar);
                    }
                    return;
                }
                match reg {
                    0x04 => s.ndtr = merge(s.ndtr) & 0xFFFF,
                    0x08 => s.par = merge(s.par),
                    0x0C => s.m0ar = merge(s.m0ar),
                    0x10 => s.m1ar = merge(s.m1ar),
                    0x14 => s.fcr = (merge(s.fcr) & 0x87) | (s.fcr & 0x38),
                    _ => {}
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: u32 = u32::MAX;

    /// Notes the accesses; reads give the low byte of the address, of each
    /// byte.
    #[derive(Default)]
    struct Log(Vec<(char, u32, u32, u32)>);
    impl Port for Log {
        fn read(&mut self, addr: u32, bytes: u32) -> Option<u32> {
            let v = u32::from_le_bytes([0, 1, 2, 3].map(|k| (addr + k) as u8));
            let v = v & (u32::MAX >> (32 - 8 * bytes));
            self.0.push(('r', addr, bytes, v));
            Some(v)
        }
        fn write(&mut self, addr: u32, bytes: u32, value: u32) -> Option<()> {
            self.0.push(('w', addr, bytes, value));
            Some(())
        }
    }

    fn serve(d: &mut Dma, i: usize, log: &mut Log) {
        let mut s = d.streams[i].clone();
        let flags = s.serve(log);
        d.served(i, s, flags);
    }

    fn requests(d: &Dma, i: usize) -> Vec<Request> {
        d.requests(i).collect()
    }

    fn stream_reg(i: u32, r: u32) -> u32 {
        0x10 + 0x18 * i + r
    }

    #[test]
    fn memory_to_peripheral_with_half_and_complete_flags() {
        let mut d = Dma::new(0);
        // DMA1 stream 6 channel 4 = USART2_TX.
        d.write(stream_reg(6, 0x04), 4, W);
        d.write(stream_reg(6, 0x08), 0x4000_4404, W);
        d.write(stream_reg(6, 0x0C), 0x2000_0100, W);
        let cr = (4 << 25) | MINC | (1 << 6) | TCIE | EN;
        d.write(stream_reg(6, 0x00), cr, W);
        assert_eq!(requests(&d, 6), [UsartTx(1)]);
        let mut log = Log::default();
        while d.streams[6].enabled() {
            serve(&mut d, 6, &mut log);
        }
        assert_eq!(
            log.0[6..],
            [('r', 0x2000_0103, 1, 3), ('w', 0x4000_4404, 1, 3)]
        );
        assert_eq!(d.flags(6) & (HTIF | TCIF), HTIF | TCIF);
        assert!(d.irq_lines()[6]);
        // Clear through HIFCR (stream 6 = shift 16).
        d.write(0x0C, (TCIF | HTIF) << 16, W);
        assert_eq!(d.flags(6), 0);
        assert!(!d.irq_lines()[6]);
    }

    #[test]
    fn circular_and_double_buffer_reload() {
        let mut d = Dma::new(1);
        d.write(stream_reg(0, 0x04), 2, W);
        d.write(stream_reg(0, 0x08), 0x4001_204C, W);
        d.write(stream_reg(0, 0x0C), 0x2000_0000, W);
        d.write(stream_reg(0, 0x10), 0x2000_1000, W);
        // ADC1, 16-bit items, double buffer.
        d.write(
            stream_reg(0, 0x00),
            (1 << 11) | (1 << 13) | MINC | DBM | EN,
            W,
        );
        assert_eq!(requests(&d, 0), [Adc1]);
        let mut log = Log::default();
        for _ in 0..6 {
            serve(&mut d, 0, &mut log);
        }
        let dsts: Vec<u32> = log.0.iter().filter(|a| a.0 == 'w').map(|a| a.1).collect();
        assert_eq!(
            dsts,
            [
                0x2000_0000,
                0x2000_0002,
                0x2000_1000,
                0x2000_1002,
                0x2000_0000,
                0x2000_0002
            ]
        );
        assert!(d.streams[0].enabled());
        // Software disable mid-block sets TCIF.
        d.write(0x08, W, W);
        serve(&mut d, 0, &mut log);
        d.write(stream_reg(0, 0x00), 0, W);
        assert!(!d.streams[0].enabled());
        assert_ne!(d.flags(0) & TCIF, 0);
    }

    /// Bytes from a peripheral, words to memory, at half a FIFO.
    #[test]
    fn the_fifo_packs_bytes_into_words_at_its_threshold() {
        let mut d = Dma::new(1);
        d.write(stream_reg(2, 0x04), 10, W);
        d.write(stream_reg(2, 0x08), 0x4001_1004, W);
        d.write(stream_reg(2, 0x0C), 0x2000_0000, W);
        d.write(stream_reg(2, 0x14), DMDIS | 1, W);
        d.write(stream_reg(2, 0x00), (2 << 13) | MINC | EN, W);
        let mut log = Log::default();
        for _ in 0..7 {
            serve(&mut d, 2, &mut log);
        }
        assert!(log.0.iter().all(|a| a.0 == 'r'), "below the threshold");
        assert_eq!((d.read(stream_reg(2, 0x14)) >> 3) & 7, 1);
        for _ in 0..3 {
            serve(&mut d, 2, &mut log);
        }
        let w: Vec<_> = log
            .0
            .iter()
            .filter(|a| a.0 == 'w')
            .map(|a| (a.1, a.2))
            .collect();
        let want = [
            (0x2000_0000, 4),
            (0x2000_0004, 4),
            (0x2000_0008, 1),
            (0x2000_0009, 1),
        ];
        assert_eq!(w, want);
        assert!(!d.streams[2].enabled());
    }

    #[test]
    fn a_burst_must_fit_the_threshold() {
        let mut d = Dma::new(1);
        // MBURST INCR4 of words = 16 bytes, threshold 1/2: not possible.
        let cr = (1 << 23) | (2 << 13) | (2 << 11) | MINC | EN;
        for (fth, ok) in [(1, false), (3, true)] {
            d.write(stream_reg(3, 0x04), 8, W);
            d.write(stream_reg(3, 0x14), DMDIS | fth, W);
            d.write(stream_reg(3, 0x00), cr, W);
            assert_eq!(d.streams[3].enabled(), ok);
            assert_eq!(d.flags(3) & FEIF != 0, !ok);
            d.write(0x08, W, W);
        }
    }

    #[test]
    fn the_higher_priority_goes_first_then_the_lower_number() {
        let mut d = Dma::new(0);
        for (i, pl) in [(1, 0), (4, 2), (6, 2)] {
            d.write(stream_reg(i, 0x04), 1, W);
            d.write(stream_reg(i, 0x00), pl << 16 | EN, W);
        }
        assert_eq!(d.arbitrate(|_| true), Some(4));
        assert_eq!(d.arbitrate(|i| i != 4), Some(6));
        assert_eq!(d.arbitrate(|i| i == 1), Some(1));
    }
}
