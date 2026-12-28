//! SPI1–4 (RM0368 §20), exchanging whole frames with the devices on the
//! bus and with the chip's own SPIs in slave mode.
//!
//! Writing DR moves the frame into the shift register when it is free (TXE
//! stays set, BSY rises) or holds it in the transmit buffer (TXE clear).
//! After 8 or 16 SCK periods the frame received from the selected device
//! lands in DR (RXNE), or sets OVR if the previous one was not read. MODF
//! is raised for the classic mistake of a master with software NSS
//! management and SSI low. A receive-only master (RXONLY) clocks frames
//! one after the other from the moment SPE is set until it is cleared,
//! taking in what MISO brings (M35); so does a master on one data line
//! (BIDIMODE) while BIDIOE is 0. A slave takes the bytes the master's
//! clock brings and answers from its transmit buffer; one that has nothing
//! new repeats what it last received. With CRCEN both ends sum their
//! frames, and CRCNEXT (or the end of the DMA transfer) sends the sum.
//! The TI frame format (FRF) fixes the clock mode, sends the most
//! significant bit first and pulses NSS before each frame; a slave in it
//! with a master that is not loses the frame (FRE). For I2S see [`crate::i2s`].

use simucleo_core::sched::Scheduler;
use simucleo_core::Cycles;

// CR1
const CPHA: u32 = 1 << 0;
const CPOL: u32 = 1 << 1;
const MSTR: u32 = 1 << 2;
const SPE: u32 = 1 << 6;
const RXONLY: u32 = 1 << 10;
const BIDIMODE: u32 = 1 << 15;
const LSBFIRST: u32 = 1 << 7;
const SSI: u32 = 1 << 8;
const SSM: u32 = 1 << 9;
const DFF: u32 = 1 << 11;
const CRCNEXT: u32 = 1 << 12;
const CRCEN: u32 = 1 << 13;
const BIDIOE: u32 = 1 << 14;
// CR2
const SSOE: u32 = 1 << 2;
const FRF: u32 = 1 << 4;
const ERRIE: u32 = 1 << 5;
const RXNEIE: u32 = 1 << 6;
const TXEIE: u32 = 1 << 7;
// SR
pub const RXNE: u32 = 1 << 0;
pub const TXE: u32 = 1 << 1;
pub const CRCERR: u32 = 1 << 4;
pub const MODF: u32 = 1 << 5;
pub const OVR: u32 = 1 << 6;
pub const BSY: u32 = 1 << 7;
pub const FRE: u32 = 1 << 8;

/// Devices on an SPI bus: one byte out on MOSI, one byte in from MISO
/// (0xFF when nobody drives it).
pub trait SpiBus {
    fn exchange(&mut self, out: u8) -> u8;
}

/// Nobody listens; MISO floats high.
pub struct NoDevices;

impl SpiBus for NoDevices {
    fn exchange(&mut self, _out: u8) -> u8 {
        0xFF
    }
}

#[derive(Debug, Clone)]
pub struct Spi {
    pub name: &'static str,
    pub irq: u16,
    pub cr1: u32,
    pub cr2: u32,
    pub sr: u32,
    pub crcpr: u32,
    pub i2scfgr: u32,
    pub i2spr: u32,
    /// Last frame received.
    pub(crate) rx: u16,
    /// Frame waiting in the transmit buffer (TXE clear).
    pub(crate) tx_buf: Option<u16>,
    /// Frame in the shift register.
    pub(crate) shift: Option<u16>,
    pub(crate) i2s: crate::i2s::I2sState,
    /// DR was read while OVR was set (the first half of clearing it).
    ovr_dr_read: bool,
    /// CRC of the frames sent and received so far.
    tx_crc: u16,
    rx_crc: u16,
    /// The frame in the shift register is the CRC.
    crc_frame: bool,
    /// Slave: bytes of the frame that went by, and what came in with them.
    slave_pos: u8,
    slave_in: u16,
    /// Slave with the wrong clock edge: the last bit of each direction.
    skew: (u8, u8),
    pub gen: u32,
}

impl Spi {
    pub fn new(name: &'static str, irq: u16) -> Self {
        Self {
            name,
            irq,
            cr1: 0,
            cr2: 0,
            sr: TXE,
            crcpr: 7,
            i2scfgr: 0,
            i2spr: 2,
            rx: 0,
            tx_buf: None,
            shift: None,
            i2s: Default::default(),
            ovr_dr_read: false,
            tx_crc: 0,
            rx_crc: 0,
            crc_frame: false,
            slave_pos: 0,
            slave_in: 0,
            skew: (0, 0),
            gen: 0,
        }
    }

