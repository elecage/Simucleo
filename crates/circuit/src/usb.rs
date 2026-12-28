//! What a USB cable leads to: a PC that enumerates the board and has drivers
//! for a serial port (CDC-ACM) and a HID keyboard or mouse, and a keyboard
//! for the board as a host. Both speak in transactions
//! ([`simucleo_core::usb`]).

use std::collections::VecDeque;

use simucleo_core::usb::{transfer_time, Answer, Token};

const FRAME: f64 = 1e-3;
/// The PC looks at a new device only once its contacts have settled.
const DEBOUNCE: f64 = 0.1;
const RESET: f64 = 10e-3;
const RECOVERY: f64 = 10e-3;
/// How long the PC takes a NAK for an answer in a control transfer.
const PATIENCE: f64 = 0.5;
/// Attempts before it gives up on a device.
const ATTEMPTS: u32 = 3;
/// Without a call for this long, the cable is dead.
const GONE: f64 = 0.2;

/// Where a control transfer is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Setup,
    Data,
    Status,
}

#[derive(Debug, Clone)]
struct Control {
    setup: [u8; 8],
    stage: Stage,
    data1: bool,
    /// Read so far, or to be written.
    data: Vec<u8>,
    sent: usize,
    errors: u32,
    since: f64,
}

/// How a control transfer ended.
enum Ended {
    Done(Vec<u8>),
    Stall,
    Dead,
}

/// What the PC does with the device: one control transfer after the other,
/// then its drivers run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    Unplugged,
    Settle,
    ResetOn,
    DeviceHead,
    Address,
    Device,
    ConfigHead,
    Config,
    Languages,
    /// Manufacturer, product, serial number.
    Text(u8),
    SetConfig,
    LineCoding,
    ControlLines,
    Idle,
    Report,
    Run,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UsbClass {
    /// A device without a driver here.
    #[default]
    Other,
    Serial,
    Keyboard,
    Mouse,
    Hid,
}

#[derive(Debug, Clone, Copy, Default)]
struct Pipe {
    ep: u8,
    mps: usize,
    interval: f64,
    data1: bool,
    /// Not before then (s).
    at: f64,
}

/// What the PC shows of the device.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbInfo {
    /// "unplugged", "enumerating", "ready" or "failed".
    pub state: &'static str,
    /// The request the PC got no good answer to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failed_at: Option<&'static str>,
    pub vid: u16,
    pub pid: u16,
    pub manufacturer: String,
    pub product: String,
    pub serial: String,
    pub class: UsbClass,
}

#[derive(Debug, Clone)]
pub struct UsbPc {
    step: Step,
    control: Option<Control>,
    now: f64,
    next_frame: f64,
    frame: u16,
    resume_at: f64,
    address: u8,
    mps0: usize,
    attempts: u32,
    failed_at: Option<&'static str>,
    device: Vec<u8>,
    language: u16,
    texts: [String; 3],
    config: Vec<u8>,
    class: UsbClass,
    interface: u8,
    pipe_in: Option<Pipe>,
    pipe_out: Option<Pipe>,
    /// The CDC's notifications.
    pipe_note: Option<Pipe>,
    /// The pipe of the transaction on its way.
    under_way: Option<Way>,
    lost: u32,
    turn: bool,
    /// Text for the device, and what came from it.
    pub to_device: VecDeque<u8>,
    pub received: Vec<u8>,
    keys: [u8; 6],
    pub mouse: (i32, i32, u8),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Way {
    Control,
    In,
    Out(usize),
    Note,
}

impl Default for UsbPc {
    fn default() -> Self {
        Self {
            step: Step::Unplugged,
            control: None,
            now: 0.0,
            next_frame: 0.0,
            frame: 0,
            resume_at: 0.0,
            address: 0,
            mps0: 8,
            attempts: 0,
            failed_at: None,
            device: Vec::new(),
            language: 0,
            texts: Default::default(),
            config: Vec::new(),
            class: UsbClass::Other,
            interface: 0,
            pipe_in: None,
            pipe_out: None,
            pipe_note: None,
            under_way: None,
            lost: 0,
            turn: false,
            to_device: VecDeque::new(),
            received: Vec::new(),
            keys: [0; 6],
            mouse: (0, 0, 0),
        }
    }
}

const fn get_descriptor(kind: u8, index: u8, language: u16, len: u16) -> [u8; 8] {
    let (l, n) = (language.to_le_bytes(), len.to_le_bytes());
    [0x80, 6, index, kind, l[0], l[1], n[0], n[1]]
}

impl UsbPc {
    /// See [`simucleo_periph_stm32f4::otg::UsbBus::host`]: the answer to the
    /// last transaction, and the next one.
    pub fn next(&mut self, now: f64, answer: Option<Answer>) -> (f64, Token) {
        self.now = now;
        match answer {
            None => {
                // Just plugged in.
                *self = Self {
                    now,
                    step: Step::Settle,
                    ..Self::default()
                };
            }
            Some(a) => self.take(a),
        }
        self.advance()
    }

