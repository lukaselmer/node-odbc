//! The character set a driver exchanges narrow text in.

use crate::error::{OdbcFailure, OdbcResult};
use encoding_rs::{Encoding, UTF_8};
use odbc_api::handles::SqlChar;
use std::borrow::Cow;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextEncoding(&'static Encoding);

impl Default for TextEncoding {
    fn default() -> Self {
        Self(UTF_8)
    }
}

impl TextEncoding {
    /// UTF-8 or a single-byte code page, because those give back every character they accept.
    /// Shift_JIS, for one, stores `¥` as a backslash.
    pub fn named(name: &str) -> OdbcResult<Self> {
        Encoding::for_label(name.as_bytes())
            .filter(|&encoding| encoding == UTF_8 || encoding.is_single_byte())
            .map(Self)
            .ok_or_else(|| {
                OdbcFailure::new(format!(
                    "[odbc] \"{name}\" is not an encoding a driver can exchange text in."
                ))
            })
    }

    pub fn is_utf8(self) -> bool {
        self.0 == UTF_8
    }

    pub fn decode(self, bytes: &[u8]) -> String {
        self.0.decode_without_bom_handling(bytes).0.into_owned()
    }

    pub fn encode(self, text: &str) -> OdbcResult<Cow<'_, [u8]>> {
        let (bytes, _, has_unmappable) = self.0.encode(text);
        if has_unmappable {
            return Err(self.unmappable(text));
        }
        Ok(bytes)
    }

    fn unmappable(self, text: &str) -> OdbcFailure {
        let culprit = text.chars().find(|&character| !self.holds(character));
        OdbcFailure::new(format!(
            "[odbc] {} does not exist in {}, the encoding of this connection.",
            culprit.map(describe).unwrap_or_default(),
            self.0.name()
        ))
    }

    fn holds(self, character: char) -> bool {
        !self.0.encode(character.encode_utf8(&mut [0; 4])).2
    }

    /// Whether the driver takes the statement as it is. Windows passes statements in UTF-16, whatever
    /// the encoding of the data.
    pub fn leaves_unchanged(self, sql: &str) -> bool {
        cfg!(windows) || self.is_utf8() || sql.is_ascii()
    }

    #[cfg(not(windows))]
    pub fn encode_name(self, name: &str) -> OdbcResult<Vec<SqlChar>> {
        Ok(self.encode(name)?.into_owned())
    }

    #[cfg(windows)]
    pub fn encode_name(self, name: &str) -> OdbcResult<Vec<SqlChar>> {
        Ok(name.encode_utf16().collect())
    }

    #[cfg(not(windows))]
    pub fn decode_name(self, name: &[SqlChar]) -> String {
        self.decode(name)
    }

    #[cfg(windows)]
    pub fn decode_name(self, name: &[SqlChar]) -> String {
        String::from_utf16_lossy(name)
    }
}

fn describe(character: char) -> String {
    format!("\"{character}\" (U+{:04X})", character as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A load followed by a save must not change a byte, not even one the code page leaves
    /// undefined.
    #[test]
    fn keeps_every_byte_of_a_code_page() {
        let bytes: Vec<u8> = (0..=255).collect();
        for name in ["windows-1252", "windows-1250"] {
            let encoding = TextEncoding::named(name).unwrap();
            let text = encoding.decode(&bytes);
            assert_eq!(encoding.encode(&text).unwrap().as_ref(), bytes);
        }
    }

    #[test]
    fn reads_the_same_byte_as_the_letter_of_the_code_page() {
        let western = TextEncoding::named("windows-1252").unwrap();
        let central = TextEncoding::named("windows-1250").unwrap();
        assert_eq!(western.decode(&[0xE8, 0xFC]), "èü");
        assert_eq!(central.decode(&[0xE8, 0xFC]), "čü");
    }

    #[test]
    fn names_the_first_character_it_cannot_hold() {
        let western = TextEncoding::named("windows-1252").unwrap();
        let failure = western.encode("Zürich → Čadca").unwrap_err();
        assert!(failure.message.contains("\"→\" (U+2192)"));
        assert!(failure.message.contains("windows-1252"));
    }

    #[test]
    fn rejects_what_a_narrow_driver_function_cannot_take() {
        assert!(TextEncoding::named("utf-16le").is_err());
        assert!(TextEncoding::named("shift_jis").is_err());
        assert!(TextEncoding::named("windows-1525").is_err());
    }
}
