//! A USB as transactions: what the host puts on the bus and what the device
//! answers. Bits, CRCs and bit stuffing are not simulated; [`transfer_time`]
//! gives the time a transaction takes at full speed.

/// What the host does.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Token {
    /// It pulls both lines low …
    Reset,
    /// … and lets go of them.
    ResetDone,
    /// Start of frame, every millisecond, with the frame's number.
    Sof(u16),
    Setup {
        addr: u8,
        data: [u8; 8],
    },
    Out {
        addr: u8,
        ep: u8,
        data1: bool,
        data: Vec<u8>,
    },
    In {
        addr: u8,
        ep: u8,
    },
}

/// What the device answers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    /// Nothing: a reset, a start of frame, another address, or an error.
    None,
    Ack,
    Nak,
    Stall,
    Data {
        data1: bool,
        data: Vec<u8>,
    },
}

/// D− and D+ as MCU pins.
pub type Lines = [(u8, u8); 2];

/// Seconds a transaction with `bytes` of data takes at 12 Mbit/s: token,
/// data packet, handshake and the gaps between them.
pub fn transfer_time(bytes: usize) -> f64 {
    (13 + bytes) as f64 * 8.0 / 12e6
}
