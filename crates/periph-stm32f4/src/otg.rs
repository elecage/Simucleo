//! USB OTG full-speed controller (RM0368 §22) in slave mode (the FS core has
//! no DMA): as a device with four IN and four OUT endpoints and dedicated
//! transmit FIFOs, and as a host with eight channels.
//!
//! What is on the other end of the cable is in the circuit ([`UsbBus`]):
//! a host for the device mode, a device for the host mode. They exchange
//! whole transactions ([`Token`], [`Answer`]). Not modelled: the ID pin and
//! role changes (HNP, SRP), low speed, incomplete isochronous transfers,
//! remote wake-up, and the clock gating of PCGCCTL.

use std::collections::VecDeque;

use simucleo_core::sched::Scheduler;
use simucleo_core::usb::{transfer_time, Answer, Token};
use simucleo_core::Cycles;

use crate::Event;

const ENDPOINTS: usize = 4;
const CHANNELS: usize = 8;

// GINTSTS
const SOF: u32 = 1 << 3;
const RXFLVL: u32 = 1 << 4;
const NPTXFE: u32 = 1 << 5;
const GINAKEFF: u32 = 1 << 6;
const GONAKEFF: u32 = 1 << 7;
const ESUSP: u32 = 1 << 10;
const USBSUSP: u32 = 1 << 11;
const USBRST: u32 = 1 << 12;
const ENUMDNE: u32 = 1 << 13;
const IEPINT: u32 = 1 << 18;
const OEPINT: u32 = 1 << 19;
const HPRTINT: u32 = 1 << 24;
const HCINT: u32 = 1 << 25;
const PTXFE: u32 = 1 << 26;
const DISCINT: u32 = 1 << 29;
const SRQINT: u32 = 1 << 30;
const WKUPINT: u32 = 1 << 31;
/// Flags cleared by writing 1.
const GINT_W1C: u32 = SOF
    | ESUSP
    | USBSUSP
    | USBRST
    | ENUMDNE
    | 1 << 1
    | 1 << 14
    | 1 << 15
    | 1 << 20
    | 1 << 21
    | 1 << 28
    | DISCINT
    | SRQINT
    | WKUPINT;
// GUSBCFG
const FHMOD: u32 = 1 << 29;
// GCCFG
const PWRDWN: u32 = 1 << 16;
const NOVBUSSENS: u32 = 1 << 21;
// DCTL
const SDIS: u32 = 1 << 1;
// DIEPCTL, DOEPCTL
const USBAEP: u32 = 1 << 15;
const NAKSTS: u32 = 1 << 17;
const STALL: u32 = 1 << 21;
const EPENA: u32 = 1 << 31;
// DIEPINT, DOEPINT
const XFRC: u32 = 1 << 0;
const EPDISD: u32 = 1 << 1;
const STUP: u32 = 1 << 3;
const ITTXFE: u32 = 1 << 4;
const INEPNE: u32 = 1 << 6;
const TXFE: u32 = 1 << 7;
// HPRT
const PCSTS: u32 = 1 << 0;
const PCDET: u32 = 1 << 1;
const PENA: u32 = 1 << 2;
const PENCHNG: u32 = 1 << 3;
const PRST: u32 = 1 << 8;
const PPWR: u32 = 1 << 12;
// HCCHAR
const CHDIS: u32 = 1 << 30;
const CHENA: u32 = 1 << 31;
// HCINT
const H_XFRC: u32 = 1 << 0;
const H_CHH: u32 = 1 << 1;
const H_STALL: u32 = 1 << 3;
const H_NAK: u32 = 1 << 4;
const H_ACK: u32 = 1 << 5;
const H_TXERR: u32 = 1 << 7;
const H_DTERR: u32 = 1 << 10;

// Packet status in GRXSTSP.
const RX_GLOBAL_NAK: u32 = 1;
const RX_DATA: u32 = 2;
const RX_DONE: u32 = 3;
const RX_SETUP_DONE: u32 = 4;
const RX_SETUP: u32 = 6;

/// What is plugged into the connector.
pub trait UsbBus {
    /// The host's next transaction, and the seconds until it is through.
    /// `answer`: to its last one (`None`: the device has just appeared).
    /// `None`: there is no host.
    fn host(&mut self, answer: Option<Answer>) -> Option<(f64, Token)>;
    /// Whether a device is plugged in (its pull-up on D+).
    fn device(&mut self) -> bool;
    /// The device's answer to a transaction of ours.
    fn token(&mut self, token: &Token) -> Answer;
}

/// The time, and what an operation needs of the rest of the chip.
#[derive(Debug, Clone, Copy)]
pub struct UsbClock {
    pub now: Cycles,
    pub hclk: u32,
    /// The 48 MHz clock runs.
    pub clocked: bool,
    /// A supply is on the VBUS pin (PA9).
    pub vbus: bool,
}

impl UsbClock {
    fn after(&self, seconds: f64) -> Cycles {
        self.now + (seconds * self.hclk as f64).ceil().max(1.0) as Cycles
    }
}

#[derive(Debug, Clone, Default)]
struct Endpoint {
    ctl: u32,
    int: u32,
    tsiz: u32,
    /// The next packet is a DATA1.
    data1: bool,
}

