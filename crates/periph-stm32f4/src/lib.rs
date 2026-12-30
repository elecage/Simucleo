//! STM32F401RE memory map and peripherals.
//!
//! Modelled: flash, SRAM, boot alias, bit-banding, GPIO, EXTI, RCC (clock
//! tree), PWR, FLASH interface, SYSCFG, USART1/2/6, TIM1–5 and TIM9–11,
//! ADC1, I2C1–3 and SPI1–4. Every other peripheral is backed by a
//! register file initialised from ST's SVD, so firmware reads back what it
//! wrote and sees correct reset values; those accesses are counted so the
//! GUI can show which peripheral the firmware relies on that is not
//! simulated yet.

pub mod adc;
pub mod crc;
pub mod dma;
pub mod exti;
pub mod flash;
pub mod gpio;
pub mod i2c;
pub mod i2s;
pub mod iwdg;
pub mod map;
pub mod otg;
pub mod rcc;
pub mod regmap;
pub mod rtc;
pub mod sdio;
pub mod spi;
#[rustfmt::skip]
pub mod svd;
pub mod svd_types;
pub mod sysctl;
pub mod timer;
pub mod usart;
pub mod wire;
pub mod wwdg;

use std::collections::BTreeSet;

use adc::{Adc, AdcAction};
use dma::{Dma, Request};
use exti::Exti;
use flash::{FlashFault, FlashIf};
use gpio::{Gpio, PinDrive, PinEvent};
use i2c::{Contest, I2c, I2cBus, I2cOp, I2cReply};
use iwdg::Iwdg;
use rcc::{Clocks, Rcc, ResetCause};
use regmap::RegisterFile;
use simucleo_core::bus::{AccessSize, Bus, BusError, Memory};
use simucleo_core::cortexm::CortexM;
use simucleo_core::sched::Scheduler;
use simucleo_core::Cycles;
use spi::{Spi, SpiBus};
use sysctl::{Pwr, Syscfg};
use timer::{Timer, TIMERS};
use usart::{TerminalByte, Usart, UsartEventKind};
use wire::{WireEvent, WireSignal};

/// Peripheral events on the virtual clock.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Event {
    Usart {
        idx: u8,
        kind: UsartEventKind,
        gen: u32,
    },
    Timer {
        idx: u8,
        gen: u32,
    },
    Adc {
        gen: u32,
    },
    I2c {
        idx: u8,
        gen: u32,
    },
    Spi {
        idx: u8,
        gen: u32,
    },
    /// An I2S word of the master SPI2 or SPI3 ends.
    I2s {
        idx: u8,
        gen: u32,
    },
    /// An SDIO command or its answer is through; so is a word of data.
    SdioCommand {
        gen: u32,
    },
    SdioData {
        gen: u32,
    },
    /// A USB transaction is through, or a frame.
    Usb {
        gen: u32,
    },
    /// Channels of the USB host told to stop have stopped.
    UsbHalt,
    /// Something in the external circuit changes on its own (a sensor's
    /// reply on a data line).
    Circuit {
        gen: u32,
    },
    /// A flash erase or programming operation ends.
    Flash {
        gen: u32,
    },
    /// The independent watchdog reaches 0.
    Iwdg {
        gen: u32,
    },
    /// The window watchdog reaches 0x40 or 0x3F.
    Wwdg {
        gen: u32,
    },
    /// An RTC alarm or wake-up.
    Rtc {
        gen: u32,
    },
    /// An edge of the clock output MCO1 or MCO2.
    Mco {
        idx: u8,
        gen: u32,
    },
    /// 16 bytes of a memory-to-memory DMA transfer are through.
    Dma {
        idx: u8,
        gen: u32,
    },
}

/// Something the firmware did that would misbehave on real hardware.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum Warning {
    /// Register access while the peripheral's bus clock is off: reads
    /// return 0 and writes are lost, as on the chip.
    ClockDisabled {
        peripheral: &'static str,
        enable_bit: &'static str,
    },
    /// HCLK too fast for the configured flash wait states.
    FlashLatency {
        hclk: u32,
        latency: u32,
        required: u32,
    },
    /// A write to the flash array that did not program it.
    FlashWrite { fault: FlashFault },
    /// A write to the RTC or RCC_BDCR while PWR_CR.DBP protects them.
    BackupLocked,
    /// A clock output (1 = MCO1) too fast for its edges to be shown: the
    /// pin stays low here.
    McoTooFast { output: u8, hz: u32 },
    /// The 48 MHz clock of the SDIO or USB is off (PLL).
    NoPll48 { user: &'static str },
    /// An I2S master without a clock: PLLI2S is off.
    NoI2sClock { unit: u8 },
    /// A synchronous USART that gives a character's last bit no clock
    /// pulse (CR2.LBCL = 0).
    LastBitClock { usart: u8 },
}

/// USART1, USART2 and USART6 by index.
fn usart_number(i: usize) -> u8 {
    [1, 2, 6][i]
}

/// A clock output pin.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Mco {
    /// Periods per core cycle.
    rate: f64,
    /// Someone sees the pin: its edges are run.
    seen: bool,
    level: bool,
    gen: u32,
    /// Where the edges are counted from, and how many there were.
    start: Cycles,
    edges: u64,
}

/// (port, pin, AF) of MCO1, MCO2 and the I2S master clocks.
const MCO_PINS: [(u8, u8, u8); 4] = [(0, 8, 0), (2, 9, 0), (2, 6, 5), (2, 7, 6)];

impl std::fmt::Display for Warning {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Warning::ClockDisabled { peripheral, enable_bit } => {
                write!(f, "{peripheral} was accessed while its clock was off (set {enable_bit} first)")
            }
            Warning::FlashLatency { hclk, latency, required } => write!(
                f,
                "HCLK {:.0} MHz needs {required} flash wait states but FLASH.ACR.LATENCY is {latency}",
                *hclk as f64 / 1e6
            ),
            Warning::McoTooFast { output, hz } => write!(
                f,
                "{}{} runs at {:.1} MHz, too fast to be simulated: choose a prescaler or a slower source",
                if *output < 3 { "MCO" } else { "I2S_MCK" },
                if *output < 3 { *output } else { *output - 1 },
                *hz as f64 / 1e6
            ),
            Warning::NoPll48 { user } => write!(
                f,
                "{user} has no 48 MHz clock: turn the PLL on and set its Q output (RCC_PLLCFGR.PLLQ)"
            ),
            Warning::NoI2sClock { unit } => write!(
                f,
                "I2S{unit} has no clock: turn PLLI2S on (RCC_CR.PLLI2SON) before I2SE"
            ),
            Warning::LastBitClock { usart } => write!(
                f,
                "USART{usart} sends no clock pulse for the last data bit (CR2.LBCL is 0): the device on CK misses a bit of every byte"
            ),
            Warning::BackupLocked => write!(
                f,
                "a write to the backup domain (RTC, RCC_BDCR) did nothing: PWR_CR.DBP is 0 (HAL_PWR_EnableBkUpAccess first)"
            ),
            Warning::FlashWrite { fault } => write!(
                f,
                "a write to flash did nothing: {}",
                match fault {
                    FlashFault::Locked => "FLASH_CR is locked (HAL_FLASH_Unlock first)",
                    FlashFault::Sequence => "FLASH_CR.PG is not set (PGSERR)",
                    FlashFault::Parallelism => "the access size differs from FLASH_CR.PSIZE (PGPERR)",
                    FlashFault::Alignment => "the data crosses a 128-bit row (PGAERR)",
                    FlashFault::Protected => "the sector is write-protected (WRPERR)",
                }
            ),
        }
    }
}

/// A model of what is wired to the chip's pins (see `simucleo-circuit`).
/// The bus calls [`ExternalCircuit::update`] whenever the drive of a pin
/// may have changed, and applies the returned input levels at once, so
/// firmware reading a pin (or an EXTI edge) sees the circuit's response to
/// its own outputs immediately.
pub trait ExternalCircuit {
    /// Pins the circuit observes (port 0 = A, pin).
    fn pins(&self) -> Vec<(u8, u8)>;
    /// Drives of [`ExternalCircuit::pins`] at `time`. Returns the level
    /// each of those pins sees from outside (`None`: nothing drives it) if
    /// that may have changed.
    fn update(&mut self, time: Cycles, drives: &[PinDrive]) -> Option<Vec<Option<bool>>>;
    /// When the circuit next changes by itself (a device driving a line on
    /// its own schedule); the bus calls [`ExternalCircuit::update`] then.
    fn next_event(&self) -> Option<Cycles> {
        None
    }
    /// Voltage the circuit puts on a pin (for the ADC), if it is connected.
    fn voltage(&self, _port: u8, _pin: u8) -> Option<f64> {
        None
    }
    /// Whether a wire joins two pins (an on-chip master and slave talking
    /// to each other over jumpers).
    fn connected(&self, _a: (u8, u8), _b: (u8, u8)) -> bool {
        false
    }
    /// Bring voltages that change by themselves (a turning motor's
    /// back-EMF) up to `time` before the ADC samples a pin.
    fn refresh(&mut self, _time: Cycles) {}
    /// One I2C bus operation at `time` for the devices on the nets of
    /// `scl` and `sda` (port, pin). Default: nobody answers.
    fn i2c(&mut self, _time: Cycles, _scl: (u8, u8), _sda: (u8, u8), op: I2cOp) -> I2cReply {
        i2c::NoDevices.transfer(op)
    }
    /// One SPI byte at `time` on the bus whose SCK and MOSI are those pins;
    /// returns what the selected device puts on `miso` (0xFF: nothing).
    fn spi(
        &mut self,
        _time: Cycles,
        _sck: (u8, u8),
        _mosi: (u8, u8),
        _miso: Option<(u8, u8)>,
        _out: u8,
    ) -> u8 {
        0xFF
    }
    /// The SCK rate (Hz) and mode of the SPI controller on `sck`, given
    /// before each of its bytes.
    fn spi_clock(&mut self, _sck: (u8, u8), _hz: f64, _cpol: bool, _cpha: bool) {}
    /// A command on an SD bus, and the card's answer.
    fn sd_command(
        &mut self,
        _time: Cycles,
        _lines: &sdio::SdLines,
        _index: u8,
        _arg: u32,
    ) -> sdio::SdReply {
        sdio::SdReply::None
    }
    /// See [`sdio::SdBus::read_block`].
    fn sd_read(
        &mut self,
        _time: Cycles,
        _lines: &sdio::SdLines,
        _len: usize,
    ) -> Option<(Vec<u8>, bool, f64)> {
        None
    }
    /// See [`sdio::SdBus::write_block`].
    fn sd_write(
        &mut self,
        _time: Cycles,
        _lines: &sdio::SdLines,
        _data: &[u8],
    ) -> Option<(bool, f64)> {
        None
    }
    /// The next transaction of a USB host our device is plugged into (see
    /// [`otg::UsbBus::host`]).
    fn usb_host(
        &mut self,
        _time: Cycles,
        _lines: simucleo_core::usb::Lines,
        _answer: Option<simucleo_core::usb::Answer>,
    ) -> Option<(f64, simucleo_core::usb::Token)> {
        None
    }
    /// Whether a USB device is plugged into us, and its answers.
    fn usb_device(&mut self, _time: Cycles, _lines: simucleo_core::usb::Lines) -> bool {
        false
    }
    fn usb_token(
        &mut self,
        _time: Cycles,
        _lines: simucleo_core::usb::Lines,
        _token: &simucleo_core::usb::Token,
    ) -> simucleo_core::usb::Answer {
        simucleo_core::usb::Answer::None
    }
    /// The sample (full scale 32 bits) an I2S transmitter put on `sd`.
    fn i2s(&mut self, _time: Cycles, _lines: I2sLines, _sd: (u8, u8), _sample: i32) {}
    /// The sample a device (a microphone) puts on `sd`, if there is one.
    fn i2s_in(&mut self, _time: Cycles, _lines: I2sLines, _sd: (u8, u8)) -> Option<i32> {
        None
    }
    /// One byte of a receive-only master (RXONLY) on `sck`: what the
    /// selected device puts on `miso` (0xFF: nothing).
    fn spi_rx(&mut self, _time: Cycles, _sck: (u8, u8), _miso: Option<(u8, u8)>) -> u8 {
        0xFF
    }
}

/// The clock lines of an I2S bus and the channel being moved.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct I2sLines {
    pub ck: (u8, u8),
    pub ws: (u8, u8),
    pub right: bool,
    /// Frames per second.
    pub rate: f64,
    /// Bit clocks per channel.
    pub bits: u32,
    /// The data begins with the word select's edge (not Philips' format).
    pub early: bool,
}

/// Pins as (port, pin, alternate function).
type I2cPins = &'static [(u8, u8, u8)];

/// An I2C instance and where its signals can go.
struct I2cInfo {
    name: &'static str,
    base: u32,
    irq_ev: u16,
    irq_er: u16,
    /// Bit in RCC.APB1ENR.
    enable_bit: u32,
    enable_name: &'static str,
    scl: I2cPins,
    sda: I2cPins,
}

const I2CS: [I2cInfo; 3] = [
    I2cInfo {
        name: "I2C1",
        base: 0x4000_5400,
        irq_ev: 31,
        irq_er: 32,
        enable_bit: 21,
        enable_name: "RCC.APB1ENR.I2C1EN",
        scl: &[(1, 6, 4), (1, 8, 4)],
        sda: &[(1, 7, 4), (1, 9, 4)],
    },
    I2cInfo {
        name: "I2C2",
        base: 0x4000_5800,
        irq_ev: 33,
        irq_er: 34,
        enable_bit: 22,
        enable_name: "RCC.APB1ENR.I2C2EN",
        scl: &[(1, 10, 4)],
        sda: &[(1, 3, 9), (1, 11, 4)],
    },
    I2cInfo {
        name: "I2C3",
        base: 0x4000_5C00,
        irq_ev: 72,
        irq_er: 73,
        enable_bit: 23,
        enable_name: "RCC.APB1ENR.I2C3EN",
        scl: &[(0, 8, 4)],
        sda: &[(2, 9, 4), (1, 4, 9)],
    },
];

/// The devices an I2C controller reaches through the external circuit.
struct CircuitI2c<'a> {
    circuit: Option<&'a mut Box<dyn ExternalCircuit>>,
    pins: Option<((u8, u8), (u8, u8))>,
    time: Cycles,
    /// Where to log the operations for probes, with the SCL period and
    /// the end of the last one logged.
    log: Option<(&'a mut Vec<WireEvent>, f64, &'a mut f64)>,
    /// A transfer ended: a device may now run by itself (a PWM chip that
    /// was woken), so the circuit's next event has to be asked for again.
    stopped: bool,
    /// The chip's own other controllers on these lines (index, state); put
    /// back after the operation.
    slaves: Vec<(usize, I2c)>,
    /// Those among them that, as masters, sent the same, and the answer.
    same: Vec<(usize, I2cReply)>,
}

/// A step of an I2C controller that may use the bus.
type I2cStep<'a> = &'a mut dyn FnMut(&mut I2c, &Clocks, &mut Scheduler<Event>, &mut dyn I2cBus);

impl I2cBus for CircuitI2c<'_> {
    fn transfer(&mut self, op: I2cOp) -> I2cReply {
        let mut same = Vec::new();
        for (i, c) in self.slaves.iter_mut().filter(|(_, c)| c.master()) {
            // The other master keeps the bus after this one's STOP.
            if op == I2cOp::Stop {
                return I2cReply::Ack(true);
            }
            match c.contend(op) {
                Contest::Wait => return I2cReply::Stretch,
                Contest::Wins => return I2cReply::Lost,
                Contest::Loses => c.lose(),
                Contest::Same => same.push(*i),
            }
        }
        self.stopped |= op == I2cOp::Stop;
        let mut reply = None;
        // A repeated START may leave one of them for another device.
        for (_, s) in self.slaves.iter_mut().filter(|(_, c)| !c.master()) {
            let r = s.as_slave(op);
            reply = reply.or(r);
            if op == I2cOp::Stop {
                s.bus_idle(self.time);
            }
        }
        if reply == Some(I2cReply::Stretch) {
            return I2cReply::Stretch;
        }
        let from_circuit = match (&mut self.circuit, self.pins) {
            (Some(c), Some((scl, sda))) => c.i2c(self.time, scl, sda, op),
            _ => i2c::NoDevices.transfer(op),
        };
        let reply = reply.unwrap_or(from_circuit);
        if let (Some((log, period, last)), Some((scl, sda))) = (&mut self.log, self.pins) {
            let ev = WireEvent::I2c {
                scl,
                sda,
                time: self.time,
                period: *period,
                op,
                reply,
                after: **last,
            };
            **last = ev.end();
            log.push(ev);
        }
        self.same.extend(same.into_iter().map(|i| (i, reply)));
        reply
    }
}

/// An SPI instance and where its signals can go.
struct SpiInfo {
    name: &'static str,
    base: u32,
    irq: u16,
    /// On APB2 (else APB1); the enable bit is in that bus's ENR.
    apb2: bool,
    enable_bit: u32,
    enable_name: &'static str,
    sck: I2cPins,
    miso: I2cPins,
    mosi: I2cPins,
}

const SPIS: [SpiInfo; 6] = [
    SpiInfo {
        name: "SPI1",
        base: 0x4001_3000,
        irq: 35,
        apb2: true,
        enable_bit: 12,
        enable_name: "RCC.APB2ENR.SPI1EN",
        sck: &[(0, 5, 5), (1, 3, 5)],
        miso: &[(0, 6, 5), (1, 4, 5)],
        mosi: &[(0, 7, 5), (1, 5, 5)],
    },
    SpiInfo {
        name: "SPI2",
        base: 0x4000_3800,
        irq: 36,
        apb2: false,
        enable_bit: 14,
        enable_name: "RCC.APB1ENR.SPI2EN",
        sck: &[(1, 10, 5), (1, 13, 5), (2, 7, 5)],
        miso: &[(1, 14, 5), (2, 2, 5)],
        mosi: &[(1, 15, 5), (2, 3, 5)],
    },
    SpiInfo {
        name: "SPI3",
        base: 0x4000_3C00,
        irq: 51,
        apb2: false,
        enable_bit: 15,
        enable_name: "RCC.APB1ENR.SPI3EN",
        sck: &[(1, 3, 6), (2, 10, 6)],
        miso: &[(1, 4, 6), (2, 11, 6)],
        mosi: &[(1, 5, 6), (2, 12, 6)],
    },
    SpiInfo {
        name: "SPI4",
        base: 0x4001_3400,
        irq: 84,
        apb2: true,
        enable_bit: 13,
        enable_name: "RCC.APB2ENR.SPI4EN",
        sck: &[(1, 13, 6)],
        miso: &[(0, 11, 6)],
        mosi: &[(0, 1, 5)],
    },
    // The second data direction of I2S2 and I2S3 (no SPI pins).
    SpiInfo {
        name: "I2S2ext",
        base: 0x4000_3400,
        irq: 36,
        apb2: false,
        enable_bit: 14,
        enable_name: "RCC.APB1ENR.SPI2EN",
        sck: &[],
        miso: &[],
        mosi: &[],
    },
    SpiInfo {
        name: "I2S3ext",
        base: 0x4000_4000,
        irq: 51,
        apb2: false,
        enable_bit: 15,
        enable_name: "RCC.APB1ENR.SPI3EN",
        sck: &[],
        miso: &[],
        mosi: &[],
    },
];

/// The data pins of I2S2ext and I2S3ext.
const I2S_EXT_SD: [I2cPins; 2] = [&[(1, 14, 6), (2, 2, 6)], &[(1, 4, 7), (2, 11, 5)]];

/// The NSS pins of [`SPIS`].
const SPI_NSS: [I2cPins; 6] = [
    &[(0, 4, 5), (0, 15, 5)],
    &[(1, 9, 5), (1, 12, 5)],
    &[(0, 4, 6), (0, 15, 6)],
    &[],
    &[],
    &[],
];

/// SCK, MOSI and (if routed) MISO of an SPI controller.
type SpiPins = ((u8, u8), (u8, u8), Option<(u8, u8)>);

/// SCK and (if routed) MISO of a receive-only SPI master.
type SpiRxPins = ((u8, u8), Option<(u8, u8)>);

/// The devices an SPI controller reaches through the external circuit.
struct CircuitSpi<'a> {
    circuit: Option<&'a mut Box<dyn ExternalCircuit>>,
    pins: Option<SpiPins>,
    /// Receive-only master: SCK and (if routed) MISO, MOSI not needed.
    rx_only: Option<SpiRxPins>,
    /// SCK in Hz, CPOL, CPHA.
    clock: (f64, bool, bool),
    time: Cycles,
    /// Bytes exchanged (MOSI, MISO), logged for probes.
    log: Option<Vec<(u8, u8)>>,
    /// The chip's own selected slaves on this SCK.
    slaves: Vec<SpiSlave>,
}

/// An on-chip SPI slave another SPI of the chip clocks.
struct SpiSlave {
    /// Its index and state, put back after the frame.
    idx: usize,
    spi: Spi,
    /// The master's data output reaches it; its own reaches the master.
    hears: bool,
    talks: bool,
    /// They sample on different clock edges (CPOL, CPHA).
    skewed: bool,
}

impl SpiBus for CircuitSpi<'_> {
    fn exchange(&mut self, out: u8) -> u8 {
        let (hz, cpol, cpha) = self.clock;
        let mut inp = match (&mut self.circuit, self.rx_only, self.pins) {
            (Some(c), Some((sck, miso)), _) => {
                c.spi_clock(sck, hz, cpol, cpha);
                c.spi_rx(self.time, sck, miso)
            }
            (Some(c), None, Some((sck, mosi, miso))) => {
                c.spi_clock(sck, hz, cpol, cpha);
                c.spi(self.time, sck, mosi, miso, out)
            }
            _ => 0xFF,
        };
        for s in &mut self.slaves {
            let sent = s.spi.slave_byte(if s.hears { out } else { 0xFF }, s.skewed);
            if s.talks {
                inp = sent;
            }
        }
        if let Some(log) = &mut self.log {
            log.push((out, inp));
        }
        inp
    }
}

/// USART instances: (name, base, IRQ, on APB2, ENR offset, enable bit).
const USARTS: [(&str, u32, u16, bool, u32, u32, &str); 3] = [
    (
        "USART1",
        map::USART1_BASE,
        37,
        true,
        0x44,
        4,
        "RCC.APB2ENR.USART1EN",
    ),
    (
        "USART2",
        map::USART2_BASE,
        38,
        false,
        0x40,
        17,
        "RCC.APB1ENR.USART2EN",
    ),
    (
        "USART6",
        0x4001_1400,
        71,
        true,
        0x44,
        5,
        "RCC.APB2ENR.USART6EN",
    ),
];

/// The (port, pin) a USART's TX and RX are routed to, if they are.
pub type UsartPins = (Option<(u8, u8)>, Option<(u8, u8)>);

/// Where each USART's TX and RX can go: (USART index, port, pin, AF, TX).
/// USART1 on PA9/PA10 (D8/D2) or PB6/PB7, USART2 on PA2/PA3 (the ST-LINK
/// virtual COM port), USART6 on PA11/PA12 or PC6/PC7.
pub const USART_PINS: [(usize, u8, u8, u8, bool); 10] = [
    (0, 0, 9, 7, true),
    (0, 1, 6, 7, true),
    (0, 0, 10, 7, false),
    (0, 1, 7, 7, false),
    (1, 0, 2, 7, true),
    (1, 0, 3, 7, false),
    (2, 0, 11, 8, true),
    (2, 2, 6, 8, true),
    (2, 0, 12, 8, false),
    (2, 2, 7, 8, false),
];

/// (USART index, port, pin, AF) of the flow control inputs and outputs and
/// of the synchronous clock. (USART6 has no RTS and CTS on this package.)
pub const USART_CTS: [(usize, u8, u8, u8); 2] = [(0, 0, 11, 7), (1, 0, 0, 7)];
pub const USART_RTS: [(usize, u8, u8, u8); 2] = [(0, 0, 12, 7), (1, 0, 1, 7)];
pub const USART_CK: [(usize, u8, u8, u8); 3] = [(0, 0, 8, 7), (1, 0, 4, 7), (2, 2, 8, 8)];

/// SDIO_CK, CMD and D0–D3.
const SDIO_PINS: [I2cPins; 6] = [
    &[(2, 12, 12)],
    &[(3, 2, 12)],
    &[(2, 8, 12)],
    &[(2, 9, 12)],
    &[(2, 10, 12)],
    &[(2, 11, 12)],
];

/// The SMBus alert pins of I2C1–3.
const I2C_SMBA: [(u8, u8, u8); 3] = [(1, 5, 4), (1, 12, 4), (0, 9, 4)];

const GPIO_ENABLE_BITS: [&str; 8] = [
    "RCC.AHB1ENR.GPIOAEN",
    "RCC.AHB1ENR.GPIOBEN",
    "RCC.AHB1ENR.GPIOCEN",
    "RCC.AHB1ENR.GPIODEN",
    "RCC.AHB1ENR.GPIOEEN",
    "",
    "",
    "RCC.AHB1ENR.GPIOHEN",
];

/// The system bus of an STM32F401RE booting from main flash.
pub struct Stm32f401Bus {
    pub flash: Memory,
    pub sram: Memory,
    /// OTP area and production values (unique ID, ADC calibration).
    factory: Memory,
    /// GPIOA..GPIOH (F and G do not exist on this part).
    pub gpio: [Gpio; 8],
    /// Pin level changes, oldest first. The owner drains it.
    pub pin_events: Vec<PinEvent>,
    /// Pin *level* changes (as IDR sees them, inputs included) of the pins
    /// in `probe_mask` (bit n of entry p = pin n of port p), for probes.
    /// The owner drains it.
    pub level_events: Vec<PinEvent>,
    pub probe_mask: [u16; 8],
    /// Bytes USART, I2C and SPI moved on probed pins, to draw them bit by
    /// bit (see [`wire`]). The owner drains it with
    /// [`Stm32f401Bus::take_wire_events`].
    pub wire_events: Vec<WireEvent>,
    /// End of the last I2C operation logged, per controller.
    i2c_wire_end: [f64; 3],
    /// An SRAM word whose writes are logged in `watch_log` as (time, new
    /// value), e.g. the RTOS's current-task pointer to record context
    /// switches. The owner drains the log.
    pub watch: Option<u32>,
    pub watch_log: Vec<(Cycles, u32)>,
    pub rcc: Rcc,
    pub pwr: Pwr,
    pub flash_if: FlashIf,
    pub iwdg: Iwdg,
    pub wwdg: wwdg::Wwdg,
    pub crc: crc::Crc,
    pub rtc: rtc::Rtc,
    /// The RTC's EXTI lines (17, 21, 22) as last passed on.
    rtc_lines: [bool; 3],
    /// Stop mode: the clocks of the core, the timers and the ADC are off.
    pub stopped: bool,
    /// Standby mode; and what ends it has come.
    pub standby: bool,
    standby_wake: bool,
    /// A reset the chip asked for itself (the watchdog), for the owner to
    /// carry out; see [`Stm32f401Bus::take_reset_request`].
    pub reset_request: Option<ResetCause>,
    /// USART1, USART2 (ST-LINK virtual COM port), USART6.
    pub usart: [Usart; 3],
    pub exti: Exti,
    pub syscfg: Syscfg,
    pub adc: Adc,
    /// I2C1, I2C2, I2C3.
    pub i2c: [I2c; 3],
    pub sdio: sdio::Sdio,
    pub usb: otg::Otg,
    /// SPI1, SPI2, SPI3, SPI4.
    pub spi: [Spi; 6],
    /// DMA1, DMA2.
    pub dma: [Dma; 2],
    /// A DMA transfer is being made (its register accesses must not start
    /// another round).
    dma_busy: bool,
    mco: [Mco; 4],
    /// Exact end of the word I2S2 and I2S3 clock out as masters.
    i2s_time: [f64; 2],
    /// The first word of the channel each I2S block sends, and the sample
    /// a device sent it.
    i2s_first: [u16; 6],
    i2s_heard: [i32; 6],
    /// SPIs whose NSS output is high for a moment (TI format).
    nss_pulse: u8,
    /// The RTS and CK levels last put on the pins.
    usart_lines: [(Option<bool>, Option<bool>); 3],
    /// Bits a synchronous USART has clocked out short of a byte, and how
    /// many.
    usart_bits: [(u32, u32); 3],
    /// TIM1, TIM2, TIM3, TIM4, TIM5, TIM9, TIM10, TIM11.
    pub timers: [Timer; 8],
    /// Firmware read a register whose value changes with time alone (a
    /// running timer's CNT or SR); reported to the CPU's loop elision.
    time_read: bool,
    /// Pin levels last reported to EXTI, per port.
    levels: [u16; 8],
    /// The external circuit, if one is attached.
    circuit: Option<Box<dyn ExternalCircuit>>,
    /// Pins the circuit currently drives from outside.
    circuit_pins: Vec<(u8, u8)>,
    /// Generation of the circuit's own scheduled event.
    circuit_gen: u32,
    /// Unmodelled peripherals.
    pub regs: RegisterFile,
    pub warnings: BTreeSet<Warning>,
    sched: Scheduler<Event>,
    now: Cycles,
    clocks: Clocks,
    clock_changed: bool,
    /// Earliest event the machine knows about (see `Bus::poll`).
    known_deadline: Option<Cycles>,
}

