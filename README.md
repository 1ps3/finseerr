# FinSeerr

A unified **Jellyfin + Seerr (Jellyseerr / Overseerr)** desktop client built with **Rust + Tauri v2** and the **Studio Hardware Design System**.

## Features

- **Unified Library, Discover & Requests:** Browse your Jellyfin library, discover trending/upcoming movies & series via Seerr, and check requested titles in one app — with automatic TMDB → Jellyfin matching so available titles show **Play Now** everywhere.
- **Rich Seerr-Style Detail View:** Full backdrop hero, synopsis, genres, cast & actor portraits, YouTube trailer modal, TV season/episode picker, and recommended titles.
- **Cinema HLS + Direct Play Engine:** Powered by `hls.js` + Jellyfin's `PlaybackInfo` API with full-duration timeline scrubbing, **Video Quality** switching (`Auto` / `1080p` / `720p` / `480p`), **Audio Track** switching (auto-prefers English over foreign-default streams), **Closed Captions / Subtitles** (WebVTT + Blu-ray PGS burn-in), playback speed, and watch-progress sync.
- **One-Click MPV Direct Play:** Launch any stream directly in external `mpv` at your current timestamp.
- **Reactive Poster Aesthetics & Floating Mini Player:** Dynamic poster-sampled radial card glows, 60fps mouse-tracking hover spotlight + 3D perspective card tilt, Always-on-Top Pin toggle, and a frameless rounded **Compact Mini Player**.

## Development & Build

Requires **Rust (`cargo`)** and **Tauri CLI v2** (`cargo install tauri-cli@^2`). Zero Node/npm build step required.

```powershell
# Run in dev mode
cargo tauri dev

# Build standalone release binary (no console window)
cargo build --release --manifest-path src-tauri/Cargo.toml
```

The standalone release executable is output to `src-tauri/target/release/finseerr.exe`.