impl Endpoint {
    fn packets(&self) -> u32 {
        self.tsiz >> 19 & 0x3FF
    }
    fn size(&self) -> u32 {
        self.tsiz & 0x7_FFFF
    }
    fn ready(&self) -> bool {
        self.ctl & (EPENA | NAKSTS) == EPENA
    }
    /// A packet of `len` bytes went over; true when it was the last.
    fn count(&mut self, len: u32, short: bool) -> bool {
        let packets = self.packets().saturating_sub(1);
        let size = self.size().saturating_sub(len);
        self.tsiz = self.tsiz & !0x1FFF_FFFF | packets << 19 | size;
        self.data1 = !self.data1;
        if packets == 0 || short {
            self.ctl = self.ctl & !EPENA | NAKSTS;
            return true;
        }
        false
    }
    /// The bits firmware sets to do something.
    fn command(&mut self, v: u32) {
        if v & 1 << 27 != 0 {
            self.ctl |= NAKSTS;
            self.int |= INEPNE;
        }
        if v & 1 << 26 != 0 {
            self.ctl &= !NAKSTS;
            self.int &= !INEPNE;
        }
        if v & 1 << 28 != 0 {
            self.data1 = false;
        }
        if v & 1 << 29 != 0 {
            self.data1 = true;
        }
        if v & 1 << 30 != 0 {
            if self.ctl & EPENA != 0 {
                self.ctl &= !EPENA;
                self.int |= EPDISD;
            }
        } else if v & EPENA != 0 {
            self.ctl |= EPENA;
        }
    }
    fn read_ctl(&self) -> u32 {
        self.ctl | (self.data1 as u32) << 16
    }
}

#[derive(Debug, Clone, Default)]
struct Channel {
    char: u32,
    int: u32,
    mask: u32,
    tsiz: u32,
    split: u32,
    /// A transaction is to go out.
    request: bool,
    /// Bytes written for it, not yet sent.
    data: VecDeque<u32>,
}

/// An entry of the receive FIFO.
#[derive(Debug, Clone)]
struct Received {
    status: u32,
    words: Vec<u32>,
}

#[derive(Debug, Clone, Default)]
pub struct Otg {
    otgctl: u32,
    otgint: u32,
    ahbcfg: u32,
    usbcfg: u32,
    gint: u32,
    gintmsk: u32,
    rxfsiz: u32,
    /// DIEPTXF0 to DIEPTXF3: start and depth.
    txf: [u32; ENDPOINTS],
    hptxfsiz: u32,
    ccfg: u32,
    cid: u32,
    // Device
    dcfg: u32,
    dctl: u32,
    diepmsk: u32,
    doepmsk: u32,
    daintmsk: u32,
    diepempmsk: u32,
    vbus_times: [u32; 2],
    ep_in: [Endpoint; ENDPOINTS],
    ep_out: [Endpoint; ENDPOINTS],
    frame: u32,
    /// The address in use: DCFG's, once the status stage of SET_ADDRESS
    /// (still answered at the old one) is over.
    address: u8,
    suspended: bool,
    pcgcctl: u32,
    // Host
    hcfg: u32,
    hfir: u32,
    haintmsk: u32,
    hprt: u32,
    ch: [Channel; CHANNELS],
    next_channel: usize,
    /// Start of the frame, and which periodic channels had their turn in it.
    frame_at: Cycles,
    periodic_done: u32,

    rx: VecDeque<Received>,
    /// Data of the entries taken off the receive FIFO.
    popped: VecDeque<u32>,
    tx: [VecDeque<u32>; ENDPOINTS],

    /// The pull-up on D+ is on, so a host sees a device.
    attached: bool,
    vbus: bool,
    /// The host's transaction on its way.
    token: Option<Token>,
    /// There is traffic (a start of frame every millisecond).
    alive: bool,
    pub gen: u32,
}

/// Pack bytes as the FIFO holds them.
fn words(data: &[u8]) -> Vec<u32> {
    data.chunks(4)
        .map(|c| {
            let mut w = [0; 4];
            w[..c.len()].copy_from_slice(c);
            u32::from_le_bytes(w)
        })
        .collect()
}

fn bytes(from: &mut VecDeque<u32>, len: usize) -> Vec<u8> {
    let n = len.div_ceil(4).min(from.len());
    let mut v: Vec<u8> = from.drain(..n).flat_map(u32::to_le_bytes).collect();
    v.resize(len, 0);
    v
}

impl Otg {
    pub fn new() -> Self {
        let mut s = Self {
            cid: 0x1200,
            ..Self::default()
        };
        s.core_reset();
        s
    }

    pub fn reset(&mut self) {
        let gen = self.gen + 1;
        *self = Self::new();
        self.gen = gen;
    }

    /// The core soft reset: everything but the choice of the PHY and mode.
    fn core_reset(&mut self) {
        let fresh = Self {
            ccfg: self.ccfg,
            cid: self.cid,
            usbcfg: self.usbcfg | 0x0A00,
            gen: self.gen.wrapping_add(1),
            rxfsiz: 0x200,
            txf: [0x0200_0200; ENDPOINTS],
            hptxfsiz: 0x0200_0600,
            hfir: 0xEA60,
            vbus_times: [0x17D7, 0x5B8],
            ..Self::default()
        };
        *self = fresh;
        for e in self.ep_in.iter_mut().chain(&mut self.ep_out) {
            e.ctl = NAKSTS;
        }
        self.ep_in[0].ctl |= USBAEP;
        self.ep_out[0].ctl |= USBAEP;
    }