    pub fn info(&self, now: f64) -> UsbInfo {
        let connected = (self.now - 1e-9..self.now + GONE).contains(&now);
        let word = |i: usize| match self.device.get(i..i + 2) {
            Some(b) => u16::from_le_bytes([b[0], b[1]]),
            None => 0,
        };
        let state = match self.step {
            Step::Unplugged => "unplugged",
            _ if !connected => "unplugged",
            Step::Failed => "failed",
            Step::Run => "ready",
            _ => "enumerating",
        };
        UsbInfo {
            state,
            failed_at: self.failed_at.filter(|_| state == "failed"),
            vid: word(8),
            pid: word(10),
            manufacturer: self.texts[0].clone(),
            product: self.texts[1].clone(),
            serial: self.texts[2].clone(),
            class: self.class,
        }
    }

    /// Type into the PC's terminal; false when no serial port is open.
    pub fn send(&mut self, text: &[u8], now: f64) -> bool {
        let open = self.info(now).state == "ready" && self.class == UsbClass::Serial;
        if open {
            self.to_device.extend(text);
        }
        open
    }

    // -------------------------------------------------- what comes next

    fn advance(&mut self) -> (f64, Token) {
        match self.step {
            Step::Settle => {
                self.step = Step::ResetOn;
                return (DEBOUNCE, Token::Reset);
            }
            Step::ResetOn => {
                self.step = Step::DeviceHead;
                self.address = 0;
                self.mps0 = 64;
                self.next_frame = self.now + RESET + FRAME;
                self.resume_at = self.now + RESET + RECOVERY;
                return (RESET, Token::ResetDone);
            }
            _ => {}
        }
        if self.control.is_none() && self.now >= self.resume_at {
            if let Some((setup, data)) = self.request() {
                self.control = Some(Control {
                    setup,
                    stage: Stage::Setup,
                    data1: true,
                    data,
                    sent: 0,
                    errors: 0,
                    since: self.now,
                });
            }
        }
        let next = if self.now >= self.resume_at {
            self.transaction()
        } else {
            None
        };
        match next {
            // (It must be through before the next frame.)
            Some((at, bytes, way, token)) => {
                let end = at.max(self.now) + transfer_time(bytes);
                if end < self.next_frame {
                    self.under_way = Some(way);
                    return (end - self.now, token);
                }
            }
            None => {
                self.under_way = None;
            }
        }
        self.under_way = None;
        let delay = (self.next_frame - self.now).max(0.0);
        self.next_frame += FRAME;
        self.frame = (self.frame + 1) & 0x7FF;
        (delay, Token::Sof(self.frame))
    }

    /// The control transfer of this step.
    fn request(&mut self) -> Option<([u8; 8], Vec<u8>)> {
        let read = |setup| Some((setup, Vec::new()));
        match self.step {
            Step::DeviceHead => read(get_descriptor(1, 0, 0, 64)),
            Step::Address => read([0, 5, 1, 0, 0, 0, 0, 0]),
            Step::Device => read(get_descriptor(1, 0, 0, 18)),
            Step::ConfigHead => read(get_descriptor(2, 0, 0, 9)),
            Step::Config => {
                let len = u16::from_le_bytes([self.config[2], self.config[3]]);
                read(get_descriptor(2, 0, 0, len))
            }
            Step::Languages => read(get_descriptor(3, 0, 0, 255)),
            Step::Text(i) => {
                let index = self.device[14 + i as usize];
                read(get_descriptor(3, index, self.language, 255))
            }
            Step::SetConfig => read([0, 9, self.config[5], 0, 0, 0, 0, 0]),
            // 115200 Bd, 8N1, DTR and RTS: a terminal opens the port.
            Step::LineCoding => Some((
                [0x21, 0x20, 0, 0, self.interface, 0, 7, 0],
                vec![0x00, 0xC2, 0x01, 0x00, 0, 0, 8],
            )),
            Step::ControlLines => read([0x21, 0x22, 3, 0, self.interface, 0, 0, 0]),
            Step::Idle => read([0x21, 0x0A, 0, 0, self.interface, 0, 0, 0]),
            Step::Report => read([0x81, 6, 0, 0x22, self.interface, 0, 255, 0]),
            _ => None,
        }
    }

