use std::process::ExitCode;

use photos::config::Config;
use photos::db::Db;
use photos::{VERSION, health, server, users};

const USAGE: &str = "\
usage: photos [command]

commands:
  serve                    run the server (the default)
  user add <username>      create an account
  user passwd <username>   change an account's password
  user remove <username>   delete an account
  user list                list the accounts
  healthcheck              exit with 0 if the server is up
  --version                print the version
  --help                   print this";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("error: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run(args: &[&str]) -> Result<(), String> {
    match args {
        [] | ["serve"] => serve(Config::from_env()?),
        ["user", args @ ..] => users::command(&Db::open(&Config::from_env()?.data)?, args),
        ["healthcheck"] => health::check(Config::from_env()?.bind),
        ["--version" | "-V"] => {
            println!("photos {VERSION}");
            Ok(())
        }
        ["--help" | "-h" | "help"] => {
            println!("{USAGE}");
            Ok(())
        }
        _ => Err(format!("unknown command: {}\n\n{USAGE}", args.join(" "))),
    }
}

/// One thread runs the server: it's for a household, and idle threads each cost memory. Blocking
/// work (the database, files) goes to tokio's blocking pool, whose threads exit when idle.
fn serve(config: Config) -> Result<(), String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?
        .block_on(server::serve(config))
}
