// What a waiting tool use reads as: a shell command as the command itself,
// anything else as its input.
import type { ToolApproval } from "../../../engine/wire.ts";

/** The operator's answer to one tool use. */
export type ApprovalAnswer = { allow: boolean; remember?: boolean };

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The shell command a use would run; empty when it is not a command. */
export function commandOf(approval: ToolApproval): string {
  return text(approval.input.command);
}

/** What the agent says the use is for; empty when it gave nothing. */
export function purposeOf(approval: ToolApproval): string {
  return text(approval.input.description);
}

/** The input laid out to read, without the purpose shown beside it. */
export function inputOf(approval: ToolApproval): string {
  const { description: _shown, ...rest } = approval.input;
  return Object.keys(rest).length === 0 ? "" : JSON.stringify(rest, null, 2);
}

/** A tool's name as a person reads it: `mcp__server__tool` is the server's tool. */
export function toolName(tool: string): string {
  const [prefix, server, ...name] = tool.split("__");
  return prefix === "mcp" && server && name.length > 0 ? `${name.join("__")} (${server})` : tool;
}