    pub fn host_mode(&self) -> bool {
        self.usbcfg & FHMOD != 0
    }

    /// The transceiver is on, so the lines are the controller's.
    pub fn enabled(&self) -> bool {
        self.ccfg & PWRDWN != 0
    }

    pub fn attached(&self) -> bool {
        self.attached
    }

    pub fn irq_line(&self) -> bool {
        self.ahbcfg & 1 != 0 && self.ints() & self.gintmsk != 0
    }

    // ------------------------------------------------------- registers

    /// MPS of an endpoint (EP0 codes it).
    fn mps(&self, ep: usize, out: bool) -> usize {
        if ep == 0 {
            64 >> (self.ep_in[0].ctl & 3)
        } else {
            let e = if out {
                &self.ep_out[ep]
            } else {
                &self.ep_in[ep]
            };
            (e.ctl & 0x7FF) as usize
        }
    }

    fn tx_depth(&self, n: usize) -> usize {
        (self.txf[n] >> 16) as usize
    }

    fn tx_space(&self, n: usize) -> usize {
        self.tx_depth(n).saturating_sub(self.tx[n].len())
    }

    fn in_int(&self, n: usize) -> u32 {
        // Empty (TXFELVL) or half empty.
        let full = self.tx[n].len();
        let empty = if self.ahbcfg & 1 << 7 != 0 {
            full == 0
        } else {
            2 * full <= self.tx_depth(n)
        };
        self.ep_in[n].int | if empty { TXFE } else { 0 }
    }

    fn daint(&self) -> u32 {
        (0..ENDPOINTS).fold(0, |a, n| {
            let mask = self.diepmsk & !TXFE | (self.diepempmsk >> n & 1) << 7;
            let i = (self.in_int(n) & mask != 0) as u32;
            let o = (self.ep_out[n].int & self.doepmsk != 0) as u32;
            a | i << n | o << (16 + n)
        })
    }

    fn haint(&self) -> u32 {
        (0..CHANNELS).fold(0, |a, n| {
            a | ((self.ch[n].int & self.ch[n].mask != 0) as u32) << n
        })
    }

    /// Free words of the host's transmit FIFO.
    fn host_space(&self, periodic: bool) -> u32 {
        let size = if periodic { self.hptxfsiz } else { self.txf[0] };
        let used: usize = self
            .ch
            .iter()
            .filter(|c| (c.char >> 18 & 1 != 0) == periodic)
            .map(|c| c.data.len())
            .sum();
        (size >> 16).saturating_sub(used as u32)
    }

    fn ints(&self) -> u32 {
        let flag = |on: bool, bit: u32| if on { bit } else { 0 };
        let mut v = self.gint
            | flag(!self.rx.is_empty(), RXFLVL)
            | flag(self.otgint != 0, 1 << 2)
            | flag(self.host_mode(), 1);
        if self.host_mode() {
            v |= flag(self.hprt & (PCDET | PENCHNG) != 0, HPRTINT)
                | flag(self.haint() & self.haintmsk != 0, HCINT)
                | flag(2 * self.host_space(false) >= self.txf[0] >> 16, NPTXFE)
                | flag(2 * self.host_space(true) >= self.hptxfsiz >> 16, PTXFE);
        } else {
            let ep = self.daint() & self.daintmsk;
            v |= flag(ep & 0xFFFF != 0, IEPINT) | flag(ep >> 16 != 0, OEPINT) | NPTXFE;
        }
        v
    }

    pub fn peek(&self, off: u32, t: &UsbClock) -> u32 {
        let ep = |base: u32| ((off - base) / 0x20) as usize;
        match off {
            0x000 => {
                // The ID pin says "device"; a session with VBUS.
                let session = self.vbus || self.ccfg & NOVBUSSENS != 0;
                self.otgctl | 1 << 16 | (session as u32) << 19
            }
            0x004 => self.otgint,
            0x008 => self.ahbcfg,
            0x00C => self.usbcfg,
            0x010 => 1 << 31, // AHB idle; resets and flushes are at once
            0x014 => self.ints(),
            0x018 => self.gintmsk,
            0x01C | 0x020 => self.rx.front().map_or(0, |r| r.status),
            0x024 => self.rxfsiz,
            0x028 => self.txf[0],
            0x02C => 8 << 16 | self.host_space(false),
            0x038 => self.ccfg,
            0x03C => self.cid,
            0x040 => 0x4F54_281A, // GSNPSID: the core's version
            0x100 => self.hptxfsiz,
            0x104..=0x10C => self.txf[((off - 0x100) / 4) as usize],
            0x400 => self.hcfg,
            0x404 => self.hfir,
            0x408 => {
                let into = t.now.saturating_sub(self.frame_at) as f64 / t.hclk as f64;
                let left = ((1e-3 - into).max(0.0) * 48e6) as u32;
                left << 16 | self.frame
            }
            0x410 => 8 << 16 | self.host_space(true),
            0x414 => self.haint(),
            0x418 => self.haintmsk,
            0x440 => {
                let full_speed = if self.hprt & PCSTS != 0 { 1 << 17 } else { 0 };
                let idle = if self.hprt & PCSTS != 0 { 1 << 10 } else { 0 };
                self.hprt | full_speed | idle
            }
            0x500..=0x5FF => {
                let c = &self.ch[ep(0x500)];
                match off & 0x1C {
                    0x00 => c.char,
                    0x04 => c.split,
                    0x08 => c.int,
                    0x0C => c.mask,
                    0x10 => c.tsiz,
                    _ => 0,
                }
            }
            0x800 => self.dcfg,
            0x804 => {
                let naks = self.gint & (GINAKEFF | GONAKEFF);
                self.dctl | naks >> 4
            }
            0x808 => self.suspended as u32 | 3 << 1 | (self.frame & 0x3FFF) << 8,
            0x810 => self.diepmsk,
            0x814 => self.doepmsk,
            0x818 => self.daint(),
            0x81C => self.daintmsk,
            0x828 | 0x82C => self.vbus_times[((off - 0x828) / 4) as usize],
            0x834 => self.diepempmsk,
            0x900..=0x97F => {
                let n = ep(0x900);
                match off & 0x1C {
                    0x00 => self.ep_in[n].read_ctl(),
                    0x08 => self.in_int(n),
                    0x10 => self.ep_in[n].tsiz,
                    0x18 => self.tx_space(n) as u32,
                    _ => 0,
                }
            }
            0xB00..=0xB7F => {
                let e = &self.ep_out[ep(0xB00)];
                match off & 0x1C {
                    0x00 => e.read_ctl(),
                    0x08 => e.int,
                    0x10 => e.tsiz,
                    _ => 0,
                }
            }
            0xE00 => self.pcgcctl,
            0x1000..=0x1_0FFF => self.popped.front().copied().unwrap_or(0),
            _ => 0,
        }
    }