impl Default for Stm32f401Bus {
    fn default() -> Self {
        Self::new()
    }
}

impl Stm32f401Bus {
    pub fn new() -> Self {
        let rcc = Rcc::new(ResetCause::PowerOn);
        let clocks = rcc.clocks();
        let mut bus = Self {
            flash: erased_flash(),
            sram: Memory::new(map::SRAM_BASE, map::SRAM_SIZE, true),
            factory: factory_values(),
            gpio: std::array::from_fn(|i| Gpio::new(i as u8)),
            pin_events: Vec::new(),
            level_events: Vec::new(),
            probe_mask: [0; 8],
            wire_events: Vec::new(),
            i2c_wire_end: [0.0; 3],
            watch: None,
            watch_log: Vec::new(),
            rcc,
            pwr: Pwr::default(),
            flash_if: FlashIf::default(),
            iwdg: Iwdg::default(),
            wwdg: Default::default(),
            crc: Default::default(),
            rtc: Default::default(),
            rtc_lines: [false; 3],
            stopped: false,
            standby: false,
            standby_wake: false,
            reset_request: None,
            usart: USARTS.map(|(name, _, irq, apb2, ..)| Usart::new(name, irq, apb2)),
            exti: Exti::default(),
            syscfg: Syscfg::default(),
            adc: Adc::default(),
            i2c: I2CS.map(|c| I2c::new(c.name, c.irq_ev, c.irq_er)),
            sdio: Default::default(),
            usb: otg::Otg::new(),
            spi: SPIS.map(|c| Spi::new(c.name, c.irq)),
            dma: [Dma::new(0), Dma::new(1)],
            dma_busy: false,
            mco: Default::default(),
            i2s_time: [0.0; 2],
            i2s_first: [0; 6],
            i2s_heard: [0; 6],
            nss_pulse: 0,
            usart_lines: Default::default(),
            usart_bits: Default::default(),
            timers: TIMERS.map(Timer::new),
            time_read: false,
            levels: [0; 8],
            circuit: None,
            circuit_pins: Vec::new(),
            circuit_gen: 0,
            regs: RegisterFile::default(),
            warnings: BTreeSet::new(),
            sched: Scheduler::new(),
            now: 0,
            clocks,
            clock_changed: false,
            known_deadline: None,
        };
        bus.retime_timers();
        bus.update_timer_gates();
        bus.update_adc_gate();
        bus.sync_levels();
        bus
    }

    /// Freeze or resume timers whose RCC enable bit changed.
    fn update_timer_gates(&mut self) {
        let now = self.now;
        for (i, t) in TIMERS.iter().enumerate() {
            let gated = self.stopped || !self.rcc.clock_enabled(timer_enr(i), t.enable_bit);
            if self.timers[i].gated != gated {
                // Bring the counter to now under the old state; while gated
                // `sync` only moves the reference, so it resumes in phase.
                self.timers[i].sync(now);
                self.timers[i].gated = gated;
                self.reschedule_timer(i);
            }
        }
    }

    /// Pause the ADC while its bus clock is off: the conversion in progress
    /// is dropped from the schedule and starts over when the clock returns.
    fn update_adc_gate(&mut self) {
        let gated = self.stopped || !self.rcc.clock_enabled(0x44, 8);
        if self.adc.gated == gated {
            return;
        }
        self.adc.gated = gated;
        if gated {
            self.adc.gen = self.adc.gen.wrapping_add(1);
        } else if self.adc.converting.is_some() {
            let (now, clocks) = (self.now, self.clocks);
            self.adc.begin(now, &clocks, &mut self.sched);
        }
    }

    /// Give every timer the current HCLK / TIMxCLK relation.
    fn retime_timers(&mut self) {
        let (c, now) = (self.clocks, self.now);
        for t in &mut self.timers {
            let timclk = if t.info.apb2 { c.tim_apb2 } else { c.tim_apb1 };
            t.set_clock(c.hclk, timclk, now);
        }
        for i in 0..self.timers.len() {
            self.reschedule_timer(i);
        }
    }

    fn reschedule_timer(&mut self, i: usize) {
        let t = &mut self.timers[i];
        t.gen = t.gen.wrapping_add(1);
        if let Some(at) = t.next_event() {
            let gen = t.gen;
            self.sched
                .schedule_at(at, Event::Timer { idx: i as u8, gen });
        }
    }

    /// A timer's state changed at `time`: update its pins and its schedule.
    fn timer_changed(&mut self, i: usize, time: Cycles) {
        self.timers[i].refreshed(time);
        self.pass_trgo(i, time);
        self.apply_af(time);
        self.reschedule_timer(i);
    }

    /// The source `from` of ADC triggers changed level (`rising`) at `time`.
    fn adc_trigger(&mut self, from: adc::Trigger, rising: bool, time: Cycles) {
        let injected = self.adc.injected_trigger() == Some(from) && self.adc.injected_edge(rising);
        let regular = self.adc.trigger() == Some(from) && self.adc.trigger_edge(rising);
        if injected || regular {
            let clocks = self.clocks;
            self.adc.begin(time, &clocks, &mut self.sched);
        }
    }

    /// Pass what happened on a timer's TRGO on to the timers it triggers
    /// and to the ADC.
    fn pass_trgo(&mut self, i: usize, time: Cycles) {
        for ch in 0..4 {
            if let Some(level) = self.timers[i].take_cc(ch) {
                self.adc_trigger(adc::Trigger::Compare(i, ch), level, time);
            }
        }
        let Some((pulses, level)) = self.timers[i].take_trgo() else {
            return;
        };
        let from = adc::Trigger::Trgo(i);
        if pulses > 0 {
            // A pulse has both edges: the second finds the ADC busy.
            self.adc_trigger(from, true, time);
            self.adc_trigger(from, false, time);
        }
        if let Some(level) = level {
            self.adc_trigger(from, level, time);
        }
        for j in 0..self.timers.len() {
            if self.timer_master(j) == Some(i) {
                self.timers[j].itr_edge(pulses, level, time);
                self.reschedule_timer(j);
            }
        }
    }

    /// The timer whose TRGO triggers timer `i`, if any.
    fn timer_master(&self, i: usize) -> Option<usize> {
        timer::itr_source(i, self.timers[i].itr()?)
    }

    /// Tell the timers who listens to their TRGO and compare outputs (a
    /// slave controller or the ADC was set up anew).
    fn update_timer_links(&mut self) {
        let masters: [Option<usize>; 8] = std::array::from_fn(|i| self.timer_master(i));
        let adc = [self.adc.trigger(), self.adc.injected_trigger()];
        for i in 0..self.timers.len() {
            let trgo = masters.contains(&Some(i)) || adc.contains(&Some(adc::Trigger::Trgo(i)));
            let cc = [0, 1, 2, 3].map(|ch| adc.contains(&Some(adc::Trigger::Compare(i, ch))));
            let changed = self.timers[i].listen_trgo(trgo);
            if self.timers[i].listen_cc(cc) || changed {
                self.reschedule_timer(i);
            }
        }
    }

    /// The levels on the inputs of the timers that listen to them, for a
    /// routing that changed without an edge.
    fn update_trigger_levels(&mut self, time: Cycles) {
        for i in 0..self.timers.len() {
            if !self.timers[i].has_inputs() {
                continue;
            }
            let high = |port: u8, pin: u8, af: u8| {
                let g = &self.gpio[port as usize];
                g.mode(pin) == gpio::PinMode::Alternate && g.af(pin) == af && g.level(pin)
            };
            let pins = [0, 1, 2, 3].map(|n| {
                timer::PIN_MAP
                    .iter()
                    .any(|&(p, pin, af, t, ch)| (t as usize, ch) == (i, n) && high(p, pin, af))
            });
            let etr = timer::ETR_PINS
                .iter()
                .any(|&(p, pin, af, t)| t as usize == i && high(p, pin, af));
            let itr = self.timer_master(i).is_some_and(|m| self.timers[m].trgo());
            if self.timers[i].set_trigger_levels(pins, etr, itr, time) {
                self.reschedule_timer(i);
            }
        }
    }

    /// Drive alternate-function pins from the peripheral outputs selected
    /// on them (timer channels).
    fn apply_af(&mut self, time: Cycles) {
        let mut want = [(0u16, 0u16); 8]; // (driven, level) per port
        for &(port, pin, af, ti, ch) in timer::PIN_MAP {
            let g = &self.gpio[port as usize];
            if g.mode(pin) != gpio::PinMode::Alternate || g.af(pin) != af {
                continue;
            }
            if let Some(level) = self.timers[ti as usize].output(ch as usize) {
                want[port as usize].0 |= 1 << pin;
                if level {
                    want[port as usize].1 |= 1 << pin;
                }
            }
        }
        // TIM1 complementary outputs.
        for &(port, pin, af, ch) in timer::PIN_MAP_N {
            let g = &self.gpio[port as usize];
            if g.mode(pin) != gpio::PinMode::Alternate || g.af(pin) != af {
                continue;
            }
            if let Some(level) = self.timers[0].output_n(ch as usize) {
                want[port as usize].0 |= 1 << pin;
                if level {
                    want[port as usize].1 |= 1 << pin;
                }
            }
        }
        // RTS outputs and the idle synchronous clocks.
        let rts = USART_RTS.map(|p| (p, self.usart[p.0].rts()));
        let ck = USART_CK.map(|p| (p, self.usart[p.0].ck()));
        for ((_, port, pin, af), level) in rts.into_iter().chain(ck) {
            let g = &self.gpio[port as usize];
            if let (Some(level), true) = (level, g.mode(pin) == gpio::PinMode::Alternate) {
                if g.af(pin) == af {
                    want[port as usize].0 |= 1 << pin;
                    want[port as usize].1 |= (level as u16) << pin;
                }
            }
        }
        // The SDIO's idle lines are high (its clock is not).
        for (i, pins) in SDIO_PINS.iter().enumerate() {
            if let (3, Some((port, pin))) = (self.sdio.power & 3, self.routed(pins)) {
                want[port as usize].0 |= 1 << pin;
                want[port as usize].1 |= ((i > 0) as u16) << pin;
            }
        }
        // The USB's idle state at full speed: D+ pulled up, D− low.
        if self.usb_lines().is_some() {
            want[0].0 |= 3 << 11;
            want[0].1 |= (self.usb.attached() as u16) << 12;
        }
        for (i, &(port, pin, _)) in I2C_SMBA.iter().enumerate() {
            if let (Some(level), true) = (
                self.i2c[i].alert_line(),
                self.routed(&I2C_SMBA[i..=i]).is_some(),
            ) {
                want[port as usize].0 |= 1 << pin;
                want[port as usize].1 |= (level as u16) << pin;
            }
        }
        // NSS held low by an enabled SPI master (SSOE).
        for (i, pins) in SPI_NSS.iter().enumerate() {
            if self.spi[i].drives_nss() {
                if let Some((port, pin)) = self.routed(pins) {
                    want[port as usize].0 |= 1 << pin;
                    want[port as usize].1 |= ((self.nss_pulse >> i & 1) as u16) << pin;
                }
            }
        }
        for (m, (port, pin, af)) in self.mco.iter().zip(MCO_PINS) {
            let g = &self.gpio[port as usize];
            if g.mode(pin) == gpio::PinMode::Alternate && g.af(pin) == af {
                want[port as usize].0 |= 1 << pin;
                want[port as usize].1 |= (m.level as u16) << pin;
            }
        }
        for (port, (driven, out)) in want.into_iter().enumerate() {
            let g = &self.gpio[port];
            if g.af_driven == driven && g.af_out & driven == out {
                continue;
            }
            let before: Vec<_> = (0..16).map(|p| g.driven(p)).collect();
            let g = &mut self.gpio[port];
            g.af_driven = driven;
            g.af_out = out;
            for (pin, old) in before.into_iter().enumerate() {
                let new = self.gpio[port].driven(pin as u8);
                if new != old {
                    self.pin_events.push(PinEvent {
                        time,
                        port: port as u8,
                        pin: pin as u8,
                        level: new,
                    });
                }
            }
            self.refresh_port(port, time);
        }
        self.update_break_input(time);
        self.update_trigger_levels(time);
        self.update_cts(time);
        self.circuit_update(time);
    }

    /// The levels on the USARTs' CTS pins (a pin not routed there reads
    /// low: free to send).
    fn update_cts(&mut self, time: Cycles) {
        for (i, port, pin, af) in USART_CTS {
            let g = &self.gpio[port as usize];
            let high = g.mode(pin) == gpio::PinMode::Alternate && g.af(pin) == af && g.level(pin);
            let clocks = self.clocks;
            self.usart[i].cts_edge(i as u8, high, time, &clocks, &mut self.sched);
        }
    }

    /// After a USART did something: pass what it sent on to the receivers
    /// on its line, and let RTS and CK follow.
    fn usart_after(&mut self, i: usize, time: Cycles) {
        let (mut sent, sync, started) = self.usart[i].take_sent();
        if sync.is_some() {
            sent = None; // clocked data, not a character for a receiver
        }
        if sent.is_some() || started.is_some() {
            let peers = self.usart_listeners(i);
            let clocks = self.clocks;
            for j in (0..3).filter(|&j| peers[j]) {
                if let Some(f) = &sent {
                    let nack = self.usart[j].receive(j as u8, f, time, &clocks, &mut self.sched);
                    if nack && j != i {
                        self.usart[i].refused();
                    }
                    self.usart_outputs(j, time);
                }
                if let Some(end) = started {
                    self.usart[j].line_busy(end);
                }
            }
        }
        if let Some(s) = sync {
            self.usart_sync(i, s, time);
        }
        self.usart_outputs(i, time);
    }

    fn usart_outputs(&mut self, i: usize, time: Cycles) {
        let now = (self.usart[i].rts(), self.usart[i].ck());
        if now != self.usart_lines[i] {
            self.usart_lines[i] = now;
            self.apply_af(time);
        }
    }

    /// The USARTs whose receiver is on the line USART `i` transmits on.
    fn usart_listeners(&self, i: usize) -> [bool; 3] {
        let input = |j: usize| {
            let (tx, rx) = self.usart_pins(j);
            if self.usart[j].one_wire() {
                tx
            } else {
                rx
            }
        };
        let mut out = [false; 3];
        let Some(tx) = self.usart_pins(i).0 else {
            return out;
        };
        for (j, hears) in out.iter_mut().enumerate() {
            *hears = self.usart[j].receiving()
                && input(j).is_some_and(|p| {
                    p == tx || self.circuit.as_ref().is_some_and(|c| c.connected(tx, p))
                });
        }
        out
    }

    /// A synchronous character: a byte to the devices on CK, least
    /// significant bit first.
    fn usart_sync(&mut self, i: usize, s: usart::SyncFrame, time: Cycles) {
        let (tx, rx) = self.usart_pins(i);
        let (_, port, pin, af) = USART_CK[i];
        let g = &self.gpio[port as usize];
        if g.mode(pin) != gpio::PinMode::Alternate || g.af(pin) != af {
            return;
        }
        if s.clocked < s.data_bits {
            self.warnings.insert(Warning::LastBitClock {
                usart: usart_number(i),
            });
        }
        let ck = (port, pin);
        let hz = self.usart_baud(i).unwrap_or(0.0);
        // Only whole bytes reach the devices.
        let (bits, held) = &mut self.usart_bits[i];
        *bits |= (s.data as u32 & ((1 << s.clocked) - 1)) << *held;
        *held += s.clocked;
        let mut data = u16::MAX;
        while self.usart_bits[i].1 >= 8 {
            let out = (self.usart_bits[i].0 as u8).reverse_bits();
            self.usart_bits[i].0 >>= 8;
            self.usart_bits[i].1 -= 8;
            let inp = match (&mut self.circuit, tx) {
                (Some(c), Some(tx)) => {
                    c.spi_clock(ck, hz, s.cpol, s.cpha);
                    c.spi(time, ck, tx, rx, out)
                }
                _ => 0xFF,
            };
            data = 0x100 | inp.reverse_bits() as u16;
            if self.probed(ck) {
                let bit = self.clocks.hclk as f64 / hz.max(1.0);
                let end = time.saturating_sub(bit as Cycles);
                self.wire_events.push(WireEvent::Spi {
                    sck: ck,
                    mosi: None,
                    miso: None,
                    start: end.saturating_sub((8.0 * bit) as Cycles),
                    end,
                    cpol: s.cpol,
                    cpha: s.cpha,
                    bytes: vec![(out, inp)],
                });
            }
        }
        if rx.is_some() {
            self.usart[i].receive_sync(data & ((1 << s.data_bits) - 1));
        }
    }

    /// The clock outputs' source, pin or audience may have changed.
    fn update_mco(&mut self) {
        for (i, (port, pin, af)) in MCO_PINS.into_iter().enumerate() {
            let g = &self.gpio[port as usize];
            let routed = g.mode(pin) == gpio::PinMode::Alternate && g.af(pin) == af;
            let seen =
                routed && (self.probed((port, pin)) || self.circuit_pins.contains(&(port, pin)));
            let hz = if routed && !self.stopped {
                if i < 2 {
                    self.rcc.mco_hz(i)
                } else {
                    self.spi[i - 1].i2s_mck_hz(self.rcc.i2s_hz())
                }
            } else {
                0.0
            };
            let hclk = self.clocks.hclk as f64;
            let slow = hz * 4.0 <= hclk;
            if seen && !slow {
                self.warnings.insert(Warning::McoTooFast {
                    output: i as u8 + 1,
                    hz: hz as u32,
                });
            }
            let run = seen && slow && hz > 0.0;
            let m = &mut self.mco[i];
            let rate = if run { hz / hclk } else { 0.0 };
            if m.rate == rate && m.seen == run {
                continue;
            }
            *m = Mco {
                rate,
                seen: run,
                level: m.level && run,
                gen: m.gen.wrapping_add(1),
                start: self.now,
                edges: 0,
            };
            self.schedule_mco(i);
            self.apply_af(self.now);
        }
    }

    fn schedule_mco(&mut self, i: usize) {
        let m = &self.mco[i];
        if m.seen {
            let after = (m.edges + 1) as f64 / (2.0 * m.rate);
            let (at, gen) = (m.start + after.round() as Cycles, m.gen);
            self.sched.schedule_at(at, Event::Mco { idx: i as u8, gen });
        }
    }

    fn mco_edge(&mut self, i: usize, at: Cycles) {
        let m = &mut self.mco[i];
        m.level = !m.level;
        m.edges += 1;
        let level = m.level;
        self.schedule_mco(i);
        // (Shorter than `apply_af`, which looks at every output.)
        let (port, pin, _) = MCO_PINS[i];
        let g = &mut self.gpio[port as usize];
        g.af_out = g.af_out & !(1 << pin) | (level as u16) << pin;
        let level = g.driven(pin);
        self.pin_events.push(PinEvent {
            time: at,
            port,
            pin,
            level,
        });
        self.refresh_port(port as usize, at);
        self.circuit_update(at);
    }

    /// TIM1's break input follows its pin (PA6 or PB12 in AF1).
    fn update_break_input(&mut self, time: Cycles) {
        let pin = timer::BKIN_PINS.iter().find(|&&(port, pin, af)| {
            let g = &self.gpio[port as usize];
            g.mode(pin) == gpio::PinMode::Alternate && g.af(pin) == af
        });
        let (routed, level) = match pin {
            Some(&(port, pin, _)) => (true, self.gpio[port as usize].level(pin)),
            None => (false, false),
        };
        if self.timers[0].set_break_input(routed, level, time) {
            self.timer_changed(0, time);
        }
    }

    /// Take the current pin levels as the reference for edge detection.
    fn sync_levels(&mut self) {
        for (l, g) in self.levels.iter_mut().zip(&self.gpio) {
            *l = g.levels();
        }
    }

    /// Port selected for EXTI line `line` in SYSCFG_EXTICRx (0 = A).
    fn exti_source(&self, line: u8) -> usize {
        self.syscfg.exti_port(line)
    }

    /// Re-read the levels of a port's pins and report edges to EXTI.
    fn refresh_port(&mut self, port: usize, time: Cycles) {
        let new = self.gpio[port].levels();
        let changed = new ^ self.levels[port];
        self.levels[port] = new;
        if changed == 0 {
            return;
        }
        let probed = changed & self.probe_mask[port];
        if probed != 0 {
            for pin in (0..16u8).filter(|p| probed & (1 << p) != 0) {
                self.level_events.push(PinEvent {
                    time,
                    port: port as u8,
                    pin,
                    level: Some(new & (1 << pin) != 0),
                });
            }
        }
        for line in (0..16u8).filter(|l| changed & (1 << l) != 0) {
            if self.exti_source(line) == port {
                let raised = self.exti.edge(line, new & (1 << line) != 0);
                if raised {
                    self.adc_trigger(adc::Trigger::Exti(line), true, time);
                    self.adc_trigger(adc::Trigger::Exti(line), false, time);
                }
            }
        }
        if port == 2 && changed & 1 << 13 != 0 {
            self.rtc.pin_edge(new & 1 << 13 != 0, time);
            self.update_rtc(time);
        }
        if port == 1 && changed & new & 1 << 15 != 0 && self.routed(&[(1, 15, 0)]).is_some() {
            self.rtc.reference_edge(time);
            self.update_rtc(time);
        }
        if self.standby && port == 0 && changed & new & 1 != 0 && self.pwr.csr & 1 << 8 != 0 {
            self.standby_wake = true; // WKUP
        }
        // Timer inputs (input capture, slave trigger) on alternate-function pins.
        for &(p, pin, af, ti, ch) in timer::PIN_MAP {
            if p as usize != port || changed & (1 << pin) == 0 {
                continue;
            }
            let g = &self.gpio[port];
            if g.mode(pin) != gpio::PinMode::Alternate || g.af(pin) != af {
                continue;
            }
            if !self.timers[ti as usize].uses_pin(ch as usize) {
                continue;
            }
            // The other input of the TI1/TI2 pair (encoder mode).
            let pair = timer::PIN_MAP.iter().any(|&(op, opin, oaf, oti, och)| {
                oti == ti
                    && och == ch ^ 1
                    && self.gpio[op as usize].mode(opin) == gpio::PinMode::Alternate
                    && self.gpio[op as usize].af(opin) == oaf
            });
            self.timers[ti as usize].input_edge(ch as usize, new & (1 << pin) != 0, time, pair);
            self.reschedule_timer(ti as usize);
        }
        if port == 0 && changed & (1 << 0 | 1 << 11) != 0 {
            self.update_cts(time);
        }
        for i in 0..I2C_SMBA.len() {
            let (p, pin, _) = I2C_SMBA[i];
            if p as usize == port
                && changed & 1 << pin != 0
                && !self.gpio[port].level(pin)
                && self.routed(&I2C_SMBA[i..=i]).is_some()
            {
                self.i2c[i].alerted();
            }
        }
        for &(p, pin, af, ti) in timer::ETR_PINS {
            let g = &self.gpio[port];
            if p as usize == port
                && changed & (1 << pin) != 0
                && self.timers[ti as usize].uses_etr()
                && g.mode(pin) == gpio::PinMode::Alternate
                && g.af(pin) == af
            {
                self.timers[ti as usize].etr_edge(new & (1 << pin) != 0, time);
                self.reschedule_timer(ti as usize);
            }
        }
        if timer::BKIN_PINS
            .iter()
            .any(|&(p, pin, _)| p as usize == port && changed & (1 << pin) != 0)
        {
            self.update_break_input(time);
        }
    }

    /// Attach (or with `None` detach) the external circuit and let it see
    /// the present pin drives.
    pub fn set_circuit(&mut self, circuit: Option<Box<dyn ExternalCircuit>>) {
        self.circuit = circuit;
        self.circuit_changed();
    }

    /// The circuit's topology changed (or a switch moved): re-read its pin
    /// list, release pins it no longer watches, and update it.
    pub fn circuit_changed(&mut self) {
        let pins = self.circuit.as_ref().map(|c| c.pins()).unwrap_or_default();
        for (port, pin) in std::mem::take(&mut self.circuit_pins) {
            if !pins.contains(&(port, pin)) {
                self.set_external(port as usize, pin, None);
            }
        }
        self.circuit_pins = pins;
        self.update_mco();
        self.circuit_update_forced(self.now);
    }

    fn circuit_update(&mut self, time: Cycles) {
        if self.circuit.is_some() {
            self.circuit_update_forced(time);
        }
    }

    fn circuit_update_forced(&mut self, time: Cycles) {
        let Some(mut c) = self.circuit.take() else {
            return;
        };
        let drives: Vec<PinDrive> = self
            .circuit_pins
            .iter()
            .map(|&(port, pin)| self.gpio[port as usize].drive(pin))
            .collect();
        let levels = c.update(time, &drives);
        // The circuit's own next change.
        self.circuit_gen = self.circuit_gen.wrapping_add(1);
        if let Some(at) = c.next_event() {
            let gen = self.circuit_gen;
            self.sched.schedule_at(at.max(time), Event::Circuit { gen });
        }
        self.circuit = Some(c);
        if let Some(levels) = levels {
            let pins = self.circuit_pins.clone();
            for (&(port, pin), level) in pins.iter().zip(levels) {
                self.set_external_at(port as usize, pin, level, time);
            }
        }
        self.update_usb(time);
    }

