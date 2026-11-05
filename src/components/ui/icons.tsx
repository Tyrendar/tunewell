import type { SVGProps } from "react";

/**
 * Small inline icon set. Kept local to avoid an icon-library dependency
 * for the ~15 glyphs this app needs. All icons are 24x24, stroke-based,
 * and inherit color via currentColor.
 */
type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 20, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const HomeIcon = (p: IconProps) => (
  <Svg {...p}><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h5v-6h4v6h5V9.5" /></Svg>
);
export const SearchIcon = (p: IconProps) => (
  <Svg {...p}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></Svg>
);
export const HeartIcon = (p: IconProps) => (
  <Svg {...p}><path d="M12 20s-7.5-4.6-9.2-9.4C1.7 7.4 3.9 4.5 7 4.5c2 0 3.4 1.1 5 3 1.6-1.9 3-3 5-3 3.1 0 5.3 2.9 4.2 6.1C19.5 15.4 12 20 12 20Z" /></Svg>
);
export const PlaylistIcon = (p: IconProps) => (
  <Svg {...p}><path d="M3 6h12M3 11h12M3 16h7" /><circle cx="17.5" cy="17" r="2.5" /><path d="M20 17V7l2-1" /></Svg>
);
export const HistoryIcon = (p: IconProps) => (
  <Svg {...p}><path d="M3 12a9 9 0 1 0 2.6-6.4L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></Svg>
);
export const SettingsIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></Svg>
);
export const PlayIcon = (p: IconProps) => (
  <Svg {...p} fill="currentColor" stroke="none"><path d="M7 4.5v15a1 1 0 0 0 1.5.9l12-7.5a1 1 0 0 0 0-1.8l-12-7.5A1 1 0 0 0 7 4.5Z" /></Svg>
);
export const PauseIcon = (p: IconProps) => (
  <Svg {...p} fill="currentColor" stroke="none"><rect x="5.5" y="4" width="4.5" height="16" rx="1.2" /><rect x="14" y="4" width="4.5" height="16" rx="1.2" /></Svg>
);
export const PrevIcon = (p: IconProps) => (
  <Svg {...p} fill="currentColor" stroke="none"><path d="M18 5.2v13.6a.8.8 0 0 1-1.2.7L7.5 13.4a1.6 1.6 0 0 1 0-2.8l9.3-6.1a.8.8 0 0 1 1.2.7Z" /><rect x="4.5" y="4.5" width="2.2" height="15" rx="1.1" /></Svg>
);
export const NextIcon = (p: IconProps) => (
  <Svg {...p} fill="currentColor" stroke="none"><path d="M6 5.2v13.6a.8.8 0 0 0 1.2.7l9.3-6.1a1.6 1.6 0 0 0 0-2.8L7.2 4.5A.8.8 0 0 0 6 5.2Z" /><rect x="17.3" y="4.5" width="2.2" height="15" rx="1.1" /></Svg>
);
export const ShuffleIcon = (p: IconProps) => (
  <Svg {...p}><path d="M3 7h3.5c2 0 3.2 1 4.3 2.7l2.4 4.6c1.1 1.7 2.3 2.7 4.3 2.7H21" /><path d="M3 17h3.5c1.4 0 2.4-.5 3.2-1.4M14.3 8.4c.8-.9 1.8-1.4 3.2-1.4H21" /><path d="m18 4 3 3-3 3M18 14l3 3-3 3" /></Svg>
);
export const RepeatIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 11V9a3 3 0 0 1 3-3h13" /><path d="m17 3 3 3-3 3" /><path d="M20 13v2a3 3 0 0 1-3 3H4" /><path d="m7 21-3-3 3-3" /></Svg>
);
export const VolumeIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /></Svg>
);
export const MuteIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="m16 9.5 5 5M21 9.5l-5 5" /></Svg>
);
export const QueueIcon = (p: IconProps) => (
  <Svg {...p}><path d="M3 6h13M3 11h13M3 16h9" /><path d="m16 15 5 3-5 3z" fill="currentColor" /></Svg>
);
export const PlusIcon = (p: IconProps) => (
  <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>
);
export const ClockIcon = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></Svg>
);
export const AlertIcon = (p: IconProps) => (
  <Svg {...p}><path d="M12 3.5 21.5 20h-19z" /><path d="M12 10v4.5M12 17.2v.3" /></Svg>
);
export const RetryIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 12a8 8 0 0 1 13.7-5.6L20 9" /><path d="M20 4v5h-5" /><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15" /><path d="M4 20v-5h5" /></Svg>
);
export const CloseIcon = (p: IconProps) => (
  <Svg {...p}><path d="M6 6l12 12M18 6 6 18" /></Svg>
);
export const MoreIcon = (p: IconProps) => (
  <Svg {...p} fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></Svg>
);
export const GripIcon = (p: IconProps) => (
  <Svg {...p} fill="currentColor" stroke="none">
    <circle cx="9" cy="6" r="1.5" /><circle cx="15" cy="6" r="1.5" /><circle cx="9" cy="12" r="1.5" />
    <circle cx="15" cy="12" r="1.5" /><circle cx="9" cy="18" r="1.5" /><circle cx="15" cy="18" r="1.5" />
  </Svg>
);
export const LibraryIcon = (p: IconProps) => (
  <Svg {...p}><path d="M5 4v16M9.5 4v16" /><path d="m14 4.6 5.4 15" /></Svg>
);
export const ChevronLeftIcon = (p: IconProps) => (
  <Svg {...p}><path d="m15 5-7 7 7 7" /></Svg>
);
export const NoteIcon = (p: IconProps) => (
  <Svg {...p}><path d="M9 18V5l11-2v13" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></Svg>
);
export const ChevronDownIcon = (p: IconProps) => (
  <Svg {...p}><path d="m6 9 6 6 6-6" /></Svg>
);
export const DownloadIcon = (p: IconProps) => (
  <Svg {...p}><path d="M12 4v11" /><path d="m7 10 5 5 5-5" /><path d="M5 20h14" /></Svg>
);
/** Available offline: a filled disc with a down arrow (the arrow in the page colour). */
export const DownloadedIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9.5" fill="currentColor" stroke="none" />
    <path d="M12 7v9M8 12.5l4 4 4-4" stroke="var(--color-ink)" strokeWidth={2.2} />
  </Svg>
);
export const SparkleIcon = (p: IconProps) => (
  <Svg {...p}><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></Svg>
);
/** Follow an artist: a person with a plus. */
export const FollowIcon = (p: IconProps) => (
  <Svg {...p}><circle cx="9" cy="8" r="4" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M19 8v6M16 11h6" /></Svg>
);
/** Following: a person with a tick. */
export const FollowingIcon = (p: IconProps) => (
  <Svg {...p}><circle cx="9" cy="8" r="4" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="m16 11 2 2 4-4" /></Svg>
);
/** Show video: a screen with a play mark. */
export const VideoIcon = (p: IconProps) => (
  <Svg {...p}><rect x="2.5" y="5" width="19" height="14" rx="2.5" /><path d="m10 9.2 4.8 2.8-4.8 2.8z" /></Svg>
);
/** Make bigger / smaller (the video panel). */
export const ExpandIcon = (p: IconProps) => (
  <Svg {...p}><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" /></Svg>
);
/** Back 10 seconds: a turning arrow with "10". */
export const Back10Icon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" />
    <path d="M4.5 3.5v3.7h3.7" />
    <text x="12.3" y="15.4" textAnchor="middle" fontSize="7.5" fontWeight="700" fill="currentColor" stroke="none" fontFamily="system-ui, sans-serif">10</text>
  </Svg>
);
/** Forward 10 seconds. */
export const Forward10Icon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
    <path d="M19.5 3.5v3.7h-3.7" />
    <text x="11.7" y="15.4" textAnchor="middle" fontSize="7.5" fontWeight="700" fill="currentColor" stroke="none" fontFamily="system-ui, sans-serif">10</text>
  </Svg>
);
export const EqualizerIcon = (p: IconProps) => (
  <Svg {...p}><path d="M6 4v16M12 4v16M18 4v16" /><path d="M4 14h4M10 8h4M16 16h4" /></Svg>
);
export const WaveIcon = (p: IconProps) => (
  <Svg {...p}><path d="M3 12h2M7 8v8M11 5v14M15 9v6M19 7v10M21 12h0" /></Svg>
);
export const LyricsIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 6h11M4 10h11M4 14h7" /><path d="M17 18V8.5l4-1.5" /><circle cx="15" cy="18" r="2" /></Svg>
);
/** Shows (podcasts): a microphone. */
export const PodcastIcon = (p: IconProps) => (
  <Svg {...p}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" /></Svg>
);