    pub fn reset(&mut self) {
        let gen = self.gen.wrapping_add(1);
        *self = Self::new(self.name, self.irq);
        self.gen = gen;
    }

    fn running(&self) -> bool {
        self.cr1 & (SPE | MSTR) == SPE | MSTR && !self.i2s_mode()
    }

    /// The TI frame format.
    pub fn ti(&self) -> bool {
        self.cr2 & FRF != 0
    }

    /// CPOL and CPHA of its clock.
    pub fn clock_mode(&self) -> (bool, bool) {
        if self.ti() {
            (false, true)
        } else {
            (self.cr1 & CPOL != 0, self.cr1 & CPHA != 0)
        }
    }

    fn lsb_first(&self) -> bool {
        self.cr1 & LSBFIRST != 0 && !self.ti()
    }

    /// A slave's frame did not begin with the NSS pulse it waits for.
    pub fn frame_error(&mut self) {
        self.sr |= FRE;
    }

    /// Master that only receives: RXONLY on two lines, or BIDIOE off on one.
    pub fn rx_only(&self) -> bool {
        self.cr1 & MSTR != 0 && !self.sends()
    }

    /// One data line for both directions (BIDIMODE): a master's MOSI, a
    /// slave's MISO.
    pub fn one_line(&self) -> bool {
        self.cr1 & BIDIMODE != 0
    }

    /// Whether the data output is on.
    pub fn sends(&self) -> bool {
        if self.one_line() {
            self.cr1 & BIDIOE != 0
        } else {
            self.cr1 & RXONLY == 0
        }
    }

    /// Whether incoming frames reach DR.
    pub fn receives(&self) -> bool {
        !self.one_line() || self.cr1 & BIDIOE == 0
    }

    /// An enabled slave.
    pub fn slave(&self) -> bool {
        self.cr1 & (SPE | MSTR) == SPE && !self.i2s_mode()
    }

    /// Software slave select: `Some(selected)`; `None`: the NSS pin decides.
    pub fn software_select(&self) -> Option<bool> {
        (self.cr1 & SSM != 0 && !self.ti()).then_some(self.cr1 & SSI == 0)
    }

    /// A master that holds the NSS pin low while it is enabled (SSOE).
    pub fn drives_nss(&self) -> bool {
        self.running() && (self.ti() || self.cr1 & SSM == 0 && self.cr2 & SSOE != 0)
    }

    /// The master samples on another clock edge than the slave `other`.
    pub fn other_edge(&self, other: &Spi) -> bool {
        let edge = |(cpol, cpha): (bool, bool)| cpol != cpha;
        edge(self.clock_mode()) != edge(other.clock_mode())
    }

    /// The DMA wrote the last frame: with CRCEN the sum goes out next.
    pub fn dma_tx_end(&mut self) {
        if self.cr1 & CRCEN != 0 {
            self.cr1 |= CRCNEXT;
        }
    }

    /// Add a frame to a CRC (polynomial CRCPR, as wide as the frame).
    fn crc(&self, crc: u16, frame: u16) -> u16 {
        let (width, mask) = if self.cr1 & DFF != 0 {
            (16, 0xFFFF)
        } else {
            (8, 0xFF)
        };
        let mut c = (crc ^ frame) & mask;
        for _ in 0..width {
            let top = c & (1 << (width - 1)) != 0;
            c = (c << 1) & mask;
            if top {
                c ^= self.crcpr as u16 & mask;
            }
        }
        c
    }

    /// The next frame to send: the transmit buffer's, or the CRC once
    /// CRCNEXT is set and the buffer is empty.
    fn take_tx(&mut self) -> Option<u16> {
        self.crc_frame = false;
        if let Some(f) = self.tx_buf.take() {
            if self.cr1 & CRCEN != 0 {
                self.tx_crc = self.crc(self.tx_crc, f);
            }
            return Some(f);
        }
        if self.cr1 & (CRCEN | CRCNEXT) == CRCEN | CRCNEXT {
            self.cr1 &= !CRCNEXT;
            self.crc_frame = true;
            return Some(self.tx_crc);
        }
        None
    }

