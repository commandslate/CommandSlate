// Claude refuses a conversation in which a tool call is not followed at once
// by its result. A call the operator talks over is left without one, and news
// from the thread can land between a call and its result, so the
// conversation is put in order before each request: every result directly
// after its call, a stand-in where a call never finished, and a result with
// no call dropped.
import { llm } from "@livekit/agents";

const UNFINISHED = "This call was interrupted before it finished. Nothing is known of its result.";
// A message already on its way is not stopped by the operator speaking, so it is not to be sent twice.
const UNFINISHED_SEND = "This call was interrupted before it answered. The message was most likely sent all the same. Do not send it again unless the operator asks.";

export function paired(chat: llm.ChatContext): llm.ChatContext {
  const items = chat.items;
  const results = new Map<string, llm.FunctionCallOutput>();
  for (const item of items) if (item.type === "function_call_output") results.set(item.callId, item);
  const out: llm.ChatItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    // Placed with its call below, or it has none.
    if (item.type === "function_call_output") continue;
    if (item.type !== "function_call") {
      out.push(item);
      continue;
    }
    // Calls made together stay together, their results after the last of them.
    const calls: llm.FunctionCall[] = [];
    for (; i < items.length && items[i]!.type === "function_call"; i++) calls.push(items[i] as llm.FunctionCall);
    i--;
    out.push(...calls);
    for (const call of calls) out.push(results.get(call.callId) ?? llm.FunctionCallOutput.create({ callId: call.callId, name: call.name, output: call.name === "message_agent" ? UNFINISHED_SEND : UNFINISHED, isError: true }));
  }
  return new llm.ChatContext(out);
}
