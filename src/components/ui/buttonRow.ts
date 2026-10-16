import { platform } from "../../platform";

/**
 * Class names for a row of buttons or filter chips. Phones keep it on one line that
 * scrolls sideways (edge to edge); desktop wraps it onto more lines.
 */
export const buttonRow = platform.isTouch
  ? "flex flex-nowrap overflow-x-auto overscroll-x-contain -mx-4 px-4 -my-1 py-1 [scrollbar-width:none] [&>*]:shrink-0 [&>*]:whitespace-nowrap"
  : "flex flex-wrap";