    pub fn read(&mut self, off: u32, t: &UsbClock) -> u32 {
        let v = self.peek(off, t);
        match off {
            0x020 => {
                if let Some(r) = self.rx.pop_front() {
                    self.popped.extend(r.words);
                    self.taken(r.status);
                }
            }
            0x1000..=0x1_0FFF => {
                self.popped.pop_front();
            }
            _ => {}
        }
        v
    }

    /// An entry was taken off the receive FIFO: some raise a flag then.
    fn taken(&mut self, status: u32) {
        let n = (status & 0xF) as usize;
        match (self.host_mode(), status >> 17 & 0xF) {
            (true, RX_DONE) => self.ch[n].int |= H_XFRC,
            (false, RX_GLOBAL_NAK) => self.gint |= GONAKEFF,
            (false, RX_DONE) => self.ep_out[n].int |= XFRC,
            (false, RX_SETUP_DONE) => self.ep_out[n].int |= STUP,
            _ => {}
        }
    }

    pub fn write(
        &mut self,
        off: u32,
        value: u32,
        lanes: u32,
        t: UsbClock,
        sched: &mut Scheduler<Event>,
        bus: &mut dyn UsbBus,
    ) {
        if (0x1000..=0x1_0FFF).contains(&off) {
            let n = ((off - 0x1000) >> 12) as usize;
            if self.host_mode() {
                if n < CHANNELS {
                    self.ch[n].data.push_back(value);
                    self.wake_host(&t, sched);
                }
            } else if n < ENDPOINTS && self.tx_space(n) > 0 {
                self.tx[n].push_back(value);
            }
            return;
        }
        let set = value & lanes; // what is written as 1
        let v = self.peek(off, &t) & !lanes | set;
        let ep = |base: u32| ((off - base) / 0x20) as usize;
        match off {
            0x000 => self.otgctl = v & 0x0000_0F02,
            0x004 => self.otgint &= !set,
            0x008 => self.ahbcfg = v & 0x1A1,
            0x00C => {
                let host = self.host_mode();
                self.usbcfg = v & 0xE000_3FFF;
                if self.host_mode() != host {
                    self.gen = self.gen.wrapping_add(1);
                    self.gint &= !(ESUSP | USBSUSP);
                    self.attached = false;
                }
            }
            0x010 => {
                if set & 1 != 0 {
                    self.core_reset();
                }
                if set & 1 << 4 != 0 {
                    self.rx.clear();
                    self.popped.clear();
                }
                if set & 1 << 5 != 0 {
                    let which = (set >> 6 & 0x1F) as usize;
                    for (n, fifo) in self.tx.iter_mut().enumerate() {
                        if which == n || which == 0x10 {
                            fifo.clear();
                        }
                    }
                    for c in &mut self.ch {
                        c.data.clear();
                    }
                }
            }
            0x014 => self.gint &= !(set & GINT_W1C),
            0x018 => self.gintmsk = v,
            0x024 => self.rxfsiz = v & 0xFFFF,
            0x028 => self.txf[0] = v,
            0x038 => self.ccfg = v & 0x003D_0000,
            0x03C => self.cid = v,
            0x100 => self.hptxfsiz = v,
            0x104..=0x10C => self.txf[((off - 0x100) / 4) as usize] = v,
            0x400 => self.hcfg = v & 7,
            0x404 => self.hfir = v & 0xFFFF,
            0x418 => self.haintmsk = v & 0xFFFF,
            0x440 => self.write_port(set, v, &t, sched, bus),
            0x500..=0x5FF => {
                let c = &mut self.ch[ep(0x500)];
                match off & 0x1C {
                    0x00 => {
                        c.char = v;
                        if v & CHENA != 0 {
                            if v & CHDIS != 0 {
                                // It stops a moment later: firmware sees
                                // both bits until then.
                                c.request = false;
                                sched.schedule_at(t.after(1e-6), Event::UsbHalt);
                            } else {
                                c.request = true;
                                self.wake_host(&t, sched);
                            }
                        }
                    }
                    0x04 => c.split = v,
                    0x08 => c.int &= !set,
                    0x0C => c.mask = v & 0x7FF,
                    0x10 => c.tsiz = v,
                    _ => {}
                }
            }
            0x800 => self.dcfg = v & 0x1FF7,
            0x804 => {
                self.dctl = v & 0x0000_0873;
                if set & 1 << 7 != 0 {
                    self.gint |= GINAKEFF;
                }
                if set & 1 << 8 != 0 {
                    self.gint &= !GINAKEFF;
                }
                if set & 1 << 9 != 0 && self.gint & GONAKEFF == 0 {
                    self.received(RX_GLOBAL_NAK, 0, &[], false);
                }
                if set & 1 << 10 != 0 {
                    self.gint &= !GONAKEFF;
                }
            }
            0x810 => self.diepmsk = v & 0xFF,
            0x814 => self.doepmsk = v & 0xFF,
            0x81C => self.daintmsk = v,
            0x828 | 0x82C => self.vbus_times[((off - 0x828) / 4) as usize] = v & 0xFFFF,
            0x834 => self.diepempmsk = v & 0xFFFF,
            0x900..=0x97F | 0xB00..=0xB7F => {
                let out = off >= 0xB00;
                let n = if out { ep(0xB00) } else { ep(0x900) };
                let e = if out {
                    &mut self.ep_out[n]
                } else {
                    &mut self.ep_in[n]
                };
                match off & 0x1C {
                    0x00 => {
                        let keep = e.ctl & (EPENA | NAKSTS);
                        e.ctl = keep | v & (0x7FF | USBAEP | 0xF << 22 | STALL | 3 << 18);
                        if n == 0 {
                            e.ctl |= USBAEP;
                        }
                        e.command(set);
                    }
                    0x08 => e.int &= !set,
                    0x10 => e.tsiz = v & 0x7FFF_FFFF,
                    _ => {}
                }
            }
            0xE00 => self.pcgcctl = v & 3,
            _ => {}
        }
        self.update(t, sched);
    }