    /// The transaction to put on the bus: not before when, its bytes.
    fn transaction(&mut self) -> Option<(f64, usize, Way, Token)> {
        let addr = self.address;
        if let Some(c) = &self.control {
            let input = c.setup[0] & 0x80 != 0;
            let read = Token::In { addr, ep: 0 };
            let write = |data: Vec<u8>, data1| Token::Out {
                addr,
                ep: 0,
                data1,
                data,
            };
            let (len, token) = match c.stage {
                Stage::Setup => (
                    8,
                    Token::Setup {
                        addr,
                        data: c.setup,
                    },
                ),
                Stage::Data if input => (self.mps0, read),
                Stage::Data => {
                    let end = c.data.len().min(c.sent + self.mps0);
                    (end - c.sent, write(c.data[c.sent..end].to_vec(), c.data1))
                }
                Stage::Status if input => (0, write(Vec::new(), true)),
                Stage::Status => (0, read),
            };
            return Some((self.resume_at, len, Way::Control, token));
        }
        if self.step != Step::Run {
            return None;
        }
        // The pipes, the one that waited longest first.
        let read = |p: &Pipe, way| (p.at, p.mps, way, Token::In { addr, ep: p.ep });
        let mut ways = Vec::new();
        if let Some(p) = &self.pipe_note {
            ways.push(read(p, Way::Note));
        }
        if let Some(p) = &self.pipe_in {
            ways.push(read(p, Way::In));
        }
        if let (Some(p), false) = (&self.pipe_out, self.to_device.is_empty()) {
            let data: Vec<u8> = self.to_device.iter().take(p.mps).copied().collect();
            let token = Token::Out {
                addr,
                ep: p.ep,
                data1: p.data1,
                data,
            };
            let n = p.mps.min(self.to_device.len());
            ways.push((p.at, n, Way::Out(n), token));
        }
        self.turn = !self.turn;
        if self.turn {
            ways.reverse();
        }
        ways.into_iter().min_by(|a, b| a.0.total_cmp(&b.0))
    }

    // ---------------------------------------------------- what came back

    fn take(&mut self, answer: Answer) {
        let Some(way) = self.under_way.take() else {
            return;
        };
        if way == Way::Control {
            return self.take_control(answer);
        }
        let now = self.now;
        if answer == Answer::None {
            // The device is silent: start over.
            self.lost += 1;
            if self.lost >= 3 {
                self.fail("transfer");
            }
            return;
        }
        self.lost = 0;
        match way {
            Way::Out(n) => {
                let Some(p) = &mut self.pipe_out else { return };
                match answer {
                    Answer::Ack => {
                        p.data1 = !p.data1;
                        self.to_device.drain(..n);
                    }
                    Answer::Stall => self.to_device.clear(),
                    _ => p.at = now + 50e-6,
                }
            }
            Way::In | Way::Note => {
                let note = way == Way::Note;
                let pipe = if note {
                    &mut self.pipe_note
                } else {
                    &mut self.pipe_in
                };
                let Some(p) = pipe else { return };
                p.at = now + p.interval;
                match answer {
                    Answer::Data { data1, data } if data1 == p.data1 => {
                        p.data1 = !p.data1;
                        if self.class == UsbClass::Serial && !note {
                            p.at = now;
                        }
                        if !note {
                            self.data(&data);
                        }
                    }
                    Answer::Stall => p.at = f64::INFINITY,
                    _ => {}
                }
            }
            Way::Control => {}
        }
    }

