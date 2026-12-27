//! CRC calculation unit (RM0368 §4): CRC-32 with polynomial 0x04C11DB7,
//! initial value 0xFFFFFFFF, whole words, most significant bit first,
//! nothing reflected (the CRC-32/MPEG-2 of the words' big-endian bytes).

#[derive(Debug, Clone)]
pub struct Crc {
    dr: u32,
    idr: u32,
}

impl Default for Crc {
    fn default() -> Self {
        Self {
            dr: u32::MAX,
            idr: 0,
        }
    }
}

impl Crc {
    pub fn read(&self, offset: u32) -> u32 {
        match offset {
            0x00 => self.dr,
            0x04 => self.idr,
            _ => 0,
        }
    }

    pub fn write(&mut self, offset: u32, value: u32) {
        match offset {
            0x00 => {
                self.dr = (0..32).fold(self.dr ^ value, |c, _| {
                    (c << 1) ^ if c >> 31 != 0 { 0x04C1_1DB7 } else { 0 }
                })
            }
            0x04 => self.idr = value & 0xFF,
            0x08 if value & 1 != 0 => self.dr = u32::MAX,
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_values() {
        let mut c = Crc::default();
        c.write(0, 0);
        assert_eq!(c.read(0), 0xC704_DD7B);
        c.write(8, 1);
        // CRC-32/MPEG-2 of "12345678".
        c.write(0, 0x3132_3334);
        c.write(0, 0x3536_3738);
        let bytes = b"12345678".iter().fold(u32::MAX, |c, &b| {
            (0..8).fold(c ^ (b as u32) << 24, |c, _| {
                (c << 1) ^ if c >> 31 != 0 { 0x04C1_1DB7 } else { 0 }
            })
        });
        assert_eq!(c.read(0), bytes);
    }
}