    // ----------------------------------------------------------- lines

    fn schedule(&mut self, at: Cycles, sched: &mut Scheduler<Event>) {
        self.gen = self.gen.wrapping_add(1);
        sched.schedule_at(at, Event::Usb { gen: self.gen });
    }

    /// VBUS, the pull-up or the port's supply may have changed.
    pub fn update(&mut self, t: UsbClock, sched: &mut Scheduler<Event>) {
        let vbus = t.vbus && self.ccfg & (3 << 18) != 0;
        if vbus != self.vbus {
            self.vbus = vbus;
            if vbus {
                self.gint |= SRQINT;
            } else {
                self.otgint |= 1 << 2; // SEDET: the session ended
            }
        }
        if self.host_mode() {
            // Look for a device from time to time.
            if t.clocked && self.enabled() && self.hprt & PPWR != 0 && !self.alive {
                self.alive = true;
                self.schedule(t.after(1e-3), sched);
            }
            return;
        }
        let attached = t.clocked
            && self.enabled()
            && self.dctl & SDIS == 0
            && (self.vbus || self.ccfg & NOVBUSSENS != 0);
        if attached != self.attached {
            self.attached = attached;
            self.token = None;
            self.alive = false;
            if attached {
                self.schedule(t.after(1e-6), sched);
            } else {
                self.gen = self.gen.wrapping_add(1);
            }
        }
    }

    /// The event scheduled last.
    pub fn event(&mut self, t: UsbClock, sched: &mut Scheduler<Event>, bus: &mut dyn UsbBus) {
        if self.host_mode() {
            return self.host_event(&t, sched, bus);
        }
        if !self.attached {
            return;
        }
        let answer = self.token.take().map(|k| self.answer(k));
        match bus.host(answer) {
            Some((delay, token)) => {
                // Nothing for 3 ms suspends the device.
                let quiet = delay > 3e-3 && !matches!(token, Token::ResetDone);
                if quiet {
                    self.suspend();
                }
                self.alive = true;
                self.token = Some(token);
                self.schedule(t.after(delay), sched);
            }
            None => {
                // No host; see again later.
                if std::mem::take(&mut self.alive) || !self.suspended {
                    self.suspend();
                }
                self.schedule(t.after(10e-3), sched);
            }
        }
    }

    fn suspend(&mut self) {
        if !std::mem::replace(&mut self.suspended, true) {
            self.gint |= ESUSP | USBSUSP;
        }
    }

    // ---------------------------------------------------------- device

    fn received(&mut self, kind: u32, n: usize, data: &[u8], data1: bool) {
        self.rx.push_back(Received {
            status: kind << 17 | (data1 as u32) << 16 | (data.len() as u32) << 4 | n as u32,
            words: words(data),
        });
    }

    fn rx_space(&self, len: usize) -> bool {
        let used: usize = self.rx.iter().map(|r| 1 + r.words.len()).sum();
        used + self.popped.len() + len.div_ceil(4) + 2 <= self.rxfsiz as usize
    }