    /// What the driver does with data.
    fn data(&mut self, data: &[u8]) {
        match self.class {
            UsbClass::Serial => self.received.extend(data),
            UsbClass::Keyboard if data.len() >= 8 => {
                let shift = data[0] & 0x22 != 0;
                let keys: [u8; 6] = data[2..8].try_into().unwrap();
                for k in keys {
                    if k > 3 && !self.keys.contains(&k) {
                        if let Some(c) = key_char(k, shift) {
                            self.received.push(c);
                        }
                    }
                }
                self.keys = keys;
            }
            UsbClass::Mouse if data.len() >= 3 => {
                self.mouse.0 += data[1] as i8 as i32;
                self.mouse.1 += data[2] as i8 as i32;
                self.mouse.2 = data[0];
            }
            _ => {}
        }
    }

    fn take_control(&mut self, answer: Answer) {
        let now = self.now;
        let Some(mut c) = self.control.take() else {
            return;
        };
        let input = c.setup[0] & 0x80 != 0;
        let length = u16::from_le_bytes([c.setup[6], c.setup[7]]) as usize;
        let ended = match (c.stage, answer) {
            (_, Answer::Nak) => {
                self.resume_at = now + 20e-6;
                (now - c.since > PATIENCE).then_some(Ended::Dead)
            }
            (_, Answer::Stall) => Some(Ended::Stall),
            (Stage::Setup, Answer::Ack) => {
                c.stage = if length == 0 {
                    Stage::Status
                } else {
                    Stage::Data
                };
                None
            }
            (Stage::Data, Answer::Data { data1, data }) if input => {
                if data1 == c.data1 {
                    c.data1 = !c.data1;
                    let short = data.len() < self.mps0;
                    c.data.extend(data);
                    // (Of the first request, one packet is enough.)
                    if short || c.data.len() >= length || self.step == Step::DeviceHead {
                        c.data.truncate(length);
                        c.stage = Stage::Status;
                    }
                }
                None
            }
            (Stage::Data, Answer::Ack) => {
                c.data1 = !c.data1;
                c.sent = c.data.len().min(c.sent + self.mps0);
                if c.sent == c.data.len() {
                    c.stage = Stage::Status;
                }
                None
            }
            (Stage::Status, Answer::Ack | Answer::Data { .. }) => {
                Some(Ended::Done(std::mem::take(&mut c.data)))
            }
            _ => {
                c.errors += 1;
                self.resume_at = now + 100e-6;
                (c.errors >= 3).then_some(Ended::Dead)
            }
        };
        match ended {
            None => self.control = Some(c),
            Some(e) => self.finish(e),
        }
    }

    /// Give up on this attempt: reset the device and start again.
    fn fail(&mut self, at: &'static str) {
        self.failed_at = Some(at);
        self.attempts += 1;
        self.control = None;
        self.under_way = None;
        self.lost = 0;
        self.class = UsbClass::Other;
        self.step = if self.attempts < ATTEMPTS {
            Step::Settle
        } else {
            Step::Failed
        };
    }

    /// A control transfer has ended: take what it brought, and go on.
    fn finish(&mut self, ended: Ended) {
        let (data, ok) = match ended {
            Ended::Done(d) => (d, true),
            Ended::Stall => (Vec::new(), false),
            Ended::Dead => return self.fail(self.step.name()),
        };
        let long = |n: usize| data.len() >= n;
        match self.step {
            Step::DeviceHead if long(8) && matches!(data[7], 8 | 16 | 32 | 64) => {
                self.mps0 = data[7] as usize;
                self.step = Step::Address;
            }
            Step::Address if ok => {
                self.address = 1;
                self.resume_at = self.now + 2e-3;
                self.step = Step::Device;
            }
            Step::Device if long(18) => {
                self.device = data;
                self.step = Step::ConfigHead;
            }
            Step::ConfigHead if long(9) && data[1] == 2 => {
                self.config = data;
                self.step = Step::Config;
            }
            Step::Config if long(9) => {
                self.config = data;
                self.parse_config();
                self.step = Step::Languages;
                if self.device[14..17] == [0; 3] {
                    self.step = Step::SetConfig;
                }
            }
            Step::Languages => {
                self.language = match data.get(2..4) {
                    Some(b) => u16::from_le_bytes([b[0], b[1]]),
                    None => 0x0409,
                };
                self.step = self.text_from(0);
            }
            // (A device may be without its texts.)
            Step::Text(i) => {
                let units: Vec<u16> = data
                    .get(2..)
                    .unwrap_or_default()
                    .as_chunks()
                    .0
                    .iter()
                    .map(|b| u16::from_le_bytes(*b))
                    .collect();
                self.texts[i as usize] = String::from_utf16_lossy(&units);
                self.step = self.text_from(i + 1);
            }
            Step::SetConfig if ok => {
                self.failed_at = None;
                self.step = match self.class {
                    UsbClass::Serial => Step::LineCoding,
                    UsbClass::Other => Step::Run,
                    _ => Step::Idle,
                }
            }
            // (Drivers live with a refusal of these.)
            Step::LineCoding => self.step = Step::ControlLines,
            Step::Idle => self.step = Step::Report,
            Step::ControlLines | Step::Report => self.step = Step::Run,
            step => self.fail(step.name()),
        }
    }

