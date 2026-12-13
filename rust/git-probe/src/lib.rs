pub mod api;
mod engine;
mod read;

/// The read command [args] name (`status`, `log`, ...) once past any `-C`, or
/// None for anything else: what a caller outside the bridge (cs-engine) checks
/// before it lets the git CLI answer a read this layer left to it.
pub fn read_command(args: &[String]) -> Option<&'static str> {
    read::command_of(args)
}
