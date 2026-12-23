import { createContext } from "react";

/** Asks for a new section's name in the list on screen, for every right-click menu in it; unset where there is no list to put one in. */
export const NewSection = createContext<(() => void) | undefined>(undefined);