    /// The next text the device has, from the `i`-th on.
    fn text_from(&self, i: u8) -> Step {
        (i..3)
            .find(|&i| self.device[14 + i as usize] != 0)
            .map_or(Step::SetConfig, Step::Text)
    }

    /// Find the interface there is a driver for, and its endpoints.
    fn parse_config(&mut self) {
        self.pipe_in = None;
        self.pipe_out = None;
        self.pipe_note = None;
        self.class = UsbClass::Other;
        let mut rest = &self.config[..];
        let mut current = (0u8, 0u8);
        while rest.len() >= 2 && rest[0] >= 2 && rest.len() >= rest[0] as usize {
            let (d, next) = rest.split_at(rest[0] as usize);
            rest = next;
            match d[1] {
                4 if d.len() >= 9 => {
                    current = (d[5], d[7]);
                    let class = match (d[5], d[6], d[7]) {
                        (2, 2, _) => UsbClass::Serial,
                        (3, _, 1) => UsbClass::Keyboard,
                        (3, _, 2) => UsbClass::Mouse,
                        (3, ..) => UsbClass::Hid,
                        _ => UsbClass::Other,
                    };
                    if self.class == UsbClass::Other && class != UsbClass::Other {
                        self.class = class;
                        self.interface = d[2];
                    }
                }
                5 if d.len() >= 7 => {
                    let bulk = d[3] & 3 == 2;
                    let p = Pipe {
                        ep: d[2] & 0xF,
                        mps: (u16::from_le_bytes([d[4], d[5]]) & 0x7FF) as usize,
                        interval: if bulk {
                            125e-6
                        } else {
                            d[6].max(1) as f64 * FRAME
                        },
                        ..Pipe::default()
                    };
                    let input = d[2] & 0x80 != 0;
                    let slot = match (current.0, self.class) {
                        (0x0A, UsbClass::Serial) if input => &mut self.pipe_in,
                        (0x0A, UsbClass::Serial) => &mut self.pipe_out,
                        (2, UsbClass::Serial) if input => &mut self.pipe_note,
                        (3, _) if input => &mut self.pipe_in,
                        _ => continue,
                    };
                    slot.get_or_insert(p);
                }
                _ => {}
            }
        }
    }
}

impl Step {
    /// The request, for a message on what went wrong.
    fn name(self) -> &'static str {
        match self {
            Step::DeviceHead | Step::Device => "device descriptor",
            Step::Address => "SET_ADDRESS",
            Step::ConfigHead | Step::Config => "configuration descriptor",
            Step::SetConfig => "SET_CONFIGURATION",
            _ => "transfer",
        }
    }
}

// -------------------------------------------------------------- keyboard

/// HID usage and Shift of a character on a US keyboard.
fn char_key(c: u8) -> Option<(u8, bool)> {
    const PLAIN: &[u8] = b"-=[]\\#;'`,./";
    const SHIFTED: &[u8] = b"_+{}|~:\"~<>?";
    Some(match c {
        b'a'..=b'z' => (c - b'a' + 4, false),
        b'A'..=b'Z' => (c - b'A' + 4, true),
        b'1'..=b'9' => (c - b'1' + 0x1E, false),
        b'0' => (0x27, false),
        b'\n' | b'\r' => (0x28, false),
        0x1B => (0x29, false),
        8 | 0x7F => (0x2A, false),
        b'\t' => (0x2B, false),
        b' ' => (0x2C, false),
        _ => {
            if let Some(i) = PLAIN.iter().position(|&p| p == c) {
                (0x2D + i as u8, false)
            } else if let Some(i) = SHIFTED.iter().rposition(|&p| p == c) {
                (0x2D + i as u8, true)
            } else {
                let i = b"!@#$%^&*()".iter().position(|&p| p == c)?;
                (0x1E + i as u8, true)
            }
        }
    })
}

