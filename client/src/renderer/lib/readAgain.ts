/**
 * One read at a time, and none lost: a call while a read runs is not
 * dropped but noted, and one more read runs once it ends, with every
 * argument asked for meanwhile folded by [merge] (say, a full read if any
 * caller wanted one). Each call settles once the read that covers it is
 * done: the first with its own read, a queued one with the read run again.
 */
export function readAgain<A>(merge: (was: A, asked: A) => A): (read: (arg: A) => Promise<void>, arg: A) => Promise<void> {
  type Again = { arg: A; read: (arg: A) => Promise<void>; done: Promise<void>; settle: (read: Promise<void>) => void };
  let running = false;
  let again: Again | null = null;
  const run = async (read: (arg: A) => Promise<void>, arg: A): Promise<void> => {
    if (running) {
      if (again) {
        again.arg = merge(again.arg, arg);
        again.read = read;
      } else {
        let settle!: (read: Promise<void>) => void;
        const done = new Promise<void>((resolve) => (settle = resolve));
        again = { arg, read, done, settle };
      }
      return again.done;
    }
    running = true;
    try {
      await read(arg);
    } finally {
      running = false;
      const next = again;
      again = null;
      if (next) next.settle(run(next.read, next.arg));
    }
  };
  return run;
}