    /// A frame came in: into DR, or an overrun.
    fn received(&mut self, rx: u16) {
        if !self.receives() {
            return;
        }
        if self.cr1 & CRCEN != 0 {
            if self.crc_frame {
                if rx != self.rx_crc {
                    self.sr |= CRCERR;
                }
            } else {
                self.rx_crc = self.crc(self.rx_crc, rx);
            }
        }
        if self.sr & RXNE != 0 {
            self.sr |= OVR;
        } else {
            self.rx = rx;
            self.sr |= RXNE;
        }
    }

    /// The bytes of a frame in wire order, first bit in bit 7.
    fn wire_byte(&self, frame: u16, pos: u8) -> u8 {
        let wide = self.cr1 & DFF != 0;
        if self.lsb_first() {
            ((frame >> (8 * pos)) as u8).reverse_bits()
        } else if wide {
            (frame >> (8 * (1 - pos))) as u8
        } else {
            frame as u8
        }
    }

    /// Put a wire byte in its place in a frame.
    fn frame_part(&self, byte: u8, pos: u8) -> u16 {
        if self.lsb_first() {
            (byte.reverse_bits() as u16) << (8 * pos)
        } else if self.cr1 & DFF != 0 {
            (byte as u16) << (8 * (1 - pos))
        } else {
            byte as u16
        }
    }

    /// The master clocked a byte past this slave (first bit in bit 7).
    /// Returns what the slave puts on its output. With `skewed` the two
    /// sample on different edges, and every bit is taken one place late.
    pub fn slave_byte(&mut self, inp: u8, skewed: bool) -> u8 {
        if self.slave_pos == 0 {
            self.slave_in = 0;
            let next = if self.sends() { self.take_tx() } else { None };
            self.shift = Some(next.unwrap_or(self.rx));
            self.sr |= TXE;
        }
        let out = self.wire_byte(self.shift.unwrap_or(0xFFFF), self.slave_pos);
        let (seen, sent) = if skewed {
            let v = (self.skew.0 << 7 | inp >> 1, self.skew.1 << 7 | out >> 1);
            self.skew = (inp & 1, out & 1);
            v
        } else {
            (inp, out)
        };
        self.slave_in |= self.frame_part(seen, self.slave_pos);
        self.slave_pos += 1;
        if self.slave_pos > (self.cr1 & DFF != 0) as u8 {
            self.slave_pos = 0;
            self.shift = None;
            let rx = self.slave_in;
            // A slave that only receives has no CRC frame of its own to send.
            if !self.sends() && self.cr1 & (CRCEN | CRCNEXT) == CRCEN | CRCNEXT {
                self.cr1 &= !CRCNEXT;
                self.crc_frame = true;
            }
            self.received(rx);
            self.crc_frame = false;
        }
        sent
    }

    /// One frame in core cycles: 8 or 16 SCK periods of PCLK / 2^(BR+1).
    pub fn frame_cycles(&self, hclk: u32, pclk: u32) -> Cycles {
        let div = 2u64 << ((self.cr1 >> 3) & 7);
        let bits = if self.cr1 & DFF != 0 { 16 } else { 8 };
        (bits * div * hclk as u64)
            .div_ceil(pclk.max(1) as u64)
            .max(1)
    }

    pub fn irq_line(&self) -> bool {
        (self.cr2 & TXEIE != 0 && self.sr & TXE != 0)
            || (self.cr2 & RXNEIE != 0 && self.sr & RXNE != 0)
            || (self.cr2 & ERRIE != 0
                && self.sr & (OVR | MODF | CRCERR | FRE | crate::i2s::UDR) != 0)
    }

    fn start(&mut self, now: Cycles, cycles: Cycles, sched: &mut Scheduler<crate::Event>, idx: u8) {
        if self.shift.is_some() || !self.running() {
            return;
        }
        // Receive only: the clock runs by itself, frame after frame.
        let next = if self.rx_only() {
            self.crc_frame = self.cr1 & (CRCEN | CRCNEXT) == CRCEN | CRCNEXT;
            if self.crc_frame {
                self.cr1 &= !CRCNEXT;
            }
            Some(0xFFFF)
        } else {
            self.take_tx()
        };
        if let Some(f) = next {
            self.shift = Some(f);
            self.sr |= TXE | BSY;
            self.gen = self.gen.wrapping_add(1);
            sched.schedule_at(now + cycles, crate::Event::Spi { idx, gen: self.gen });
        }
    }

