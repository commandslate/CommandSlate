//! The id CI gives this build (`CS_ENGINE_BUILD_ID`, from
//! `tool/engine_build_id.sh`): a hash of what the engine is built from, the
//! paths in `build-id-inputs` with the toolchain and target. Two builds with
//! the same id are the same engine, so an app update between them relabels
//! the running engine (`relabel`) rather than upgrading it. A local or dirty
//! build has none, and is never relabeled.

/// This build's id; None for a local or dirty build.
pub fn build_id() -> Option<&'static str> {
    option_env!("CS_ENGINE_BUILD_ID").map(str::trim).filter(|id| !id.is_empty())
}

#[cfg(test)]
mod tests {
    use std::path::{Component, Path, PathBuf};

    /// Files embedded only by a test build, which never ships.
    const TEST_ONLY: &[&str] = &["client/src/renderer/plugins/_components/Showcase.fixtures.json"];

    fn normalize(path: &Path) -> PathBuf {
        let mut out = PathBuf::new();
        for part in path.components() {
            match part {
                Component::ParentDir => {
                    out.pop();
                }
                Component::CurDir => {}
                other => out.push(other),
            }
        }
        out
    }

    fn rust_files(dir: &Path, into: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                rust_files(&path, into);
            } else if path.extension().is_some_and(|e| e == "rs") {
                into.push(path);
            }
        }
    }

    /// The path (or, from a `concat!`, the leading part of it) each
    /// include_str!/include_bytes! in [source] names.
    fn embedded(source: &str) -> Vec<String> {
        let mut found = Vec::new();
        for mac in ["include_str!(", "include_bytes!("] {
            let mut rest = source;
            while let Some(at) = rest.find(mac) {
                rest = &rest[at + mac.len()..];
                let Some(open) = rest.find('"') else { break };
                let Some(len) = rest[open + 1..].find('"') else { break };
                found.push(rest[open + 1..open + 1 + len].to_string());
            }
        }
        found
    }

    /// Every file the engine embeds from outside its own crate is under one
    /// of build-id-inputs' paths, so a change to it changes the build id.
    #[test]
    fn build_id_inputs_cover_every_embedded_file() {
        let crate_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let repo = normalize(&crate_dir.join("../.."));
        let inputs: Vec<PathBuf> = include_str!("../build-id-inputs")
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
            .map(|l| repo.join(l))
            .collect();
        for input in &inputs {
            assert!(input.exists(), "build-id-inputs names {}, which is not there", input.display());
        }
        let mut files = Vec::new();
        rust_files(&crate_dir.join("src"), &mut files);
        let mut checked = 0;
        for file in files {
            let source = std::fs::read_to_string(&file).unwrap();
            for named in embedded(&source) {
                let at = normalize(&file.parent().unwrap().join(&named));
                let shown = at.strip_prefix(&repo).unwrap_or(&at).display().to_string();
                if TEST_ONLY.contains(&shown.as_str()) {
                    continue;
                }
                checked += 1;
                assert!(
                    inputs.iter().any(|input| at.starts_with(input)),
                    "{} embeds {shown}, which no path in build-id-inputs covers: add it there",
                    file.display()
                );
            }
        }
        assert!(checked > 50, "found only {checked} embedded files: the scan is broken");
    }
}
