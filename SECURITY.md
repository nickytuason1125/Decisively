# Security Policy

## Threat model
Decisively is a local desktop app that can optionally use a cloud grading engine. The backend binds to `127.0.0.1`
only and is not designed to be exposed to a network. Do not pass `--host 0.0.0.0`
or put it behind a public reverse proxy.

Built-in protections (see `server_impl.py`, `tests/test_security_isolation.py`):
- Scoped CORS (no wildcard origins)
- Host-header allow-list (blocks DNS rebinding)
- Cross-site `Sec-Fetch-*` rejection (blocks drive-by links to the local API)

## Data
Photos are processed locally. Cloud features, where enabled, are opt-in and
send only the images you choose. API keys must live in environment variables
or the local config, never in the repository (`.env` is gitignored).

## Reporting a vulnerability
Please open a private security advisory on the GitHub repository
(Security → Report a vulnerability) rather than a public issue. Expect an
acknowledgement within 7 days.
