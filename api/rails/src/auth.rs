use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

/// Bearer API keys. Keys come from RAILS_API_KEYS (comma-separated), are stored
/// only as SHA-256 digests, and are compared in constant time.
pub struct Auth {
    digests: Vec<[u8; 32]>,
}

impl Auth {
    pub fn from_env() -> Self {
        let raw = std::env::var("RAILS_API_KEYS").unwrap_or_else(|_| {
            eprintln!(
                "rails: RAILS_API_KEYS not set; allowing single dev key 'dev-key'. \
                 NEVER run like this in production."
            );
            "dev-key".to_string()
        });
        let digests = raw
            .split(',')
            .map(|k| k.trim())
            .filter(|k| !k.is_empty())
            .map(|k| Self::digest(k.as_bytes()))
            .collect();
        Auth { digests }
    }

    fn digest(b: &[u8]) -> [u8; 32] {
        Sha256::digest(b).into()
    }

    pub fn verify(&self, presented: Option<&str>) -> bool {
        let Some(p) = presented else { return false };
        let d = Self::digest(p.as_bytes());
        self.digests.iter().any(|k| k.ct_eq(&d).into())
    }
}
