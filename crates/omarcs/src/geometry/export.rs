//! Takes the collision geometry of a map out of the local CS2 install.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::UNIX_EPOCH;

use super::{Mesh, load_glb};

pub fn load_map_mesh(map_name: &str) -> Option<Mesh> {
    let path = geometry_path(map_name)?;
    load_glb(&path)
}

fn geometry_path(map_name: &str) -> Option<PathBuf> {
    if !valid_map_name(map_name) {
        return None;
    }
    let maps = cs2_maps_root()?;
    let binary = vrf_binary();
    if !binary.exists() {
        return None;
    }
    let vpk = maps.join(format!("{map_name}.vpk"));
    if !vpk.exists() {
        return None;
    }
    let root = geometry_root();
    let output = root.join(format!("{map_name}-physics.glb"));
    let metadata = root.join(format!("{map_name}.json"));
    let signature = vpk_signature(&vpk)?;
    if output.exists()
        && fs::read_to_string(&metadata)
            .ok()
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
            == Some(signature.clone())
    {
        return Some(output);
    }
    extract_physics(&binary, &vpk, map_name, &output, &metadata, signature).or_else(|| {
        // The exporter exits cleanly even when a CS2 update changed a format it
        // cannot read. Geometry from before the update beats having none.
        eprintln!("Warning: could not export {map_name} geometry from the installed CS2 version");
        output.exists().then_some(output)
    })
}

fn valid_map_name(map_name: &str) -> bool {
    let Some(suffix) = ["de_", "cs_", "ar_"]
        .into_iter()
        .find_map(|prefix| map_name.strip_prefix(prefix))
    else {
        return false;
    };
    !suffix.is_empty()
        && map_name.len() <= 64
        && suffix
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn extract_physics(
    binary: &Path,
    vpk: &Path,
    map_name: &str,
    output: &Path,
    metadata: &Path,
    signature: serde_json::Value,
) -> Option<PathBuf> {
    let temporary = tempfile_dir(map_name)?;
    let status = Command::new(binary)
        // On failure it writes `exceptions.txt` to its working directory.
        .current_dir(&temporary)
        .args([
            "-i",
            &vpk.to_string_lossy(),
            "-o",
            &temporary.to_string_lossy(),
            "-f",
            &format!("maps/{map_name}/world_physics.vmdl_c"),
            "-d",
            "--gltf_export_format",
            "glb",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .status()
        .ok();
    let generated = find_file(&temporary, "world_physics_physics.glb");
    let result = if status.is_some_and(|code| code.success()) {
        generated
    } else {
        None
    };
    let copied = result.and_then(|generated| {
        fs::create_dir_all(geometry_root()).ok()?;
        fs::copy(&generated, output).ok()?;
        fs::write(metadata, format!("{signature}\n")).ok()?;
        Some(output.to_path_buf())
    });
    let _ = fs::remove_dir_all(&temporary);
    copied
}

fn vrf_binary() -> PathBuf {
    crate::autofetch::vrf_root().join("Source2Viewer-CLI")
}

pub fn cs2_maps_root() -> Option<PathBuf> {
    let home = home_dir();
    let candidates = [
        data_home().join("Steam/steamapps/common/Counter-Strike Global Offensive/game/csgo/maps"),
        home.join(".steam/steam/steamapps/common/Counter-Strike Global Offensive/game/csgo/maps"),
    ];
    candidates.into_iter().find(|path| path.exists())
}

fn geometry_root() -> PathBuf {
    data_home().join("omarcs/geometry")
}

fn data_home() -> PathBuf {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join(".local/share"))
}

fn home_dir() -> PathBuf {
    PathBuf::from(std::env::var_os("HOME").unwrap_or_default())
}

fn vpk_signature(path: &Path) -> Option<serde_json::Value> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    let mtime_ns = u64::try_from(modified.duration_since(UNIX_EPOCH).ok()?.as_nanos()).ok()?;
    Some(serde_json::json!({
        "size": meta.len(),
        "mtimeNs": mtime_ns,
    }))
}

fn tempfile_dir(map_name: &str) -> Option<PathBuf> {
    let path = std::env::temp_dir().join(format!("omarcs-{map_name}-{}", std::process::id()));
    fs::create_dir_all(&path).ok()?;
    Some(path)
}

fn find_file(root: &Path, name: &str) -> Option<PathBuf> {
    fn walk(dir: &Path, name: &str) -> Option<PathBuf> {
        for entry in fs::read_dir(dir).ok()? {
            let path = entry.ok()?.path();
            if path.is_dir() {
                if let Some(found) = walk(&path, name) {
                    return Some(found);
                }
            } else if path.file_name().is_some_and(|file| file == name) {
                return Some(path);
            }
        }
        None
    }
    walk(root, name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn map_names_are_single_safe_identifiers() {
        for valid in ["de_dust2", "cs_office", "ar_baggage", "de_Map_2"] {
            assert!(valid_map_name(valid), "expected {valid:?} to be valid");
        }
        for invalid in [
            "de_../escape",
            "de_/absolute",
            "de_nested/map",
            "de_nested\\map",
            "de_map.vpk",
            "de_<img src=https://example.test>",
            "de_",
            "de_тест",
        ] {
            assert!(
                !valid_map_name(invalid),
                "expected {invalid:?} to be invalid"
            );
        }
    }
}
