//! App settings, stored as key/value rows in the `settings` table.

use crate::db;
use rusqlite::{params, Connection, OptionalExtension};

pub const CACHE_LOCATION: &str = "cache.location";
pub const CACHE_MAX_BYTES: &str = "cache.max_bytes";
pub const CACHE_EXPIRE_DAYS: &str = "cache.expire_days";

/// Songs not played for this long are removed from the cache (0 = never).
pub const DEFAULT_CACHE_EXPIRE_DAYS: i64 = 30;
pub const CACHE_EXPIRE_CHOICES: &[i64] = &[0, 7, 14, 30, 90];
/// A playlist played or edited within this many days counts as "in use": its songs are kept.
pub const PLAYLIST_IN_USE_DAYS: i64 = 90;

/// Minimizing the window hides it to the tray. Default: off.
pub const MINIMIZE_TO_TRAY: &str = "app.minimize_to_tray";
/// Notify when a song starts while the app is in the background. Default: on.
pub const NOTIFY_SONG_CHANGE: &str = "app.notify_song_change";
/// Launch hidden in the tray (or minimized if there's no tray). Default: off.
pub const START_MINIMIZED: &str = "app.start_minimized";

/// What kind of value a setting holds; values are checked against it before being stored.
#[derive(Debug, Clone, Copy)]
pub enum Kind {
    Bool,
    Choice(&'static [&'static str]),
    Int { min: i64, max: i64 },
}

/// One user setting: its storage key, its name in the UI, its kind and default.
#[derive(Debug, Clone, Copy)]
pub struct Spec {
    pub key: &'static str,
    pub name: &'static str,
    pub kind: Kind,
    pub default: &'static str,
}

/// All settings the UI can read and change (cache settings have their own commands,
/// because changing them also changes the cache).
pub const SPECS: &[Spec] = &[
    Spec { key: MINIMIZE_TO_TRAY, name: "minimizeToTray", kind: Kind::Bool, default: "false" },
    Spec { key: NOTIFY_SONG_CHANGE, name: "notifyOnSongChange", kind: Kind::Bool, default: "true" },
    Spec { key: START_MINIMIZED, name: "startMinimized", kind: Kind::Bool, default: "false" },
    Spec { key: "app.theme", name: "theme", kind: Kind::Choice(&["dark", "light", "system"]), default: "dark" },
    Spec { key: "playback.skip_sponsors", name: "skipSponsors", kind: Kind::Bool, default: "true" },
    Spec { key: "playback.default_volume", name: "defaultVolume", kind: Kind::Int { min: 0, max: 100 }, default: "80" },
    Spec { key: "playback.shuffle_on_start", name: "shuffleOnStart", kind: Kind::Choice(&["off", "remember"]), default: "off" },
    Spec { key: "playback.repeat_on_start", name: "repeatOnStart", kind: Kind::Choice(&["off", "remember"]), default: "off" },
    // Remembered state for the "remember" choices above.
    Spec { key: "playback.last_shuffle", name: "lastShuffle", kind: Kind::Bool, default: "false" },
    Spec { key: "playback.last_repeat", name: "lastRepeat", kind: Kind::Choice(&["off", "queue", "track"]), default: "off" },
];

fn spec_by_key(key: &str) -> Option<&'static Spec> {
    SPECS.iter().find(|s| s.key == key)
}

/// Turns a stored string into a typed JSON value, falling back to the default if it's invalid.
fn to_json(spec: &Spec, stored: Option<&str>) -> serde_json::Value {
    let parse = |raw: &str| -> Option<serde_json::Value> {
        match spec.kind {
            Kind::Bool => match raw {
                "true" => Some(true.into()),
                "false" => Some(false.into()),
                _ => None,
            },
            Kind::Choice(options) => options.contains(&raw).then(|| raw.into()),
            Kind::Int { min, max } => raw.parse::<i64>().ok().filter(|v| (min..=max).contains(v)).map(Into::into),
        }
    };
    stored.and_then(parse).or_else(|| parse(spec.default)).unwrap_or(serde_json::Value::Null)
}

/// Every UI setting as `{ name: value }`, with defaults for anything never set.
pub fn get_all(conn: &Connection) -> db::Result<serde_json::Map<String, serde_json::Value>> {
    let mut out = serde_json::Map::new();
    for spec in SPECS {
        out.insert(spec.name.to_string(), to_json(spec, get(conn, spec.key)?.as_deref()));
    }
    Ok(out)
}

/// Sets one UI setting by its name, rejecting values of the wrong kind or out of range.
pub fn set_by_name(conn: &Connection, name: &str, value: &serde_json::Value) -> db::Result<()> {
    let spec = SPECS.iter().find(|s| s.name == name).ok_or(db::DbError::Invalid("unknown setting"))?;
    let stored = match (spec.kind, value) {
        (Kind::Bool, serde_json::Value::Bool(b)) => b.to_string(),
        (Kind::Choice(options), serde_json::Value::String(v)) if options.contains(&v.as_str()) => v.clone(),
        (Kind::Int { min, max }, serde_json::Value::Number(n)) => match n.as_i64() {
            Some(v) if (min..=max).contains(&v) => v.to_string(),
            _ => return Err(db::DbError::Invalid("value out of range")),
        },
        _ => return Err(db::DbError::Invalid("wrong kind of value for this setting")),
    };
    set(conn, spec.key, &stored)
}

