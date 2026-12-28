//! I2C1–3 (RM0368 §18), connected to devices on the bus at
//! transaction level (start/address, byte, stop) rather than bit level.
//!
//! The flag sequence follows the hardware closely enough for the HAL's
//! polling and interrupt drivers: SB after START, ADDR (or AF on NACK)
//! after the address byte, TXE/BTF while transmitting, RXNE/BTF while
//! receiving with clock stretching when DR is full, ACK/POS deciding which
//! received byte is NACKed, STOP after the current byte. Each byte takes
//! nine SCL periods derived from CCR and PCLK1. DMA requests follow TXE and
//! RXNE (DMAEN), and LAST NACKs the byte after the last but one transfer.
//!
//! A controller that is not the master answers its own addresses (OAR1,
//! OAR2, the general call) when another I2C of the chip is wired to it:
//! ADDR, RXNE/BTF or TXE/BTF, AF after the master's last byte, STOPF. It
//! stretches the clock while ADDR is set, both receive buffers are full or
//! it has nothing to send: the master asks again ([`I2cReply::Stretch`]);
//! with NOSTRETCH it loses or repeats bytes instead (OVR).
//!
//! 10-bit addresses take the header (ADD10) and a second address byte. Two
//! masters that start together arbitrate byte by byte ([`I2c::contend`]):
//! the first to send a 1 against a 0 drops out (ARLO), and while they send
//! the same they share the transfer. SMBus: the packet error code, the host
//! and default addresses, the alert line and its response address, and the
//! 25 ms limit on clock stretching.

use simucleo_core::sched::Scheduler;
use simucleo_core::Cycles;

use crate::rcc::Clocks;

// CR1
const PE: u32 = 1 << 0;
const SMBUS: u32 = 1 << 1;
const SMBTYPE: u32 = 1 << 3;
const ENARP: u32 = 1 << 4;
const ENPEC: u32 = 1 << 5;
const ENGC: u32 = 1 << 6;
const NOSTRETCH: u32 = 1 << 7;
const START: u32 = 1 << 8;
const STOP: u32 = 1 << 9;
const ACK: u32 = 1 << 10;
const POS: u32 = 1 << 11;
const PEC: u32 = 1 << 12;
const ALERT: u32 = 1 << 13;
const SWRST: u32 = 1 << 15;
// CR2
const ITERREN: u32 = 1 << 8;
const ITEVTEN: u32 = 1 << 9;
const ITBUFEN: u32 = 1 << 10;
const DMAEN: u32 = 1 << 11;
const LAST: u32 = 1 << 12;
// SR1
pub const SB: u32 = 1 << 0;
pub const ADDR: u32 = 1 << 1;
pub const BTF: u32 = 1 << 2;
pub const ADD10: u32 = 1 << 3;
pub const STOPF: u32 = 1 << 4;
pub const RXNE: u32 = 1 << 6;
pub const TXE: u32 = 1 << 7;
pub const BERR: u32 = 1 << 8;
pub const ARLO: u32 = 1 << 9;
pub const AF: u32 = 1 << 10;
pub const OVR: u32 = 1 << 11;
pub const PECERR: u32 = 1 << 12;
pub const TIMEOUT: u32 = 1 << 14;
pub const SMBALERT: u32 = 1 << 15;
/// Error flags (rc_w0), reported on the error interrupt.
const ERRORS: u32 = 0xDF00;
// SR2
const MSL: u32 = 1 << 0;
const BUSY: u32 = 1 << 1;
const TRA: u32 = 1 << 2;
const GENCALL: u32 = 1 << 4;
const SMBDEFAULT: u32 = 1 << 5;
const SMBHOST: u32 = 1 << 6;
const DUALF: u32 = 1 << 7;

/// What the controller asks of the bus.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum I2cOp {
    /// START (or repeated START) followed by the 7-bit address and the R/W
    /// bit. The answer is whether a device acknowledged.
    Start {
        addr: u8,
        read: bool,
    },
    /// A byte from the controller; the answer is the device's ACK.
    Write(u8),
    /// A byte from the device; `ack` is what the controller answers.
    Read {
        ack: bool,
    },
    Stop,
}

/// The bus's answer: an acknowledge bit, or a byte read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum I2cReply {
    Ack(bool),
    Byte(u8),
    /// The device holds SCL low: nothing happened yet, ask again.
    Stretch,
    /// Another master won the bus; the operation did not take place.
    Lost,
}

/// How a master fares against another one's operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Contest {
    /// It is not ready and holds SCL low.
    Wait,
    /// Its bits are the same so far.
    Same,
    /// It pulls SDA low where the other one lets go.
    Wins,
    /// The other way round.
    Loses,
}

/// The answer another master got, for one that sent the same.
pub struct Echo {
    pub reply: I2cReply,
    /// It then wanted a STOP.
    pub stop: bool,
}

impl I2cBus for Echo {
    fn transfer(&mut self, op: I2cOp) -> I2cReply {
        self.stop |= op == I2cOp::Stop;
        self.reply
    }
}

/// CRC-8 (polynomial 7) of SMBus packets.
fn crc8(crc: u8, byte: u8) -> u8 {
    (0..8).fold(crc ^ byte, |c, _| {
        c << 1 ^ if c & 0x80 != 0 { 7 } else { 0 }
    })
}

/// Devices on an I2C bus (the external circuit).
pub trait I2cBus {
    fn transfer(&mut self, op: I2cOp) -> I2cReply;
}

/// No device answers.
pub struct NoDevices;

