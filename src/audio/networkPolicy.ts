/**
 * Data saver at this moment (Android: on with mobile data, Settings > Playback): the next song
 * isn't fetched ahead of time. Always off elsewhere. Set by connectAudioOptions.
 */
let saving = false;

export const networkPolicy = {
  savingData: () => saving,
  setSavingData(on: boolean) {
    saving = on;
  },
};
