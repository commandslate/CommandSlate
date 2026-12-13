/** Joins the class names that apply, dropping the ones that do not. */
export const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");