/// An on/off setting by its storage key (e.g. for the tray), with its default.
pub fn get_bool(conn: &Connection, key: &str) -> db::Result<bool> {
    let spec = spec_by_key(key).ok_or(db::DbError::Invalid("unknown setting"))?;
    Ok(to_json(spec, get(conn, key)?.as_deref()).as_bool().unwrap_or(false))
}

/// Default cache limit: 2 GB (roughly 500 songs).
pub const DEFAULT_CACHE_MAX_BYTES: i64 = 2 * 1024 * 1024 * 1024;
/// Smallest limit accepted; below this the cache would thrash.
pub const MIN_CACHE_MAX_BYTES: i64 = 100 * 1024 * 1024;

pub fn get(conn: &Connection, key: &str) -> db::Result<Option<String>> {
    Ok(conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0)).optional()?)
}

pub fn set(conn: &Connection, key: &str, value: &str) -> db::Result<()> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

pub fn remove(conn: &Connection, key: &str) -> db::Result<()> {
    conn.execute("DELETE FROM settings WHERE key = ?1", [key])?;
    Ok(())
}

pub fn cache_max_bytes(conn: &Connection) -> db::Result<i64> {
    let stored = get(conn, CACHE_MAX_BYTES)?.and_then(|v| v.parse::<i64>().ok());
    Ok(stored.filter(|v| *v >= MIN_CACHE_MAX_BYTES).unwrap_or(DEFAULT_CACHE_MAX_BYTES))
}

/// Days without playing after which a song leaves the cache; 0 means never.
pub fn cache_expire_days(conn: &Connection) -> db::Result<i64> {
    let stored = get(conn, CACHE_EXPIRE_DAYS)?.and_then(|v| v.parse::<i64>().ok());
    Ok(stored.filter(|d| CACHE_EXPIRE_CHOICES.contains(d)).unwrap_or(DEFAULT_CACHE_EXPIRE_DAYS))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_conn;

    #[test]
    fn expiry_defaults_to_a_month_and_accepts_only_offered_choices() {
        let conn = test_conn();
        assert_eq!(cache_expire_days(&conn).unwrap(), 30);
        set(&conn, CACHE_EXPIRE_DAYS, "0").unwrap();
        assert_eq!(cache_expire_days(&conn).unwrap(), 0);
        set(&conn, CACHE_EXPIRE_DAYS, "3").unwrap();
        assert_eq!(cache_expire_days(&conn).unwrap(), 30);
    }

    #[test]
    fn every_setting_has_a_valid_default() {
        let conn = test_conn();
        let all = get_all(&conn).unwrap();
        assert_eq!(all.len(), SPECS.len());
        assert!(all.values().all(|v| !v.is_null()), "{all:?}");
        assert_eq!(all["defaultVolume"], 80);
        assert_eq!(all["theme"], "dark");
        assert_eq!(all["notifyOnSongChange"], true);
        assert!(!get_bool(&conn, MINIMIZE_TO_TRAY).unwrap());
    }

    #[test]
    fn values_are_checked_by_kind_and_range() {
        use serde_json::json;
        let conn = test_conn();
        set_by_name(&conn, "theme", &json!("light")).unwrap();
        set_by_name(&conn, "defaultVolume", &json!(35)).unwrap();
        set_by_name(&conn, "startMinimized", &json!(true)).unwrap();
        let all = get_all(&conn).unwrap();
        assert_eq!((all["theme"].clone(), all["defaultVolume"].clone(), all["startMinimized"].clone()), (json!("light"), json!(35), json!(true)));
        assert!(get_bool(&conn, START_MINIMIZED).unwrap());

        for (name, bad) in [
            ("theme", json!("purple")),
            ("theme", json!(1)),
            ("defaultVolume", json!(101)),
            ("defaultVolume", json!(-1)),
            ("defaultVolume", json!(50.5)),
            ("startMinimized", json!("yes")),
            ("nonsense", json!(true)),
        ] {
            assert!(set_by_name(&conn, name, &bad).is_err(), "{name} = {bad}");
        }
        assert_eq!(get_all(&conn).unwrap()["defaultVolume"], 35, "rejected values change nothing");
    }

    #[test]
    fn a_corrupted_stored_value_reads_as_the_default() {
        let conn = test_conn();
        set(&conn, "playback.default_volume", "loud").unwrap();
        assert_eq!(get_all(&conn).unwrap()["defaultVolume"], 80);
    }

    #[test]
    fn set_get_overwrite_remove() {
        let conn = test_conn();
        assert_eq!(get(&conn, "k").unwrap(), None);
        set(&conn, "k", "1").unwrap();
        set(&conn, "k", "2").unwrap();
        assert_eq!(get(&conn, "k").unwrap().as_deref(), Some("2"));
        remove(&conn, "k").unwrap();
        assert_eq!(get(&conn, "k").unwrap(), None);
    }

    #[test]
    fn cache_limit_defaults_and_ignores_nonsense() {
        let conn = test_conn();
        assert_eq!(cache_max_bytes(&conn).unwrap(), DEFAULT_CACHE_MAX_BYTES);
        set(&conn, CACHE_MAX_BYTES, "5368709120").unwrap();
        assert_eq!(cache_max_bytes(&conn).unwrap(), 5_368_709_120);
        for bad in ["abc", "-5", "1000"] {
            set(&conn, CACHE_MAX_BYTES, bad).unwrap();
            assert_eq!(cache_max_bytes(&conn).unwrap(), DEFAULT_CACHE_MAX_BYTES, "{bad}");
        }
    }
}