fn key_char(key: u8, shift: bool) -> Option<u8> {
    (b' '..0x7F)
        .chain([b'\n', b'\t', 8])
        .find(|&c| char_key(c) == Some((key, shift)))
        .or_else(|| (shift && matches!(key, 0x28..=0x2C)).then(|| key_char(key, false))?)
}

const KBD_DEVICE: [u8; 18] = [
    18, 1, 0x10, 0x01, 0, 0, 0, 8, 0x09, 0x12, 0x01, 0x00, 0x00, 0x01, 1, 2, 0, 1,
];
const KBD_REPORT: [u8; 63] = [
    0x05, 0x01, 0x09, 0x06, 0xA1, 0x01, 0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x15, 0x00, 0x25, 0x01,
    0x75, 0x01, 0x95, 0x08, 0x81, 0x02, 0x95, 0x01, 0x75, 0x08, 0x81, 0x03, 0x95, 0x05, 0x75, 0x01,
    0x05, 0x08, 0x19, 0x01, 0x29, 0x05, 0x91, 0x02, 0x95, 0x01, 0x75, 0x03, 0x91, 0x03, 0x95, 0x06,
    0x75, 0x08, 0x15, 0x00, 0x25, 0x65, 0x05, 0x07, 0x19, 0x00, 0x29, 0x65, 0x81, 0x00, 0xC0,
];
const KBD_CONFIG: [u8; 34] = [
    9, 2, 34, 0, 1, 1, 0, 0xA0, 50, // 100 mA
    9, 4, 0, 0, 1, 3, 1, 1, 0, // HID, boot, keyboard
    9, 0x21, 0x11, 0x01, 0, 1, 0x22, 63, 0, //
    7, 5, 0x81, 3, 8, 0, 10, // interrupt IN, 8 bytes, 10 ms
];

/// A keyboard with a boot interface, as a full-speed device.
#[derive(Debug, Clone, Default)]
pub struct UsbKeyboard {
    pub powered: bool,
    address: u8,
    new_address: Option<u8>,
    configured: bool,
    /// The control transfer: its request, what is still to be read.
    setup: [u8; 8],
    reply: VecDeque<u8>,
    data1: bool,
    refuse: bool,
    in_data1: bool,
    /// Reports to send: a key pressed, all released.
    reports: VecDeque<[u8; 8]>,
    /// Num, Caps, Scroll Lock as the host set them.
    pub leds: u8,
}

/// The toggle of this packet; the next one has the other.
fn flip(data1: &mut bool) -> bool {
    *data1 = !*data1;
    !*data1
}

impl UsbKeyboard {
    pub fn power(&mut self, on: bool) {
        if on != self.powered {
            *self = Self {
                powered: on,
                ..Self::default()
            };
        }
    }

    pub fn configured(&self) -> bool {
        self.configured
    }

    /// Type on it; false when no host listens.
    pub fn type_text(&mut self, text: &[u8]) -> bool {
        if !self.powered || !self.configured {
            return false;
        }
        for (key, shift) in text.iter().filter_map(|&c| char_key(c)) {
            let m = if shift { 2 } else { 0 };
            self.reports.push_back([m, 0, key, 0, 0, 0, 0, 0]);
            self.reports.push_back([0; 8]);
        }
        true
    }

