//! The character set a driver exchanges narrow text in.

use crate::error::{OdbcFailure, OdbcResult};
use encoding_rs::{Encoding, UTF_8, WINDOWS_1250, WINDOWS_1252};
use std::borrow::Cow;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextEncoding(&'static Encoding);

impl Default for TextEncoding {
    fn default() -> Self {
        Self(UTF_8)
    }
}

impl TextEncoding {
    /// Only code pages that give back every byte they read: windows-1253, for one, does not.
    pub fn named(name: &str) -> OdbcResult<Self> {
        match name {
            "utf-8" => Ok(Self(UTF_8)),
            "windows-1250" => Ok(Self(WINDOWS_1250)),
            "windows-1252" => Ok(Self(WINDOWS_1252)),
            _ => Err(OdbcFailure::new(format!(
                "[odbc] The encoding \"{name}\" is not supported. Use utf-8, windows-1250 or windows-1252."
            ))),
        }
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

    /// Not valid UTF-8 when it holds an umlaut, although it is a `str`: `odbc-api` takes nothing else.
    #[cfg(not(windows))]
    pub fn connection_string(self, text: &str) -> OdbcResult<Cow<'_, str>> {
        let encoded = self
            .encode(text)
            .map_err(|_| self.unusable_connection_string())?;
        Ok(match encoded {
            Cow::Borrowed(_) => Cow::Borrowed(text),
            // Safe: `odbc-api` passes the bytes to the driver without reading them as text.
            Cow::Owned(bytes) => Cow::Owned(unsafe { String::from_utf8_unchecked(bytes) }),
        })
    }

    /// Does not name the character, because it can be part of the password.
    #[cfg(not(windows))]
    fn unusable_connection_string(self) -> OdbcFailure {
        OdbcFailure::new(format!(
            "[odbc] The connection string has a character that does not exist in {}.",
            self.0.name()
        ))
    }

    #[cfg(windows)]
    pub fn connection_string(self, text: &str) -> OdbcResult<Cow<'_, str>> {
        Ok(Cow::Borrowed(text))
    }

    /// A statement always goes out in UTF-8, which a driver in another encoding would misread.
    pub fn check_statement(self, sql: &str) -> OdbcResult<()> {
        if self.is_utf8() || sql.is_ascii() {
            return Ok(());
        }
        Err(OdbcFailure::new(format!(
            "[odbc] A statement can only hold ASCII when the encoding of the connection is {}. Pass other text as a parameter.",
            self.0.name()
        )))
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

    #[cfg(not(windows))]
    #[test]
    fn connects_with_the_bytes_of_the_code_page() {
        let western = TextEncoding::named("windows-1252").unwrap();
        let encoded = western.connection_string("Database=zürich").unwrap();
        assert_eq!(encoded.as_bytes(), b"Database=z\xFCrich");
    }

    #[cfg(not(windows))]
    #[test]
    fn keeps_a_character_of_the_password_out_of_the_error() {
        let western = TextEncoding::named("windows-1252").unwrap();
        let failure = western.connection_string("PWD=č").unwrap_err();
        assert!(!failure.message.contains('č'));
        assert!(!failure.message.contains("U+010D"));
    }

    #[test]
    fn rejects_an_encoding_it_does_not_support() {
        for name in [
            "utf-16le",
            "shift_jis",
            "windows-1253",
            "windows-1525",
            "latin1",
        ] {
            assert!(TextEncoding::named(name).is_err());
        }
    }
}