    /// The chip's own other I2C controllers wired to the lines `pins` of
    /// master `m`, when those are pulled up.
    fn i2c_slaves(&self, m: usize, pins: Option<((u8, u8), (u8, u8))>) -> Vec<(usize, I2c)> {
        let listening = |i: &usize| *i != m && self.i2c[*i].cr1 & 1 != 0;
        if !(0..I2CS.len()).any(|i| listening(&i)) {
            return Vec::new();
        }
        let (Some(c), Some((scl, sda))) = (&self.circuit, pins) else {
            return Vec::new();
        };
        let high = |(port, pin)| c.voltage(port, pin).is_some_and(|v| v >= 0.7 * 3.3);
        if !high(scl) || !high(sda) {
            return Vec::new();
        }
        (0..I2CS.len())
            .filter(listening)
            .filter(|&i| {
                self.i2c_pins(i)
                    .is_some_and(|(cl, da)| c.connected(scl, cl) && c.connected(sda, da))
            })
            .map(|i| (i, self.i2c[i].clone()))
            .collect()
    }

    /// Whether another controller of the chip is master on the lines of
    /// `i` (since long enough for `i` to have noticed its START).
    fn i2c_blocked(&self, i: usize) -> bool {
        !self.i2c[i].master()
            && self.i2c.iter().any(|c| c.master())
            && self.i2c_slaves(i, self.i2c_pins(i)).iter().any(|(_, c)| {
                let half_bit = c.byte_cycles(&self.clocks) / 18;
                c.master() && self.now > c.started + half_bit
            })
    }

    /// Run a step of I2C `i` that may use the bus.
    fn with_i2c(&mut self, i: usize, now: Cycles, step: I2cStep) {
        let (clocks, pins) = (self.clocks, self.i2c_pins(i));
        let period = self.i2c_log_period(i, pins);
        let mut bus = CircuitI2c {
            slaves: self.i2c_slaves(i, pins),
            circuit: self.circuit.as_mut(),
            pins,
            time: now,
            log: period.map(|p| (&mut self.wire_events, p, &mut self.i2c_wire_end[i])),
            stopped: false,
            same: Vec::new(),
        };
        step(&mut self.i2c[i], &clocks, &mut self.sched, &mut bus);
        let (stopped, slaves, same) = (bus.stopped, bus.slaves, bus.same);
        for (j, c) in slaves {
            self.i2c[j] = c;
        }
        if stopped {
            self.circuit_update(now);
        }
        // A master that sent the same bits got the same answer.
        for (j, reply) in same {
            let mut echo = i2c::Echo { reply, stop: false };
            self.i2c[j].event(now, &clocks, &mut self.sched, j as u8, &mut echo);
            if echo.stop {
                self.with_i2c(j, now, &mut |_, _, _, bus| {
                    bus.transfer(I2cOp::Stop);
                });
            }
        }
    }

    /// The SCL and SDA pins an I2C controller is routed to (GPIO in
    /// alternate-function mode with the right AF), if both are.
    fn i2c_pins(&self, i: usize) -> Option<((u8, u8), (u8, u8))> {
        let routed = |pins: I2cPins| {
            pins.iter()
                .find(|&&(port, pin, af)| {
                    let g = &self.gpio[port as usize];
                    g.mode(pin) == gpio::PinMode::Alternate && g.af(pin) == af
                })
                .map(|&(port, pin, _)| (port, pin))
        };
        Some((routed(I2CS[i].scl)?, routed(I2CS[i].sda)?))
    }

    /// The TX and RX pins USART `i` (0 = USART1, 1 = USART2, 2 = USART6) is
    /// routed to: GPIOs in alternate-function mode with its AF.
    pub fn usart_pins(&self, i: usize) -> UsartPins {
        let routed = |tx: bool| {
            USART_PINS
                .iter()
                .find(|&&(u, port, pin, af, t)| {
                    let g = &self.gpio[port as usize];
                    u == i && t == tx && g.mode(pin) == gpio::PinMode::Alternate && g.af(pin) == af
                })
                .map(|&(_, port, pin, ..)| (port, pin))
        };
        (routed(true), routed(false))
    }

    /// Baud rate USART `i` is configured for with the present clocks.
    pub fn usart_baud(&self, i: usize) -> Option<f64> {
        self.usart[i].baud(&self.clocks)
    }

    /// Whether a probe watches the pin.
    fn probed(&self, (port, pin): (u8, u8)) -> bool {
        self.probe_mask[port as usize] & (1 << pin) != 0
    }

    /// The SCL period (core cycles) to log I2C `i`'s operations with, when
    /// a probe watches its pins.
    fn i2c_log_period(&self, i: usize, pins: Option<((u8, u8), (u8, u8))>) -> Option<f64> {
        let (scl, sda) = pins?;
        (self.probed(scl) || self.probed(sda))
            .then(|| self.i2c[i].byte_cycles(&self.clocks) as f64 / 9.0)
    }

    /// Let each USART log its frames when a probe watches one of the pins
    /// its TX or RX can be routed to (call after changing `probe_mask`; the
    /// routing is looked up when the frames are taken).
    pub fn sync_wire_logging(&mut self) {
        self.update_mco();
        for i in 0..self.usart.len() {
            let on = USART_PINS
                .iter()
                .any(|&(u, port, pin, ..)| u == i && self.probed((port, pin)));
            self.usart[i].wire_log = on;
            if !on {
                self.usart[i].wire.clear();
            }
        }
    }

    /// The byte-level transfers logged since the last call (see [`wire`]).
    pub fn take_wire_events(&mut self) -> Vec<WireEvent> {
        let mut out = std::mem::take(&mut self.wire_events);
        for i in 0..self.usart.len() {
            if self.usart[i].wire.is_empty() {
                continue;
            }
            let (tx, rx) = self.usart_pins(i);
            for f in std::mem::take(&mut self.usart[i].wire) {
                let Some(pin) = (if f.tx { tx } else { rx }) else {
                    continue;
                };
                out.push(WireEvent::Uart {
                    pin,
                    tx: f.tx,
                    start: f.start,
                    bit: f.bit,
                    data: f.data,
                    data_bits: f.data_bits,
                    parity: f.parity,
                    stop_halves: f.stop_halves,
                    irda: f.irda,
                });
            }
        }
        out
    }

    /// The byte-level signal a pin is routed to (alternate function of a
    /// USART, I2C or SPI), whose probe shows synthesized edges.
    pub fn wire_signal(&self, port: u8, pin: u8) -> Option<WireSignal> {
        let g = &self.gpio[port as usize];
        if g.mode(pin) != gpio::PinMode::Alternate {
            return None;
        }
        let af = g.af(pin);
        let usart = USART_PINS
            .iter()
            .find(|&&(_, p, n, a, _)| (p, n, a) == (port, pin, af));
        if let Some(&(i, .., tx)) = usart {
            return Some(if tx && self.usart[i].irda() {
                WireSignal::Irda
            } else {
                WireSignal::Uart
            });
        }
        let ck = USART_CK
            .iter()
            .find(|&&(_, p, n, a)| (p, n, a) == (port, pin, af));
        if let Some(&(i, ..)) = ck {
            return Some(WireSignal::SpiSck {
                cpol: self.usart[i].ck() == Some(true),
            });
        }
        let on = |pins: I2cPins| pins.contains(&(port, pin, af));
        if I2CS.iter().any(|c| on(c.scl) || on(c.sda)) {
            return Some(WireSignal::I2c);
        }
        if I2S_EXT_SD.iter().any(|p| on(p)) {
            return Some(WireSignal::SpiData);
        }
        for (i, c) in SPIS.iter().enumerate() {
            if on(c.sck) {
                return Some(WireSignal::SpiSck {
                    cpol: if self.spi[i].i2s_mode() {
                        self.spi[i].i2s_ck_high()
                    } else {
                        self.spi[i].clock_mode().0
                    },
                });
            }
            let i2s = self.spi[i].i2s_mode();
            if on(c.mosi) || on(c.miso) || i2s && on(SPI_NSS[i]) {
                return Some(WireSignal::SpiData);
            }
        }
        None
    }

    /// The pins an SPI controller is routed to: SCK and MOSI must be, MISO
    /// may be left out (transmit-only wiring).
    fn spi_pins(&self, i: usize) -> Option<SpiPins> {
        let c = &SPIS[i];
        // One data line: MISO is free.
        let miso = (!self.spi[i].one_line()).then(|| self.routed(c.miso));
        Some((self.routed(c.sck)?, self.routed(c.mosi)?, miso.flatten()))
    }

    /// The pin of a list that is in alternate-function mode with its AF.
    fn routed(&self, pins: I2cPins) -> Option<(u8, u8)> {
        pins.iter()
            .find(|&&(port, pin, af)| {
                let g = &self.gpio[port as usize];
                g.mode(pin) == gpio::PinMode::Alternate && g.af(pin) == af
            })
            .map(|&(port, pin, _)| (port, pin))
    }

    /// A receive-only master's pins: SCK and, if routed, its data input
    /// (MISO, or MOSI on one line). A full-duplex master whose MOSI has no
    /// pin only receives, too: it clocks SCK and reads MISO all the same.
    fn spi_rx_pins(&self, i: usize) -> Option<SpiRxPins> {
        let c = &SPIS[i];
        let no_mosi = !self.spi[i].one_line() && self.routed(c.mosi).is_none();
        if !self.spi[i].rx_only() && !no_mosi {
            return None;
        }
        let input = if self.spi[i].one_line() {
            c.mosi
        } else {
            c.miso
        };
        Some((self.routed(c.sck)?, self.routed(input)))
    }

    /// The chip's own SPI slaves that master `m` clocks: enabled, selected,
    /// and SCK wired to SCK.
    fn spi_slaves(&self, m: usize) -> Vec<SpiSlave> {
        if !(0..SPIS.len()).any(|i| i != m && self.spi[i].slave()) {
            return Vec::new();
        }
        let (Some(c), Some(sck)) = (&self.circuit, self.routed(SPIS[m].sck)) else {
            return Vec::new();
        };
        let wired = |a: Option<(u8, u8)>, b: Option<(u8, u8)>| {
            a.zip(b).is_some_and(|(a, b)| c.connected(a, b))
        };
        let master = &self.spi[m];
        let (mosi, miso) = (self.routed(SPIS[m].mosi), self.routed(SPIS[m].miso));
        let master_out = mosi.filter(|_| master.sends());
        let master_in = if master.one_line() {
            mosi.filter(|_| master.receives())
        } else {
            miso
        };
        (0..SPIS.len())
            .filter(|&i| i != m && self.spi[i].slave())
            .filter(|&i| wired(Some(sck), self.routed(SPIS[i].sck)))
            .filter(|&i| {
                self.spi[i].software_select().unwrap_or_else(|| {
                    self.routed(SPI_NSS[i])
                        .is_some_and(|(port, pin)| !self.gpio[port as usize].level(pin))
                })
            })
            .map(|i| {
                let mut spi = self.spi[i].clone();
                if spi.ti() && !master.ti() {
                    spi.frame_error();
                }
                let (si, so) = (self.routed(SPIS[i].mosi), self.routed(SPIS[i].miso));
                let input = if spi.one_line() {
                    so.filter(|_| spi.receives())
                } else {
                    si
                };
                SpiSlave {
                    idx: i,
                    hears: wired(master_out, input),
                    talks: wired(master_in, so.filter(|_| spi.sends())),
                    skewed: master.other_edge(&spi),
                    spi,
                }
            })
            .collect()
    }

    /// The SDIO's lines, when its clock and command line are routed.
    fn sdio_lines(&self) -> Option<sdio::SdLines> {
        let [ck, cmd, data @ ..] = SDIO_PINS;
        Some(sdio::SdLines {
            ck: self.routed(ck)?,
            cmd: self.routed(cmd)?,
            data: data.map(|p| self.routed(p)),
            width: self.sdio.width(),
            hz: self.sdio.ck_hz(self.rcc.pll48_hz()),
        })
    }