    pub fn answer(&mut self, token: &Token) -> Answer {
        match token {
            Token::Reset => {
                *self = Self {
                    powered: self.powered,
                    ..Self::default()
                };
                Answer::None
            }
            Token::Setup { addr, data } if *addr == self.address => {
                self.setup = *data;
                self.data1 = true;
                self.reply = match self.request() {
                    Some(r) => {
                        let most = u16::from_le_bytes([data[6], data[7]]) as usize;
                        self.refuse = false;
                        r.into_iter().take(most).collect()
                    }
                    None => {
                        self.refuse = true;
                        VecDeque::new()
                    }
                };
                Answer::Ack
            }
            Token::In { addr, ep: 0 } if *addr == self.address => {
                if self.refuse {
                    return Answer::Stall;
                }
                let n = self.reply.len().min(8);
                let data = self.reply.drain(..n).collect();
                let data1 = flip(&mut self.data1);
                if self.setup[0] & 0x80 == 0 {
                    // The status of a request without data to us.
                    if let Some(a) = self.new_address.take() {
                        self.address = a;
                    }
                }
                Answer::Data { data1, data }
            }
            Token::Out {
                addr, ep: 0, data, ..
            } if *addr == self.address => {
                if self.refuse {
                    return Answer::Stall;
                }
                if self.setup[..2] == [0x21, 0x09] && !data.is_empty() {
                    self.leds = data[0];
                    self.data1 = true;
                }
                Answer::Ack
            }
            Token::In { addr, ep: 1 } if *addr == self.address && self.configured => {
                match self.reports.pop_front() {
                    Some(r) => Answer::Data {
                        data1: flip(&mut self.in_data1),
                        data: r.to_vec(),
                    },
                    None => Answer::Nak,
                }
            }
            _ => Answer::None,
        }
    }

    fn request(&mut self) -> Option<Vec<u8>> {
        let text = |s: &str| {
            let mut v = vec![2 + 2 * s.len() as u8, 3];
            v.extend(s.encode_utf16().flat_map(u16::to_le_bytes));
            v
        };
        let [kind, request, low, high, ..] = self.setup;
        Some(match (kind, request, high, low) {
            (0x80, 6, 1, _) => KBD_DEVICE.to_vec(),
            (0x80, 6, 2, _) => KBD_CONFIG.to_vec(),
            (0x80, 6, 3, 0) => vec![4, 3, 9, 4],
            (0x80, 6, 3, 1) => text("Simucleo"),
            (0x80, 6, 3, 2) => text("USB Keyboard"),
            (0x81, 6, 0x22, _) => KBD_REPORT.to_vec(),
            (0x81, 6, 0x21, _) => KBD_CONFIG[18..27].to_vec(),
            (0x80 | 0x81, 0, ..) => vec![0, 0],
            (0x80, 8, ..) => vec![self.configured as u8],
            (0x00, 5, ..) => {
                self.new_address = Some(low);
                Vec::new()
            }
            (0x00, 9, ..) => {
                self.configured = low == 1;
                self.in_data1 = false;
                Vec::new()
            }
            // CLEAR_FEATURE, SET_IDLE, SET_PROTOCOL, SET_REPORT
            (0x02, 1, ..) | (0x21, 0x09..=0x0B, ..) => Vec::new(),
            _ => return None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pc_enumerates_the_keyboard_and_reads_what_is_typed() {
        let mut pc = UsbPc::default();
        let mut kbd = UsbKeyboard::default();
        kbd.power(true);
        assert!(!kbd.type_text(b"early"));
        let (mut t, mut answer) = (0.0, None);
        let mut typed = false;
        while t < 1.0 {
            let (delay, token) = pc.next(t, answer);
            assert!(delay >= 0.0, "{token:?}");
            t += delay;
            answer = Some(kbd.answer(&token));
            if t > 0.4 && !typed {
                typed = kbd.type_text(b"Hi, 5% {x}\n");
                assert!(typed);
            }
        }
        let i = pc.info(t);
        assert_eq!((i.state, i.class), ("ready", UsbClass::Keyboard));
        assert_eq!((i.vid, i.pid), (0x1209, 1));
        assert_eq!(i.manufacturer, "Simucleo");
        assert_eq!(i.product, "USB Keyboard");
        assert_eq!(String::from_utf8_lossy(&pc.received), "Hi, 5% {x}\n");
        assert_eq!(pc.info(t + 1.0).state, "unplugged");
    }

    #[test]
    fn a_silent_device_fails_after_three_attempts() {
        let mut pc = UsbPc::default();
        let (mut t, mut answer, mut resets) = (0.0, None, 0);
        while t < 1.0 {
            let (delay, token) = pc.next(t, answer);
            t += delay;
            resets += (token == Token::Reset) as u32;
            answer = Some(Answer::None);
        }
        let i = pc.info(t);
        assert_eq!((i.state, resets), ("failed", 3));
        assert_eq!(i.failed_at, Some("device descriptor"));
    }
}
