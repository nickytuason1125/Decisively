//! The `firstcut` command line and MCP server (installed on PATH as `firstcut`).
fn main() {
    std::process::exit(firstcut_lib::cli::main());
}
