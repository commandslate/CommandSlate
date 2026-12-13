// The order the hub's replies are taken in. Reads and actions are answered
// out of order: a poll sent before a switch can land after it.

/** An ask's place in the order it was sent, and the hub revision its reply carries. */
export type Asked = { sent: number; revision: number };

/**
 * Whether [reply] is older news than the view [held]: it answers an ask sent
 * before the one the view came from, and its revision is no later. Taken, it
 * would put the old account back until the next poll.
 */
export const outdated = (reply: Asked, held: Asked): boolean => reply.sent < held.sent && reply.revision <= held.revision;