    /// Run a step of the SDIO with the card on its lines.
    fn with_sdio(
        &mut self,
        now: Cycles,
        step: impl FnOnce(&mut sdio::Sdio, sdio::SdClock, &mut Scheduler<Event>, &mut dyn sdio::SdBus),
    ) {
        struct Card<'a> {
            circuit: Option<&'a mut Box<dyn ExternalCircuit>>,
            lines: Option<sdio::SdLines>,
            now: Cycles,
        }
        impl sdio::SdBus for Card<'_> {
            fn command(&mut self, index: u8, arg: u32) -> sdio::SdReply {
                match (&mut self.circuit, &self.lines) {
                    (Some(c), Some(l)) => c.sd_command(self.now, l, index, arg),
                    _ => sdio::SdReply::None,
                }
            }
            fn read_block(&mut self, len: usize) -> Option<(Vec<u8>, bool, f64)> {
                let (c, l) = (self.circuit.as_mut()?, self.lines.as_ref()?);
                c.sd_read(self.now, l, len)
            }
            fn write_block(&mut self, data: &[u8]) -> Option<(bool, f64)> {
                let (c, l) = (self.circuit.as_mut()?, self.lines.as_ref()?);
                c.sd_write(self.now, l, data)
            }
        }
        let lines = self.sdio_lines();
        let sdioclk = self.rcc.pll48_hz();
        let ck = self.sdio.ck_hz(sdioclk);
        if sdioclk == 0.0 && self.sdio.clkcr & 1 << 8 != 0 {
            self.warnings.insert(Warning::NoPll48 { user: "SDIO" });
        }
        let hclk = self.clocks.hclk;
        let mut bus = Card {
            circuit: self.circuit.as_mut(),
            lines,
            now,
        };
        let t = sdio::SdClock { now, hclk, ck };
        step(&mut self.sdio, t, &mut self.sched, &mut bus);
    }

    /// D− and D+, when the USB's transceiver is on and they are routed.
    fn usb_lines(&self) -> Option<simucleo_core::usb::Lines> {
        if !self.usb.enabled() {
            return None;
        }
        Some([self.routed(&[(0, 11, 10)])?, self.routed(&[(0, 12, 10)])?])
    }

    /// Run a step of the USB with what is on the other end of its cable.
    fn with_usb(
        &mut self,
        now: Cycles,
        step: impl FnOnce(&mut otg::Otg, otg::UsbClock, &mut Scheduler<Event>, &mut dyn otg::UsbBus),
    ) {
        use simucleo_core::usb::{Answer, Lines, Token};
        struct Cable<'a> {
            circuit: Option<&'a mut Box<dyn ExternalCircuit>>,
            lines: Option<Lines>,
            now: Cycles,
        }
        impl otg::UsbBus for Cable<'_> {
            fn host(&mut self, answer: Option<Answer>) -> Option<(f64, Token)> {
                self.circuit
                    .as_mut()?
                    .usb_host(self.now, self.lines?, answer)
            }
            fn device(&mut self) -> bool {
                match (&mut self.circuit, self.lines) {
                    (Some(c), Some(l)) => c.usb_device(self.now, l),
                    _ => false,
                }
            }
            fn token(&mut self, token: &Token) -> Answer {
                match (&mut self.circuit, self.lines) {
                    (Some(c), Some(l)) => c.usb_token(self.now, l, token),
                    _ => Answer::None,
                }
            }
        }
        let t = self.usb_clock(now);
        if self.usb.enabled() && self.rcc.pll48_hz() == 0.0 {
            self.warnings.insert(Warning::NoPll48 { user: "USB" });
        }
        let mut cable = Cable {
            lines: self.usb_lines(),
            circuit: self.circuit.as_mut(),
            now,
        };
        step(&mut self.usb, t, &mut self.sched, &mut cable);
    }

    fn usb_clock(&self, now: Cycles) -> otg::UsbClock {
        otg::UsbClock {
            now,
            hclk: self.clocks.hclk,
            clocked: self.rcc.pll48_hz() > 0.0 && self.rcc.clock_enabled(0x34, 7),
            vbus: self.gpio[0].external_driven & 1 << 9 != 0 && self.gpio[0].level(9),
        }
    }

    /// VBUS, a clock or the wiring may have changed.
    fn update_usb(&mut self, now: Cycles) {
        if self.usb.enabled() {
            let t = self.usb_clock(now);
            self.usb.update(t, &mut self.sched);
        }
    }

    /// The NSS pulse before a frame in the TI format (its two edges at
    /// once: the line idles low).
    fn ti_pulse(&mut self, i: usize, time: Cycles) {
        let master = &self.spi[i];
        if !master.ti() || !master.drives_nss() || self.routed(SPI_NSS[i]).is_none() {
            return;
        }
        self.nss_pulse = 1 << i;
        self.apply_af(time);
        self.nss_pulse = 0;
        self.apply_af(time);
    }

    /// Bit clock, word select and data pin of an I2S block (index in
    /// [`SPIS`]); the ext blocks share the first two with theirs.
    fn i2s_pins(&self, i: usize) -> [Option<(u8, u8)>; 3] {
        let main = if i > 3 { i - 3 } else { i };
        [
            self.routed(SPIS[main].sck),
            self.routed(SPI_NSS[main]),
            self.routed(if i > 3 {
                I2S_EXT_SD[i - 4]
            } else {
                SPIS[i].mosi
            }),
        ]
    }

    /// The enabled I2S blocks the master `m` clocks, itself first: its ext
    /// block, and the other pair when wired to it as slaves.
    fn i2s_group(&self, m: usize) -> Vec<usize> {
        let [ck, ws, _] = self.i2s_pins(m);
        let slave = |i: usize| self.spi[i].i2s_on() && !self.spi[i].i2s_master();
        let mut out = vec![m];
        out.extend(Some(m + 3).filter(|&i| slave(i)));
        let other = 3 - m;
        let [ck2, ws2, _] = self.i2s_pins(other);
        let wired = |a: Option<(u8, u8)>, b: Option<(u8, u8)>| {
            a.zip(b)
                .zip(self.circuit.as_ref())
                .is_some_and(|((a, b), c)| c.connected(a, b))
        };
        // (The ext block runs on its main block's clock pins.)
        if !self.spi[other].i2s_master() && wired(ck, ck2) && wired(ws, ws2) {
            out.extend([other, other + 3].into_iter().filter(|&i| slave(i)));
        }
        out
    }

    /// Start the clock of an I2S master that has reason to.
    fn i2s_start(&mut self, i: usize, now: Cycles) {
        if matches!(i, 1 | 2) && self.spi[i].i2s_ready() && !self.spi[i].i2s.running {
            self.spi[i].i2s.running = true;
            let place = self.spi[i].i2s.place;
            self.i2s_begin(i, place, now);
        }
    }

    /// A word begins on the lines of master `m`.
    fn i2s_begin(&mut self, m: usize, place: i2s::Place, now: Cycles) {
        let hz = self.i2s_bit_hz(m);
        if hz <= 0.0 {
            // No clock: PLLI2S is off.
            self.spi[m].i2s.running = false;
            self.warnings
                .insert(Warning::NoI2sClock { unit: m as u8 + 1 });
            return;
        }
        for i in self.i2s_group(m) {
            self.spi[i].i2s_begin(place);
        }
        let s = &mut self.spi[m];
        let bits = s.channel_bits() / s.channel_words();
        s.gen = s.gen.wrapping_add(1);
        // Kept as a fraction, so that the sample rate comes out right.
        let start = self.i2s_time[m - 1].max(now as f64 - 1.0);
        let end = start + bits as f64 * self.clocks.hclk as f64 / hz;
        self.i2s_time[m - 1] = end;
        let (idx, gen) = (m as u8, s.gen);
        self.sched.schedule_at(
            (end.round() as Cycles).max(now + 1),
            Event::I2s { idx, gen },
        );
    }

    fn i2s_bit_hz(&self, i: usize) -> f64 {
        self.spi[i].i2s_bit_hz(self.rcc.i2s_hz())
    }

    /// A word of master `m` ends: every receiver takes what is on its data
    /// line.
    fn i2s_word(&mut self, m: usize, at: Cycles) {
        let group = self.i2s_group(m);
        let pins: Vec<_> = group.iter().map(|&i| self.i2s_pins(i)[2]).collect();
        let master = self.spi[m].clone();
        let place = master.i2s.place;
        let last = place.second || master.channel_words() == 1;
        let [ck, ws, _] = self.i2s_pins(m);
        let bit_hz = self.i2s_bit_hz(m);
        let lines = ck.zip(ws).map(|(ck, ws)| I2sLines {
            ck,
            ws,
            right: place.right,
            rate: bit_hz / (2 * master.channel_bits()) as f64,
            bits: master.channel_bits(),
            early: master.i2s_standard() != i2s::Standard::Philips,
        });
        let sent: Vec<_> = group.iter().map(|&i| self.spi[i].i2s_word()).collect();
        let mut log = Vec::new();
        for (n, &i) in group.iter().enumerate() {
            let Some(pin) = pins[n] else {
                self.spi[i].i2s_end(0, &master);
                continue;
            };
            if let Some(w) = sent[n] {
                log.push((pin, w));
                self.spi[i].i2s_end(0, &master);
                let first = &mut self.i2s_first[i];
                if !place.second {
                    *first = w;
                }
                if let (true, Some(lines), Some(c)) = (last, lines, self.circuit.as_mut()) {
                    let second = if place.second { w } else { 0 };
                    c.i2s(at, lines, pin, self.spi[i].i2s_sample(*first, second));
                }
                continue;
            }
            let from = (0..group.len()).find(|&k| {
                sent[k].is_some()
                    && pins[k].is_some_and(|p| {
                        p == pin || self.circuit.as_ref().is_some_and(|c| c.connected(p, pin))
                    })
            });
            let word = match (from, lines, self.circuit.as_mut()) {
                (Some(k), ..) => sent[k].unwrap_or(0),
                (None, Some(lines), Some(c)) => {
                    if !place.second {
                        self.i2s_heard[i] = c.i2s_in(at, lines, pin).unwrap_or(0);
                    }
                    self.spi[i].i2s_line(self.i2s_heard[i])
                }
                _ => 0,
            };
            log.push((pin, word));
            self.spi[i].i2s_end(word, &master);
        }
        if let Some(l) = lines {
            let seen = self.probed(l.ck) || self.probed(l.ws);
            if seen || log.iter().any(|&(p, _)| self.probed(p)) {
                self.i2s_log(m, &master, l, log, at);
            }
        }
        let next = self.spi[m].i2s_next();
        if self.spi[m].i2s_ready() {
            self.i2s_begin(m, next, at);
        } else {
            self.spi[m].i2s.running = false;
            self.spi[m].i2s.place = next;
        }
    }

    /// Log a word for the probes.
    fn i2s_log(
        &mut self,
        m: usize,
        master: &Spi,
        lines: I2sLines,
        data: Vec<((u8, u8), u16)>,
        at: Cycles,
    ) {
        let bits = master.channel_bits() / master.channel_words();
        let bit = self.clocks.hclk as f64 / self.i2s_bit_hz(m);
        let std = master.i2s_standard();
        let place = master.i2s.place;
        let data: Vec<_> = data
            .into_iter()
            .map(|(p, w)| {
                let wide = (w as u32) << (bits - 16);
                // (Data of 16 bits lies at the right end in this format.)
                (
                    p,
                    if std == i2s::Standard::Lsb {
                        w as u32
                    } else {
                        wide
                    },
                )
            })
            .collect();
        self.wire_events.push(WireEvent::I2s {
            ck: lines.ck,
            ws: (!place.second).then_some(lines.ws),
            data,
            bits,
            start: at as f64 - bits as f64 * bit,
            bit,
            ck_high: master.i2s_ck_high(),
            right: place.right,
            standard: std,
        });
    }

    /// SCK frequency (Hz), CPOL and CPHA of an SPI controller.
    fn spi_clock(&self, i: usize) -> (f64, bool, bool) {
        let pclk = if SPIS[i].apb2 {
            self.clocks.pclk2
        } else {
            self.clocks.pclk1
        };
        let div = 2u64 << ((self.spi[i].cr1 >> 3) & 7);
        let (cpol, cpha) = self.spi[i].clock_mode();
        (pclk as f64 / div as f64, cpol, cpha)
    }

    fn spi_frame_cycles(&self, i: usize) -> Cycles {
        let pclk = if SPIS[i].apb2 {
            self.clocks.pclk2
        } else {
            self.clocks.pclk1
        };
        self.spi[i].frame_cycles(self.clocks.hclk, pclk)
    }

    fn spi_enr(i: usize) -> u32 {
        if SPIS[i].apb2 {
            0x44
        } else {
            0x40
        }
    }

    /// Voltage at an ADC channel: the internal sources, or the pin as the
    /// external circuit (or, without one, the pin's own drive) sets it.
    fn channel_voltage(&self, ch: u8) -> f64 {
        if let Some(v) = self.adc.internal_voltage(ch) {
            return v;
        }
        let Some(&(port, pin)) = adc::CHANNEL_PINS.get(ch as usize) else {
            return 0.0;
        };
        self.pin_voltage(port, pin)
    }

    /// Voltage on a pin (V).
    pub fn pin_voltage(&self, port: u8, pin: u8) -> f64 {
        if let Some(v) = self.circuit.as_ref().and_then(|c| c.voltage(port, pin)) {
            return v;
        }
        let level = match self.gpio[port as usize].drive(pin) {
            PinDrive::High | PinDrive::PullUp => true,
            PinDrive::Low | PinDrive::PullDown | PinDrive::Float => false,
        };
        if level {
            adc::VREF
        } else {
            0.0
        }
    }

    /// Drive a pin from outside the chip (`Some(level)`), or release it
    /// (`None`: it floats and follows its pull resistor).
    pub fn set_external(&mut self, port: usize, pin: u8, level: Option<bool>) {
        self.set_external_at(port, pin, level, self.now);
    }

    fn set_external_at(&mut self, port: usize, pin: u8, level: Option<bool>, time: Cycles) {
        let g = &mut self.gpio[port];
        let bit = 1u16 << pin;
        let now = (g.external_driven & bit != 0).then_some(g.external & bit != 0);
        if now == level {
            // Nothing changes on the pin (the circuit reports every input
            // whenever any changed).
            return;
        }
        match level {
            Some(l) => {
                g.external_driven |= bit;
                if l {
                    g.external |= bit;
                } else {
                    g.external &= !bit;
                }
            }
            None => g.external_driven &= !bit,
        }
        self.refresh_port(port, time);
    }

    /// System reset: peripherals return to their reset state; memories,
    /// the backup domain, external pin levels and terminal logs survive.
    pub fn system_reset(&mut self, cause: ResetCause) {
        for g in &mut self.gpio {
            let (ext, driven) = (g.external, g.external_driven);
            *g = Gpio::new(g.port);
            g.external = ext;
            g.external_driven = driven;
        }
        self.rcc.system_reset(cause);
        self.pwr = Pwr::default();
        self.flash_if.system_reset();
        self.iwdg = Iwdg::default();
        self.wwdg = Default::default();
        self.crc = Default::default();
        self.reset_request = None;
        (self.stopped, self.standby, self.standby_wake) = (false, false, false);
        for u in &mut self.usart {
            u.stopped = false;
        }
        for u in &mut self.usart {
            u.reset();
        }
        self.exti = Exti::default();
        self.syscfg = Syscfg::default();
        self.adc.reset();
        for i in &mut self.i2c {
            i.reset();
        }
        for s in &mut self.spi {
            s.reset();
        }
        for d in &mut self.dma {
            d.reset();
        }
        let now = self.sched.now().max(self.now);
        for t in &mut self.timers {
            t.reset(now);
        }
        self.regs.clear();
        for m in &mut self.mco {
            *m = Mco {
                gen: m.gen.wrapping_add(1),
                ..Default::default()
            };
        }
        self.update_timer_gates();
        self.update_adc_gate();
        self.sync_levels();
        self.circuit_update(now);
        let now = self.sched.now();
        self.sched = Scheduler::new();
        self.sched.advance_to(now);
        self.clocks = self.rcc.clocks();
        self.clock_changed = true;
        self.retime_timers();
        self.flash_if.set_clock(self.clocks.hclk, now);
        self.iwdg.set_clock(self.clocks.hclk, now);
        self.retime_wwdg(now);
        self.retime_rtc(now);
        if self.flash_if.hardware_watchdog() {
            self.start_iwdg(now);
        }
    }

    /// A reset the chip asked for (the watchdog ran out), taken once.
    pub fn take_reset_request(&mut self) -> Option<ResetCause> {
        self.reset_request.take()
    }

    fn start_iwdg(&mut self, now: Cycles) {
        // The IWDG forces the LSI on.
        self.rcc.csr |= 0b11;
        if let Some(at) = self.iwdg.start(now) {
            let gen = self.iwdg.gen;
            self.sched.schedule_at(at, Event::Iwdg { gen });
        }
    }

    /// The core sleeps with SLEEPDEEP set: enter Stop or Standby mode.
    pub fn enter_deep_sleep(&mut self, now: Cycles) {
        self.now = self.now.max(now);
        if self.pwr.standby_selected() {
            // The 1.2 V domain is off: only the backup domain, the IWDG,
            // the reset flags and the WKUP pin logic stay.
            let (iwdg, csr) = (self.iwdg.clone(), self.pwr.csr);
            self.system_reset(ResetCause::Standby);
            self.iwdg = iwdg;
            let at = self.iwdg.deadline();
            self.schedule_iwdg(at);
            self.pwr.csr = csr;
            self.standby = true;
            // A wake-up flag nobody cleared wakes it at once.
            self.standby_wake = csr & 1 != 0;
        } else {
            self.set_stopped(true);
        }
    }

    /// Stop mode ends: the clocks return, with the HSI as the system clock.
    pub fn leave_stop(&mut self, now: Cycles) {
        self.now = self.now.max(now);
        self.rcc.leave_stop();
        self.after_clock_write();
        self.set_stopped(false);
    }

    fn set_stopped(&mut self, stopped: bool) {
        self.stopped = stopped;
        for u in &mut self.usart {
            u.stopped = stopped;
        }
        self.update_timer_gates();
        self.update_adc_gate();
        self.update_mco();
        self.retime_wwdg(self.now);
    }

    /// Whether Standby mode ends now; the chip is ready to boot then.
    pub fn take_standby_wake(&mut self) -> bool {
        if !std::mem::take(&mut self.standby_wake) {
            return false;
        }
        self.standby = false;
        self.pwr.csr |= 0b11; // WUF, SBF
                              // SRAM lost its contents: whatever the cells come up with.
        let mut x = 0x2545_F491u32;
        let noise: Vec<u8> = (0..map::SRAM_SIZE)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                x as u8
            })
            .collect();
        self.sram.load(map::SRAM_BASE, &noise).ok();
        true
    }

    fn retime_wwdg(&mut self, now: Cycles) {
        let gated = self.stopped || !self.rcc.clock_enabled(0x40, 11);
        self.wwdg
            .set_clock(self.clocks.hclk, self.clocks.pclk1, gated, now);
        self.schedule_wwdg();
    }

    fn schedule_wwdg(&mut self) {
        if let Some(at) = self.wwdg.deadline() {
            let gen = self.wwdg.gen;
            self.sched.schedule_at(at, Event::Wwdg { gen });
        }
    }

    /// The RTC's clock or HCLK changed.
    fn retime_rtc(&mut self, now: Cycles) {
        self.rtc.set_clock(self.rcc.rtc_hz(), self.clocks.hclk, now);
        self.update_rtc(now);
    }

    /// Pass the RTC's interrupt lines on and schedule its next event.
    fn update_rtc(&mut self, now: Cycles) {
        self.rtc.sync(now);
        let lines = self.rtc.lines();
        for (i, line) in rtc::EXTI_LINES.into_iter().enumerate() {
            if lines[i] != self.rtc_lines[i] {
                self.exti.edge(line, lines[i]);
                self.standby_wake |= self.standby && lines[i];
            }
        }
        self.rtc_lines = lines;
        let out = self.rtc.output().map(|level| (13, level));
        if out != self.gpio[2].forced {
            self.gpio[2].forced = out;
            self.pin_events.push(PinEvent {
                time: now,
                port: 2,
                pin: 13,
                level: self.gpio[2].driven(13),
            });
            self.refresh_port(2, now);
            self.circuit_update(now);
        }
        self.rtc.gen = self.rtc.gen.wrapping_add(1);
        if let Some(at) = self.rtc.deadline() {
            let gen = self.rtc.gen;
            self.sched.schedule_at(at, Event::Rtc { gen });
        }
    }

    /// Whether PWR_CR.DBP lets the backup domain be written.
    fn backup_open(&mut self) -> bool {
        let open = self.pwr.backup_open();
        if !open {
            self.warnings.insert(Warning::BackupLocked);
        }
        open
    }

    fn schedule_flash(&mut self, at: Option<Cycles>) {
        if let Some(at) = at {
            let gen = self.flash_if.gen;
            self.sched.schedule_at(at, Event::Flash { gen });
        }
    }

    fn schedule_iwdg(&mut self, at: Option<Cycles>) {
        if let Some(at) = at {
            let gen = self.iwdg.gen;
            self.sched.schedule_at(at, Event::Iwdg { gen });
        }
    }

    /// Program a firmware segment into flash or SRAM.
    pub fn load(&mut self, addr: u32, bytes: &[u8]) -> Result<(), BusError> {
        let addr = map::resolve_alias(addr);
        if self.flash.contains(addr, AccessSize::Byte) {
            self.flash.load(addr, bytes)
        } else {
            self.sram.load(addr, bytes)
        }
    }

    pub fn clocks(&self) -> Clocks {
        self.clocks
    }

    /// Cycle of the next peripheral event, if any. The machine runs the
    /// CPU no further than this.
    pub fn next_deadline(&mut self) -> Option<Cycles> {
        self.known_deadline = self.sched.next_deadline();
        self.known_deadline
    }

    /// Run every peripheral event due at or before `now`.
    pub fn run_events(&mut self, now: Cycles) {
        self.sched.advance_to(now.max(self.sched.now()));
        let clocks = self.clocks;
        while let Some((at, ev)) = self.sched.pop_due() {
            match ev {
                Event::Usart { idx, kind, gen } => {
                    self.usart[idx as usize].event(idx, kind, gen, at, &clocks, &mut self.sched);
                    self.usart_after(idx as usize, at);
                }
                Event::I2c { idx, gen } => {
                    let i = idx as usize;
                    if self.i2c[i].gen == gen {
                        self.with_i2c(i, at, &mut |c, clocks, sched, bus| {
                            c.event(at, clocks, sched, idx, bus)
                        });
                    }
                }
                Event::Spi { idx, gen } => {
                    let i = idx as usize;
                    if self.spi[i].gen == gen {
                        let (pins, cycles) = (self.spi_pins(i), self.spi_frame_cycles(i));
                        let (rx_only, clock) = (self.spi_rx_pins(i), self.spi_clock(i));
                        // The wires a probe sees: SCK, MOSI unless receive-only, MISO.
                        let wires = match (rx_only, pins) {
                            (Some((sck, miso)), _) => Some((sck, None, miso)),
                            (None, Some((sck, mosi, miso))) => Some((sck, Some(mosi), miso)),
                            _ => None,
                        };
                        let logging = wires.is_some_and(|(sck, mosi, miso)| {
                            self.probed(sck)
                                || mosi.is_some_and(|m| self.probed(m))
                                || miso.is_some_and(|m| self.probed(m))
                        });
                        let slaves = self.spi_slaves(i);
                        let mut bus = CircuitSpi {
                            circuit: self.circuit.as_mut(),
                            pins,
                            rx_only,
                            clock,
                            time: at,
                            log: logging.then(Vec::new),
                            slaves,
                        };
                        self.spi[i].event(at, cycles, &mut self.sched, idx, &mut bus);
                        for s in std::mem::take(&mut bus.slaves) {
                            self.spi[s.idx] = s.spi;
                        }
                        if let (Some(bytes), Some((sck, mosi, miso))) = (bus.log, wires) {
                            if !bytes.is_empty() {
                                let (cpol, cpha) = self.spi[i].clock_mode();
                                self.wire_events.push(WireEvent::Spi {
                                    sck,
                                    mosi,
                                    miso,
                                    start: at.saturating_sub(cycles),
                                    end: at,
                                    cpol,
                                    cpha,
                                    bytes,
                                });
                            }
                        }
                        if self.spi[i].sr & spi::BSY != 0 {
                            self.ti_pulse(i, at);
                        }
                    }
                }
                Event::I2s { idx, gen } => {
                    if self.spi[idx as usize].gen == gen {
                        self.i2s_word(idx as usize, at);
                    }
                }
                Event::SdioCommand { gen } => {
                    if self.sdio.cmd_gen == gen {
                        self.with_sdio(at, |s, t, sched, bus| s.command_done(t, sched, bus));
                    }
                }
                Event::SdioData { gen } => {
                    if self.sdio.gen == gen {
                        self.with_sdio(at, |s, t, sched, bus| s.data_done(t, sched, bus));
                    }
                }
                Event::Usb { gen } => {
                    if self.usb.gen == gen {
                        self.with_usb(at, |u, t, sched, bus| u.event(t, sched, bus));
                    }
                }
                Event::UsbHalt => self.usb.halted(),
                Event::Circuit { gen } => {
                    if self.circuit_gen == gen {
                        self.circuit_update_forced(at);
                    }
                }
                Event::Flash { gen } => {
                    if self.flash_if.gen == gen {
                        self.flash_if.complete(&mut self.flash);
                    }
                }
                Event::Iwdg { gen } => {
                    if self.iwdg.gen == gen && self.iwdg.running() {
                        self.reset_request = Some(ResetCause::Watchdog);
                    }
                }
                Event::Wwdg { gen } => {
                    if self.wwdg.gen == gen {
                        if self.wwdg.expired(at) {
                            self.reset_request = Some(ResetCause::WindowWatchdog);
                        } else {
                            self.schedule_wwdg();
                        }
                    }
                }
                Event::Mco { idx, gen } => {
                    if self.mco[idx as usize].gen == gen {
                        self.mco_edge(idx as usize, at);
                    }
                }
                Event::Dma { idx, gen } => {
                    let d = idx as usize;
                    if self.dma[d].gen == gen {
                        self.copy_step(d, at);
                    }
                }
                Event::Rtc { gen } => {
                    if self.rtc.gen == gen {
                        self.update_rtc(at);
                    }
                }
                Event::Adc { gen } => {
                    if self.adc.gen == gen {
                        if let Some(ch) = self.adc.converting {
                            if let Some(c) = self.circuit.as_mut() {
                                c.refresh(at);
                            }
                            let v = self.channel_voltage(ch);
                            if self.adc.complete(v) {
                                self.adc.begin(at, &clocks, &mut self.sched);
                            }
                        }
                    }
                }
                Event::Timer { idx, gen } => {
                    let i = idx as usize;
                    if self.timers[i].gen == gen {
                        self.timers[i].sync(at);
                        self.timer_changed(i, at);
                    }
                }
            }
            // Requests the event raised are served at its time.
            let saved = self.now;
            self.now = at;
            self.service_dma();
            self.now = saved.max(at);
        }
    }

    /// Whether a peripheral DMA request line is active.
    fn dma_request_active(&self, r: Request) -> bool {
        match r {
            Request::UsartTx(i) => {
                let u = &self.usart[i as usize];
                u.cr3 & (1 << 7) != 0 && u.sr & usart::TXE != 0
            }
            Request::UsartRx(i) => {
                let u = &self.usart[i as usize];
                u.cr3 & (1 << 6) != 0 && u.sr & usart::RXNE != 0
            }
            Request::I2cTx(i) => self.i2c[i as usize].dma_tx(),
            Request::I2cRx(i) => self.i2c[i as usize].dma_rx(),
            Request::SpiTx(i) => {
                let s = &self.spi[i as usize];
                s.cr2 & 2 != 0 && s.sr & spi::TXE != 0
            }
            Request::SpiRx(i) => {
                let s = &self.spi[i as usize];
                s.cr2 & 1 != 0 && s.sr & spi::RXNE != 0
            }
            Request::Adc1 => self.adc.dma_request(),
            Request::Sdio => self.sdio.dma_request(),
            Request::TimUp(t) => self.timers[t as usize].dma_req & 1 != 0,
            Request::TimCh(t, c) => self.timers[t as usize].dma_req & (2 << c) != 0,
            Request::TimTrig(t) => self.timers[t as usize].dma_req & timer::DMA_TRIG != 0,
            Request::TimCom(t) => self.timers[t as usize].dma_req & timer::DMA_COM != 0,
        }
    }

    /// Move data for every DMA stream whose request is active, until none
    /// is (each transfer can clear or raise requests).
    fn service_dma(&mut self) {
        if self.dma_busy
            || !self
                .dma
                .iter()
                .any(|d| d.streams.iter().any(|s| s.enabled()))
        {
            return;
        }
        self.dma_busy = true;
        // A runaway (a peripheral that keeps requesting) is bounded per round.
        for _ in 0..200_000 {
            let mut moved = false;
            for d in 0..2 {
                for i in 0..8 {
                    if self.dma[d].streams[i].stopped {
                        self.dma_with(d, i, |s, port| s.flush(port));
                    }
                    if self.dma[d].streams[i].wants_data() {
                        self.dma_with(d, i, |s, port| s.refill(port).map(|()| 0));
                    }
                }
                let next = self.dma[d].arbitrate(|i| {
                    self.dma[d].streams[i].dir() != 2
                        && self.dma[d].requests(i).any(|r| self.dma_request_active(r))
                });
                if let Some(i) = next {
                    self.dma_serve(d, i);
                    moved = true;
                }
            }
            if !moved {
                break;
            }
        }
        // The SDIO ends its transfers itself (PFCTRL).
        if self.sdio.dma_finished() {
            for i in [3, 6] {
                if self.dma[1].streams[i].enabled()
                    && self.dma[1].peripheral_flow(i)
                    && self.dma[1].streams[i].channel() == 4
                {
                    self.dma_with(1, i, |s, port| s.peripheral_end(port));
                }
            }
        }
        for d in 0..2 {
            self.schedule_copy(d, self.now);
        }
        self.dma_busy = false;
    }

    /// Let stream `i` use the bus.
    fn dma_with(
        &mut self,
        d: usize,
        i: usize,
        f: impl FnOnce(&mut dma::Stream, &mut dyn dma::Port) -> Option<u32>,
    ) {
        struct Port<'a>(&'a mut Stm32f401Bus);
        fn size(bytes: u32) -> AccessSize {
            match bytes {
                1 => AccessSize::Byte,
                2 => AccessSize::Half,
                _ => AccessSize::Word,
            }
        }
        impl dma::Port for Port<'_> {
            fn read(&mut self, addr: u32, bytes: u32) -> Option<u32> {
                self.0.read_inner(addr, size(bytes)).ok()
            }
            fn write(&mut self, addr: u32, bytes: u32, value: u32) -> Option<()> {
                self.0.write_inner(addr, size(bytes), value).ok()
            }
        }
        let mut s = self.dma[d].streams[i].clone();
        let flags = f(&mut s, &mut Port(self));
        self.dma[d].served(i, s, flags);
    }

    /// Serve the active request of stream `i`.
    fn dma_serve(&mut self, d: usize, i: usize) {
        let block = self.dma[d].streams[i].ndtr;
        self.dma_with(d, i, |s, port| s.serve(port));
        let left = self.dma[d].streams[i].ndtr;
        let last = left == 0 || left >= block;
        // Timer requests are events: one transfer serves one.
        for r in self.dma[d].requests(i) {
            match r {
                Request::Adc1 if last => self.adc.dma_last(),
                Request::SpiTx(n) if last => self.spi[n as usize].dma_tx_end(),
                Request::TimUp(tm) => self.timers[tm as usize].dma_req &= !1,
                Request::TimCh(tm, c) => self.timers[tm as usize].dma_req &= !(2 << c),
                Request::TimTrig(tm) => self.timers[tm as usize].dma_req &= !timer::DMA_TRIG,
                Request::TimCom(tm) => self.timers[tm as usize].dma_req &= !timer::DMA_COM,
                Request::I2cRx(n) if left == 1 => self.i2c[n as usize].dma_next_is_last(),
                _ => {}
            }
        }
    }

    /// Schedule the next 16 bytes of a memory-to-memory transfer.
    fn schedule_copy(&mut self, d: usize, now: Cycles) {
        if self.dma[d].copying {
            return;
        }
        let copy = |i: usize| self.dma[d].streams[i].dir() == 2;
        if let Some(i) = self.dma[d].arbitrate(copy) {
            let at = now + self.dma[d].streams[i].copy_cycles();
            let gen = self.dma[d].gen;
            self.dma[d].copying = true;
            let idx = d as u8;
            self.sched.schedule_at(at, Event::Dma { idx, gen });
        }
    }

    fn copy_step(&mut self, d: usize, at: Cycles) {
        self.dma[d].copying = false;
        let next = self.dma[d].arbitrate(|i| self.dma[d].streams[i].dir() == 2);
        if let Some(i) = next {
            self.dma_with(d, i, |s, port| {
                let mut flags = 0;
                let items = 16 / s.item();
                let end = s.ndtr.saturating_sub(items);
                while flags & dma::TCIF == 0 && s.ndtr > end {
                    flags |= s.serve(port)?;
                }
                Some(flags)
            });
        }
        self.schedule_copy(d, at);
    }

    /// Characters typed into the terminal attached to a USART (0 = USART1,
    /// 1 = USART2 / ST-LINK VCP, 2 = USART6).
    pub fn terminal_send(&mut self, idx: usize, bytes: &[u8]) {
        let (now, clocks) = (self.sched.now().max(self.now), self.clocks);
        self.usart[idx].host_send(idx as u8, bytes, now, &clocks, &mut self.sched);
    }

    /// Take what the terminal on a USART received.
    pub fn terminal_take(&mut self, idx: usize) -> Vec<TerminalByte> {
        std::mem::take(&mut self.usart[idx].terminal)
    }

    fn after_clock_write(&mut self) {
        let c = self.rcc.clocks();
        if c != self.clocks {
            self.clocks = c;
            self.clock_changed = true;
            self.retime_timers();
            let now = self.now;
            let f = self.flash_if.set_clock(c.hclk, now);
            self.schedule_flash(f);
            let w = self.iwdg.set_clock(c.hclk, now);
            self.schedule_iwdg(w);
            self.retime_wwdg(now);
            self.retime_rtc(now);
            self.update_usb(now);
        }
        let required = FlashIf::required_latency(c.hclk);
        let latency = self.flash_if.latency();
        if latency < required {
            self.warnings.insert(Warning::FlashLatency {
                hclk: c.hclk,
                latency,
                required,
            });
        }
    }

    /// RCC xxxRSTR: a set bit holds that peripheral in reset (HAL's
    /// `__HAL_RCC_xxx_FORCE_RESET()` / `_RELEASE_RESET()`). Bit names come
    /// from the SVD (`USART2RST` → `USART2`).
    fn apply_peripheral_resets(&mut self, off: u32) {
        let bits = self.rcc.read(off);
        if bits == 0 {
            return;
        }
        let Some((_, reg)) = regmap::register_at(map::RCC_BASE + off) else {
            return;
        };
        for f in reg.fields.iter().filter(|f| bits & (1 << f.lsb) != 0) {
            let name = f.name.strip_suffix("RST").unwrap_or(f.name);
            // SVD field names that differ from the peripheral names.
            let name = match name {
                "UART2" => "USART2",
                "ADC" => "ADC1",
                n => n,
            };
            if let Some(port) = GPIO_NAMES.iter().position(|g| *g == name) {
                let g = &mut self.gpio[port];
                let before: Vec<_> = (0..16).map(|p| g.driven(p)).collect();
                let (ext, driven) = (g.external, g.external_driven);
                *g = Gpio::new(port as u8);
                g.external = ext;
                g.external_driven = driven;
                for (pin, old) in before.into_iter().enumerate() {
                    let new = self.gpio[port].driven(pin as u8);
                    if new != old {
                        self.pin_events.push(PinEvent {
                            time: self.now,
                            port: port as u8,
                            pin: pin as u8,
                            level: new,
                        });
                    }
                }
                self.refresh_port(port, self.now);
                self.circuit_update(self.now);
            } else if let Some(i) = USARTS.iter().position(|u| u.0 == name) {
                self.usart[i].reset(); // also drops its scheduled events
            } else if let Some(i) = TIMERS.iter().position(|t| t.name == name) {
                self.timers[i].reset(self.now);
                self.update_timer_links();
                self.timer_changed(i, self.now);
            } else if name == "PWR" {
                self.pwr = Pwr::default();
            } else if name == "SYSCFG" {
                self.syscfg = Syscfg::default();
            } else if let Some(i) = I2CS.iter().position(|c| c.name == name) {
                self.i2c[i].reset();
            } else if let Some(i) = SPIS.iter().position(|c| c.name == name) {
                self.spi[i].reset();
                if matches!(i, 1 | 2) {
                    self.spi[i + 3].reset();
                }
            } else if name == "DMA1" || name == "DMA2" {
                self.dma[(name == "DMA2") as usize].reset();
            } else if name == "SDIO" {
                self.sdio.reset();
            } else if name == "OTGFS" {
                self.usb.reset();
            } else if name == "ADC1" {
                self.adc.reset();
                self.update_timer_links();
            } else if let Some(p) = regmap::peripheral_by_name(name) {
                self.regs.reset_block(p.base);
            }
        }
    }

    fn gated(
        &mut self,
        enr: u32,
        bit: u32,
        peripheral: &'static str,
        enable_bit: &'static str,
    ) -> bool {
        if self.rcc.clock_enabled(enr, bit) {
            return false;
        }
        self.warnings.insert(Warning::ClockDisabled {
            peripheral,
            enable_bit,
        });
        true
    }

    /// Read for a debugger view (memory viewer): the same value firmware
    /// would read, but without side effects — no flags cleared, no warnings,
    /// no access recorded. Returns `None` for unmapped addresses.
    pub fn peek(&self, addr: u32, size: AccessSize) -> Option<u32> {
        if let Some((word, bit)) = bit_band(addr) {
            return self.peek(word, AccessSize::Word).map(|w| (w >> bit) & 1);
        }
        let a = map::resolve_alias(addr);
        if self.flash.contains(a, size) {
            return self.flash.read(a, size).ok();
        }
        if self.sram.contains(a, size) {
            return self.sram.read(a, size).ok();
        }
        if self.factory.contains(a, size) {
            return self.factory.read(a, size).ok();
        }
        if !map::is_peripheral_space(a) {
            return None;
        }
        let off = a & 0x3FC;
        let enabled = |enr: u32, bit: u32| self.rcc.clock_enabled(enr, bit);
        let word = if let Some(port) = gpio_port(a) {
            if enabled(0x30, port as u32) {
                self.gpio[port].read(off)
            } else {
                0
            }
        } else {
            match a & !0x3FF {
                map::RCC_BASE => self.rcc.read(off),
                map::FLASH_IF_BASE => self.flash_if.read(off),
                IWDG_BASE => self.iwdg.read(off, self.now),
                WWDG_BASE => {
                    if enabled(0x40, 11) {
                        self.wwdg.read(off, self.now)
                    } else {
                        0
                    }
                }
                CRC_BASE => {
                    if enabled(0x30, 12) {
                        self.crc.read(off)
                    } else {
                        0
                    }
                }
                RTC_BASE => {
                    let mut rtc = self.rtc.clone();
                    rtc.sync(self.now);
                    rtc.peek(off)
                }
                map::EXTI_BASE => self.exti.read(off),
                DMA1_BASE | DMA2_BASE => {
                    let d = (a & !0x3FF == DMA2_BASE) as usize;
                    if enabled(0x30, 21 + d as u32) {
                        self.dma[d].read(off)
                    } else {
                        0
                    }
                }
                _ if a & !0x1_FFFF == USB_BASE => {
                    if enabled(0x34, 7) {
                        self.usb.peek(a - USB_BASE, &self.usb_clock(self.now))
                    } else {
                        0
                    }
                }
                SDIO_BASE => {
                    if enabled(0x44, 11) {
                        self.sdio.peek(off)
                    } else {
                        0
                    }
                }
                map::ADC1_BASE => {
                    if enabled(0x44, 8) {
                        self.adc.peek(off)
                    } else {
                        0
                    }
                }
                map::SYSCFG_BASE => {
                    if enabled(0x44, 14) {
                        self.syscfg.read(off)
                    } else {
                        0
                    }
                }
                map::PWR_BASE => {
                    if enabled(0x40, 28) {
                        self.pwr.read(off)
                    } else {
                        0
                    }
                }
                base if I2CS.iter().any(|c| c.base == base) => {
                    let i = I2CS.iter().position(|c| c.base == base).unwrap();
                    if enabled(0x40, I2CS[i].enable_bit) {
                        self.i2c[i].peek(off)
                    } else {
                        0
                    }
                }
                base if SPIS.iter().any(|c| c.base == base) => {
                    let i = SPIS.iter().position(|c| c.base == base).unwrap();
                    if enabled(Self::spi_enr(i), SPIS[i].enable_bit) {
                        self.spi[i].peek(off)
                    } else {
                        0
                    }
                }
                base if timer_index(base).is_some() => {
                    let i = timer_index(base).unwrap();
                    if enabled(timer_enr(i), TIMERS[i].enable_bit) {
                        let mut t = self.timers[i].clone();
                        t.sync(self.now);
                        t.read(off)
                    } else {
                        0
                    }
                }
                base => match USARTS.iter().position(|u| u.1 == base) {
                    Some(i) => {
                        let (_, _, _, _, enr, bit, _) = USARTS[i];
                        if enabled(enr, bit) {
                            self.usart[i].peek(off)
                        } else {
                            0
                        }
                    }
                    None => self.regs.peek(a),
                },
            }
        };
        Some((word >> ((a & 3) * 8)) & size_mask(size))
    }

    /// The register block at `base` has a behavioural model (else its
    /// registers are only stored: [`RegisterFile`]).
    pub fn has_model(base: u32) -> bool {
        let block = base & !0x3FF;
        gpio_port(base).is_some()
            || matches!(
                block,
                map::RCC_BASE
                    | map::FLASH_IF_BASE
                    | IWDG_BASE
                    | WWDG_BASE
                    | CRC_BASE
                    | RTC_BASE
                    | map::EXTI_BASE
                    | DMA1_BASE
                    | DMA2_BASE
                    | map::ADC1_BASE
                    | SDIO_BASE
                    | map::SYSCFG_BASE
                    | map::PWR_BASE
            )
            || base & !0x1_FFFF == USB_BASE
            || I2CS.iter().any(|c| c.base == block)
            || SPIS.iter().any(|c| c.base == block)
            || timer_index(block).is_some()
            || USARTS.iter().any(|u| u.1 == block)
            // DBGMCU: the core's system block.
            || (map::PPB_BASE..0xE010_0000).contains(&base)
    }

    /// Whether the bus clock of SVD peripheral `name` is on (its RCC
    /// enable bit, see [`regmap::clock_enable`]); `None`: it has no gate.
    pub fn clock_on(&self, name: &str) -> Option<bool> {
        regmap::clock_enable(name).map(|(enr, bit)| self.rcc.clock_enabled(enr, bit as u32))
    }

    fn periph_read(&mut self, a: u32) -> u32 {
        let off = a & 0x3FC;
        if let Some(port) = gpio_port(a) {
            if self.gated(0x30, port as u32, GPIO_NAMES[port], GPIO_ENABLE_BITS[port]) {
                return 0;
            }
            return self.gpio[port].read(off);
        }
        match a & !0x3FF {
            map::RCC_BASE => return self.rcc.read(off),
            map::FLASH_IF_BASE => return self.flash_if.read(off),
            IWDG_BASE => return self.iwdg.read(off, self.now),
            WWDG_BASE => {
                if self.gated(0x40, 11, "WWDG", "RCC.APB1ENR.WWDGEN") {
                    return 0;
                }
                return self.wwdg.read(off, self.now);
            }
            CRC_BASE => {
                if self.gated(0x30, 12, "CRC", "RCC.AHB1ENR.CRCEN") {
                    return 0;
                }
                return self.crc.read(off);
            }
            RTC_BASE => return self.rtc.read(off, self.now),
            map::EXTI_BASE => return self.exti.read(off),
            DMA1_BASE | DMA2_BASE => {
                let d = (a & !0x3FF == DMA2_BASE) as usize;
                if self.gated(
                    0x30,
                    21 + d as u32,
                    ["DMA1", "DMA2"][d],
                    ["RCC.AHB1ENR.DMA1EN", "RCC.AHB1ENR.DMA2EN"][d],
                ) {
                    return 0;
                }
                return self.dma[d].read(off);
            }
            _ if a & !0x1_FFFF == USB_BASE => {
                if self.gated(0x34, 7, "OTG_FS", "RCC.AHB2ENR.OTGFSEN") {
                    return 0;
                }
                let t = self.usb_clock(self.now);
                return self.usb.read(a - USB_BASE, &t);
            }
            SDIO_BASE => {
                if self.gated(0x44, 11, "SDIO", "RCC.APB2ENR.SDIOEN") {
                    return 0;
                }
                return self.sdio.read(off);
            }
            map::ADC1_BASE => {
                if self.gated(0x44, 8, "ADC1", "RCC.APB2ENR.ADC1EN") {
                    return 0;
                }
                return self.adc.read(off);
            }
            map::SYSCFG_BASE => {
                if self.gated(0x44, 14, "SYSCFG", "RCC.APB2ENR.SYSCFGEN") {
                    return 0;
                }
                return self.syscfg.read(off);
            }
            map::PWR_BASE => {
                if self.gated(0x40, 28, "PWR", "RCC.APB1ENR.PWREN") {
                    return 0;
                }
                return self.pwr.read(off);
            }
            _ => {}
        }
        if let Some(i) = USARTS.iter().position(|u| u.1 == a & !0x3FF) {
            let (name, _, _, _, enr, bit, en) = USARTS[i];
            if self.gated(enr, bit, name, en) {
                return 0;
            }
            let v = self.usart[i].read(off);
            self.usart_outputs(i, self.now);
            return v;
        }
        if let Some(i) = I2CS.iter().position(|c| c.base == a & !0x3FF) {
            let c = &I2CS[i];
            if self.gated(0x40, c.enable_bit, c.name, c.enable_name) {
                return 0;
            }
            self.i2c[i].blocked = self.i2c_blocked(i);
            let v = self.i2c[i].read(off);
            let now = self.now;
            self.with_i2c(i, now, &mut |c, clocks, sched, bus| {
                c.after_read(off, now, clocks, sched, i as u8, bus)
            });
            return v;
        }
        if let Some(i) = SPIS.iter().position(|c| c.base == a & !0x3FF) {
            let c = &SPIS[i];
            if self.gated(Self::spi_enr(i), c.enable_bit, c.name, c.enable_name) {
                return 0;
            }
            return self.spi[i].read(off);
        }
        if let Some(i) = timer_index(a & !0x3FF) {
            let info = TIMERS[i];
            if self.gated(timer_enr(i), info.enable_bit, info.name, info.enable_name) {
                return 0;
            }
            let t = &mut self.timers[i];
            t.sync(self.now);
            if t.running() && matches!(off, 0x10 | 0x24) {
                self.time_read = true;
            }
            let v = t.read(off);
            t.after_read(off);
            return v;
        }
        self.regs.read(a)
    }

    fn periph_write(&mut self, a: u32, value: u32, lanes: u32) {
        let off = a & 0x3FC;
        if let Some(port) = gpio_port(a) {
            if self.gated(0x30, port as u32, GPIO_NAMES[port], GPIO_ENABLE_BITS[port]) {
                return;
            }
            self.gpio[port].write(off, value, lanes, self.now, &mut self.pin_events);
            if matches!(off, 0x00 | 0x20 | 0x24) {
                self.update_mco();
                self.apply_af(self.now);
            }
            self.refresh_port(port, self.now);
            self.circuit_update(self.now);
            return;
        }
        if a & !0x3FF == DMA1_BASE || a & !0x3FF == DMA2_BASE {
            let d = (a & !0x3FF == DMA2_BASE) as usize;
            if !self.gated(
                0x30,
                21 + d as u32,
                ["DMA1", "DMA2"][d],
                ["RCC.AHB1ENR.DMA1EN", "RCC.AHB1ENR.DMA2EN"][d],
            ) {
                self.dma[d].write(off, value, lanes);
            }
            return;
        }
        match a & !0x3FF {
            map::RCC_BASE => {
                if off == 0x70 {
                    if !self.backup_open() {
                        return;
                    }
                    if value & lanes & 1 << 16 != 0 {
                        self.rtc = Default::default(); // BDRST
                    }
                }
                if self.rcc.write(off, value, lanes) {
                    self.after_clock_write();
                }
                if matches!(off, 0x00 | 0x08 | 0x70 | 0x74) {
                    self.retime_rtc(self.now);
                }
                if matches!(off, 0x00 | 0x04 | 0x08 | 0x70 | 0x84) {
                    self.update_mco();
                }
                if off == 0x40 {
                    self.retime_wwdg(self.now);
                }
                if matches!(off, 0x10 | 0x14 | 0x20 | 0x24) {
                    self.apply_peripheral_resets(off);
                }
                if matches!(off, 0x40 | 0x44) {
                    self.update_timer_gates();
                    self.update_adc_gate();
                }
                return;
            }
            map::FLASH_IF_BASE => {
                let at = self.flash_if.write(off, value, lanes, self.now);
                self.schedule_flash(at);
                return;
            }
            IWDG_BASE => {
                // KR, PR, RLR take 16-bit values: the lanes hold them.
                let v = (value & lanes) >> (8 * (a & 3));
                let was = self.iwdg.running();
                let at = self.iwdg.write(off, v, self.now);
                if !was && self.iwdg.running() {
                    self.rcc.csr |= 0b11;
                }
                self.schedule_iwdg(at);
                return;
            }
            WWDG_BASE => {
                if !self.gated(0x40, 11, "WWDG", "RCC.APB1ENR.WWDGEN") {
                    if self.wwdg.write(off, value, lanes, self.now) {
                        self.reset_request = Some(ResetCause::WindowWatchdog);
                    }
                    self.schedule_wwdg();
                }
                return;
            }
            CRC_BASE => {
                if !self.gated(0x30, 12, "CRC", "RCC.AHB1ENR.CRCEN") {
                    self.crc.write(off, (value & lanes) >> (8 * (a & 3)));
                }
                return;
            }
            RTC_BASE => {
                if self.backup_open() {
                    self.rtc.write(off, value, lanes, self.now);
                    self.update_rtc(self.now);
                }
                return;
            }
            map::EXTI_BASE => {
                self.exti.write(off, value, lanes);
                return;
            }
            _ if a & !0x1_FFFF == USB_BASE => {
                if !self.gated(0x34, 7, "OTG_FS", "RCC.AHB2ENR.OTGFSEN") {
                    let (now, off) = (self.now, a - USB_BASE);
                    self.with_usb(now, |u, t, sched, bus| {
                        u.write(off, value, lanes, t, sched, bus)
                    });
                    if matches!(off, 0x00C | 0x038 | 0x804) {
                        self.apply_af(now);
                    }
                }
                return;
            }
            SDIO_BASE => {
                if !self.gated(0x44, 11, "SDIO", "RCC.APB2ENR.SDIOEN") {
                    let now = self.now;
                    self.with_sdio(now, |s, t, sched, bus| s.write(off, value, t, sched, bus));
                    if off == 0 {
                        self.apply_af(now);
                    }
                }
                return;
            }
            map::ADC1_BASE => {
                if self.gated(0x44, 8, "ADC1", "RCC.APB2ENR.ADC1EN") {
                    return;
                }
                let trigger = (self.adc.trigger(), self.adc.injected_trigger());
                if self.adc.write(off, value, lanes) == AdcAction::Start {
                    let (now, clocks) = (self.now, self.clocks);
                    self.adc.begin(now, &clocks, &mut self.sched);
                }
                if (self.adc.trigger(), self.adc.injected_trigger()) != trigger {
                    self.update_timer_links();
                }
                return;
            }
            map::SYSCFG_BASE => {
                if !self.gated(0x44, 14, "SYSCFG", "RCC.APB2ENR.SYSCFGEN") {
                    self.syscfg.write(off, value, lanes);
                }
                return;
            }
            map::PWR_BASE => {
                if !self.gated(0x40, 28, "PWR", "RCC.APB1ENR.PWREN") {
                    self.pwr.write(off, value, lanes);
                }
                return;
            }
            _ => {}
        }
        if let Some(i) = USARTS.iter().position(|u| u.1 == a & !0x3FF) {
            let (name, _, _, _, enr, bit, en) = USARTS[i];
            if !self.gated(enr, bit, name, en) {
                let (now, clocks) = (self.now, self.clocks);
                self.usart[i].write(i as u8, off, value, lanes, now, &clocks, &mut self.sched);
                self.usart_after(i, now);
            }
            return;
        }
        if let Some(i) = I2CS.iter().position(|c| c.base == a & !0x3FF) {
            let c = &I2CS[i];
            if !self.gated(0x40, c.enable_bit, c.name, c.enable_name) {
                self.i2c[i].blocked = self.i2c_blocked(i);
                let now = self.now;
                self.with_i2c(i, now, &mut |c, clocks, sched, bus| {
                    c.write(off, value, lanes, now, clocks, sched, i as u8, bus)
                });
                if off == 0 {
                    self.apply_af(now); // SMBA
                }
            }
            return;
        }
        if let Some(i) = SPIS.iter().position(|c| c.base == a & !0x3FF) {
            let c = &SPIS[i];
            if !self.gated(Self::spi_enr(i), c.enable_bit, c.name, c.enable_name) {
                let (now, cycles) = (self.now, self.spi_frame_cycles(i));
                let nss = self.spi[i].drives_nss();
                let idle = self.spi[i].sr & spi::BSY == 0;
                self.spi[i].write(off, value, lanes, now, cycles, &mut self.sched, i as u8);
                if self.spi[i].drives_nss() != nss {
                    self.apply_af(now);
                }
                if self.spi[i].i2s_mode() {
                    self.i2s_start(i, now);
                    if matches!(off, 0x1C | 0x20) {
                        self.update_mco();
                    }
                } else if idle && self.spi[i].sr & spi::BSY != 0 {
                    self.ti_pulse(i, now);
                }
            }
            return;
        }
        if let Some(i) = timer_index(a & !0x3FF) {
            let info = TIMERS[i];
            if !self.gated(timer_enr(i), info.enable_bit, info.name, info.enable_name) {
                let now = self.now;
                self.timers[i].sync(now);
                self.timers[i].write(off, value, lanes, now);
                // CR2, SMCR, CCMR1, CCMR2: what the trigger is used for.
                if matches!(off, 0x04 | 0x08 | 0x18 | 0x1C) {
                    self.update_timer_links();
                }
                self.timer_changed(i, now);
            }
            return;
        }
        self.regs.write(a, value, lanes);
    }

    fn read_inner(&mut self, addr: u32, size: AccessSize) -> Result<u32, BusError> {
        let a = map::resolve_alias(addr);
        if self.flash.contains(a, size) {
            return self.flash.read(a, size);
        }
        if self.sram.contains(a, size) {
            return self.sram.read(a, size);
        }
        if map::is_peripheral_space(a) {
            let word = self.periph_read(a);
            return Ok((word >> ((a & 3) * 8)) & size_mask(size));
        }
        if self.factory.contains(a, size) {
            return self.factory.read(a, size);
        }
        Err(BusError::Unmapped(addr))
    }

    fn write_inner(&mut self, addr: u32, size: AccessSize, value: u32) -> Result<(), BusError> {
        let a = map::resolve_alias(addr);
        if self.sram.contains(a, size) {
            self.sram.write(a, size, value)?;
            if let Some(w) = self.watch {
                if a & !3 == w {
                    let v = self.sram.read(w, AccessSize::Word)?;
                    self.watch_log.push((self.now, v));
                }
            }
            return Ok(());
        }
        if self.flash.contains(a, size) {
            // Programming goes through the FLASH interface: with PG set the
            // write programs the cells, otherwise it only sets an error flag.
            match self
                .flash_if
                .program(&mut self.flash, a, size, value, self.now)
            {
                Ok(at) => self.schedule_flash(Some(at)),
                Err(fault) => {
                    self.warnings.insert(Warning::FlashWrite { fault });
                }
            }
            return Ok(());
        }
        if map::is_peripheral_space(a) {
            let shift = (a & 3) * 8;
            self.periph_write(a, value << shift, size_mask(size) << shift);
            return Ok(());
        }
        Err(BusError::Unmapped(addr))
    }
}