impl I2cBus for NoDevices {
    fn transfer(&mut self, op: I2cOp) -> I2cReply {
        match op {
            I2cOp::Read { .. } => I2cReply::Byte(0xFF),
            _ => I2cReply::Ack(false),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    /// Address byte on the wire.
    Address {
        read: bool,
    },
    /// ADD10 set: the header was acknowledged, the low byte comes next.
    Header,
    /// The low byte of a 10-bit address on the wire.
    AddressLow,
    /// ADDR set; waiting for software to clear it.
    AddrWait {
        read: bool,
    },
    /// Transmitting the byte in `shift`.
    Tx,
    /// Transmitter idle (BTF or waiting for DR).
    TxIdle,
    /// Receiving a byte.
    Rx,
    /// Receiver stalled: DR and the shift register are full (BTF).
    RxStall,
    /// The last byte was NACKed; waiting for STOP or a restart.
    RxDone,
    /// NACK received while transmitting.
    Nacked,
    /// Addressed by another master, which reads from this controller.
    SlaveTx,
    /// Addressed by another master, which writes to it.
    SlaveRx,
}

#[derive(Debug, Clone)]
pub struct I2c {
    pub name: &'static str,
    pub irq_ev: u16,
    pub irq_er: u16,
    pub cr1: u32,
    pub cr2: u32,
    pub oar1: u32,
    pub oar2: u32,
    pub dr: u8,
    pub sr1: u32,
    pub sr2: u32,
    pub ccr: u32,
    pub trise: u32,
    pub fltr: u32,
    phase: Phase,
    /// Byte in the shift register (transmit: being sent; receive: held
    /// while DR is full).
    shift: Option<u8>,
    /// DR holds a byte to transmit (TXE clear).
    tx_pending: bool,
    /// Bytes received in this read transfer (for POS).
    rx_count: u32,
    /// ACK decided for the byte now being received under POS.
    pos_ack: bool,
    /// Address byte of the pending (repeated) START.
    restart: bool,
    /// The DMA has one more byte to fetch and LAST is set: NACK it.
    dma_last: bool,
    /// ADDR and STOPF as the last read of SR1 showed them: SR2 and CR1
    /// clear only what software has seen.
    seen: u32,
    /// Packet error code of the transfer so far.
    pec: u8,
    /// The byte in the shift register is the PEC.
    pec_byte: bool,
    /// Slave: the 10-bit header matched; the whole address did.
    header: bool,
    ten: bool,
    /// Another master is using the lines.
    pub blocked: bool,
    /// When it sent its START.
    pub started: Cycles,
    /// Since when a slave stretches the clock.
    stretched: Option<Cycles>,
    pub gen: u32,
}

impl I2c {
    pub fn new(name: &'static str, irq_ev: u16, irq_er: u16) -> Self {
        Self {
            name,
            irq_ev,
            irq_er,
            cr1: 0,
            cr2: 0,
            oar1: 0,
            oar2: 0,
            dr: 0,
            sr1: 0,
            sr2: 0,
            ccr: 0,
            trise: 2,
            fltr: 0,
            phase: Phase::Idle,
            shift: None,
            tx_pending: false,
            rx_count: 0,
            pos_ack: true,
            restart: false,
            dma_last: false,
            seen: 0,
            pec: 0,
            pec_byte: false,
            header: false,
            ten: false,
            blocked: false,
            started: 0,
            stretched: None,
            gen: 0,
        }
    }

    pub fn reset(&mut self) {
        let gen = self.gen.wrapping_add(1);
        *self = Self::new(self.name, self.irq_ev, self.irq_er);
        self.gen = gen;
    }

    /// One byte (8 bits + acknowledge) in core cycles.
    pub fn byte_cycles(&self, clocks: &Clocks) -> Cycles {
        let ccr = (self.ccr & 0xFFF).max(1) as u64;
        // SCL period in PCLK1 cycles: standard mode 2·CCR, fast mode
        // 3·CCR (duty 2:1) or 25·CCR (duty 16:9).
        let pclks = if self.ccr & (1 << 15) == 0 {
            2 * ccr
        } else if self.ccr & (1 << 14) == 0 {
            3 * ccr
        } else {
            25 * ccr
        };
        (9 * pclks * clocks.hclk as u64)
            .div_ceil(clocks.pclk1.max(1) as u64)
            .max(1)
    }

    /// DMA requests: DR empty while transmitting, full while receiving.
    pub fn dma_tx(&self) -> bool {
        self.cr2 & DMAEN != 0
            && self.sr1 & TXE != 0
            && matches!(self.phase, Phase::Tx | Phase::TxIdle | Phase::SlaveTx)
    }

    pub fn dma_rx(&self) -> bool {
        self.cr2 & DMAEN != 0 && self.sr1 & RXNE != 0
    }

    /// The DMA stream has one transfer left.
    pub fn dma_next_is_last(&mut self) {
        self.dma_last = self.cr2 & LAST != 0;
    }

    /// Event and error interrupt request lines.
    pub fn irq_lines(&self) -> (bool, bool) {
        let ev = self.cr2 & ITEVTEN != 0
            && (self.sr1 & (SB | ADDR | ADD10 | BTF | STOPF) != 0
                || (self.cr2 & ITBUFEN != 0
                    && self.cr2 & DMAEN == 0
                    && self.sr1 & (TXE | RXNE) != 0));
        let er = self.cr2 & ITERREN != 0 && self.sr1 & ERRORS != 0;
        (ev, er)
    }

    fn schedule(
        &mut self,
        now: Cycles,
        clocks: &Clocks,
        sched: &mut Scheduler<crate::Event>,
        idx: u8,
    ) {
        self.gen = self.gen.wrapping_add(1);
        let at = now + self.byte_cycles(clocks);
        sched.schedule_at(at, crate::Event::I2c { idx, gen: self.gen });
    }

    /// Ask the bus again after one more SCL period: a slave stretches it.
    /// SMBus allows that for 25 ms.
    fn retry(
        &mut self,
        now: Cycles,
        clocks: &Clocks,
        sched: &mut Scheduler<crate::Event>,
        idx: u8,
        bus: &mut dyn I2cBus,
    ) {
        let since = *self.stretched.get_or_insert(now);
        if self.cr1 & SMBUS != 0 && now - since > clocks.hclk as u64 / 40 {
            self.stop(bus);
            self.sr1 |= TIMEOUT;
            return;
        }
        self.gen = self.gen.wrapping_add(1);
        let at = now + (self.byte_cycles(clocks) / 9).max(1);
        sched.schedule_at(at, crate::Event::I2c { idx, gen: self.gen });
    }

    /// Whether another master has this controller addressed.
    pub fn addressed(&self) -> bool {
        matches!(self.phase, Phase::SlaveTx | Phase::SlaveRx)
    }

    /// Whether it is master on the bus.
    pub fn master(&self) -> bool {
        self.sr2 & MSL != 0
    }

    /// The SMBA pin, when this SMBus device uses it: low asks for the host.
    pub fn alert_line(&self) -> Option<bool> {
        (self.cr1 & (PE | SMBUS | SMBTYPE) == PE | SMBUS).then_some(self.cr1 & ALERT == 0)
    }

    /// The SMBA pin of an SMBus host fell.
    pub fn alerted(&mut self) {
        if self.cr1 & (PE | SMBUS | SMBTYPE) == PE | SMBUS | SMBTYPE {
            self.sr1 |= SMBALERT;
        }
    }

    /// How this master, on the same lines, fares against `op` of another.
    pub fn contend(&self, op: I2cOp) -> Contest {
        let against = |theirs: u8| match self.shift.unwrap_or(0xFF).cmp(&theirs) {
            std::cmp::Ordering::Equal => Contest::Same,
            std::cmp::Ordering::Less => Contest::Wins,
            std::cmp::Ordering::Greater => Contest::Loses,
        };
        match (op, self.phase) {
            (I2cOp::Start { addr, read }, Phase::Address { .. }) => against(addr << 1 | read as u8),
            (I2cOp::Write(b), Phase::Tx | Phase::AddressLow) => against(b),
            (I2cOp::Read { ack }, Phase::Rx) => {
                let own = if self.cr1 & POS != 0 {
                    self.pos_ack
                } else {
                    self.cr1 & ACK != 0 && !self.dma_last
                };
                match (own, ack) {
                    (true, false) => Contest::Wins,
                    (false, true) => Contest::Loses,
                    _ => Contest::Same,
                }
            }
            // Its data pulls SDA low during the other one's repeated START.
            (_, Phase::Tx | Phase::Rx) => Contest::Wins,
            _ => Contest::Wait,
        }
    }

    /// Lost the arbitration: no longer master, a slave if addressed.
    pub fn lose(&mut self) {
        self.sr1 = self.sr1 & !(TXE | BTF | SB | ADD10) | ARLO;
        self.sr2 &= !(MSL | TRA);
        self.phase = Phase::Idle;
        self.shift = None;
        self.tx_pending = false;
        self.stretched = None;
        self.gen = self.gen.wrapping_add(1);
    }

    fn sum(&mut self, byte: u8) {
        self.pec = crc8(self.pec, byte);
    }

    /// Check a byte received against the PEC when software (PEC) or the
    /// DMA's end says it is one. Returns whether it is wrong.
    fn check_pec(&mut self, byte: u8) -> bool {
        let here = self.cr1 & (ENPEC | PEC) == ENPEC | PEC;
        let wrong = here && byte != self.pec;
        if wrong {
            self.sr1 |= PECERR;
        }
        if here {
            self.cr1 &= !PEC;
        }
        self.sum(byte);
        wrong
    }

    /// Whether the PEC is to go out now that the data has.
    fn pec_due(&mut self) -> bool {
        let due = self.cr1 & (ENPEC | PEC) == ENPEC | PEC && !self.tx_pending;
        if due {
            self.cr1 &= !PEC;
            self.shift = Some(self.pec);
        }
        due
    }

    /// Another master's operation on the bus this controller hangs on.
    /// `None`: not for it.
    pub fn as_slave(&mut self, op: I2cOp) -> Option<I2cReply> {
        let stretches = self.cr1 & NOSTRETCH == 0;
        if let I2cOp::Write(b) = op {
            // The low byte of a 10-bit address.
            if std::mem::take(&mut self.header) {
                if b as u32 != self.oar1 & 0xFF {
                    return None;
                }
                self.ten = true;
                self.sum(b);
                self.sr1 = self.sr1 & !(TXE | BTF) | ADDR;
                self.sr2 = BUSY;
                self.shift = None;
                self.phase = Phase::SlaveRx;
                return Some(I2cReply::Ack(true));
            }
        }
        if let I2cOp::Start { addr, read } = op {
            if self.addressed() {
                if self.sr1 & ADDR != 0 && stretches {
                    return Some(I2cReply::Stretch);
                }
                self.phase = Phase::Idle;
            } else {
                self.pec = 0;
            }
            let ten_bit = self.oar1 & (1 << 15) != 0;
            let head = ten_bit && addr as u32 == 0x78 | (self.oar1 >> 8 & 3);
            if head && !read && self.cr1 & (PE | ACK) == PE | ACK && !self.master() {
                self.header = true;
                self.sum(addr << 1);
                return Some(I2cReply::Ack(true));
            }
            let smbus = self.cr1 & SMBUS != 0;
            let host = self.cr1 & SMBTYPE != 0;
            let arp = smbus && self.cr1 & ENARP != 0;
            let host_address = arp && host && addr == 0x08;
            let default = arp && !host && addr == 0x61;
            let alert = smbus && !host && read && self.cr1 & ALERT != 0 && addr == 0x0C;
            let own = (self.oar1 >> 1) & 0x7F == addr as u32 && !ten_bit
                || head && read && self.ten
                || host_address
                || default
                || alert;
            let second = self.oar2 & 1 != 0 && (self.oar2 >> 1) & 0x7F == addr as u32;
            let general = addr == 0 && !read && self.cr1 & ENGC != 0;
            if self.cr1 & (PE | ACK) != PE | ACK
                || self.phase != Phase::Idle
                || self.sr2 & MSL != 0
                || !(own || second || general)
            {
                return None;
            }
            self.sr1 = self.sr1 & !(TXE | BTF) | ADDR;
            self.sr2 = BUSY
                | if read { TRA } else { 0 }
                | if general { GENCALL } else { 0 }
                | if second && !own { DUALF } else { 0 }
                | if host_address { SMBHOST } else { 0 }
                | if default { SMBDEFAULT } else { 0 };
            if alert {
                self.sr1 |= SMBALERT;
            }
            self.sum(addr << 1 | read as u8);
            self.shift = None;
            self.tx_pending = false;
            self.phase = if read { Phase::SlaveTx } else { Phase::SlaveRx };
            return Some(I2cReply::Ack(true));
        }
        if op == I2cOp::Stop {
            (self.header, self.ten) = (false, false);
        }
        if !self.addressed() {
            return None;
        }
        if op != I2cOp::Stop && self.sr1 & ADDR != 0 && stretches {
            return Some(I2cReply::Stretch);
        }
        Some(match op {
            I2cOp::Write(_) if self.phase != Phase::SlaveRx => I2cReply::Ack(false),
            I2cOp::Write(b) => {
                if self.sr1 & RXNE == 0 {
                    self.dr = b;
                    self.sr1 |= RXNE;
                } else if self.shift.is_none() {
                    self.shift = Some(b);
                    self.sr1 |= BTF;
                } else if stretches {
                    return Some(I2cReply::Stretch);
                } else {
                    self.sr1 |= OVR; // the byte is lost
                }
                let wrong = self.check_pec(b);
                I2cReply::Ack(self.cr1 & ACK != 0 && !wrong)
            }
            I2cOp::Read { .. } if self.phase != Phase::SlaveTx => I2cReply::Byte(0xFF),
            I2cOp::Read { ack } => {
                let b = match self.shift.take() {
                    Some(b) => b,
                    None if stretches => {
                        if !self.pec_due() {
                            self.sr1 |= BTF;
                            return Some(I2cReply::Stretch);
                        }
                        self.shift.take().unwrap_or(0xFF)
                    }
                    None => {
                        self.sr1 |= OVR; // the last byte again
                        self.dr
                    }
                };
                self.sum(b);
                if !ack {
                    // The master has enough: the slave lets go of the lines.
                    self.sr1 = self.sr1 & !(TXE | BTF) | AF;
                    self.sr2 &= !TRA;
                    self.tx_pending = false;
                    self.phase = Phase::Idle;
                } else if std::mem::take(&mut self.tx_pending) {
                    self.shift = Some(self.dr);
                    self.sr1 |= TXE;
                } else {
                    self.sr1 |= BTF | TXE;
                }
                I2cReply::Byte(b)
            }
            _ => {
                self.phase = Phase::Idle;
                self.sr1 = self.sr1 & !TXE | STOPF;
                self.sr2 &= !(BUSY | TRA);
                I2cReply::Ack(true)
            }
        })
    }

    /// The bus went idle (a STOP): BUSY clears on every controller on it.
    /// A START that waited for it goes out.
    pub fn bus_idle(&mut self, now: Cycles) {
        self.blocked = false;
        if self.sr2 & MSL == 0 {
            self.sr2 &= !BUSY;
            if self.cr1 & (PE | START) == PE | START && !self.addressed() {
                self.do_start(now);
            }
        }
    }

    fn stop(&mut self, bus: &mut dyn I2cBus) {
        bus.transfer(I2cOp::Stop);
        self.cr1 &= !STOP;
        self.sr2 &= !(MSL | BUSY | TRA);
        self.sr1 &= !(TXE | BTF);
        self.phase = Phase::Idle;
        self.shift = None;
        self.tx_pending = false;
        self.pec_byte = false;
        self.stretched = None;
        self.gen = self.gen.wrapping_add(1);
    }

    /// Issue the START the software asked for (now, or after the byte in
    /// progress for a repeated START).
    fn do_start(&mut self, now: Cycles) {
        if self.sr2 & MSL == 0 {
            self.pec = 0;
            self.started = now;
        }
        self.cr1 &= !START;
        self.sr1 |= SB;
        self.sr1 &= !(TXE | BTF | RXNE);
        self.sr2 |= MSL | BUSY;
        self.phase = Phase::Idle;
        self.shift = None;
        self.tx_pending = false;
        self.restart = true;
        self.pec_byte = false;
    }

    pub fn read(&mut self, offset: u32) -> u32 {
        match offset {
            0x00 => self.cr1,
            0x04 => self.cr2,
            0x08 => self.oar1,
            0x0C => self.oar2,
            0x10 => self.dr as u32,
            0x14 => {
                self.seen = self.sr1 & (ADDR | STOPF);
                self.sr1
            }
            0x18 => {
                // Reading SR2 after SR1 clears ADDR. (The HAL's slave
                // interrupt reads SR2 first, and must not lose it.)
                let v = self.sr2;
                self.sr1 &= !(self.seen & ADDR);
                self.seen &= !ADDR;
                let pec = if self.cr1 & ENPEC != 0 { self.pec } else { 0 };
                v | if self.blocked { BUSY } else { 0 } | (pec as u32) << 8
            }
            0x1C => self.ccr,
            0x20 => self.trise,
            0x24 => self.fltr,
            _ => 0,
        }
    }

    pub fn peek(&self, offset: u32) -> u32 {
        match offset {
            0x18 => self.sr2,
            0x10 => self.dr as u32,
            _ => self.clone().read(offset),
        }
    }

    /// Software side effects that need the bus or the scheduler: reading
    /// DR, clearing ADDR. Call after `read`.
    pub fn after_read(
        &mut self,
        offset: u32,
        now: Cycles,
        clocks: &Clocks,
        sched: &mut Scheduler<crate::Event>,
        idx: u8,
        bus: &mut dyn I2cBus,
    ) {
        match offset {
            0x18 if self.sr1 & ADDR == 0 => {
                if self.phase == Phase::SlaveTx && self.shift.is_none() {
                    self.sr1 |= TXE;
                }
                if let Phase::AddrWait { read } = self.phase {
                    if read {
                        self.rx_count = 0;
                        self.pos_ack = true;
                        self.phase = Phase::Rx;
                        self.schedule(now, clocks, sched, idx);
                    } else {
                        self.phase = Phase::TxIdle;
                        self.sr1 |= TXE;
                    }
                }
            }
            0x10 if self.sr1 & RXNE != 0 => {
                self.sr1 &= !RXNE;
                if let Some(b) = self.shift.take() {
                    // The held byte moves into DR; reception resumes.
                    self.dr = b;
                    self.sr1 |= RXNE;
                    self.sr1 &= !BTF;
                    if self.phase == Phase::RxStall {
                        self.phase = Phase::Rx;
                        self.schedule(now, clocks, sched, idx);
                    }
                }
                if self.phase == Phase::RxDone && self.cr1 & STOP != 0 && self.shift.is_none() {
                    self.stop(bus);
                }
            }
            _ => {}
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn write(
        &mut self,
        offset: u32,
        value: u32,
        lanes: u32,
        now: Cycles,
        clocks: &Clocks,
        sched: &mut Scheduler<crate::Event>,
        idx: u8,
        bus: &mut dyn I2cBus,
    ) {
        let merge = |old: u32| (old & !lanes) | (value & lanes);
        match offset {
            0x00 => {
                let v = merge(self.cr1);
                if v & SWRST != 0 {
                    let gen = self.gen.wrapping_add(1);
                    *self = Self::new(self.name, self.irq_ev, self.irq_er);
                    self.gen = gen;
                    self.cr1 = SWRST;
                    return;
                }
                self.cr1 = v;
                // Writing CR1 (after the SR1 read the HAL does) clears STOPF.
                self.sr1 &= !(self.seen & STOPF);
                self.seen &= !STOPF;
                if self.cr1 & PE == 0 {
                    self.phase = Phase::Idle;
                    self.sr1 = 0;
                    self.sr2 = 0;
                    self.pec = 0;
                    self.cr1 &= !(START | STOP | PEC);
                    (self.header, self.ten) = (false, false);
                    self.gen = self.gen.wrapping_add(1);
                    return;
                }
                if self.cr1 & START != 0 && !self.addressed() && !self.blocked {
                    // A repeated START waits for the byte in progress.
                    if !matches!(
                        self.phase,
                        Phase::Tx | Phase::Rx | Phase::Address { .. } | Phase::AddressLow
                    ) {
                        self.do_start(now);
                    }
                }
                if self.phase == Phase::TxIdle && self.pec_due() {
                    self.sr1 &= !(BTF | TXE);
                    self.pec_byte = true;
                    self.phase = Phase::Tx;
                    self.schedule(now, clocks, sched, idx);
                }
                if self.cr1 & STOP != 0 && self.sr2 & MSL != 0 {
                    match self.phase {
                        Phase::TxIdle
                        | Phase::Nacked
                        | Phase::Idle
                        | Phase::Header
                        | Phase::AddrWait { .. } => self.stop(bus),
                        Phase::RxDone if self.sr1 & RXNE == 0 || self.shift.is_none() => {
                            // Data already received stays readable in DR.
                            let (dr, rxne) = (self.dr, self.sr1 & RXNE);
                            self.stop(bus);
                            self.dr = dr;
                            self.sr1 |= rxne;
                        }
                        Phase::RxStall => {
                            // The held byte was the last: the STOP goes out
                            // now, both bytes stay readable.
                            let (dr, shift) = (self.dr, self.shift);
                            bus.transfer(I2cOp::Stop);
                            self.cr1 &= !STOP;
                            self.sr2 &= !(MSL | BUSY);
                            self.phase = Phase::RxDone;
                            self.dr = dr;
                            self.shift = shift;
                            self.gen = self.gen.wrapping_add(1);
                        }
                        _ => {} // after the byte in progress
                    }
                }
            }
            0x04 => self.cr2 = merge(self.cr2),
            0x08 => self.oar1 = merge(self.oar1),
            0x0C => self.oar2 = merge(self.oar2),
            0x10 => {
                let b = (value & lanes & 0xFF) as u8;
                self.dr = b;
                if self.sr1 & SB != 0 {
                    // Address byte.
                    self.sr1 &= !SB;
                    let read = b & 1 != 0;
                    self.phase = Phase::Address { read };
                    self.shift = Some(b);
                    self.schedule(now, clocks, sched, idx);
                } else if self.phase == Phase::Header {
                    self.sr1 &= !ADD10;
                    self.shift = Some(b);
                    self.phase = Phase::AddressLow;
                    self.schedule(now, clocks, sched, idx);
                } else if matches!(self.phase, Phase::TxIdle) {
                    self.sr1 &= !BTF;
                    self.shift = Some(b);
                    self.phase = Phase::Tx;
                    self.sr1 |= TXE;
                    self.schedule(now, clocks, sched, idx);
                } else if self.phase == Phase::SlaveTx && self.shift.is_none() {
                    self.sr1 = self.sr1 & !BTF | TXE;
                    self.shift = Some(b);
                } else if matches!(self.phase, Phase::Tx | Phase::SlaveTx) {
                    self.tx_pending = true;
                    self.sr1 &= !TXE;
                }
            }
            0x14 => {
                // Only the error flags are writable (rc_w0).
                self.sr1 &= (value | !lanes) | !ERRORS;
            }
            0x1C => self.ccr = merge(self.ccr) & 0xCFFF,
            0x20 => self.trise = merge(self.trise) & 0x3F,
            0x24 => self.fltr = merge(self.fltr) & 0x1F,
            _ => {}
        }
    }

    /// The byte on the wire finished.
    pub fn event(
        &mut self,
        now: Cycles,
        clocks: &Clocks,
        sched: &mut Scheduler<crate::Event>,
        idx: u8,
        bus: &mut dyn I2cBus,
    ) {
        match self.phase {
            Phase::Address { .. } | Phase::AddressLow => {
                let b = self.shift.take().unwrap_or(0);
                let (op, read) = match self.phase {
                    Phase::Address { read } => (I2cOp::Start { addr: b >> 1, read }, read),
                    _ => (I2cOp::Write(b), false),
                };
                let reply = bus.transfer(op);
                if reply == I2cReply::Stretch {
                    self.shift = Some(b);
                    return self.retry(now, clocks, sched, idx, bus);
                }
                if reply == I2cReply::Lost {
                    return self.lose();
                }
                self.stretched = None;
                self.sum(b);
                let acked = reply == I2cReply::Ack(true);
                self.restart = false;
                if acked && b & 0xF9 == 0xF0 && self.phase != Phase::AddressLow {
                    self.sr1 |= ADD10;
                    self.sr2 |= TRA;
                    self.phase = Phase::Header;
                } else if acked {
                    self.sr1 |= ADDR;
                    if read {
                        self.sr2 &= !TRA;
                    } else {
                        self.sr2 |= TRA;
                    }
                    self.phase = Phase::AddrWait { read };
                } else {
                    self.sr1 |= AF;
                    self.phase = Phase::Nacked;
                }
            }
            Phase::Tx => {
                let b = self.shift.take().unwrap_or(0);
                let reply = bus.transfer(I2cOp::Write(b));
                if reply == I2cReply::Stretch {
                    self.shift = Some(b);
                    return self.retry(now, clocks, sched, idx, bus);
                }
                if reply == I2cReply::Lost {
                    return self.lose();
                }
                self.stretched = None;
                self.sum(b);
                let was_pec = std::mem::take(&mut self.pec_byte);
                let acked = reply == I2cReply::Ack(true);
                if !acked {
                    self.sr1 |= AF;
                    self.phase = Phase::Nacked;
                    self.tx_pending = false;
                } else if !was_pec && self.pec_due() {
                    // The PEC goes out before a STOP or repeated START.
                    self.pec_byte = true;
                    self.sr1 &= !TXE;
                    self.schedule(now, clocks, sched, idx);
                } else if self.cr1 & START != 0 {
                    self.do_start(now);
                } else if self.cr1 & STOP != 0 {
                    self.stop(bus);
                } else if self.tx_pending {
                    self.tx_pending = false;
                    self.shift = Some(self.dr);
                    self.sr1 |= TXE;
                    self.schedule(now, clocks, sched, idx);
                } else {
                    self.phase = Phase::TxIdle;
                    self.sr1 |= BTF | TXE;
                }
            }
            Phase::Rx => {
                // The (N)ACK for this byte: with POS it was decided one byte
                // ahead, otherwise ACK is sampled now.
                let before = (self.pos_ack, self.dma_last);
                let last_dma = self.dma_last;
                let ack = if self.cr1 & POS != 0 {
                    let a = self.pos_ack;
                    self.pos_ack = self.cr1 & ACK != 0;
                    a
                } else {
                    self.cr1 & ACK != 0 && !std::mem::take(&mut self.dma_last)
                };
                let b = match bus.transfer(I2cOp::Read { ack }) {
                    I2cReply::Byte(b) => b,
                    I2cReply::Ack(_) => 0xFF,
                    I2cReply::Lost => return self.lose(),
                    I2cReply::Stretch => {
                        (self.pos_ack, self.dma_last) = before;
                        return self.retry(now, clocks, sched, idx, bus);
                    }
                };
                self.stretched = None;
                if !ack && last_dma {
                    self.cr1 |= if self.cr1 & ENPEC != 0 { PEC } else { 0 };
                }
                self.check_pec(b);
                self.rx_count += 1;
                if self.sr1 & RXNE == 0 {
                    self.dr = b;
                    self.sr1 |= RXNE;
                } else {
                    self.shift = Some(b);
                    self.sr1 |= BTF;
                }
                if !ack {
                    self.phase = Phase::RxDone;
                    if self.cr1 & STOP != 0 && self.shift.is_none() {
                        let dr = self.dr;
                        self.stop(bus);
                        self.dr = dr;
                        self.sr1 |= RXNE;
                    }
                } else if self.cr1 & START != 0 && self.shift.is_none() {
                    self.do_start(now);
                } else if self.cr1 & STOP != 0 && self.shift.is_none() {
                    let dr = self.dr;
                    self.stop(bus);
                    self.dr = dr;
                    self.sr1 |= RXNE;
                } else if self.shift.is_some() {
                    self.phase = Phase::RxStall;
                } else {
                    self.schedule(now, clocks, sched, idx);
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A device at 0x3C holding bytes to read; records what it saw.
    #[derive(Default)]
    struct Dev {
        log: Vec<String>,
        data: Vec<u8>,
    }

    impl I2cBus for Dev {
        fn transfer(&mut self, op: I2cOp) -> I2cReply {
            self.log.push(format!("{op:?}"));
            match op {
                I2cOp::Start { addr, .. } => I2cReply::Ack(addr == 0x3C),
                I2cOp::Write(_) => I2cReply::Ack(true),
                I2cOp::Read { .. } => I2cReply::Byte(if self.data.is_empty() {
                    0xFF
                } else {
                    self.data.remove(0)
                }),
                I2cOp::Stop => I2cReply::Ack(true),
            }
        }
    }

    struct Rig {
        i2c: I2c,
        dev: Dev,
        sched: Scheduler<crate::Event>,
        clocks: Clocks,
        now: Cycles,
    }

    impl Rig {
        fn new() -> Self {
            let mut i2c = I2c::new("I2C1", 31, 32);
            i2c.cr1 = PE;
            i2c.ccr = 210; // 100 kHz at 42 MHz
            Self {
                i2c,
                dev: Dev::default(),
                sched: Scheduler::new(),
                clocks: Clocks {
                    sysclk: 84_000_000,
                    hclk: 84_000_000,
                    pclk1: 42_000_000,
                    pclk2: 84_000_000,
                    tim_apb1: 84_000_000,
                    tim_apb2: 84_000_000,
                },
                now: 0,
            }
        }
        fn w(&mut self, off: u32, v: u32) {
            self.i2c.write(
                off,
                v,
                u32::MAX,
                self.now,
                &self.clocks,
                &mut self.sched,
                0,
                &mut self.dev,
            );
        }
        fn r(&mut self, off: u32) -> u32 {
            let v = self.i2c.read(off);
            self.i2c.after_read(
                off,
                self.now,
                &self.clocks,
                &mut self.sched,
                0,
                &mut self.dev,
            );
            v
        }
        /// Run scheduled byte completions until `flag` (SR1) is set.
        fn wait(&mut self, flag: u32) {
            for _ in 0..10 {
                if self.i2c.sr1 & flag != 0 {
                    return;
                }
                let Some(at) = self.sched.next_deadline() else {
                    break;
                };
                self.now = at;
                self.sched.advance_to(at);
                while let Some((_, crate::Event::I2c { gen, .. })) = self.sched.pop_due() {
                    if gen == self.i2c.gen {
                        self.i2c
                            .event(self.now, &self.clocks, &mut self.sched, 0, &mut self.dev);
                    }
                }
            }
            assert_ne!(
                self.i2c.sr1 & flag,
                0,
                "flag {flag:#x} never set (SR1 {:#x})",
                self.i2c.sr1
            );
        }
    }

    #[test]
    fn byte_time_at_100khz() {
        let r = Rig::new();
        // 9 bits × 10 µs at 84 MHz.
        assert_eq!(r.i2c.byte_cycles(&r.clocks), 7560);
    }

    #[test]
    fn hal_master_transmit_sequence() {
        let mut r = Rig::new();
        r.w(0x00, PE | START);
        r.wait(SB);
        r.w(0x10, 0x3C << 1);
        r.wait(ADDR);
        r.r(0x14);
        r.r(0x18);
        for b in [0x00, 0xAF, 0x81] {
            r.wait(TXE);
            r.w(0x10, b);
        }
        r.wait(BTF);
        r.w(0x00, PE | STOP);
        assert_eq!(r.i2c.sr2 & BUSY, 0);
        assert_eq!(
            r.dev.log,
            [
                "Start { addr: 60, read: false }",
                "Write(0)",
                "Write(175)",
                "Write(129)",
                "Stop"
            ]
        );
    }

    #[test]
    fn nack_on_address_sets_af() {
        let mut r = Rig::new();
        r.w(0x00, PE | START);
        r.wait(SB);
        r.w(0x10, 0x50 << 1);
        r.wait(AF);
        r.w(0x00, PE | STOP);
        r.w(0x14, !AF);
        assert_eq!(r.i2c.sr1 & AF, 0);
        assert_eq!(r.dev.log.last().unwrap(), "Stop");
    }

    /// HAL_I2C_Master_Receive for 1, 2 and 4 bytes (the three code paths).
    #[test]
    fn hal_master_receive_sequences() {
        // One byte: ACK off before clearing ADDR, then STOP.
        let mut r = Rig::new();
        r.dev.data = vec![0x11];
        r.w(0x00, PE | ACK | START);
        r.wait(SB);
        r.w(0x10, (0x3C << 1) | 1);
        r.wait(ADDR);
        r.w(0x00, PE);
        r.r(0x14);
        r.r(0x18);
        r.w(0x00, PE | STOP);
        r.wait(RXNE);
        assert_eq!(r.r(0x10), 0x11);
        assert_eq!(r.dev.log[1..], ["Read { ack: false }", "Stop"]);

        // Two bytes: POS, ACK off, clear ADDR, wait BTF, STOP, read, read.
        let mut r = Rig::new();
        r.dev.data = vec![0x21, 0x22];
        r.w(0x00, PE | ACK | START);
        r.wait(SB);
        r.w(0x10, (0x3C << 1) | 1);
        r.wait(ADDR);
        r.w(0x00, PE | POS);
        r.r(0x14);
        r.r(0x18);
        r.wait(BTF);
        r.w(0x00, PE | POS | STOP);
        assert_eq!(r.r(0x10), 0x21);
        assert_eq!(r.r(0x10), 0x22);
        assert_eq!(
            r.dev.log[1..],
            ["Read { ack: true }", "Read { ack: false }", "Stop"]
        );

        // Four bytes: read 1 via RXNE; last three via BTF, ACK off, BTF, STOP.
        let mut r = Rig::new();
        r.dev.data = vec![1, 2, 3, 4];
        r.w(0x00, PE | ACK | START);
        r.wait(SB);
        r.w(0x10, (0x3C << 1) | 1);
        r.wait(ADDR);
        r.r(0x14);
        r.r(0x18);
        r.wait(RXNE);
        assert_eq!(r.r(0x10), 1);
        r.wait(BTF);
        r.w(0x00, PE);
        assert_eq!(r.r(0x10), 2);
        r.wait(BTF);
        r.w(0x00, PE | STOP);
        assert_eq!(r.r(0x10), 3);
        assert_eq!(r.r(0x10), 4);
        assert_eq!(
            r.dev.log[1..],
            [
                "Read { ack: true }",
                "Read { ack: true }",
                "Read { ack: true }",
                "Read { ack: false }",
                "Stop"
            ]
        );
        assert_eq!(r.i2c.sr2 & BUSY, 0);
    }

    #[test]
    fn repeated_start_for_a_register_read() {
        let mut r = Rig::new();
        r.dev.data = vec![0x42];
        r.w(0x00, PE | START);
        r.wait(SB);
        r.w(0x10, 0x3C << 1);
        r.wait(ADDR);
        r.r(0x14);
        r.r(0x18);
        r.wait(TXE);
        r.w(0x10, 0x07); // register
        r.wait(TXE);
        r.w(0x00, PE | START | ACK);
        r.wait(SB);
        r.w(0x10, (0x3C << 1) | 1);
        r.wait(ADDR);
        r.w(0x00, PE);
        r.r(0x14);
        r.r(0x18);
        r.w(0x00, PE | STOP);
        r.wait(RXNE);
        assert_eq!(r.r(0x10), 0x42);
        assert_eq!(
            r.dev.log,
            [
                "Start { addr: 60, read: false }",
                "Write(7)",
                "Start { addr: 60, read: true }",
                "Read { ack: false }",
                "Stop"
            ]
        );
    }

    /// A controller listening at 0x42, as `HAL_I2C_EnableListen_IT` sets it.
    fn listener() -> I2c {
        let mut s = I2c::new("I2C3", 72, 73);
        s.cr1 = PE | ACK;
        s.oar1 = 0x42 << 1 | 1 << 14;
        s
    }

    fn clear_addr(s: &mut I2c, t: &mut Rig) {
        s.read(0x14);
        s.read(0x18);
        s.after_read(0x18, 0, &t.clocks, &mut t.sched, 2, &mut t.dev);
    }

    #[test]
    fn a_slave_receives_and_stretches_until_it_is_read() {
        let (mut s, mut t) = (listener(), Rig::new());
        let start = |addr| I2cOp::Start { addr, read: false };
        assert_eq!(s.as_slave(start(0x41)), None, "not its address");
        assert_eq!(s.as_slave(start(0x42)), Some(I2cReply::Ack(true)));
        assert_ne!(s.sr1 & ADDR, 0);
        assert_eq!(s.as_slave(I2cOp::Write(1)), Some(I2cReply::Stretch));
        // SR2 alone does not clear ADDR: SR1 has to be read first.
        s.read(0x18);
        assert_ne!(s.sr1 & ADDR, 0);
        clear_addr(&mut s, &mut t);
        assert_eq!(s.sr1 & ADDR, 0);
        assert_eq!(s.as_slave(I2cOp::Write(1)), Some(I2cReply::Ack(true)));
        assert_eq!(s.as_slave(I2cOp::Write(2)), Some(I2cReply::Ack(true)));
        assert_eq!(s.sr1 & (RXNE | BTF), RXNE | BTF);
        assert_eq!(s.as_slave(I2cOp::Write(3)), Some(I2cReply::Stretch));
        for want in [1, 2] {
            assert_eq!(s.read(0x10), want);
            s.after_read(0x10, 0, &t.clocks, &mut t.sched, 2, &mut t.dev);
        }
        assert_eq!(s.as_slave(I2cOp::Write(3)), Some(I2cReply::Ack(true)));
        s.as_slave(I2cOp::Stop);
        assert_ne!(s.sr1 & STOPF, 0);
        assert_eq!(s.sr2 & BUSY, 0);
        s.read(0x14);
        s.write(0x00, s.cr1, !0, 0, &t.clocks, &mut t.sched, 2, &mut t.dev);
        assert_eq!(s.sr1 & STOPF, 0);
    }

    #[test]
    fn a_slave_transmits_until_the_nack() {
        let (mut s, mut t) = (listener(), Rig::new());
        let read = |ack| I2cOp::Read { ack };
        let start = I2cOp::Start {
            addr: 0x42,
            read: true,
        };
        assert_eq!(s.as_slave(start), Some(I2cReply::Ack(true)));
        assert_ne!(s.sr2 & TRA, 0);
        clear_addr(&mut s, &mut t);
        assert_ne!(s.sr1 & TXE, 0);
        assert_eq!(s.as_slave(read(true)), Some(I2cReply::Stretch));
        for b in [0xA5, 0x5A] {
            s.write(0x10, b, 0xFF, 0, &t.clocks, &mut t.sched, 2, &mut t.dev);
        }
        assert_eq!(s.as_slave(read(true)), Some(I2cReply::Byte(0xA5)));
        assert_eq!(s.as_slave(read(false)), Some(I2cReply::Byte(0x5A)));
        assert_eq!(s.sr1 & (AF | TXE), AF);
        assert_eq!(s.as_slave(read(false)), None, "it let go of the bus");
        // Without ACK (before the HAL listens) it does not answer.
        s.cr1 = PE;
        assert_eq!(s.as_slave(start), None);
    }
}