    /// Our answer to a transaction of the host.
    fn answer(&mut self, token: Token) -> Answer {
        if std::mem::take(&mut self.suspended) && token != Token::Reset {
            self.gint |= WKUPINT;
        }
        let new_address = (self.dcfg >> 4 & 0x7F) as u8;
        if let Token::Setup { addr, .. } = token {
            if addr == new_address {
                self.address = addr;
            }
        }
        let address = self.address;
        let ours = |addr: u8| addr == address;
        match token {
            Token::Reset => {
                self.address = 0;
                self.gint |= USBRST;
                self.dcfg &= !(0x7F << 4);
                for e in self.ep_in.iter_mut().chain(&mut self.ep_out) {
                    e.ctl = e.ctl & !(USBAEP | EPENA) | NAKSTS;
                }
                self.ep_in[0].ctl |= USBAEP;
                self.ep_out[0].ctl |= USBAEP;
                Answer::None
            }
            Token::ResetDone => {
                self.gint |= ENUMDNE;
                Answer::None
            }
            Token::Sof(n) => {
                self.frame = n as u32;
                self.gint |= SOF;
                Answer::None
            }
            Token::Setup { addr, data } => {
                if !ours(addr) || !self.rx_space(8) {
                    return Answer::None;
                }
                self.received(RX_SETUP, 0, &data, false);
                self.received(RX_SETUP_DONE, 0, &[], false);
                let left = (self.ep_out[0].tsiz >> 29 & 3).saturating_sub(1);
                self.ep_out[0].tsiz = self.ep_out[0].tsiz & !(3 << 29) | left << 29;
                for e in [&mut self.ep_in[0], &mut self.ep_out[0]] {
                    e.ctl = e.ctl & !(STALL | EPENA) | NAKSTS;
                    e.data1 = true;
                }
                self.tx[0].clear();
                Answer::Ack
            }
            Token::Out {
                addr,
                ep,
                data1,
                data,
            } => {
                let n = ep as usize;
                if !ours(addr) || n >= ENDPOINTS || self.ep_out[n].ctl & USBAEP == 0 {
                    return Answer::None;
                }
                if self.ep_out[n].ctl & STALL != 0 {
                    return Answer::Stall;
                }
                if !self.ep_out[n].ready()
                    || self.gint & GONAKEFF != 0
                    || !self.rx_space(data.len())
                {
                    return Answer::Nak;
                }
                if data1 != self.ep_out[n].data1 {
                    return Answer::Ack; // had it already
                }
                self.received(RX_DATA, n, &data, data1);
                let short = data.len() < self.mps(n, true);
                if self.ep_out[n].count(data.len() as u32, short) {
                    self.received(RX_DONE, n, &[], data1);
                }
                Answer::Ack
            }
            Token::In { addr, ep } => {
                let n = ep as usize;
                if !ours(addr) || n >= ENDPOINTS || self.ep_in[n].ctl & USBAEP == 0 {
                    return Answer::None;
                }
                if self.ep_in[n].ctl & STALL != 0 {
                    return Answer::Stall;
                }
                if !self.ep_in[n].ready() || self.gint & GINAKEFF != 0 {
                    return Answer::Nak;
                }
                let fifo = match self.ep_in[n].ctl >> 22 & 0xF {
                    f if (f as usize) < ENDPOINTS => f as usize,
                    _ => n,
                };
                let len = (self.ep_in[n].size() as usize).min(self.mps(n, false));
                if self.tx[fifo].len() < len.div_ceil(4) {
                    self.ep_in[n].int |= ITTXFE;
                    return Answer::Nak;
                }
                let data = bytes(&mut self.tx[fifo], len);
                if n == 0 {
                    self.address = new_address;
                }
                let data1 = self.ep_in[n].data1;
                if self.ep_in[n].count(len as u32, false) {
                    self.ep_in[n].int |= XFRC;
                }
                Answer::Data { data1, data }
            }
        }
    }

    // ------------------------------------------------------------ host

    fn write_port(
        &mut self,
        set: u32,
        v: u32,
        t: &UsbClock,
        sched: &mut Scheduler<Event>,
        bus: &mut dyn UsbBus,
    ) {
        self.hprt &= !(set & (PCDET | PENCHNG | 1 << 5));
        if set & PENA != 0 {
            self.hprt &= !PENA;
        }
        let was = self.hprt;
        self.hprt = self.hprt & !(PRST | PPWR | 1 << 7) | v & (PRST | PPWR | 1 << 7);
        if self.hprt & PCSTS != 0 {
            if self.hprt & PRST & !was != 0 {
                self.hprt &= !PENA;
                bus.token(&Token::Reset);
            } else if was & PRST & !self.hprt != 0 {
                bus.token(&Token::ResetDone);
                self.hprt |= PENA | PENCHNG;
                self.frame_at = t.now;
                self.schedule(t.after(1e-3), sched);
            }
        }
        if self.hprt & PPWR == 0 {
            self.hprt &= !(PCSTS | PENA);
            self.alive = false;
        }
    }

    /// Channels that were told to stop have (with what they had to send).
    pub fn halted(&mut self) {
        for c in &mut self.ch {
            if c.char & (CHENA | CHDIS) == CHENA | CHDIS {
                c.char &= !(CHENA | CHDIS);
                c.data.clear();
                c.int |= H_CHH;
            }
        }
    }