    pub fn read(&mut self, offset: u32) -> u32 {
        match offset {
            0x00 => self.cr1,
            0x04 => self.cr2,
            0x08 => {
                let v = self.sr;
                self.sr &= !(FRE | crate::i2s::UDR);
                if self.ovr_dr_read {
                    self.sr &= !OVR;
                    self.ovr_dr_read = false;
                }
                v
            }
            0x0C => {
                self.sr &= !RXNE;
                self.ovr_dr_read = self.sr & OVR != 0;
                self.rx as u32
            }
            0x10 => self.crcpr,
            0x14 => self.rx_crc as u32,
            0x18 => self.tx_crc as u32,
            0x1C => self.i2scfgr,
            0x20 => self.i2spr,
            _ => 0,
        }
    }

    pub fn peek(&self, offset: u32) -> u32 {
        match offset {
            0x08 => self.sr,
            0x0C => self.rx as u32,
            _ => self.clone().read(offset),
        }
    }

    /// `cycles` is the frame time (see [`Spi::frame_cycles`]).
    #[allow(clippy::too_many_arguments)]
    pub fn write(
        &mut self,
        offset: u32,
        value: u32,
        lanes: u32,
        now: Cycles,
        cycles: Cycles,
        sched: &mut Scheduler<crate::Event>,
        idx: u8,
    ) {
        let merge = |old: u32| (old & !lanes) | (value & lanes);
        match offset {
            0x00 => {
                let v = merge(self.cr1) & 0xFFFF;
                if v & CRCEN != 0 && self.cr1 & CRCEN == 0 {
                    (self.tx_crc, self.rx_crc) = (0, 0);
                }
                self.cr1 = v;
                // Master with software NSS held low: mode fault, the
                // peripheral drops out of master mode.
                if v & (MSTR | SSM) == MSTR | SSM && v & SSI == 0 && v & SPE != 0 && !self.ti() {
                    self.sr |= MODF;
                    self.cr1 &= !(MSTR | SPE);
                }
                if self.cr1 & SPE == 0 {
                    // Disabling aborts the frame in progress.
                    self.shift = None;
                    self.slave_pos = 0;
                    self.skew = (0, 0);
                    self.sr &= !BSY;
                    self.gen = self.gen.wrapping_add(1);
                }
                self.start(now, cycles, sched, idx);
            }
            0x04 => self.cr2 = merge(self.cr2) & 0xF7,
            0x08 => {
                // CRCERR is the only rc_w0 flag.
                if lanes & 0x10 != 0 && value & 0x10 == 0 {
                    self.sr &= !0x10;
                }
            }
            0x0C => {
                let wide = self.cr1 & DFF != 0 || self.i2s_mode();
                let frame = (value & lanes & if wide { 0xFFFF } else { 0xFF }) as u16;
                self.tx_buf = Some(frame);
                self.sr &= !TXE;
                self.start(now, cycles, sched, idx);
            }
            0x10 => self.crcpr = merge(self.crcpr) & 0xFFFF,
            0x1C => {
                self.i2scfgr = merge(self.i2scfgr) & 0x0FBF;
                if !self.i2s_on() {
                    self.i2s = Default::default();
                    if self.i2s_mode() {
                        self.shift = None;
                        self.tx_buf = None;
                        self.sr = self.sr & !(BSY | crate::i2s::CHSIDE) | TXE;
                        self.gen = self.gen.wrapping_add(1);
                    }
                }
            }
            0x20 => self.i2spr = merge(self.i2spr) & 0x03FF,
            _ => {}
        }
        // Writing CR1 clears MODF (after the SR read the HAL does).
        if offset == 0x00 && self.cr1 & MSTR != 0 {
            self.sr &= !MODF;
        }
    }

