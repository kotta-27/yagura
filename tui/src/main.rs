mod agent;
mod agent_ui;
mod backend;
mod bridge;
mod client;
mod config;
mod copy;
// Not shown by the server yet.
mod diff;
mod gfx;
mod input;
mod layout;
mod proto;
mod server;
mod shm;
mod style;
mod term;
mod ui;
mod web;
mod worktree;

fn main() -> anyhow::Result<()> {
    match std::env::args().nth(1).as_deref() {
        None | Some("attach") => client::run(),
        Some("server") => server::run(),
        Some("kill") => client::kill(),
        Some(other) => {
            eprintln!("usage: yagura [attach | server | kill]  (unknown: {other})");
            std::process::exit(2);
        }
    }
}