    /// A channel has something to do: not only at the next frame.
    fn wake_host(&mut self, t: &UsbClock, sched: &mut Scheduler<Event>) {
        if self.hprt & PENA != 0 && self.token.is_none() {
            // (`token` marks a transaction under way.)
            if let Some((_, seconds)) = self.pick() {
                let at = t.after(seconds);
                if at < self.frame_at + t.hclk as Cycles / 1000 {
                    self.token = Some(Token::ResetDone);
                    self.schedule(at, sched);
                }
            }
        }
    }

    /// The channel whose turn it is, and how long its transaction takes.
    fn pick(&self) -> Option<(usize, f64)> {
        (0..CHANNELS)
            .map(|i| (self.next_channel + i) % CHANNELS)
            .find_map(|n| {
                let c = &self.ch[n];
                if !c.request || c.char & CHENA == 0 {
                    return None;
                }
                let periodic = c.char >> 18 & 1 != 0;
                let odd = c.char >> 29 & 1;
                if periodic && (self.periodic_done >> n & 1 != 0 || odd != self.frame & 1) {
                    return None;
                }
                let mps = (c.char & 0x7FF) as usize;
                let len = ((c.tsiz & 0x7_FFFF) as usize).min(mps);
                if c.char >> 15 & 1 != 0 {
                    return (c.tsiz >> 19 & 0x3FF != 0).then(|| (n, transfer_time(len)));
                }
                (c.data.len() >= len.div_ceil(4)).then(|| (n, transfer_time(len)))
            })
    }

    fn host_event(&mut self, t: &UsbClock, sched: &mut Scheduler<Event>, bus: &mut dyn UsbBus) {
        if self.hprt & PPWR == 0 || !t.clocked || !self.enabled() {
            self.alive = false;
            return;
        }
        let present = bus.device();
        if present != (self.hprt & PCSTS != 0) {
            if present {
                self.hprt |= PCSTS | PCDET;
            } else {
                self.hprt &= !(PCSTS | PENA);
                self.hprt |= PENCHNG;
                self.gint |= DISCINT;
                self.token = None;
            }
        }
        if self.hprt & PENA == 0 {
            return self.schedule(t.after(5e-3), sched);
        }
        let frame = t.hclk as Cycles / 1000;
        if self.token.take().is_some() {
            if let Some((n, _)) = self.pick() {
                self.transact(n, bus);
                self.next_channel = (n + 1) % CHANNELS;
            }
        }
        if t.now >= self.frame_at + frame {
            self.frame_at = t.now;
            self.frame = self.frame.wrapping_add(1) & 0x3FFF;
            self.periodic_done = 0;
            self.gint |= SOF;
            bus.token(&Token::Sof(self.frame as u16 & 0x7FF));
        }
        // The next transaction, if it still fits in the frame.
        let end = self.frame_at + frame;
        let at = match self.pick() {
            Some((_, seconds)) if t.after(seconds) < end => {
                self.token = Some(Token::ResetDone);
                t.after(seconds)
            }
            _ => end.max(t.now + 1),
        };
        self.schedule(at, sched);
    }

