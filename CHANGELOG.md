# Changelog

All notable changes to FirstCut. Format: [Keep a Changelog](https://keepachangelog.com).

## [Unreleased]
### Changed
- Repository hygiene: debug scripts, probe output and logs moved out of the
  tracked tree into a gitignored `scratch/` directory.
- `.gitignore` hardened against scratch artefacts (`_*.py`, `_*.json`, logs).

### Added
- `SECURITY.md` (threat model and reporting process).
- `CHANGELOG.md`.
- Dependabot configuration for pip, npm and cargo.