const DMA1_BASE: u32 = 0x4002_6000;
const IWDG_BASE: u32 = 0x4000_3000;
const WWDG_BASE: u32 = 0x4000_2C00;
const RTC_BASE: u32 = 0x4000_2800;
const SDIO_BASE: u32 = 0x4001_2C00;
const USB_BASE: u32 = 0x5000_0000;
const CRC_BASE: u32 = 0x4002_3000;

/// Flash as it leaves the factory: every cell erased (0xFF).
fn erased_flash() -> Memory {
    let mut m = Memory::new(map::FLASH_BASE, map::FLASH_SIZE, false);
    m.load(map::FLASH_BASE, &vec![0xFF; map::FLASH_SIZE]).ok();
    m
}

/// The read-only words ST programs in production: the unique ID, the flash size, the package and the ADC's
/// calibration values, taken at VDDA = 3.3 V as this ADC measures them.
/// The OTP area before them is erased (0xFF), like the reserved words.
fn factory_values() -> Memory {
    let mut m = Memory::new(map::FACTORY_BASE, map::FACTORY_SIZE, false);
    m.load(map::FACTORY_BASE, &[0xFF; map::FACTORY_SIZE]).ok();
    // Wafer X/Y, wafer number and lot number (ASCII), as on a real chip.
    m.load(0x1FFF_7A10, b"\x2A\x00\x35\x00\x0DSIMUCL").ok();
    let half = |v: u32| (v as u16).to_le_bytes();
    for (addr, v) in [
        (0x1FFF_7A22, (map::FLASH_SIZE >> 10) as u32),
        (0x1FFF_7A2A, adc::code12(adc::VREFINT)), // VREFINT_CAL
        (0x1FFF_7A2C, adc::code12(adc::sensor_volts(30.0))), // TS_CAL1
        (0x1FFF_7A2E, adc::code12(adc::sensor_volts(110.0))), // TS_CAL2
        (0x1FFF_7BF0, 1 << 8),                    // LQFP64
    ] {
        m.load(addr, &half(v)).ok();
    }
    m
}
const DMA2_BASE: u32 = 0x4002_6400;

/// Index in [`TIMERS`] of the timer whose register block starts at `base`.
fn timer_index(base: u32) -> Option<usize> {
    TIMERS.iter().position(|t| t.base == base)
}

/// RCC enable register offset of a timer (APB2ENR or APB1ENR).
fn timer_enr(i: usize) -> u32 {
    if TIMERS[i].apb2 {
        0x44
    } else {
        0x40
    }
}

const GPIO_NAMES: [&str; 8] = ["GPIOA", "GPIOB", "GPIOC", "GPIOD", "GPIOE", "", "", "GPIOH"];

/// GPIO port index for an address in the AHB1 GPIO block, if it exists.
fn gpio_port(addr: u32) -> Option<usize> {
    if !(map::GPIOA_BASE..map::GPIOA_BASE + 0x2000).contains(&addr) {
        return None;
    }
    let port = ((addr - map::GPIOA_BASE) / 0x400) as usize;
    // GPIOF/GPIOG are reserved on the STM32F401.
    (port != 5 && port != 6).then_some(port)
}

/// Translate a bit-band alias address → (word address, bit).
fn bit_band(addr: u32) -> Option<(u32, u32)> {
    let (alias, target) = match addr {
        0x2200_0000..=0x23FF_FFFF => (0x2200_0000, 0x2000_0000),
        0x4200_0000..=0x43FF_FFFF => (0x4200_0000, 0x4000_0000),
        _ => return None,
    };
    let off = addr - alias;
    Some((target + ((off >> 5) & !3), (off >> 2) & 31))
}

fn size_mask(size: AccessSize) -> u32 {
    match size {
        AccessSize::Byte => 0xFF,
        AccessSize::Half => 0xFFFF,
        AccessSize::Word => u32::MAX,
    }
}

impl Bus for Stm32f401Bus {
    fn read(&mut self, addr: u32, size: AccessSize) -> Result<u32, BusError> {
        if let Some((word, bit)) = bit_band(addr) {
            let v = (self.read_inner(word, AccessSize::Word)? >> bit) & 1;
            self.service_dma();
            return Ok(v);
        }
        let v = self.read_inner(addr, size);
        if map::is_peripheral_space(addr) {
            self.service_dma();
        }
        v
    }

    fn write(&mut self, addr: u32, size: AccessSize, value: u32) -> Result<(), BusError> {
        if let Some((word, bit)) = bit_band(addr) {
            let old = self.read_inner(word, AccessSize::Word)?;
            let new = if value & 1 != 0 {
                old | (1 << bit)
            } else {
                old & !(1 << bit)
            };
            let r = self.write_inner(word, AccessSize::Word, new);
            self.service_dma();
            return r;
        }
        let r = self.write_inner(addr, size, value);
        if map::is_peripheral_space(addr) {
            self.service_dma();
        }
        r
    }

    fn set_time(&mut self, now: Cycles) {
        self.now = now;
    }