    /// The frame in the shift register has been clocked out.
    pub fn event(
        &mut self,
        now: Cycles,
        cycles: Cycles,
        sched: &mut Scheduler<crate::Event>,
        idx: u8,
        bus: &mut dyn SpiBus,
    ) {
        let Some(out) = self.shift.take() else {
            return;
        };
        let mut rx = 0;
        for pos in 0..=(self.cr1 & DFF != 0) as u8 {
            rx |= self.frame_part(bus.exchange(self.wire_byte(out, pos)), pos);
        }
        self.received(rx);
        self.sr &= !BSY;
        self.start(now, cycles, sched, idx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Echo(Vec<u8>);
    impl SpiBus for Echo {
        fn exchange(&mut self, out: u8) -> u8 {
            self.0.push(out);
            !out
        }
    }

    fn run(s: &mut Spi, sched: &mut Scheduler<crate::Event>, bus: &mut Echo) {
        while let Some(at) = sched.next_deadline() {
            sched.advance_to(at);
            while let Some((at, ev)) = sched.pop_due() {
                if let crate::Event::Spi { gen, .. } = ev {
                    if gen == s.gen {
                        s.event(at, 16, sched, 0, bus);
                    }
                }
            }
        }
    }

    #[test]
    fn frame_time_follows_the_prescaler() {
        let mut s = Spi::new("SPI1", 35);
        s.cr1 = MSTR | SPE | (2 << 3); // fPCLK/8
        assert_eq!(s.frame_cycles(84_000_000, 84_000_000), 64);
        assert_eq!(s.frame_cycles(84_000_000, 42_000_000), 128);
        s.cr1 |= DFF;
        assert_eq!(s.frame_cycles(84_000_000, 84_000_000), 128);
    }

    #[test]
    fn transmit_buffer_and_overrun() {
        let mut s = Spi::new("SPI1", 35);
        let mut sched = Scheduler::new();
        let mut bus = Echo(Vec::new());
        s.write(0x00, MSTR | SPE | SSM | SSI, 0xFFFF, 0, 16, &mut sched, 0);
        assert_eq!(s.sr & MODF, 0);
        s.write(0x0C, 0x12, 0xFF, 0, 16, &mut sched, 0);
        assert_eq!(s.sr & (TXE | BSY), TXE | BSY, "straight into the shifter");
        s.write(0x0C, 0x34, 0xFF, 0, 16, &mut sched, 0);
        assert_eq!(s.sr & TXE, 0, "buffered");
        run(&mut s, &mut sched, &mut bus);
        assert_eq!(bus.0, [0x12, 0x34]);
        assert_eq!(
            s.sr & (RXNE | OVR | BSY),
            RXNE | OVR,
            "second frame overran"
        );
        assert_eq!(s.read(0x0C), 0xED);
        s.read(0x08);
        assert_eq!(s.sr & (RXNE | OVR), 0, "DR then SR clears OVR");
    }

    #[test]
    fn software_nss_low_is_a_mode_fault() {
        let mut s = Spi::new("SPI1", 35);
        let mut sched = Scheduler::new();
        s.write(0x00, MSTR | SPE | SSM, 0xFFFF, 0, 16, &mut sched, 0);
        assert_ne!(s.sr & MODF, 0);
        assert_eq!(s.cr1 & (MSTR | SPE), 0);
    }

    #[test]
    fn lsb_first_and_16_bit_frames() {
        let mut s = Spi::new("SPI2", 36);
        let mut sched = Scheduler::new();
        let mut bus = Echo(Vec::new());
        s.write(
            0x00,
            MSTR | SPE | SSM | SSI | DFF,
            0xFFFF,
            0,
            16,
            &mut sched,
            0,
        );
        s.write(0x0C, 0xA001, 0xFFFF, 0, 16, &mut sched, 0);
        run(&mut s, &mut sched, &mut bus);
        assert_eq!(bus.0, [0xA0, 0x01]);
        assert_eq!(s.read(0x0C), 0x5FFE);
        s.write(
            0x00,
            MSTR | SPE | SSM | SSI | LSBFIRST,
            0xFFFF,
            0,
            16,
            &mut sched,
            0,
        );
        s.write(0x0C, 0x01, 0xFF, 0, 16, &mut sched, 0);
        run(&mut s, &mut sched, &mut bus);
        assert_eq!(bus.0[2], 0x80, "bit 0 goes first");
    }

    #[test]
    fn receive_only_master_clocks_until_spe_is_cleared() {
        let mut s = Spi::new("SPI1", 35);
        let mut sched = Scheduler::new();
        let mut bus = Echo(Vec::new());
        let cr1 = MSTR | SSM | SSI | DFF | RXONLY;
        s.write(0x00, cr1, 0xFFFF, 0, 16, &mut sched, 0);
        assert_eq!(s.sr & BSY, 0, "nothing before SPE");
        // SPE starts the clock with no DR write.
        s.write(0x00, cr1 | SPE, 0xFFFF, 0, 16, &mut sched, 0);
        assert_ne!(s.sr & BSY, 0);
        let mut frames = 0;
        while frames < 2 {
            let at = sched.next_deadline().unwrap();
            sched.advance_to(at);
            while let Some((at, ev)) = sched.pop_due() {
                if let crate::Event::Spi { gen, .. } = ev {
                    if gen == s.gen {
                        s.event(at, 16, &mut sched, 0, &mut bus);
                        frames += 1;
                        if frames == 1 {
                            assert_eq!(s.read(0x0C), 0x0000, "!0xFFFF from Echo");
                        }
                    }
                }
            }
        }
        // The second frame waits in DR, a third is on its way.
        assert_eq!(s.sr & (RXNE | BSY), RXNE | BSY);
        s.write(0x00, cr1, 0xFFFF, 0, 16, &mut sched, 0);
        assert_eq!(s.sr & BSY, 0, "clearing SPE stops it");
        run(&mut s, &mut sched, &mut bus);
        assert_eq!(bus.0.len(), 4, "two 16-bit frames");
    }

    #[test]
    fn crc_goes_out_after_crcnext_and_is_checked() {
        // CRC-8 (polynomial 7) of "123456789" is 0xF4, CRC-16/XMODEM 0x31C3.
        let mut s = Spi::new("SPI1", 35);
        let sum = |s: &Spi, frames: &[u16]| frames.iter().fold(0, |c, &f| s.crc(c, f));
        let text: Vec<u16> = b"123456789".iter().map(|&b| b as u16).collect();
        assert_eq!(sum(&s, &text), 0xF4);
        s.cr1 = DFF;
        s.crcpr = 0x1021;
        assert_eq!(sum(&s, &[0x3132, 0x3334]), 0xD789);

        let mut s = Spi::new("SPI1", 35);
        let mut sched = Scheduler::new();
        let mut bus = Echo(Vec::new());
        let cr1 = MSTR | SPE | SSM | SSI | CRCEN;
        s.write(0x00, cr1, 0xFFFF, 0, 16, &mut sched, 0);
        s.write(0x0C, 0x31, 0xFF, 0, 16, &mut sched, 0);
        s.write(0x00, cr1 | CRCNEXT, 0xFFFF, 0, 16, &mut sched, 0);
        run(&mut s, &mut sched, &mut bus);
        assert_eq!(bus.0, [0x31, s.tx_crc as u8], "the sum follows the data");
        assert_eq!(s.cr1 & CRCNEXT, 0);
        // Echo answers with the complement, whose sum is another one.
        assert_ne!(s.sr & CRCERR, 0);
        s.write(0x08, 0, 0xFFFF, 0, 16, &mut sched, 0);
        assert_eq!(s.sr & CRCERR, 0, "rc_w0");
    }

    #[test]
    fn a_slave_answers_from_its_buffer_and_then_repeats_what_it_got() {
        let mut s = Spi::new("SPI2", 36);
        let mut sched = Scheduler::new();
        s.write(0x00, SPE | SSM, 0xFFFF, 0, 16, &mut sched, 0);
        assert!(s.slave() && s.software_select() == Some(true));
        s.write(0x0C, 0x5A, 0xFF, 0, 16, &mut sched, 0);
        assert_eq!(s.sr & (TXE | BSY), 0, "waits for the master's clock");
        assert_eq!(s.slave_byte(0xC3, false), 0x5A);
        assert_eq!(s.sr & (TXE | RXNE), TXE | RXNE);
        assert_eq!(s.read(0x0C), 0xC3);
        assert_eq!(s.slave_byte(0x11, false), 0xC3, "nothing new to send");
        assert_eq!(s.slave_byte(0x22, false), 0x11);
        assert_ne!(s.sr & OVR, 0, "0x11 was never read");
        // Sampling on the wrong edge: every bit one place late.
        let mut s = Spi::new("SPI2", 36);
        s.write(0x00, SPE | SSM, 0xFFFF, 0, 16, &mut sched, 0);
        s.slave_byte(0x81, true);
        assert_eq!(s.read(0x0C), 0x40);
        s.slave_byte(0x00, true);
        assert_eq!(s.read(0x0C), 0x80);
    }

    #[test]
    fn one_data_line_sends_or_receives() {
        let mut s = Spi::new("SPI1", 35);
        let mut sched = Scheduler::new();
        let mut bus = Echo(Vec::new());
        let cr1 = MSTR | SPE | SSM | SSI | BIDIMODE;
        s.write(0x00, cr1 | BIDIOE, 0xFFFF, 0, 16, &mut sched, 0);
        s.write(0x0C, 0x31, 0xFF, 0, 16, &mut sched, 0);
        run(&mut s, &mut sched, &mut bus);
        assert_eq!(bus.0, [0x31]);
        assert_eq!(s.sr & (RXNE | OVR), 0, "its own bits do not come back");
        // The line turned round: the clock runs by itself.
        s.write(0x00, cr1, 0xFFFF, 0, 16, &mut sched, 0);
        assert!(s.rx_only() && s.sr & BSY != 0);
    }
}
