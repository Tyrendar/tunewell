import { errorMessage } from "../../lib/errors";
import { toast } from "../../lib/toasts";
import { current, type QueueItem } from "../../queue/queue";
import { queue } from "../../queue/useQueue";
import { exclusions } from "../../recommendations/exclusions";

/**
 * "Don't suggest this" on a song Discovery mixed in: it's left out of your taste profile
 * (so it isn't suggested or recommended again, as Exclude from taste profile does) and
 * leaves the queue; playing, it moves on to the next song. Undo takes it back in.
 */
export async function dontSuggest(item: QueueItem) {
  try {
    await exclusions.setTrack(item.track, true);
  } catch (e) {
    toast.show(`Couldn't change your taste profile: ${errorMessage(e)}`, "error");
    return;
  }
  if (current(queue.getState())?.uid === item.uid) queue.next();
  else queue.remove(item.uid);
  toast.show(`"${item.track.title}" won't be suggested again`, "info", {
    label: "Undo",
    onSelect: () => void exclusions.setTrack(item.track, false).catch(() => {}),
  });
}