    fn poll(&mut self, sys: &mut CortexM) -> bool {
        // Every interrupt request line, high or low: the NVIC needs both to
        // tell a held level from a new request (see `CortexM::irq_lines`).
        let mut lines = [0u32; simucleo_core::cortexm::NUM_IRQS / 32];
        let mut raise = |irq: u16| lines[irq as usize / 32] |= 1 << (irq % 32);
        for u in &self.usart {
            if u.irq_line() {
                raise(u.irq);
            }
        }
        if self.sdio.irq_line() {
            raise(49);
        }
        if self.usb.irq_line() {
            raise(67);
        }
        if self.adc.irq_line() {
            raise(18);
        }
        if self.flash_if.irq_line() {
            raise(4);
        }
        for s in &self.spi {
            if s.irq_line() {
                raise(s.irq);
            }
        }
        for i in &self.i2c {
            let (ev, er) = i.irq_lines();
            if ev {
                raise(i.irq_ev);
            }
            if er {
                raise(i.irq_er);
            }
        }
        for d in &self.dma {
            for (irq, on) in d.irqs().into_iter().zip(d.irq_lines()) {
                if on {
                    raise(irq);
                }
            }
        }
        for irq in self.exti.irqs() {
            raise(irq);
        }
        if self.wwdg.irq_line() {
            raise(0);
        }
        for t in &self.timers {
            if t.info.advanced {
                if t.irq_update() {
                    raise(t.info.irq_update);
                }
                if t.irq_cc() {
                    raise(t.info.irq_cc);
                }
                // TIM1_BRK_TIM9 and TIM1_TRG_COM_TIM11.
                if t.irq_break() {
                    raise(24);
                }
                if t.irq_trg_com() {
                    raise(26);
                }
            } else if t.irq_any() {
                raise(t.info.irq_update);
            }
        }
        sys.irq_lines(&lines);
        if std::mem::take(&mut self.time_read) {
            sys.time_reads += 1;
        }
        if std::mem::take(&mut self.exti.event) {
            sys.event = true;
        }
        // A register write may have scheduled an event (e.g. a UART frame)
        // earlier than the deadline the CPU was given: hand back control so
        // the machine stops the CPU in time for it.
        let next = self.sched.next_deadline();
        let earlier = match (next, self.known_deadline) {
            (Some(n), Some(k)) => n < k,
            (Some(_), None) => true,
            _ => false,
        };
        std::mem::take(&mut self.clock_changed) || earlier
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn factory_values_match_what_the_adc_measures() {
        let mut bus = Stm32f401Bus::new();
        let mut half = |a: u32| bus.read(a, AccessSize::Half).unwrap();
        assert_eq!(half(0x1FFF_7A2A), 1501, "VREFINT_CAL: 1.21 V of 3.3 V");
        let (t30, t110) = (half(0x1FFF_7A2C) as f64, half(0x1FFF_7A2E) as f64);
        // __LL_ADC_CALC_TEMPERATURE of the sensor at 25 °C.
        let raw = adc::code12(adc::sensor_volts(25.0)) as f64;
        let t = (raw - t30) * 80.0 / (t110 - t30) + 30.0;
        assert!((t - 25.0).abs() < 0.5, "{t}");
        assert_eq!(half(0x1FFF_7A22), 512, "flash size in KB");
        assert_eq!(half(0x1FFF_7800), 0xFFFF, "OTP erased");
        assert_ne!(half(0x1FFF_7A10), 0xFFFF, "unique ID");
        // Read-only, and nothing beyond it.
        assert!(bus.write(0x1FFF_7A2A, AccessSize::Half, 0).is_err());
        assert_eq!(bus.peek(0x1FFF_7A2A, AccessSize::Half), Some(1501));
        assert!(bus.read(0x1FFF_7C00, AccessSize::Half).is_err());
    }

    #[test]
    fn flash_is_erased_programmed_and_erased_through_the_interface() {
        let mut bus = Stm32f401Bus::new();
        let a = 0x0802_0000;
        assert_eq!(
            bus.read_u32(a).unwrap(),
            0xFFFF_FFFF,
            "erased from the factory"
        );
        // A plain store does nothing but flag it (no bus fault).
        bus.write(a, AccessSize::Word, 0).unwrap();
        assert_eq!(bus.read_u32(a).unwrap(), 0xFFFF_FFFF);
        assert!(bus.warnings.contains(&Warning::FlashWrite {
            fault: FlashFault::Locked
        }));
        let f = map::FLASH_IF_BASE;
        bus.write(f + 0x04, AccessSize::Word, 0x4567_0123).unwrap();
        bus.write(f + 0x04, AccessSize::Word, 0xCDEF_89AB).unwrap();
        bus.write(f + 0x10, AccessSize::Word, 2 << 8 | 1).unwrap(); // x32, PG
        bus.write(a, AccessSize::Word, 0xCAFE_F00D).unwrap();
        assert_ne!(bus.read_u32(f + 0x0C).unwrap() & flash::BSY, 0);
        bus.run_events(16 * 16 + 1);
        assert_eq!(bus.read_u32(f + 0x0C).unwrap() & flash::BSY, 0);
        assert_eq!(bus.read_u32(a).unwrap(), 0xCAFE_F00D);
        // Sector 5 erase, with the end-of-operation interrupt.
        let cr = 1 << 24 | 2 << 8 | 5 << 3 | 2;
        bus.write(f + 0x10, AccessSize::Word, cr).unwrap();
        bus.write(f + 0x10, AccessSize::Word, cr | 1 << 16).unwrap();
        let end = bus.next_deadline().unwrap();
        assert_eq!(end - bus.now, 1_100_000 * 16, "1.1 s at 16 MHz");
        bus.run_events(end);
        assert_eq!(bus.read_u32(a).unwrap(), 0xFFFF_FFFF);
        assert_eq!(bus.flash_if.erase_counts[5], 1);
        let mut sys = CortexM::new();
        bus.poll(&mut sys);
        assert_ne!(
            sys.peek(0xE000_E200, AccessSize::Word) & (1 << 4),
            0,
            "FLASH IRQ pending in NVIC_ISPR0"
        );
        // Cells survive a reset; the interface locks again.
        bus.flash_if.write(0x10, 0, u32::MAX, 0);
        bus.write(f + 0x10, AccessSize::Word, 2 << 8 | 1).unwrap();
        bus.write(a + 4, AccessSize::Word, 0x1234).unwrap();
        bus.run_events(end + 1000);
        bus.system_reset(ResetCause::Pin);
        assert_eq!(bus.read_u32(a + 4).unwrap(), 0x1234);
        assert_ne!(bus.read_u32(f + 0x10).unwrap() & 1 << 31, 0);
    }

    #[test]
    fn the_independent_watchdog_resets_unless_refreshed() {
        let mut bus = Stm32f401Bus::new();
        let kr = 0x4000_3000;
        bus.write(kr, AccessSize::Word, 0x5555).unwrap();
        bus.write(kr + 4, AccessSize::Word, 0).unwrap(); // /4
        bus.write(kr + 8, AccessSize::Word, 799).unwrap(); // 100 ms
        bus.write(kr, AccessSize::Word, 0xCCCC).unwrap();
        assert_eq!(bus.rcc.csr & 0b11, 0b11, "LSI forced on");
        // Refreshed at 50 ms, it does not fire at 100 ms.
        bus.run_events(800_000);
        Bus::set_time(&mut bus, 800_000);
        bus.write(kr, AccessSize::Word, 0xAAAA).unwrap();
        bus.run_events(1_700_000);
        assert!(bus.take_reset_request().is_none());
        bus.run_events(2_400_001);
        assert_eq!(bus.take_reset_request(), Some(ResetCause::Watchdog));
        bus.system_reset(ResetCause::Watchdog);
        assert_ne!(bus.rcc.csr & 1 << 29, 0, "IWDGRSTF");
        assert!(!bus.iwdg.running(), "stopped by the reset");
    }

    #[test]
    fn receive_only_spi_is_logged_for_probes_without_mosi() {
        // A MAX6675-style read: SPI1 RXONLY master, SCK on PA5 and MISO on
        // PA6, MOSI (PA7) left as a plain GPIO; probes on PA5 and PA6.
        let mut bus = Stm32f401Bus::new();
        bus.write(map::RCC_BASE + 0x30, AccessSize::Word, 1)
            .unwrap(); // GPIOAEN
        bus.write(map::RCC_BASE + 0x44, AccessSize::Word, 1 << 12)
            .unwrap(); // SPI1EN
        bus.write(
            map::GPIOA_BASE,
            AccessSize::Word,
            0xA800_0000 | 0b1010 << 10,
        )
        .unwrap(); // PA5, PA6 alternate
        bus.write(map::GPIOA_BASE + 0x20, AccessSize::Word, 0x55 << 20)
            .unwrap(); // AF5
        bus.probe_mask[0] = 1 << 5 | 1 << 6;
        let cr1 = 1 << 2 | 1 << 9 | 1 << 8 | 1 << 10 | 7 << 3; // MSTR SSM SSI RXONLY, /256
        bus.write(0x4001_3000, AccessSize::Word, cr1).unwrap();
        bus.write(0x4001_3000, AccessSize::Word, cr1 | 1 << 6)
            .unwrap(); // SPE
        bus.run_events(200_000);
        let spi: Vec<_> = bus
            .take_wire_events()
            .into_iter()
            .filter_map(|e| match e {
                WireEvent::Spi {
                    sck, mosi, miso, ..
                } => Some((sck, mosi, miso)),
                _ => None,
            })
            .collect();
        assert!(!spi.is_empty(), "receive-only frames reach the probes");
        assert_eq!(spi[0], ((0, 5), None, Some((0, 6))));
    }

    #[test]
    fn boot_alias_maps_to_flash() {
        let mut bus = Stm32f401Bus::new();
        bus.load(map::FLASH_BASE, &0x2001_8000u32.to_le_bytes())
            .unwrap();
        assert_eq!(bus.read_u32(0x0000_0000).unwrap(), 0x2001_8000);
        assert_eq!(bus.read_u32(map::FLASH_BASE).unwrap(), 0x2001_8000);
    }

    #[test]
    fn unmodelled_peripherals_keep_values_and_are_counted() {
        let mut bus = Stm32f401Bus::new();
        // (TIM8 is in the vendor's file but not in this chip.)
        let tim8_psc = 0x4001_0428;
        let reset = regmap::register_at(tim8_psc).unwrap().1.reset;
        assert_eq!(bus.read_u32(tim8_psc).unwrap(), reset, "SVD reset value");
        bus.write(tim8_psc, AccessSize::Word, 0x81).unwrap();
        assert_eq!(bus.read_u32(tim8_psc).unwrap(), 0x81);
        assert_eq!(bus.regs.accesses.len(), 2);
        assert_eq!(regmap::describe(tim8_psc), "TIM8.PSC");
    }

    #[test]
    fn gpio_needs_its_clock() {
        let mut bus = Stm32f401Bus::new();
        bus.write(map::GPIOA_BASE, AccessSize::Word, 1 << 10)
            .unwrap();
        assert_eq!(
            bus.read_u32(map::GPIOA_BASE).unwrap(),
            0,
            "clock off: write lost, reads 0"
        );
        assert!(bus.warnings.contains(&Warning::ClockDisabled {
            peripheral: "GPIOA",
            enable_bit: "RCC.AHB1ENR.GPIOAEN"
        }));
        bus.write(map::RCC_BASE + 0x30, AccessSize::Word, 1)
            .unwrap();
        bus.write(map::GPIOA_BASE, AccessSize::Word, 0xA800_0000 | 1 << 10)
            .unwrap();
        assert_eq!(bus.read_u32(map::GPIOA_BASE).unwrap(), 0xA800_0400);
    }

    #[test]
    fn bit_banding_sram_and_gpio() {
        let mut bus = Stm32f401Bus::new();
        bus.write(map::RCC_BASE + 0x30, AccessSize::Word, 1)
            .unwrap();
        // SRAM word 0x2000_0010, bit 3
        bus.write(0x2200_0000 + 0x10 * 32 + 3 * 4, AccessSize::Word, 1)
            .unwrap();
        assert_eq!(bus.read_u32(0x2000_0010).unwrap(), 1 << 3);
        assert_eq!(bus.read_u32(0x2200_0000 + 0x10 * 32 + 3 * 4).unwrap(), 1);
        // GPIOA ODR bit 5 via the peripheral alias
        bus.write(map::GPIOA_BASE, AccessSize::Word, 1 << 10)
            .unwrap();
        let odr5 = 0x4200_0000 + (map::GPIOA_BASE + 0x14 - 0x4000_0000) * 32 + 5 * 4;
        bus.write(odr5, AccessSize::Word, 1).unwrap();
        assert!(bus.gpio[0].level(5));
        assert_eq!(bus.pin_events.last().unwrap().level, Some(true));
    }

    #[test]
    fn rcc_reset_bits_reset_the_peripheral() {
        let mut bus = Stm32f401Bus::new();
        let usart2 = map::USART2_BASE;
        bus.write(map::RCC_BASE + 0x40, AccessSize::Word, 1 << 17)
            .unwrap(); // USART2EN
        bus.write(usart2 + 0x08, AccessSize::Word, 0x16D).unwrap();
        bus.write(usart2 + 0x0C, AccessSize::Word, 0x200C).unwrap();
        bus.write(usart2 + 0x04, AccessSize::Word, b'x' as u32)
            .unwrap();
        assert!(bus.next_deadline().is_some(), "a frame is being sent");
        // __HAL_RCC_USART2_FORCE_RESET(); __HAL_RCC_USART2_RELEASE_RESET();
        bus.write(map::RCC_BASE + 0x20, AccessSize::Word, 1 << 17)
            .unwrap();
        bus.write(map::RCC_BASE + 0x20, AccessSize::Word, 0)
            .unwrap();
        assert_eq!(bus.read_u32(usart2 + 0x08).unwrap(), 0);
        assert_eq!(bus.read_u32(usart2 + 0x0C).unwrap(), 0);
        bus.run_events(1_000_000);
        assert!(
            bus.terminal_take(1).is_empty(),
            "the frame in flight was dropped"
        );

        // A timer (TIM3) and GPIO.
        bus.write(0x4000_042C, AccessSize::Word, 123).unwrap();
        bus.write(map::RCC_BASE + 0x20, AccessSize::Word, 1 << 1)
            .unwrap(); // TIM3RST
        assert_eq!(
            bus.read_u32(0x4000_042C).unwrap(),
            regmap::register_at(0x4000_042C).unwrap().1.reset
        );
        bus.write(map::RCC_BASE + 0x30, AccessSize::Word, 1)
            .unwrap();
        bus.write(map::GPIOA_BASE, AccessSize::Word, 0xA800_0400)
            .unwrap();
        bus.write(map::RCC_BASE + 0x10, AccessSize::Word, 1)
            .unwrap(); // GPIOARST
        assert_eq!(bus.read_u32(map::GPIOA_BASE).unwrap(), 0xA800_0000);
    }

    #[test]
    fn mco_puts_a_clock_on_its_pin_when_someone_looks() {
        let mut bus = Stm32f401Bus::new();
        bus.write(map::RCC_BASE + 0x30, AccessSize::Word, 1)
            .unwrap();
        // HSI (16 MHz, also HCLK) on PA8, not divided: too fast to show.
        bus.write(map::GPIOA_BASE, AccessSize::Word, 0xA802_0000)
            .unwrap();
        assert_eq!(bus.next_deadline(), None, "nobody looks");
        bus.probe_mask[0] = 1 << 8;
        bus.sync_wire_logging();
        let hz = 16_000_000;
        assert!(bus
            .warnings
            .contains(&Warning::McoTooFast { output: 1, hz }));
        // Divided by 5: 3.2 MHz, 5 cycles a period.
        bus.write(map::RCC_BASE + 0x08, AccessSize::Word, 7 << 24)
            .unwrap();
        bus.pin_events.clear();
        bus.run_events(50);
        let rises = |b: &Stm32f401Bus| {
            let up = |e: &&PinEvent| e.level == Some(true);
            b.pin_events.iter().filter(up).count()
        };
        assert_eq!(rises(&bus), 10);
        // LSE: nothing before it runs, then 32.768 kHz.
        bus.write(map::RCC_BASE + 0x08, AccessSize::Word, 1 << 21)
            .unwrap();
        bus.pin_events.clear();
        bus.now = 1000;
        bus.run_events(1000);
        assert_eq!(rises(&bus), 0);
        bus.write(map::RCC_BASE + 0x40, AccessSize::Word, 1 << 28)
            .unwrap();
        bus.write(map::PWR_BASE, AccessSize::Word, 1 << 8).unwrap();
        bus.write(map::RCC_BASE + 0x70, AccessSize::Word, 1)
            .unwrap();
        bus.pin_events.clear();
        bus.run_events(1000 + 1_600_000);
        assert_eq!(rises(&bus), 3277);
    }

    #[test]
    fn a_memory_to_memory_transfer_takes_its_bus_cycles() {
        let mut bus = Stm32f401Bus::new();
        bus.write(map::RCC_BASE + 0x30, AccessSize::Word, 1 << 22)
            .unwrap();
        for i in 0..64 {
            bus.write(0x2000_0000 + 4 * i, AccessSize::Word, i * 3)
                .unwrap();
        }
        // DMA2 stream 1: 64 words, both pointers incremented, FIFO.
        let s1 = 0x4002_6400 + 0x10 + 0x18;
        for (reg, v) in [
            (0x04, 64),
            (0x08, 0x2000_0000),
            (0x0C, 0x2000_1000),
            (0x14, 0x27),
            (0x00, 2 << 13 | 2 << 11 | 1 << 10 | 1 << 9 | 2 << 6 | 1),
        ] {
            bus.write(s1 + reg, AccessSize::Word, v).unwrap();
        }
        assert!(bus.dma[1].streams[1].enabled(), "on its way");
        while let Some(at) = bus.next_deadline().filter(|&at| at < 16 * 24) {
            bus.run_events(at);
        }
        assert_eq!(bus.dma[1].streams[1].ndtr, 4);
        bus.run_events(16 * 24);
        assert!(!bus.dma[1].streams[1].enabled());
        assert_ne!(bus.dma[1].flags(1) & dma::TCIF, 0);
        for i in 0..64 {
            assert_eq!(bus.read_u32(0x2000_1000 + 4 * i).unwrap(), i * 3);
        }
    }

    #[test]
    fn pin_edges_reach_the_nvic_through_exti() {
        let mut bus = Stm32f401Bus::new();
        let mut sys = CortexM::new();
        // GPIOC clock, PC13 input; EXTI13 ← port C, falling edge, unmasked.
        bus.write(map::RCC_BASE + 0x30, AccessSize::Word, 1 << 2)
            .unwrap();
        bus.write(map::RCC_BASE + 0x44, AccessSize::Word, 1 << 14)
            .unwrap(); // SYSCFGEN
        bus.set_external(2, 13, Some(true));
        bus.write(map::SYSCFG_BASE + 0x14, AccessSize::Word, 2 << 4)
            .unwrap();
        bus.write(map::EXTI_BASE + 0x0C, AccessSize::Word, 1 << 13)
            .unwrap();
        bus.write(map::EXTI_BASE, AccessSize::Word, 1 << 13)
            .unwrap();
        bus.set_external(2, 13, Some(false));
        assert_eq!(bus.read_u32(map::EXTI_BASE + 0x14).unwrap(), 1 << 13);
        bus.poll(&mut sys);
        assert_ne!(
            sys.peek(0xE000_E204, AccessSize::Word) & (1 << 8),
            0,
            "EXTI15_10 pending in NVIC_ISPR1"
        );
        // A different port on the same line is ignored.
        bus.write(map::EXTI_BASE + 0x14, AccessSize::Word, 1 << 13)
            .unwrap();
        bus.set_external(0, 13, Some(true));
        bus.set_external(0, 13, Some(false));
        assert_eq!(bus.read_u32(map::EXTI_BASE + 0x14).unwrap(), 0);
        // An output toggled by firmware is an edge too.
        bus.write(map::SYSCFG_BASE + 0x08, AccessSize::Word, 0)
            .unwrap();
        bus.write(map::RCC_BASE + 0x30, AccessSize::Word, 1)
            .unwrap();
        bus.write(map::GPIOA_BASE, AccessSize::Word, 1 << 2 | 0xA800_0000)
            .unwrap(); // PA1 output
        bus.write(map::EXTI_BASE + 0x08, AccessSize::Word, 1 << 1)
            .unwrap();
        bus.write(map::EXTI_BASE, AccessSize::Word, 1 << 1).unwrap();
        bus.write(map::GPIOA_BASE + 0x18, AccessSize::Word, 1 << 1)
            .unwrap();
        assert_eq!(bus.read_u32(map::EXTI_BASE + 0x14).unwrap(), 1 << 1);
    }

    #[test]
    fn tim2_pwm_drives_ld2_through_its_alternate_function() {
        let mut bus = Stm32f401Bus::new();
        let mut sys = CortexM::new();
        let w = |bus: &mut Stm32f401Bus, a: u32, v: u32| {
            bus.write(a, AccessSize::Word, v).unwrap();
        };
        w(&mut bus, map::RCC_BASE + 0x30, 1); // GPIOAEN
        w(&mut bus, map::RCC_BASE + 0x40, 1); // TIM2EN
        w(&mut bus, map::GPIOA_BASE, 0xA800_0000 | 2 << 10); // PA5 AF
        w(&mut bus, map::GPIOA_BASE + 0x20, 1 << 20); // AF1 = TIM2_CH1
        let tim2 = map::TIM2_BASE;
        w(&mut bus, tim2 + 0x28, 15); // 16 MHz / 16 = 1 MHz
        w(&mut bus, tim2 + 0x2C, 999); // 1 kHz
        w(&mut bus, tim2 + 0x34, 250); // 25 %
        w(&mut bus, tim2 + 0x18, 6 << 4 | 1 << 3); // PWM1, preload
        w(&mut bus, tim2 + 0x20, 1); // CC1E
        w(&mut bus, tim2 + 0x14, 1); // UG
        w(&mut bus, tim2 + 0x0C, 1); // UIE
        w(&mut bus, tim2, 1 << 7 | 1); // ARPE | CEN
        assert!(bus.gpio[0].level(5), "PWM starts high");
        bus.pin_events.clear();
        for t in (0..=32_000u64).step_by(100) {
            bus.set_time(t);
            bus.run_events(t);
        }
        let edges: Vec<_> = bus.pin_events.iter().map(|e| (e.time, e.level)).collect();
        assert_eq!(
            edges,
            vec![
                (4_000, Some(false)),
                (16_000, Some(true)),
                (20_000, Some(false)),
                (32_000, Some(true)),
            ]
        );
        bus.poll(&mut sys);
        assert_ne!(
            sys.peek(0xE000_E100 + 0x100, AccessSize::Word) & (1 << 28),
            0,
            "TIM2 update interrupt pending"
        );
        // Reading CNT of a running timer counts as a time read.
        let before = sys.time_reads;
        bus.set_time(32_123);
        assert_eq!(bus.read_u32(tim2 + 0x24).unwrap(), 7);
        bus.poll(&mut sys);
        assert_eq!(sys.time_reads, before + 1);
    }

    #[test]
    fn tim1_complementary_pair_on_pa8_pa7_with_dead_time_and_bkin_on_pa6() {
        let mut bus = Stm32f401Bus::new();
        let mut sys = CortexM::new();
        let w = |bus: &mut Stm32f401Bus, a: u32, v: u32| {
            bus.write(a, AccessSize::Word, v).unwrap();
        };
        w(&mut bus, map::RCC_BASE + 0x30, 1); // GPIOAEN
        w(&mut bus, map::RCC_BASE + 0x44, 1); // TIM1EN
                                              // PA6 (BKIN), PA7 (CH1N), PA8 (CH1): AF1.
        w(
            &mut bus,
            map::GPIOA_BASE,
            0xA800_0000 | 2 << 12 | 2 << 14 | 2 << 16,
        );
        w(&mut bus, map::GPIOA_BASE + 0x20, 1 << 24 | 1 << 28);
        w(&mut bus, map::GPIOA_BASE + 0x24, 1);
        let tim1 = map::TIM1_BASE;
        w(&mut bus, tim1 + 0x2C, 99); // 100-cycle period at 16 MHz
        w(&mut bus, tim1 + 0x34, 40);
        w(&mut bus, tim1 + 0x18, 6 << 4); // PWM1
        w(&mut bus, tim1 + 0x20, 1 | 1 << 2); // CC1E | CC1NE
        w(&mut bus, tim1 + 0x0C, 1 << 7); // BIE
                                          // MOE | OSSI | BKE | BKP (active high), dead time 8 cycles.
        w(
            &mut bus,
            tim1 + 0x44,
            1 << 15 | 1 << 10 | 1 << 12 | 1 << 13 | 8,
        );
        bus.set_external(0, 6, Some(false));
        bus.pin_events.clear();
        w(&mut bus, tim1, 1); // CEN
        for t in 0..=220u64 {
            bus.set_time(t);
            bus.run_events(t);
        }
        let edges = |bus: &Stm32f401Bus, pin: u8| -> Vec<_> {
            bus.pin_events
                .iter()
                .filter(|e| e.port == 0 && e.pin == pin)
                .map(|e| (e.time, e.level))
                .collect()
        };
        assert_eq!(
            edges(&bus, 8),
            vec![
                (8, Some(true)),
                (40, Some(false)),
                (108, Some(true)),
                (140, Some(false)),
                (208, Some(true)),
            ]
        );
        assert_eq!(
            edges(&bus, 7),
            vec![
                (48, Some(true)),
                (100, Some(false)),
                (148, Some(true)),
                (200, Some(false))
            ]
        );
        // BKIN high: the break. Both pins go to their idle level (OIS1 =
        // OIS1N = 0) at once and the break interrupt is pending.
        bus.pin_events.clear();
        bus.set_external(0, 6, Some(true));
        assert_eq!(edges(&bus, 8), vec![(220, Some(false))]);
        assert!(!bus.gpio[0].level(7));
        assert_eq!(bus.read_u32(tim1 + 0x44).unwrap() & 1 << 15, 0, "MOE off");
        assert_ne!(bus.read_u32(tim1 + 0x10).unwrap() & 1 << 7, 0, "BIF");
        bus.poll(&mut sys);
        assert_ne!(
            sys.peek(0xE000_E200, AccessSize::Word) & (1 << 24),
            0,
            "TIM1_BRK_TIM9 interrupt pending"
        );
        for t in 220..=500u64 {
            bus.set_time(t);
            bus.run_events(t);
        }
        assert_eq!(edges(&bus, 8).len(), 1, "no PWM while broken");
    }

    #[test]
    fn dma_feeds_pwm_duty_cycles_from_memory() {
        // TIM3 CH1 PWM on PA6; DMA1 stream 4 channel 5 (TIM3_CH1) writes
        // CCR1 from a table at every compare event: the classic NeoPixel
        // set-up.
        let mut bus = Stm32f401Bus::new();
        let w = |bus: &mut Stm32f401Bus, a: u32, v: u32| {
            bus.write(a, AccessSize::Word, v).unwrap();
        };
        let duties = [30u16, 60, 30, 60, 0];
        for (i, d) in duties.iter().enumerate() {
            bus.write(0x2000_0100 + 2 * i as u32, AccessSize::Half, *d as u32)
                .unwrap();
        }
        w(&mut bus, map::RCC_BASE + 0x30, 1 | 1 << 21); // GPIOAEN, DMA1EN
        w(&mut bus, map::RCC_BASE + 0x40, 1 << 1); // TIM3EN
        w(&mut bus, map::GPIOA_BASE, 0xA800_0000 | 2 << 12); // PA6 AF
        w(&mut bus, map::GPIOA_BASE + 0x20, 2 << 24); // AF2 = TIM3_CH1
        let s4 = DMA1_BASE + 0x10 + 0x18 * 4;
        w(&mut bus, s4 + 0x04, duties.len() as u32);
        w(&mut bus, s4 + 0x08, map::TIM3_BASE + 0x34);
        w(&mut bus, s4 + 0x0C, 0x2000_0100);
        // Channel 5, memory → peripheral, MINC, 16-bit both sides, TCIE.
        w(
            &mut bus,
            s4,
            5 << 25 | 1 << 13 | 1 << 11 | 1 << 10 | 1 << 6 | 1 << 4 | 1,
        );
        let tim3 = map::TIM3_BASE;
        w(&mut bus, tim3 + 0x2C, 99); // 100-cycle period at 16 MHz
        w(&mut bus, tim3 + 0x18, 6 << 4 | 1 << 3); // PWM1, preload
        w(&mut bus, tim3 + 0x20, 1); // CC1E
        w(&mut bus, tim3 + 0x0C, 1 << 9); // CC1DE
        w(&mut bus, tim3, 1 << 7 | 1); // ARPE | CEN
        bus.pin_events.clear();
        for t in 0..=800u64 {
            bus.set_time(t);
            bus.run_events(t);
        }
        // High time of each period follows the table, one period late
        // (CCR is preloaded): 0, 30, 60, 30, 60, then 0.
        let highs: Vec<u64> = bus
            .pin_events
            .windows(2)
            .filter(|p| p[0].level == Some(true))
            .map(|p| p[1].time - p[0].time)
            .collect();
        assert_eq!(highs, [30, 60, 30, 60], "{:?}", bus.pin_events);
        assert!(!bus.dma[0].streams[4].enabled(), "transfer complete");
        assert_ne!(bus.dma[0].flags(4) & dma::TCIF, 0);
        assert!(bus.dma[0].irq_lines()[4]);
    }

    #[test]
    fn input_capture_sees_external_edges_on_its_pin() {
        // TIM2 CH1 on PA0 (AF1), rising-edge capture; the pin is driven
        // from outside, not by the timer.
        let mut bus = Stm32f401Bus::new();
        let w = |bus: &mut Stm32f401Bus, a: u32, v: u32| {
            bus.write(a, AccessSize::Word, v).unwrap();
        };
        w(&mut bus, map::RCC_BASE + 0x30, 1); // GPIOAEN
        w(&mut bus, map::RCC_BASE + 0x40, 1); // TIM2EN
        w(&mut bus, map::GPIOA_BASE, 0xA800_0000 | 2); // PA0 AF
        w(&mut bus, map::GPIOA_BASE + 0x20, 1); // AF1 = TIM2_CH1
        let tim2 = map::TIM2_BASE;
        w(&mut bus, tim2 + 0x18, 1); // CC1S = TI1
        w(&mut bus, tim2 + 0x20, 1); // CC1E, rising
        w(&mut bus, tim2, 1); // CEN
        assert_eq!(
            bus.gpio[0].driven(0),
            None,
            "an input channel drives nothing"
        );
        bus.set_time(500);
        bus.set_external(0, 0, Some(true));
        assert!(bus.gpio[0].level(0));
        bus.set_time(600);
        assert_eq!(
            bus.read_u32(tim2 + 0x34).unwrap(),
            500,
            "captured at the edge"
        );
        assert_eq!(
            bus.read_u32(tim2 + 0x10).unwrap() & 2,
            0,
            "reading CCR1 cleared CC1IF"
        );
    }

    #[test]
    fn dma_sends_a_string_through_usart2() {
        let mut bus = Stm32f401Bus::new();
        let w = |bus: &mut Stm32f401Bus, a: u32, v: u32| {
            bus.write(a, AccessSize::Word, v).unwrap();
        };
        for (i, b) in b"DMA!".iter().enumerate() {
            bus.write(0x2000_0200 + i as u32, AccessSize::Byte, *b as u32)
                .unwrap();
        }
        w(&mut bus, map::RCC_BASE + 0x30, 1 << 21); // DMA1EN
        w(&mut bus, map::RCC_BASE + 0x40, 1 << 17); // USART2EN
        let u2 = map::USART2_BASE;
        w(&mut bus, u2 + 0x08, 139); // 115200 Bd at 16 MHz
        w(&mut bus, u2 + 0x14, 1 << 7); // DMAT
        w(&mut bus, u2 + 0x0C, 1 << 13 | 1 << 3); // UE | TE
        let s6 = DMA1_BASE + 0x10 + 0x18 * 6;
        w(&mut bus, s6 + 0x04, 4);
        w(&mut bus, s6 + 0x08, u2 + 0x04);
        w(&mut bus, s6 + 0x0C, 0x2000_0200);
        w(&mut bus, s6, 4 << 25 | 1 << 10 | 1 << 6 | 1);
        for t in (0..=10_000u64).step_by(50) {
            bus.set_time(t);
            bus.run_events(t);
        }
        let text: Vec<u8> = bus.terminal_take(1).iter().map(|b| b.byte).collect();
        assert_eq!(text, b"DMA!");
        assert_eq!(bus.read_u32(s6 + 0x04).unwrap(), 0);
    }

    #[test]
    fn usart1_and_usart6_run_from_pclk2_and_are_routed_by_af() {
        let mut bus = Stm32f401Bus::new();
        let mut sys = CortexM::new();
        let w = |bus: &mut Stm32f401Bus, a: u32, v: u32| bus.write(a, AccessSize::Word, v).unwrap();
        // GPIOA and GPIOC clocks; USART1EN, USART6EN; APB2 at 16 MHz.
        w(&mut bus, map::RCC_BASE + 0x30, 0b101);
        w(&mut bus, map::RCC_BASE + 0x44, 1 << 4 | 1 << 5);
        assert_eq!(bus.usart_pins(0), (None, None));
        // PA9/PA10 AF7 (USART1), PC6/PC7 AF8 (USART6).
        w(&mut bus, 0x4002_0000, 0xA800_0000 | 0b1010 << 18);
        w(&mut bus, 0x4002_0024, 7 << 4 | 7 << 8);
        w(&mut bus, 0x4002_0800, 0b1010 << 12);
        w(&mut bus, 0x4002_0820, 8 << 24 | 8 << 28);
        assert_eq!(bus.usart_pins(0), (Some((0, 9)), Some((0, 10))));
        assert_eq!(bus.usart_pins(2), (Some((2, 6)), Some((2, 7))));
        assert_eq!(bus.usart_pins(1), (None, None), "PA2/PA3 not in AF mode");
        // The wrong AF number routes nothing.
        w(&mut bus, 0x4002_0024, 8 << 4 | 7 << 8);
        assert_eq!(bus.usart_pins(0), (None, Some((0, 10))));
        w(&mut bus, 0x4002_0024, 7 << 4 | 7 << 8);
        let (u1, u6) = (map::USART1_BASE, 0x4001_1400);
        for (u, brr) in [(u1, 1667), (u6, 139)] {
            w(&mut bus, u + 0x08, brr); // 9600 / 115200 Bd at 16 MHz
            w(&mut bus, u + 0x0C, 1 << 13 | 1 << 3 | 1 << 2 | 1 << 5); // UE TE RE RXNEIE
        }
        assert!((bus.usart_baud(0).unwrap() - 9598.1).abs() < 1.0);
        assert!((bus.usart_baud(2).unwrap() - 115_107.9).abs() < 1.0);
        bus.usart[0].host_baud = 9600;
        w(&mut bus, u1 + 0x04, b'1' as u32);
        w(&mut bus, u6 + 0x04, b'6' as u32);
        bus.terminal_send(0, b"a");
        for t in (0..=40_000u64).step_by(100) {
            bus.set_time(t);
            bus.run_events(t);
        }
        let got = |bus: &mut Stm32f401Bus, i| -> Vec<(u8, bool)> {
            bus.terminal_take(i)
                .iter()
                .map(|b| (b.byte, b.garbled))
                .collect()
        };
        assert_eq!(got(&mut bus, 0), [(b'1', false)]);
        assert_eq!(got(&mut bus, 2), [(b'6', false)]);
        assert_eq!(got(&mut bus, 1), []);
        // The byte typed at 9600 arrived on USART1, whose IRQ is 37.
        assert_eq!(bus.usart[0].sr & usart::RXNE, usart::RXNE);
        assert_eq!(bus.read_u32(u1 + 0x04).unwrap(), b'a' as u32);
        bus.terminal_send(2, b"z");
        for t in (40_000..=60_000u64).step_by(100) {
            bus.set_time(t);
            bus.run_events(t);
        }
        bus.poll(&mut sys);
        assert_ne!(
            sys.peek(0xE000_E200 + 8, AccessSize::Word) & (1 << (71 - 64)),
            0,
            "USART6 IRQ 71 pending"
        );
    }

    type Wire = ((u8, u8), (u8, u8));

    /// Wires between MCU pins, and a device on a synchronous USART's CK
    /// that answers with the byte before.
    struct Jumpers {
        wires: Vec<Wire>,
        clocked: std::rc::Rc<std::cell::RefCell<Vec<u8>>>,
    }

    impl ExternalCircuit for Jumpers {
        fn pins(&self) -> Vec<(u8, u8)> {
            self.wires.iter().flat_map(|&(a, b)| [a, b]).collect()
        }
        fn update(&mut self, _: Cycles, drives: &[PinDrive]) -> Option<Vec<Option<bool>>> {
            let level = |d: PinDrive| match d {
                PinDrive::High => Some(true),
                PinDrive::Low => Some(false),
                _ => None,
            };
            Some(
                drives
                    .chunks(2)
                    .flat_map(|d| [level(d[1]), level(d[0])])
                    .collect(),
            )
        }
        fn connected(&self, a: (u8, u8), b: (u8, u8)) -> bool {
            self.wires.contains(&(a, b)) || self.wires.contains(&(b, a))
        }
        fn voltage(&self, _: u8, _: u8) -> Option<f64> {
            Some(3.3) // pull-ups
        }
        fn spi(&mut self, _: Cycles, _: (u8, u8), _: (u8, u8), _: Option<(u8, u8)>, out: u8) -> u8 {
            let mut c = self.clocked.borrow_mut();
            let last = c.last().copied().unwrap_or(0);
            c.push(out);
            last
        }
    }

    const U1: u32 = map::USART1_BASE;
    const U6: u32 = 0x4001_1400;

    /// USART1 on PA9/PA10, its CTS on PA11 and CK on PA8, USART6 on
    /// PC6/PC7, PC8 an output; both at 115200 baud from 16 MHz.
    fn two_usarts(wires: &[Wire]) -> (Stm32f401Bus, std::rc::Rc<std::cell::RefCell<Vec<u8>>>) {
        let mut bus = Stm32f401Bus::new();
        for (a, v) in [
            (map::RCC_BASE + 0x30, 0b101),
            (map::RCC_BASE + 0x44, 1 << 4 | 1 << 5),
            (0x4002_0000, 0xA800_0000 | 0b10_1010_1010 << 16),
            (0x4002_0024, 0x7_7777),
            (0x4002_0800, 0b01_1010 << 12),
            (0x4002_0820, 8 << 24 | 8 << 28),
            (U1 + 0x08, 139),
            (U6 + 0x08, 139),
        ] {
            bus.write(a, AccessSize::Word, v).unwrap();
        }
        let clocked = std::rc::Rc::default();
        bus.set_circuit(Some(Box::new(Jumpers {
            wires: wires.to_vec(),
            clocked: std::rc::Rc::clone(&clocked),
        })));
        (bus, clocked)
    }

    fn put(bus: &mut Stm32f401Bus, a: u32, v: u32) {
        bus.write(a, AccessSize::Word, v).unwrap();
    }

    /// Let `n` frames of 10 bits pass.
    fn frames(bus: &mut Stm32f401Bus, n: f64) {
        let end = bus.now + (n * 1390.0) as Cycles;
        while let Some(at) = bus.next_deadline().filter(|&at| at <= end) {
            bus.set_time(at);
            bus.run_events(at);
        }
        bus.set_time(end);
        bus.run_events(end);
    }

    const UE_TE_RE: u32 = 1 << 13 | 1 << 3 | 1 << 2;

    #[test]
    fn a_wire_joins_two_usarts_and_their_formats_must_agree() {
        let (mut bus, _) = two_usarts(&[((0, 9), (2, 7))]);
        put(&mut bus, U1 + 0x0C, UE_TE_RE);
        put(&mut bus, U6 + 0x0C, UE_TE_RE);
        put(&mut bus, U1 + 0x04, 0x5A);
        frames(&mut bus, 1.1);
        assert_eq!(bus.read_u32(U6).unwrap() & 0x3F, usart::RXNE);
        assert_eq!(bus.read_u32(U6 + 0x04).unwrap(), 0x5A);
        frames(&mut bus, 1.0);
        assert_eq!(bus.read_u32(U6).unwrap() & 0x3F, usart::IDLE);
        // Even parity against 8N1: 0x5A has an even number of ones, its
        // ninth bit (the stop bit) is 1.
        put(&mut bus, U6 + 0x0C, UE_TE_RE | 1 << 12 | 1 << 10);
        put(&mut bus, U1 + 0x04, 0x5A);
        frames(&mut bus, 1.1);
        assert_eq!(bus.read_u32(U6).unwrap() & 0xF, usart::PE);
        bus.read_u32(U6 + 0x04).unwrap();
        // A receiver at twice the rate finds no stop bit after a run of 0s.
        put(&mut bus, U6 + 0x0C, UE_TE_RE);
        put(&mut bus, U6 + 0x08, 70);
        put(&mut bus, U1 + 0x04, 0x00);
        frames(&mut bus, 1.1);
        assert_ne!(bus.read_u32(U6).unwrap() & usart::FE, 0);
        assert_eq!(bus.usart[0].sr & usart::RXNE, 0, "USART1 hears nothing");
    }

    #[test]
    fn cts_holds_the_next_character_and_rts_follows_the_receiver() {
        // PC8 (an output) drives USART1's CTS.
        let (mut bus, _) = two_usarts(&[((0, 9), (0, 10)), ((2, 8), (0, 11))]);
        put(&mut bus, U1 + 0x14, 1 << 9 | 1 << 8);
        put(&mut bus, U1 + 0x0C, UE_TE_RE);
        assert_eq!(bus.gpio[0].driven(12), Some(false), "RTS: ready");
        put(&mut bus, U1 + 0x04, 1);
        put(&mut bus, U1 + 0x04, 2);
        put(&mut bus, 0x4002_0818, 1 << 8); // CTS high
        frames(&mut bus, 5.0);
        assert_eq!(bus.usart[0].sr & usart::TXE, 0, "2 waits");
        assert_ne!(bus.usart[0].sr & usart::CTS, 0);
        assert_eq!(bus.gpio[0].driven(12), Some(true), "RTS: full");
        assert_eq!(bus.read_u32(U1 + 0x04).unwrap(), 1, "own TX wired to RX");
        assert_eq!(bus.gpio[0].driven(12), Some(false));
        put(&mut bus, 0x4002_0818, 1 << 24); // CTS low
        frames(&mut bus, 1.1);
        assert_eq!(bus.read_u32(U1 + 0x04).unwrap(), 2);
    }

    #[test]
    fn one_wire_lin_break_and_mute_mode() {
        let (mut bus, _) = two_usarts(&[((0, 9), (2, 6))]);
        // Half duplex over PA9–PC6; USART6 in LIN mode, 11-bit detection.
        put(&mut bus, U1 + 0x14, 1 << 3);
        put(&mut bus, U6 + 0x14, 1 << 3);
        put(&mut bus, U1 + 0x10, 1 << 14);
        put(&mut bus, U6 + 0x10, 1 << 14 | 1 << 5 | 1 << 6);
        put(&mut bus, U1 + 0x0C, 1 << 13 | 1 << 3);
        put(&mut bus, U6 + 0x0C, 1 << 13 | 1 << 2);
        put(&mut bus, U1 + 0x0C, 1 << 13 | 1 << 3 | 1);
        assert_eq!(bus.usart[0].cr1 & 1, 1, "SBK until the break is out");
        put(&mut bus, U1 + 0x04, 0x55);
        frames(&mut bus, 1.5);
        assert_eq!(bus.usart[0].cr1 & 1, 0);
        assert_ne!(bus.read_u32(U6).unwrap() & usart::LBD, 0);
        assert!(bus.usart[2].irq_line(), "LBDIE");
        bus.read_u32(U6 + 0x04).unwrap();
        frames(&mut bus, 1.0);
        assert_eq!(bus.read_u32(U6 + 0x04).unwrap(), 0x55);
        // Address mark: node 3 sleeps until 0x83.
        put(&mut bus, U6 + 0x10, 3);
        put(&mut bus, U6 + 0x0C, 1 << 13 | 1 << 2 | 1 << 11 | 1 << 1);
        for (b, heard) in [(0x11, false), (0x82, false), (0x83, true), (0x12, true)] {
            put(&mut bus, U1 + 0x04, b);
            frames(&mut bus, 1.1);
            assert_eq!(bus.usart[2].sr & usart::RXNE != 0, heard, "{b:#x}");
            bus.read_u32(U6 + 0x04).unwrap();
        }
        // Idle line: asleep until the sender pauses.
        put(&mut bus, U6 + 0x0C, 1 << 13 | 1 << 2 | 1 << 1);
        put(&mut bus, U1 + 0x04, 7);
        frames(&mut bus, 1.1);
        assert_eq!(bus.usart[2].sr & usart::RXNE, 0);
        frames(&mut bus, 1.0);
        assert_eq!(bus.usart[2].cr1 & 1 << 1, 0);
        put(&mut bus, U1 + 0x04, 8);
        frames(&mut bus, 1.1);
        assert_eq!(bus.read_u32(U6 + 0x04).unwrap(), 8);
    }

    #[test]
    fn synchronous_mode_clocks_bytes_and_needs_the_last_pulse() {
        let (mut bus, clocked) = two_usarts(&[]);
        put(&mut bus, U1 + 0x10, 1 << 11 | 1 << 10 | 1 << 8);
        put(&mut bus, U1 + 0x0C, UE_TE_RE);
        assert_eq!(bus.gpio[0].driven(8), Some(true), "CK idles at CPOL");
        for b in [0x01, 0xC0] {
            put(&mut bus, U1 + 0x04, b);
            frames(&mut bus, 1.1);
            bus.read_u32(U1 + 0x04).unwrap();
        }
        // LSB first on the line, as the device (MSB first) reads it.
        assert_eq!(*clocked.borrow(), [0x80, 0x03]);
        put(&mut bus, U1 + 0x04, 0);
        frames(&mut bus, 1.1);
        assert_eq!(bus.read_u32(U1 + 0x04).unwrap(), 0xC0, "what it answered");
        assert!(!bus.warnings.contains(&Warning::LastBitClock { usart: 1 }));
        put(&mut bus, U1 + 0x10, 1 << 11);
        put(&mut bus, U1 + 0x04, 0);
        frames(&mut bus, 1.1);
        assert_eq!(clocked.borrow().len(), 3, "seven clocks make no byte");
        assert!(bus.warnings.contains(&Warning::LastBitClock { usart: 1 }));
    }

    #[test]
    fn a_smartcard_receiver_refuses_a_character_with_a_parity_error() {
        let (mut bus, _) = two_usarts(&[((0, 9), (2, 6))]);
        let cr1 = 1 << 13 | 1 << 12 | 1 << 10; // UE, 9 bits, parity
        put(&mut bus, U1 + 0x14, 1 << 5);
        put(&mut bus, U6 + 0x14, 1 << 5 | 1 << 4);
        put(&mut bus, U1 + 0x18, 4 << 8); // four bits of guard time
        put(&mut bus, U6 + 0x0C, cr1 | 1 << 2);
        put(&mut bus, U1 + 0x0C, cr1 | 1 << 3);
        put(&mut bus, U1 + 0x04, 0x3B);
        frames(&mut bus, 1.45);
        assert_eq!(bus.usart[0].sr & usart::TC, 0, "guard time");
        frames(&mut bus, 0.1);
        assert_ne!(bus.usart[0].sr & usart::TC, 0);
        assert_eq!(bus.read_u32(U6 + 0x04).unwrap() & 0xFF, 0x3B);
        put(&mut bus, U1 + 0x0C, cr1 | 1 << 3 | 1 << 9); // odd parity
        put(&mut bus, U1 + 0x04, 0x3B);
        frames(&mut bus, 1.6);
        assert_ne!(bus.usart[0].sr & usart::FE, 0, "NACK");
        assert_eq!(bus.usart[2].sr & usart::RXNE, 0);
    }

    const S2: u32 = 0x4000_3800;
    const S3: u32 = 0x4000_3C00;

    /// I2S2 (CK PB10, WS PB12, SD PB15, ext SD PB14) wired to I2S3 (CK
    /// PC10, WS PA15, SD PC12, ext SD PC11), PLLI2S at 48 MHz.
    fn two_i2s() -> Stm32f401Bus {
        let mut bus = Stm32f401Bus::new();
        for (a, v) in [
            (map::RCC_BASE + 0x30, 0b111),
            (map::RCC_BASE + 0x40, 1 << 14 | 1 << 15),
            (map::RCC_BASE + 0x84, 4 << 28 | 192 << 6), // 16 MHz / 16 × 192 / 4
            (map::RCC_BASE, 0x83 | 1 << 26),
            (0x4002_0400, 0b10_10 << 28 | 0b10_00_10 << 20 | 0x280),
            (0x4002_0424, 5 << 28 | 6 << 24 | 5 << 16 | 5 << 8),
            (0x4002_0000, 0xA800_0000),
            (0x4002_0024, 6 << 28),
            (0x4002_0800, 0b10_10_10 << 20),
            (0x4002_0824, 6 << 16 | 5 << 12 | 6 << 8),
        ] {
            put(&mut bus, a, v);
        }
        bus.set_circuit(Some(Box::new(Jumpers {
            wires: vec![
                ((1, 10), (2, 10)),
                ((1, 12), (0, 15)),
                ((1, 15), (2, 12)),
                ((1, 14), (2, 11)),
            ],
            clocked: std::rc::Rc::default(),
        })));
        bus
    }

    #[test]
    fn i2s_moves_samples_both_ways_at_the_configured_rate() {
        let mut bus = two_i2s();
        let ext3 = 0x4000_4000;
        // 32-bit Philips frames; bit clock 48 MHz / 15 = 3.2 MHz: 50 kHz.
        for (a, v) in [
            (S2 + 0x20, 7 | 1 << 8),
            (0x4000_3400 + 0x1C, 0xD04), // I2S2ext: slave receive
            (S3 + 0x1C, 0xD04),
            (ext3 + 0x1C, 0x804), // I2S3ext sends the other way
            (ext3 + 0x0C, 0x1122),
            (ext3 + 0x1C, 0xC04),
            (S2 + 0x1C, 0xE04), // master transmit
            (S2 + 0x0C, 0x8001),
        ] {
            put(&mut bus, a, v);
        }
        let start = bus.now;
        assert_eq!(bus.next_deadline(), Some(start + 80), "16 bits of 5 cycles");
        put(&mut bus, S2 + 0x0C, 0x7FFE);
        frames(&mut bus, 0.06);
        assert_eq!(bus.read_u32(S3 + 0x0C).unwrap(), 0x8001);
        assert_eq!(bus.read_u32(0x4000_340C).unwrap(), 0x1122);
        frames(&mut bus, 0.06);
        assert_eq!(bus.read_u32(S3 + 0x0C).unwrap(), 0x7FFE);
        assert_ne!(look(&bus, ext3 + 0x08) & i2s::UDR, 0, "only one word");
        assert_ne!(look(&bus, S2 + 0x08) & i2s::CHSIDE, 0, "right is next");
        assert_eq!(bus.next_deadline(), None, "nothing to send: no clock");
    }

    #[test]
    fn i2s_needs_its_pll_and_matching_formats() {
        let mut bus = two_i2s();
        put(&mut bus, map::RCC_BASE, 0x83);
        put(&mut bus, S2 + 0x1C, 0xE00);
        put(&mut bus, S2 + 0x0C, 1);
        assert!(bus.warnings.contains(&Warning::NoI2sClock { unit: 2 }));
        put(&mut bus, map::RCC_BASE, 0x83 | 1 << 26);
        // A left-justified receiver gets Philips data one place late.
        put(&mut bus, S3 + 0x1C, 0xD10);
        put(&mut bus, S2 + 0x0C, 0x4002);
        frames(&mut bus, 0.2);
        assert_eq!(bus.read_u32(S3 + 0x0C).unwrap(), 0x2001);
        // Another channel length: frame error.
        put(&mut bus, S3 + 0x1C, 0);
        put(&mut bus, S3 + 0x1C, 0xD05);
        put(&mut bus, S2 + 0x0C, 0);
        put(&mut bus, S2 + 0x0C, 0);
        frames(&mut bus, 0.4);
        assert_ne!(look(&bus, S3 + 0x08) & spi::FRE, 0);
    }

    #[test]
    fn the_ti_format_pulses_nss_and_needs_a_ti_slave() {
        let mut bus = two_i2s();
        let (en, ti) = (1 << 6, 1 << 4);
        put(&mut bus, S3 + 0x04, ti);
        put(&mut bus, S3, en);
        put(&mut bus, S3 + 0x0C, 0x3C);
        bus.set_external(0, 15, Some(false));
        put(&mut bus, S2 + 0x04, ti);
        // MSTR, LSBFIRST and CPOL, which TI ignores.
        put(&mut bus, S2, en | 1 << 2 | 1 << 7 | 1 << 1);
        assert_eq!(bus.gpio[1].driven(12), Some(false), "NSS idles low");
        bus.pin_events.clear();
        put(&mut bus, S2 + 0x0C, 0x0F);
        let pulse: Vec<_> = bus
            .pin_events
            .iter()
            .filter(|e| (e.port, e.pin) == (1, 12))
            .map(|e| e.level)
            .collect();
        assert_eq!(pulse, [Some(true), Some(false)]);
        frames(&mut bus, 0.2);
        bus.set_external(0, 15, Some(false));
        put(&mut bus, S2 + 0x0C, 0x0F);
        frames(&mut bus, 0.2);
        assert_eq!(bus.read_u32(S3 + 0x0C).unwrap(), 0x0F);
        // A master in the Motorola format gives no pulse.
        put(&mut bus, S2, 0);
        put(&mut bus, S2 + 0x04, 1 << 2);
        put(&mut bus, S2, en | 1 << 2);
        bus.set_external(0, 15, Some(false));
        put(&mut bus, S2 + 0x0C, 1);
        frames(&mut bus, 0.2);
        assert_ne!(look(&bus, S3 + 0x08) & spi::FRE, 0);
    }

    const I1: u32 = 0x4000_5400;
    const I3: u32 = 0x4000_5C00;

    /// I2C1 on PB8/PB9 and I2C3 on PA8/PC9, on one pulled-up bus at
    /// 100 kHz from 16 MHz; both enabled with ACK.
    fn two_i2cs() -> Stm32f401Bus {
        let mut bus = Stm32f401Bus::new();
        for (a, v) in [
            (map::RCC_BASE + 0x30, 0b111),
            (map::RCC_BASE + 0x40, 1 << 21 | 1 << 23),
            (0x4002_0400, 0b1010 << 16 | 0x280),
            (0x4002_0404, 0b11 << 8),
            (0x4002_0424, 0x44),
            (0x4002_0000, 0xA800_0000 | 0b10 << 16),
            (0x4002_0024, 0x4),
            (0x4002_0800, 0b10 << 18),
            (0x4002_0824, 0x40),
        ] {
            put(&mut bus, a, v);
        }
        bus.set_circuit(Some(Box::new(Jumpers {
            wires: vec![((1, 8), (0, 8)), ((1, 9), (2, 9))],
            clocked: std::rc::Rc::default(),
        })));
        for i in [I1, I3] {
            put(&mut bus, i + 0x1C, 80);
            put(&mut bus, i, 1 << 10 | 1);
        }
        bus
    }

    fn look(bus: &Stm32f401Bus, a: u32) -> u32 {
        bus.peek(a, AccessSize::Word).unwrap()
    }

    fn on(bus: &mut Stm32f401Bus, a: u32, bits: u32) {
        let v = look(bus, a);
        put(bus, a, v | bits);
    }

    /// Wait for an SR1 flag of an I2C.
    fn flag(bus: &mut Stm32f401Bus, i: u32, bit: u32) {
        for _ in 0..200 {
            if bus.read_u32(i + 0x14).unwrap() & bit != 0 {
                return;
            }
            frames(bus, 0.1);
        }
        panic!("{i:#x}: flag {bit:#x}, SR1 {:#x}", look(bus, i + 0x14));
    }

    fn start(bus: &mut Stm32f401Bus, i: u32, address: u32) {
        on(bus, i, 1 << 8);
        flag(bus, i, i2c::SB);
        put(bus, i + 0x10, address);
    }

    fn addressed(bus: &mut Stm32f401Bus, i: u32) -> u32 {
        flag(bus, i, i2c::ADDR);
        bus.read_u32(i + 0x18).unwrap()
    }

    #[test]
    fn i2c_ten_bit_address_writes_and_reads() {
        let mut bus = two_i2cs();
        put(&mut bus, I3 + 0x08, 1 << 15 | 1 << 14 | 0x2A5);
        start(&mut bus, I1, 0xF4); // header of 0x2A5
        flag(&mut bus, I1, i2c::ADD10);
        put(&mut bus, I1 + 0x10, 0xA5);
        addressed(&mut bus, I1);
        addressed(&mut bus, I3);
        put(&mut bus, I1 + 0x10, 0x77);
        flag(&mut bus, I3, i2c::RXNE);
        assert_eq!(bus.read_u32(I3 + 0x10).unwrap(), 0x77);
        flag(&mut bus, I1, i2c::BTF);
        // A repeated START with the header alone turns it round.
        start(&mut bus, I1, 0xF5);
        put(&mut bus, I1, 1); // one byte: NACK it
        addressed(&mut bus, I3);
        put(&mut bus, I3 + 0x10, 0x5C);
        addressed(&mut bus, I1);
        on(&mut bus, I1, 1 << 9);
        flag(&mut bus, I1, i2c::RXNE);
        assert_eq!(bus.read_u32(I1 + 0x10).unwrap(), 0x5C);
        // Another 10-bit address with the same header.
        start(&mut bus, I1, 0xF4);
        flag(&mut bus, I1, i2c::ADD10);
        put(&mut bus, I1 + 0x10, 0xA6);
        flag(&mut bus, I1, i2c::AF);
    }

    #[test]
    fn i2c_masters_wait_for_the_bus_and_arbitrate() {
        let mut bus = two_i2cs();
        put(&mut bus, I3 + 0x08, 1 << 14 | 0x42 << 1);
        // Both START at once; nobody at 0x10, and 0x10 is lower than 0x42.
        on(&mut bus, I1, 1 << 8);
        on(&mut bus, I3, 1 << 8);
        for (i, a) in [(I1, 0x42), (I3, 0x10)] {
            flag(&mut bus, i, i2c::SB);
            put(&mut bus, i + 0x10, a << 1);
        }
        flag(&mut bus, I1, i2c::ARLO);
        assert_eq!(bus.read_u32(I1 + 0x18).unwrap() & 3, 2, "BUSY, not MSL");
        // A START now waits until the winner's STOP.
        put(&mut bus, I1 + 0x14, !i2c::ARLO);
        on(&mut bus, I1, 1 << 8);
        flag(&mut bus, I3, i2c::AF);
        assert_eq!(look(&bus, I1 + 0x14) & i2c::SB, 0);
        on(&mut bus, I3, 1 << 9);
        flag(&mut bus, I1, i2c::SB);
        put(&mut bus, I1 + 0x10, 0x42 << 1);
        addressed(&mut bus, I3);
        addressed(&mut bus, I1);
        on(&mut bus, I1, 1 << 9);
        // The same address from both: they go on together.
        frames(&mut bus, 1.0);
        put(&mut bus, I3 + 0x14, 0);
        on(&mut bus, I1, 1 << 8);
        on(&mut bus, I3, 1 << 8);
        for i in [I1, I3] {
            flag(&mut bus, i, i2c::SB);
            put(&mut bus, i + 0x10, 0x20);
        }
        flag(&mut bus, I1, i2c::AF);
        flag(&mut bus, I3, i2c::AF);
        assert_eq!(look(&bus, I1 + 0x14) & i2c::ARLO, 0);
    }

    #[test]
    fn smbus_checks_packets_alerts_and_limits_stretching() {
        let mut bus = two_i2cs();
        let pec = 1 << 5;
        put(&mut bus, I3 + 0x08, 1 << 14 | 0x42 << 1);
        put(&mut bus, I1, 1 << 10 | pec | 1 << 3 | 1 << 1 | 1); // host
        put(&mut bus, I3, 1 << 10 | pec | 1 << 1 | 1); // device
        start(&mut bus, I1, 0x84);
        addressed(&mut bus, I3);
        addressed(&mut bus, I1);
        put(&mut bus, I1 + 0x10, 0x31);
        on(&mut bus, I1, 1 << 12); // then the PEC
        flag(&mut bus, I3, i2c::RXNE);
        assert_eq!(bus.read_u32(I3 + 0x10).unwrap(), 0x31);
        on(&mut bus, I3, 1 << 12); // the next byte is it
        flag(&mut bus, I3, i2c::RXNE);
        // CRC-8 of 84 31.
        assert_eq!(bus.read_u32(I3 + 0x10).unwrap(), 0x75);
        assert_eq!(look(&bus, I3 + 0x14) & i2c::PECERR, 0);
        flag(&mut bus, I1, i2c::BTF);
        on(&mut bus, I1, 1 << 9);
        frames(&mut bus, 1.0);
        // The alert line (PA9 to PB5) and the response address.
        put(&mut bus, 0x4002_0404, 0b11 << 8 | 1 << 5);
        put(&mut bus, 0x4002_0400, 0b1010 << 16 | 0x280 | 0b10 << 10);
        put(&mut bus, 0x4002_0000, 0xA800_0000 | 0b1010 << 16);
        put(&mut bus, 0x4002_0024, 0x44);
        put(&mut bus, 0x4002_0420, 4 << 20);
        bus.set_external(1, 5, Some(true));
        on(&mut bus, I3, 1 << 13);
        assert_eq!(bus.gpio[0].driven(9), Some(false));
        bus.set_external(1, 5, Some(false));
        flag(&mut bus, I1, i2c::SMBALERT);
        start(&mut bus, I1, 0x0C << 1 | 1);
        addressed(&mut bus, I3);
        addressed(&mut bus, I1);
        // The device never writes DR: after 25 ms the host gives up.
        frames(&mut bus, 270.0);
        assert_eq!(look(&bus, I1 + 0x14) & i2c::TIMEOUT, 0);
        frames(&mut bus, 30.0);
        assert_ne!(look(&bus, I1 + 0x14) & i2c::TIMEOUT, 0);
        assert_eq!(bus.read_u32(I1 + 0x18).unwrap() & 1, 0);
    }

    #[test]
    fn adc_conversion_waits_while_its_clock_is_off() {
        let mut bus = Stm32f401Bus::new();
        let mut sys = CortexM::new();
        let w = |bus: &mut Stm32f401Bus, a: u32, v: u32| bus.write(a, AccessSize::Word, v).unwrap();
        w(&mut bus, map::RCC_BASE + 0x44, 1 << 8); // ADC1EN
        let adc = map::ADC1_BASE;
        w(&mut bus, adc + 0x304, 1 << 23); // TSVREFE
        w(&mut bus, adc + 0x34, 17); // SQ1 = VREFINT
        w(&mut bus, adc + 0x04, 1 << 5); // EOCIE
        w(&mut bus, adc + 0x08, 1); // ADON
        w(&mut bus, adc + 0x08, 1 | 1 << 30); // SWSTART
                                              // Clock off before the conversion ends: nothing completes.
        w(&mut bus, map::RCC_BASE + 0x44, 0);
        for t in (0..10_000u64).step_by(100) {
            bus.set_time(t);
            bus.run_events(t);
        }
        assert_eq!(bus.adc.sr & adc::EOC, 0);
        bus.poll(&mut sys);
        assert_eq!(
            sys.peek(0xE000_E200, AccessSize::Word) & (1 << 18),
            0,
            "no ADC IRQ"
        );
        // Clock back on: the conversion starts over and completes.
        bus.set_time(10_000);
        w(&mut bus, map::RCC_BASE + 0x44, 1 << 8);
        for t in (10_000..20_000u64).step_by(100) {
            bus.set_time(t);
            bus.run_events(t);
        }
        assert_eq!(bus.adc.sr & adc::EOC, adc::EOC);
        assert_eq!(bus.adc.dr, bus.adc.code(adc::VREFINT));
    }

    #[test]
    fn peek_has_no_side_effects() {
        let mut bus = Stm32f401Bus::new();
        bus.write(map::RCC_BASE + 0x40, AccessSize::Word, 1 << 17)
            .unwrap();
        bus.write(map::USART2_BASE + 0x08, AccessSize::Word, 0x8B) // 115200 at 16 MHz PCLK1
            .unwrap();
        bus.write(map::USART2_BASE + 0x0C, AccessSize::Word, 0x200C)
            .unwrap();
        bus.terminal_send(1, b"x");
        bus.run_events(1_000_000);
        let sr = map::USART2_BASE;
        assert_ne!(bus.peek(sr, AccessSize::Word).unwrap() & usart::RXNE, 0);
        // Viewing SR and DR (as the memory viewer does) changes nothing.
        assert_eq!(bus.peek(sr + 4, AccessSize::Word), Some(b'x' as u32));
        assert_ne!(
            bus.peek(sr, AccessSize::Word).unwrap() & usart::RXNE,
            0,
            "RXNE still set"
        );
        let accesses = bus.regs.accesses.len();
        bus.peek(0x4000_2C04, AccessSize::Word);
        assert_eq!(bus.regs.accesses.len(), accesses, "peeks are not recorded");
        assert_eq!(bus.peek(0x6000_0000, AccessSize::Byte), None);
    }

    #[test]
    fn clock_switch_is_reported_and_flash_latency_checked() {
        let mut bus = Stm32f401Bus::new();
        let mut sys = CortexM::new();
        // PLL 84 MHz from HSI, switch without raising flash latency.
        bus.write(
            map::RCC_BASE + 4,
            AccessSize::Word,
            16 | (336 << 6) | (1 << 16) | (7 << 24),
        )
        .unwrap();
        bus.write(map::RCC_BASE, AccessSize::Word, 0x83 | 1 << 24)
            .unwrap();
        bus.write(map::RCC_BASE + 8, AccessSize::Word, 2).unwrap();
        assert!(bus.poll(&mut sys));
        assert_eq!(bus.clocks().hclk, 84_000_000);
        assert!(bus.warnings.contains(&Warning::FlashLatency {
            hclk: 84_000_000,
            latency: 0,
            required: 2
        }));
        assert!(!bus.poll(&mut sys));
    }

    // ------------------------------------------ timer slave controller

    const TIM1: u32 = 0x4001_0000;
    const TIM2: u32 = 0x4000_0000;
    const TIM3: u32 = 0x4000_0400;
    const TIM4: u32 = 0x4000_0800;
    const TIM9: u32 = 0x4001_4000;
    const TIM10: u32 = 0x4001_4400;
    const CR1: u32 = 0x00;
    const CR2: u32 = 0x04;
    const SMCR: u32 = 0x08;
    const SR: u32 = 0x10;
    const CCMR1: u32 = 0x18;
    const CCER: u32 = 0x20;
    const CNT: u32 = 0x24;
    const PSC: u32 = 0x28;
    const ARR: u32 = 0x2C;
    const CCR1: u32 = 0x34;
    const TIF: u32 = 1 << 6;

    /// All timers and GPIOA–D clocked; one tick per cycle (HSI).
    fn timer_bus() -> Stm32f401Bus {
        let mut bus = Stm32f401Bus::new();
        set(&mut bus, map::RCC_BASE + 0x30, 0xF);
        set(&mut bus, map::RCC_BASE + 0x40, 0xF);
        set(&mut bus, map::RCC_BASE + 0x44, 7 << 16 | 1);
        bus
    }

    fn set(bus: &mut Stm32f401Bus, a: u32, v: u32) {
        bus.write(a, AccessSize::Word, v).unwrap();
    }

    /// Run event by event up to `t`, as the machine does.
    fn go(bus: &mut Stm32f401Bus, t: Cycles) {
        while let Some(at) = bus.next_deadline().filter(|&at| at < t) {
            bus.run_events(at);
        }
        bus.run_events(t);
        Bus::set_time(bus, t);
    }

    /// PSC, ARR and UG, with the flags cleared.
    fn base(bus: &mut Stm32f401Bus, tim: u32, psc: u32, arr: u32) {
        set(bus, tim + PSC, psc);
        set(bus, tim + ARR, arr);
        set(bus, tim + 0x14, 1);
        set(bus, tim + SR, 0);
    }

    /// Pin of port A or D into alternate function `af`, held low outside.
    fn alternate(bus: &mut Stm32f401Bus, port: usize, pin: u8, af: u32) {
        let g = map::GPIOA_BASE + 0x400 * port as u32;
        bus.set_external(port, pin, Some(false));
        let afr = g + 0x20 + 4 * (pin as u32 / 8);
        let v = bus.read_u32(afr).unwrap();
        set(bus, afr, v | af << (4 * (pin % 8)));
        let v = bus.read_u32(g).unwrap();
        set(bus, g, v & !(3 << (2 * pin)) | 2 << (2 * pin));
    }

    fn pulse(bus: &mut Stm32f401Bus, port: usize, pin: u8, at: Cycles, width: Cycles) {
        go(bus, at);
        bus.set_external(port, pin, Some(true));
        go(bus, at + width);
        bus.set_external(port, pin, Some(false));
    }

    #[test]
    fn trigger_mode_starts_the_counter_at_an_edge() {
        let mut bus = timer_bus();
        alternate(&mut bus, 0, 7, 2); // TIM3_CH2
        base(&mut bus, TIM3, 0, 999);
        set(&mut bus, TIM3 + SMCR, 6 | 6 << 4); // trigger, TI2FP2
        go(&mut bus, 500);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 0, "waits");
        pulse(&mut bus, 0, 7, 1000, 10);
        go(&mut bus, 1300);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 300);
        assert_eq!(bus.read_u32(TIM3 + CR1).unwrap() & 1, 1, "CEN set");
        assert_ne!(bus.read_u32(TIM3 + SR).unwrap() & TIF, 0);
        // A second edge changes nothing: it is running.
        pulse(&mut bus, 0, 7, 1400, 10);
        go(&mut bus, 1500);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 500);
    }

    #[test]
    fn a_triggered_one_pulse_has_its_delay_and_width() {
        // The one-pulse mode of RM0368 §13.3.10: an edge on TI2 gives a
        // pulse on OC1 after CCR1, until ARR + 1 (PWM mode 2).
        let mut bus = timer_bus();
        alternate(&mut bus, 0, 7, 2);
        alternate(&mut bus, 0, 6, 2); // TIM3_CH1
        bus.set_external(0, 6, None);
        bus.probe_mask[0] = 1 << 6;
        set(&mut bus, TIM3 + CCMR1, 7 << 4 | 1 << 8);
        set(&mut bus, TIM3 + CCR1, 50);
        set(&mut bus, TIM3 + CCER, 1);
        base(&mut bus, TIM3, 0, 149);
        set(&mut bus, TIM3 + SMCR, 6 | 6 << 4);
        set(&mut bus, TIM3 + CR1, 1 << 3); // OPM
        bus.level_events.clear();
        for at in [1000, 3000] {
            pulse(&mut bus, 0, 7, at, 10);
            go(&mut bus, at + 1000);
            let e: Vec<_> = std::mem::take(&mut bus.level_events)
                .into_iter()
                .map(|e| (e.time - at, e.level.unwrap()))
                .collect();
            assert_eq!(e, [(50, true), (150, false)]);
            assert_eq!(bus.read_u32(TIM3 + CR1).unwrap() & 1, 0, "stopped");
        }
    }

    #[test]
    fn gated_mode_counts_while_the_input_is_high_and_keeps_the_prescaler() {
        let mut bus = timer_bus();
        alternate(&mut bus, 0, 6, 2); // TIM3_CH1
        base(&mut bus, TIM3, 9, 0xFFFF);
        set(&mut bus, TIM3 + SMCR, 5 | 5 << 4); // gated, TI1FP1
        set(&mut bus, TIM3 + CR1, 1);
        go(&mut bus, 1000);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 0);
        // Ten pulses of 15 cycles are 15 ticks of 10, not 10.
        for n in 0..10 {
            pulse(&mut bus, 0, 6, 1000 + n * 100, 15);
        }
        go(&mut bus, 3000);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 15);
        // Active low.
        set(&mut bus, TIM3 + CCER, 2);
        go(&mut bus, 4000);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 115);
        // A pin already high when it is routed opens the gate.
        set(&mut bus, TIM3 + CCER, 0);
        set(&mut bus, map::GPIOA_BASE, 0xA800_0000);
        bus.set_external(0, 6, Some(true));
        go(&mut bus, 5000);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 115);
        set(&mut bus, map::GPIOA_BASE, 0xA800_0000 | 2 << 12);
        go(&mut bus, 6000);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 215);
    }

    #[test]
    fn external_clock_mode_1_counts_edges() {
        let mut bus = timer_bus();
        alternate(&mut bus, 0, 7, 2);
        base(&mut bus, TIM3, 0, 4);
        set(&mut bus, TIM3 + SMCR, 7 | 6 << 4); // TI2FP2
        set(&mut bus, TIM3 + 0x0C, 1); // UIE
        set(&mut bus, TIM3 + CR1, 1);
        for n in 0..4 {
            pulse(&mut bus, 0, 7, 1000 + n * 100, 50);
        }
        go(&mut bus, 9000);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 4);
        assert_eq!(bus.read_u32(TIM3 + SR).unwrap() & 1, 0);
        pulse(&mut bus, 0, 7, 10_000, 50);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 0, "overflow");
        assert_eq!(bus.read_u32(TIM3 + SR).unwrap() & 1, 1);
        // Both edges of TI1 (TI1F_ED), through a prescaler of 2.
        alternate(&mut bus, 0, 6, 2);
        set(&mut bus, TIM3 + CR1, 0);
        base(&mut bus, TIM3, 1, 99);
        set(&mut bus, TIM3 + SMCR, 7 | 4 << 4);
        set(&mut bus, TIM3 + CR1, 1);
        for n in 0..5 {
            pulse(&mut bus, 0, 6, 11_000 + n * 100, 50);
        }
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 5);
    }

    #[test]
    fn external_clock_mode_2_counts_etr() {
        let mut bus = timer_bus();
        alternate(&mut bus, 3, 2, 2); // TIM3_ETR
        base(&mut bus, TIM3, 0, 0xFFFF);
        set(&mut bus, TIM3 + SMCR, 1 << 14);
        set(&mut bus, TIM3 + CR1, 1);
        for n in 0..8 {
            pulse(&mut bus, 3, 2, 1000 + n * 100, 50);
        }
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 8);
        assert_eq!(bus.read_u32(TIM3 + SR).unwrap() & TIF, 0, "no trigger");
        // ETRP = ETR / 4, and with ETP the falling edges count.
        set(&mut bus, TIM3 + SMCR, 1 << 14 | 2 << 12);
        for n in 0..8 {
            pulse(&mut bus, 3, 2, 2000 + n * 100, 50);
        }
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 10);
        set(&mut bus, TIM3 + SMCR, 1 << 14 | 1 << 15);
        go(&mut bus, 3000);
        bus.set_external(3, 2, Some(true));
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 10);
        bus.set_external(3, 2, Some(false));
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 11);
        // ETRF as the trigger of external clock mode 1 counts the same.
        set(&mut bus, TIM3 + SMCR, 7 | 7 << 4);
        pulse(&mut bus, 3, 2, 4000, 50);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 12);
    }

    #[test]
    fn a_timer_prescales_another_through_trgo() {
        // TIM3's update event clocks TIM2 (ITR2), which clocks TIM4 (ITR1).
        let mut bus = timer_bus();
        base(&mut bus, TIM3, 0, 99);
        set(&mut bus, TIM3 + CR2, 2 << 4);
        base(&mut bus, TIM2, 0, 9);
        set(&mut bus, TIM2 + CR2, 2 << 4);
        set(&mut bus, TIM2 + SMCR, 7 | 2 << 4);
        set(&mut bus, TIM2 + CR1, 1);
        base(&mut bus, TIM4, 0, 0xFFFF);
        set(&mut bus, TIM4 + SMCR, 7 | 1 << 4);
        set(&mut bus, TIM4 + CR1, 1);
        set(&mut bus, TIM3 + CR1, 1);
        go(&mut bus, 100 * 1234 + 50);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 50);
        assert_eq!(bus.read_u32(TIM2 + CNT).unwrap(), 4);
        assert_eq!(bus.read_u32(TIM4 + CNT).unwrap(), 123);
        // Once nobody listens the master schedules nothing.
        set(&mut bus, TIM2 + SMCR, 0);
        set(&mut bus, TIM2 + CR1, 0);
        set(&mut bus, TIM4 + SMCR, 0);
        set(&mut bus, TIM4 + CR1, 0);
        assert!(!bus.timers[2].listen_trgo(false));
        assert_eq!(bus.timers[2].next_event(), None);
    }

    #[test]
    fn master_levels_gate_and_start_other_timers() {
        // TIM3's OC1REF (30 of 100) gates TIM2; its counter enable starts
        // TIM4 (ITR2).
        let mut bus = timer_bus();
        set(&mut bus, TIM3 + CCMR1, 6 << 4);
        set(&mut bus, TIM3 + CCR1, 30);
        base(&mut bus, TIM3, 0, 99);
        set(&mut bus, TIM3 + CR2, 4 << 4);
        base(&mut bus, TIM2, 0, 0xFFFF);
        set(&mut bus, TIM2 + SMCR, 5 | 2 << 4);
        set(&mut bus, TIM2 + CR1, 1);
        set(&mut bus, TIM3 + CR1, 1);
        go(&mut bus, 1000);
        assert_eq!(bus.read_u32(TIM2 + CNT).unwrap(), 300);
        set(&mut bus, TIM3 + CR1, 0);
        set(&mut bus, TIM3 + CR2, 1 << 4);
        base(&mut bus, TIM4, 0, 0xFFFF);
        set(&mut bus, TIM4 + SMCR, 6 | 2 << 4);
        go(&mut bus, 2000);
        assert_eq!(bus.read_u32(TIM4 + CNT).unwrap(), 0);
        set(&mut bus, TIM3 + CR1, 1);
        go(&mut bus, 2500);
        assert_eq!(bus.read_u32(TIM4 + CNT).unwrap(), 500, "started together");
    }

    #[test]
    fn tim9_is_clocked_by_the_output_of_tim10() {
        let mut bus = timer_bus();
        set(&mut bus, TIM10 + CCMR1, 6 << 4);
        set(&mut bus, TIM10 + CCR1, 30);
        set(&mut bus, TIM10 + CCER, 1);
        base(&mut bus, TIM10, 0, 99);
        base(&mut bus, TIM9, 0, 0xFFFF);
        set(&mut bus, TIM9 + SMCR, 7 | 2 << 4);
        set(&mut bus, TIM9 + CR1, 1);
        go(&mut bus, 100);
        set(&mut bus, TIM10 + CR1, 1);
        let start = bus.read_u32(TIM9 + CNT).unwrap();
        go(&mut bus, 100 + 1050);
        assert_eq!(bus.read_u32(TIM9 + CNT).unwrap() - start, 10);
    }

    #[test]
    fn a_ring_of_resetting_timers_does_not_hang() {
        // TIM2 and TIM3 reset each other (MMS = 000 passes a reset on).
        let mut bus = timer_bus();
        base(&mut bus, TIM2, 0, 999);
        base(&mut bus, TIM3, 0, 999);
        set(&mut bus, TIM2 + SMCR, 4 | 2 << 4);
        set(&mut bus, TIM3 + SMCR, 4 | 1 << 4);
        set(&mut bus, TIM2 + CR1, 1);
        set(&mut bus, TIM3 + CR1, 1);
        set(&mut bus, TIM2 + 0x14, 1); // UG
        go(&mut bus, 2000);
        assert!(bus.read_u32(TIM3 + CNT).unwrap() <= 2);
    }

    #[test]
    fn an_input_filter_drops_glitches_and_delays_edges() {
        // TIM2 counts edges on PA0 (TI1FP1) through IC1F = 3: 8 cycles.
        let mut bus = timer_bus();
        alternate(&mut bus, 0, 0, 1);
        base(&mut bus, TIM2, 0, 0xFFFF);
        set(&mut bus, TIM2 + CCMR1, 1 | 3 << 4);
        set(&mut bus, TIM2 + CCER, 1);
        set(&mut bus, TIM2 + CR1, 1);
        pulse(&mut bus, 0, 0, 1000, 7);
        go(&mut bus, 1100);
        assert_eq!(bus.read_u32(TIM2 + SR).unwrap() & 2, 0, "a glitch");
        pulse(&mut bus, 0, 0, 2000, 9);
        go(&mut bus, 2100);
        let t0 = bus.read_u32(TIM2 + CNT).unwrap();
        assert_eq!(t0 - bus.read_u32(TIM2 + CCR1).unwrap(), 2100 - 2008);
        // A glitch low inside a long pulse: still one edge.
        set(&mut bus, TIM2 + SMCR, 7 | 5 << 4);
        set(&mut bus, TIM2 + CNT, 0);
        go(&mut bus, 3000);
        bus.set_external(0, 0, Some(true));
        go(&mut bus, 3100);
        bus.set_external(0, 0, Some(false));
        go(&mut bus, 3105);
        bus.set_external(0, 0, Some(true));
        go(&mut bus, 3200);
        assert_eq!(bus.read_u32(TIM2 + CNT).unwrap(), 1);
    }

    #[test]
    fn the_etr_filter_drops_glitches() {
        // TIM3 counts ETR on PD2, ETF = 2: 4 cycles.
        let mut bus = timer_bus();
        alternate(&mut bus, 3, 2, 2);
        base(&mut bus, TIM3, 0, 0xFFFF);
        set(&mut bus, TIM3 + SMCR, 1 << 14 | 2 << 8);
        set(&mut bus, TIM3 + CR1, 1);
        for (at, width) in [(100, 3), (200, 5), (300, 50), (400, 1)] {
            pulse(&mut bus, 3, 2, at, width);
        }
        go(&mut bus, 500);
        assert_eq!(bus.read_u32(TIM3 + CNT).unwrap(), 2);
    }

    #[test]
    fn the_hall_interface_times_the_sectors_and_commutates_tim1() {
        // TIM4 as HAL_TIMEx_HallSensor_Init sets it up: TI1 = CH1 ^ CH2 ^ CH3
        // (PB6–PB8), capture on TRC (TI1F_ED), reset mode; OC2REF 10 cycles
        // later goes to TIM1 (ITR3) as the commutation trigger.
        let mut bus = timer_bus();
        let gpiob = map::GPIOA_BASE + 0x400;
        for pin in 6..9 {
            bus.set_external(1, pin, Some(pin == 6));
        }
        set(&mut bus, gpiob + 0x20, 2 << 24 | 2 << 28);
        set(&mut bus, gpiob + 0x24, 2);
        set(&mut bus, gpiob, 2 << 12 | 2 << 14 | 2 << 16);
        base(&mut bus, TIM4, 0, 0xFFFF);
        set(&mut bus, TIM4 + CCMR1, 3 | 7 << 12);
        set(&mut bus, TIM4 + CCR1 + 4, 10);
        set(&mut bus, TIM4 + CCER, 1);
        set(&mut bus, TIM4 + CR2, 1 << 7 | 5 << 4);
        set(&mut bus, TIM4 + SMCR, 4 | 4 << 4);
        // TIM1: CCPC and CCUS, CH1 forced active once CC1E is taken over.
        set(&mut bus, TIM1 + CR2, 1 | 1 << 2);
        set(&mut bus, TIM1 + SMCR, 3 << 4);
        go(&mut bus, 50);
        set(&mut bus, TIM4 + CR1, 1);
        go(&mut bus, 100);
        set(&mut bus, TIM1 + CCER, 1);
        set(&mut bus, TIM1 + SR, 0);
        // 100, 110, 010, 011, 001, 101: one line changes each time.
        for (k, (pin, level)) in [(7, true), (6, false), (8, true), (7, false)]
            .into_iter()
            .enumerate()
        {
            let at = 1000 * (k as Cycles + 1);
            go(&mut bus, at);
            bus.set_external(1, pin, Some(level));
            go(&mut bus, at + 5);
            if k > 0 {
                assert_eq!(bus.read_u32(TIM4 + CCR1).unwrap(), 1000, "sector {k}");
            }
            assert_eq!(bus.read_u32(TIM4 + CNT).unwrap(), 5, "restarted");
            assert_eq!(bus.read_u32(TIM1 + SR).unwrap() & 1 << 5, 0, "not yet");
            go(&mut bus, at + 20);
            assert_ne!(bus.read_u32(TIM1 + SR).unwrap() & 1 << 5, 0, "COMIF");
            set(&mut bus, TIM1 + SR, 0);
        }
    }

    #[test]
    fn a_trigger_requests_dma() {
        // PA6 (TIM3_CH1, TI1FP1) in trigger mode with TDE: DMA1 stream 4
        // channel 5 copies TIM3's counter register block to SRAM.
        let mut bus = timer_bus();
        set(&mut bus, map::RCC_BASE + 0x30, 0xF | 1 << 21);
        alternate(&mut bus, 0, 6, 2);
        base(&mut bus, TIM3, 0, 0xFFFF);
        set(&mut bus, TIM3 + SMCR, 6 | 5 << 4);
        set(&mut bus, TIM3 + 0x0C, 1 << 14);
        let s4 = map::DMA1_BASE + 0x10 + 0x18 * 4;
        set(&mut bus, s4 + 4, 2);
        set(&mut bus, s4 + 8, TIM3 + ARR);
        set(&mut bus, s4 + 12, 0x2000_0100);
        // Channel 5, words, memory increment, peripheral to memory.
        set(&mut bus, s4, 5 << 25 | 2 << 13 | 2 << 11 | 1 << 10 | 1);
        assert_eq!(bus.read_u32(0x2000_0100).unwrap(), 0);
        pulse(&mut bus, 0, 6, 100, 10);
        go(&mut bus, 200);
        assert_eq!(bus.read_u32(0x2000_0100).unwrap(), 0xFFFF);
        assert_eq!(bus.read_u32(0x2000_0104).unwrap(), 0, "one per trigger");
        assert_eq!(bus.read_u32(s4 + 4).unwrap(), 1);
    }

    /// ADC1 on, channel 17 (VREFINT) at 3 cycles, with `cr2` added.
    fn adc_on(bus: &mut Stm32f401Bus, cr2: u32) {
        let adc = map::ADC1_BASE;
        set(bus, map::RCC_BASE + 0x44, 7 << 16 | 1 | 1 << 8 | 1 << 14);
        set(bus, adc + 0x304, 1 << 23);
        set(bus, adc + 0x34, 17);
        set(bus, adc + 0x08, 1 | cr2);
    }

    /// Conversions finished up to `t`, looking every 10 cycles.
    fn conversions(bus: &mut Stm32f401Bus, from: Cycles, t: Cycles) -> u32 {
        let mut n = 0;
        for at in (from..=t).step_by(10) {
            go(bus, at);
            if bus.adc.sr & adc::EOC != 0 {
                n += 1;
                bus.read_u32(map::ADC1_BASE + 0x4C).unwrap();
            }
        }
        n
    }

    #[test]
    fn a_timer_starts_adc_conversions() {
        // TIM3's update every 1000 cycles, EXTSEL = TIM3_TRGO, rising.
        let mut bus = timer_bus();
        base(&mut bus, TIM3, 0, 999);
        set(&mut bus, TIM3 + CR2, 2 << 4);
        adc_on(&mut bus, 1 << 28 | 8 << 24);
        set(&mut bus, TIM3 + CR1, 1);
        assert_eq!(conversions(&mut bus, 10, 10_500), 10);
        // Without the trigger enabled the timer is left alone again.
        set(&mut bus, map::ADC1_BASE + 0x08, 1);
        assert_eq!(conversions(&mut bus, 10_510, 15_000), 0);
        assert_eq!(bus.timers[2].next_event(), None);

        // TIM2_CC2's PWM output: one edge a period, or both.
        for (exten, n) in [(1, 10), (2, 10), (3, 20)] {
            let mut bus = timer_bus();
            set(&mut bus, TIM2 + CCMR1, 6 << 12);
            set(&mut bus, TIM2 + CCR1 + 4, 500);
            base(&mut bus, TIM2, 0, 999);
            adc_on(&mut bus, exten << 28 | 3 << 24);
            set(&mut bus, TIM2 + CR1, 1);
            assert_eq!(conversions(&mut bus, 10, 2000), 0, "CC2E is off");
            set(&mut bus, TIM2 + CCER, 1 << 4);
            conversions(&mut bus, 2010, 2100);
            assert_eq!(conversions(&mut bus, 2110, 12_100), n, "EXTEN {exten}");
        }
    }

    #[test]
    fn exti_line_11_starts_an_adc_conversion() {
        let mut bus = timer_bus();
        adc_on(&mut bus, 1 << 28 | 15 << 24);
        set(&mut bus, map::EXTI_BASE + 0x04, 1 << 11); // EMR
        set(&mut bus, map::EXTI_BASE + 0x08, 1 << 11); // RTSR
        bus.set_external(0, 11, Some(false));
        assert_eq!(conversions(&mut bus, 10, 500), 0);
        pulse(&mut bus, 0, 11, 600, 10);
        assert_eq!(conversions(&mut bus, 620, 1500), 1);
    }

    #[test]
    fn the_backup_domain_needs_dbp_and_survives_a_system_reset() {
        let mut bus = Stm32f401Bus::new();
        let (pwr, rtc, bdcr) = (map::PWR_BASE, RTC_BASE, map::RCC_BASE + 0x70);
        set(&mut bus, map::RCC_BASE + 0x40, 1 << 28);
        set(&mut bus, rtc + 0x50, 7);
        assert_eq!(bus.read_u32(rtc + 0x50).unwrap(), 0);
        assert!(bus.warnings.contains(&Warning::BackupLocked));
        set(&mut bus, pwr, 1 << 8);
        set(&mut bus, rtc + 0x50, 7);
        set(&mut bus, bdcr, 1 | 1 << 8 | 1 << 15); // LSE, RTCEN
        go(&mut bus, 3 * 16_000_000);
        bus.system_reset(ResetCause::Pin);
        go(&mut bus, 5 * 16_000_000);
        assert_eq!(bus.read_u32(rtc).unwrap(), 5);
        assert_eq!(bus.read_u32(rtc + 0x50).unwrap(), 7);
        set(&mut bus, map::RCC_BASE + 0x40, 1 << 28);
        set(&mut bus, pwr, 1 << 8);
        set(&mut bus, bdcr, 1 << 16); // BDRST
        assert_eq!(bus.read_u32(rtc + 0x50).unwrap(), 0);
    }
}
