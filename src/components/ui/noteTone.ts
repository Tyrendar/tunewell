import { platform } from "../../platform";

/**
 * Text color for notes such as "Already in Morning" and "1 duplicate". Phones keep brass for
 * actions and what's playing, so a note there is plain text (warnings add an icon).
 */
export const noteTone = platform.isTouch ? "text-text" : "text-brass";