    fn transact(&mut self, n: usize, bus: &mut dyn UsbBus) {
        let c = &mut self.ch[n];
        let mps = (c.char & 0x7FF) as usize;
        let addr = (c.char >> 22 & 0x7F) as u8;
        let ep = (c.char >> 11 & 0xF) as u8;
        let left = c.tsiz & 0x7_FFFF;
        let packets = (c.tsiz >> 19 & 0x3FF).saturating_sub(1);
        let pid = c.tsiz >> 29 & 3;
        let data1 = pid == 2;
        let progress = |tsiz: &mut u32, len: usize| {
            let pid = if data1 { 0 } else { 2 };
            *tsiz = pid << 29 | packets << 19 | left.saturating_sub(len as u32);
        };
        if c.char >> 18 & 1 != 0 {
            self.periodic_done |= 1 << n;
        }
        if c.char >> 15 & 1 != 0 {
            c.request = false;
            match bus.token(&Token::In { addr, ep }) {
                Answer::Data { data1: d, data } => {
                    if d != data1 {
                        c.int |= H_DTERR;
                        return;
                    }
                    progress(&mut c.tsiz, data.len());
                    c.int |= H_ACK;
                    self.received(RX_DATA, n, &data, d);
                    if packets == 0 || data.len() < mps {
                        self.received(RX_DONE, n, &[], d);
                    }
                }
                Answer::Nak => c.int |= H_NAK,
                Answer::Stall => c.int |= H_STALL,
                _ => c.int |= H_TXERR,
            }
            return;
        }
        let len = (left as usize).min(mps);
        let data: Vec<u8> = {
            let mut copy = c.data.clone();
            bytes(&mut copy, len)
        };
        let token = match <[u8; 8]>::try_from(&data[..]) {
            Ok(data) if pid == 3 => Token::Setup { addr, data },
            _ => Token::Out {
                addr,
                ep,
                data1,
                data,
            },
        };
        match bus.token(&token) {
            Answer::Ack => {
                c.data.drain(..len.div_ceil(4));
                progress(&mut c.tsiz, len);
                c.int |= H_ACK;
                if packets == 0 {
                    c.request = false;
                    c.int |= H_XFRC;
                }
            }
            Answer::Nak => {
                c.request = false;
                c.int |= H_NAK;
            }
            Answer::Stall => {
                c.request = false;
                c.int |= H_STALL;
            }
            _ => {
                c.request = false;
                c.int |= H_TXERR;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A host that goes through a list of transactions, then sleeps.
    #[derive(Default)]
    struct Script {
        tokens: VecDeque<Token>,
        answers: Vec<Answer>,
    }

    impl UsbBus for Script {
        fn host(&mut self, answer: Option<Answer>) -> Option<(f64, Token)> {
            self.answers.extend(answer);
            self.tokens.pop_front().map(|t| (10e-6, t))
        }
        fn device(&mut self) -> bool {
            false
        }
        fn token(&mut self, _token: &Token) -> Answer {
            Answer::None
        }
    }

    struct Rig {
        usb: Otg,
        t: UsbClock,
        sched: Scheduler<Event>,
        host: Script,
    }

    impl Rig {
        fn new() -> Self {
            Self {
                usb: Otg::new(),
                t: UsbClock {
                    now: 0,
                    hclk: 84_000_000,
                    clocked: true,
                    vbus: false,
                },
                sched: Scheduler::new(),
                host: Script::default(),
            }
        }
        fn write(&mut self, off: u32, v: u32) {
            self.usb
                .write(off, v, u32::MAX, self.t, &mut self.sched, &mut self.host);
        }
        fn read(&mut self, off: u32) -> u32 {
            self.usb.read(off, &self.t)
        }
        /// Let the host do `tokens`, and return the answers to them.
        fn run(&mut self, tokens: Vec<Token>) -> Vec<Answer> {
            let n = tokens.len();
            self.host.tokens = tokens.into();
            self.host.answers.clear();
            for _ in 0..n + 2 {
                self.t.now += 840_000;
                self.usb.event(self.t, &mut self.sched, &mut self.host);
            }
            std::mem::take(&mut self.host.answers)
        }
    }

    fn out(data1: bool, data: &[u8]) -> Token {
        Token::Out {
            addr: 0,
            ep: 1,
            data1,
            data: data.to_vec(),
        }
    }

    #[test]
    fn the_pull_up_waits_for_the_supply_of_the_host() {
        let mut r = Rig::new();
        r.write(0x038, PWRDWN | 1 << 19); // watch VBUS on PA9
        assert!(!r.usb.attached());
        r.t.vbus = true;
        r.usb.update(r.t, &mut r.sched);
        assert!(r.usb.attached());
        assert!(r.read(0x014) & SRQINT != 0);
        r.write(0x804, SDIS); // soft disconnect
        assert!(!r.usb.attached());
        r.write(0x804, 0);
        r.t.vbus = false;
        r.usb.update(r.t, &mut r.sched);
        assert!(!r.usb.attached());
        assert_eq!(r.read(0x004), 1 << 2);
    }

    #[test]
    fn an_out_endpoint_takes_what_it_is_ready_for() {
        let mut r = Rig::new();
        r.write(0x038, PWRDWN | NOVBUSSENS);
        r.run(vec![Token::Reset, Token::ResetDone]);
        assert!(r.read(0x014) & (USBRST | ENUMDNE) == USBRST | ENUMDNE);
        // Not there yet, then not ready, then two packets of eight.
        assert_eq!(r.run(vec![out(false, b"12345678")]), [Answer::None]);
        r.write(0xB20, USBAEP | 2 << 18 | 8 | 1 << 28);
        assert_eq!(r.run(vec![out(false, b"12345678")]), [Answer::Nak]);
        r.write(0xB30, 2 << 19 | 16);
        r.write(0xB20, r.usb.ep_out[1].ctl | EPENA | 1 << 26);
        let answers = r.run(vec![
            out(false, b"12345678"),
            out(false, b"12345678"), // the host missed the ACK
            out(true, b"abc"),
            out(false, b"no more"),
        ]);
        assert_eq!(answers[..3], [Answer::Ack, Answer::Ack, Answer::Ack]);
        assert_eq!(answers[3], Answer::Nak);
        assert_eq!(r.read(0x020), RX_DATA << 17 | 8 << 4 | 1);
        assert_eq!(r.read(0x2000), u32::from_le_bytes(*b"1234"));
        assert_eq!(r.read(0x1000), u32::from_le_bytes(*b"5678"));
        assert_eq!(r.read(0x020), RX_DATA << 17 | 1 << 16 | 3 << 4 | 1);
        assert_eq!(r.read(0x1000), u32::from_le_bytes(*b"abc\0"));
        assert_eq!(r.read(0xB28), 0);
        assert_eq!(r.read(0x020) >> 17, RX_DONE);
        assert_eq!(r.read(0xB28), XFRC);
        assert_eq!(r.read(0x014) & RXFLVL, 0);
    }

    #[test]
    fn a_quiet_bus_suspends_the_device_until_traffic_comes_back() {
        let mut r = Rig::new();
        r.write(0x038, PWRDWN | NOVBUSSENS);
        r.run(vec![Token::Reset, Token::ResetDone, Token::Sof(5)]);
        // (The script has ended: no host.)
        assert!(r.read(0x014) & USBSUSP != 0);
        assert_eq!(r.read(0x808) & 1, 1);
        assert_eq!(r.read(0x808) >> 8, 5);
        r.run(vec![Token::Sof(6)]);
        assert!(r.read(0x014) & WKUPINT != 0);
    }
}
