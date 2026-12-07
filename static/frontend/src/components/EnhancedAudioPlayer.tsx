import {
  useState,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";
import * as SliderPrimitive from "@radix-ui/react-slider";
import {
  Music,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------------ */
/* Shared media pieces (also used by EnhancedVideoPlayer)                    */
/* ------------------------------------------------------------------------ */

/**
 * Turns a media element's MediaError into a reason plus what to do next. The
 * caller shows it inline next to a download fallback.
 */
export function describeMediaError(
  error: MediaError | null | undefined,
  kind: "audio" | "video",
): string {
  const noun = kind === "audio" ? "audio file" : "video";
  switch (error?.code) {
    case 1: // MEDIA_ERR_ABORTED
      return `Loading the ${noun} was stopped before it finished. Close and reopen the preview, or download it instead.`;
    case 2: // MEDIA_ERR_NETWORK
      return `The ${noun} stopped loading because of a network problem. Check your connection, or download it instead.`;
    case 3: // MEDIA_ERR_DECODE
      return `This ${noun} is damaged or uses an encoding your browser can't decode. Download it to open it in another app.`;
    case 4: // MEDIA_ERR_SRC_NOT_SUPPORTED (also reported when the server refuses the file)
      return `Your browser can't play this format, or the file is no longer available. Download it to open it in another app.`;
    default:
      return `Your browser couldn't play this ${noun}. Download it to open it in another app.`;
  }
}

export function formatTimecode(time: number, forceHours = false): string {
  if (!Number.isFinite(time) || time < 0) time = 0;
  const hours = Math.floor(time / 3600);
  const minutes = Math.floor((time % 3600) / 60);
  const seconds = Math.floor(time % 60);
  const ss = seconds.toString().padStart(2, "0");
  if (hours > 0 || forceHours) {
    return `${hours}:${minutes.toString().padStart(2, "0")}:${ss}`;
  }
  return `${minutes}:${ss}`;
}

/** Primary scrubber: copper range on a sunken track, generous hit area. */
export function MediaScrubber({
  value,
  max,
  onChange,
  label,
  valueText,
  className,
}: {
  value: number;
  max: number;
  onChange: (value: number) => void;
  label: string;
  valueText?: string;
  className?: string;
}) {
  return (
    <SliderPrimitive.Root
      value={[Math.min(value, max || 0)]}
      max={max > 0 ? max : 1}
      step={0.1}
      disabled={!(max > 0)}
      onValueChange={(v) => onChange(v[0])}
      className={cn(
        "group/scrub relative flex h-5 w-full cursor-pointer touch-none select-none items-center data-[disabled]:cursor-default",
        className,
      )}
    >
      <SliderPrimitive.Track className="relative h-1 w-full grow overflow-hidden rounded-full bg-sunken shadow-[inset_0_0_0_1px_hsl(var(--border))] transition-[height] duration-150 ease-smooth group-hover/scrub:h-1.5">
        <SliderPrimitive.Range className="absolute h-full bg-primary" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        aria-label={label}
        aria-valuetext={valueText}
        className="block size-3.5 rounded-full border-2 border-primary bg-card shadow-subtle transition-[box-shadow,opacity] duration-150 ease-smooth focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-[disabled]:opacity-0"
      />
    </SliderPrimitive.Root>
  );
}

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** Secondary controls (speed) tucked behind one small trigger. */
export function SpeedMenu({
  rate,
  onChange,
}: {
  rate: number;
  onChange: (rate: number) => void;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="min-w-[3rem] px-2 font-mono text-xs tabular-nums"
          aria-label={`Playback speed, ${rate}×`}
          title="Playback speed"
        >
          {rate}×
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-44 p-1">
        <p className="eyebrow px-2 pb-1 pt-1.5">Speed</p>
        <div role="radiogroup" aria-label="Playback speed" className="grid">
          {PLAYBACK_RATES.map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={rate === r}
              onClick={() => onChange(r)}
              className={cn(
                "flex h-8 items-center justify-between rounded-md px-2 font-mono text-xs tabular-nums transition-colors duration-150 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                rate === r ? "text-primary" : "text-foreground",
              )}
            >
              {r === 1 ? "1× normal" : `${r}×`}
              {rate === r && (
                <span className="size-1.5 rounded-full bg-primary" aria-hidden />
              )}
            </button>
          ))}
        </div>
        <div className="mt-1 border-t px-2 pb-1 pt-2 font-mono text-2xs leading-5 text-muted-foreground">
          <p>
            <Kbd>Space</Kbd> play · <Kbd>←</Kbd>
            <Kbd>→</Kbd> 5s
          </p>
          <p>
            <Kbd>J</Kbd>
            <Kbd>L</Kbd> 10s · <Kbd>M</Kbd> mute
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="mx-px rounded-sm border border-border-strong bg-card px-1 text-2xs text-foreground">
      {children}
    </kbd>
  );
}

/**
 * State + keyboard handling shared by both players. Shortcuts are scoped to
 * the focused player so they never fight with the surrounding panel.
 */
export function useMediaControls(
  mediaRef: RefObject<HTMLMediaElement | null>,
  extraKeys?: (e: KeyboardEvent<HTMLElement>) => boolean,
) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [rate, setRate] = useState(1);

  const togglePlay = () => {
    const m = mediaRef.current;
    if (!m) return;
    if (m.paused || m.ended) {
      // Rejections here are either an interrupted play() (AbortError, e.g. a
      // quick pause) or an unplayable source, which the element reports
      // through its own error event (see describeMediaError).
      m.play().catch(() => {});
    } else {
      m.pause();
    }
  };

  const seekTo = (t: number) => {
    const m = mediaRef.current;
    if (!m) return;
    const d = Number.isFinite(m.duration) ? m.duration : duration;
    const next = Math.max(0, Math.min(d || 0, t));
    m.currentTime = next;
    setCurrentTime(next);
  };

  const skip = (seconds: number) => {
    const m = mediaRef.current;
    if (!m) return;
    seekTo(m.currentTime + seconds);
  };

  const changeVolume = (v: number) => {
    const m = mediaRef.current;
    if (!m) return;
    const next = Math.max(0, Math.min(1, v));
    m.volume = next;
    m.muted = next === 0;
  };

  const toggleMute = () => {
    const m = mediaRef.current;
    if (!m) return;
    if (m.muted && m.volume === 0) m.volume = 1;
    m.muted = !m.muted;
  };

  const changeRate = (r: number) => {
    const m = mediaRef.current;
    if (!m) return;
    m.playbackRate = r;
  };

  /** Spread onto the <audio>/<video> element. */
  const mediaProps = {
    onPlay: () => setIsPlaying(true),
    onPause: () => setIsPlaying(false),
    onEnded: () => setIsPlaying(false),
    onTimeUpdate: (e: SyntheticEvent<HTMLMediaElement>) =>
      setCurrentTime(e.currentTarget.currentTime),
    onDurationChange: (e: SyntheticEvent<HTMLMediaElement>) => {
      const d = e.currentTarget.duration;
      setDuration(Number.isFinite(d) ? d : 0);
    },
    onVolumeChange: (e: SyntheticEvent<HTMLMediaElement>) => {
      setVolume(e.currentTarget.volume);
      setIsMuted(e.currentTarget.muted);
    },
    onRateChange: (e: SyntheticEvent<HTMLMediaElement>) =>
      setRate(e.currentTarget.playbackRate),
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    // Let sliders and buttons keep their own arrow/space/enter handling.
    const target = e.target as HTMLElement;
    const interactive =
      target !== e.currentTarget &&
      target.closest('button, [role="slider"], input, a');
    const key = e.key;
    if (interactive && [" ", "Enter", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) {
      return;
    }
    let handled = true;
    switch (key) {
      case " ":
      case "k":
      case "K":
        togglePlay();
        break;
      case "ArrowLeft":
        skip(-5);
        break;
      case "ArrowRight":
        skip(5);
        break;
      case "j":
      case "J":
        skip(-10);
        break;
      case "l":
      case "L":
        skip(10);
        break;
      case "ArrowUp":
        changeVolume((mediaRef.current?.volume ?? volume) + 0.1);
        break;
      case "ArrowDown":
        changeVolume((mediaRef.current?.volume ?? volume) - 0.1);
        break;
      case "m":
      case "M":
        toggleMute();
        break;
      case "Home":
        seekTo(0);
        break;
      case "End":
        seekTo(duration);
        break;
      default:
        handled = extraKeys ? extraKeys(e) : false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return {
    isPlaying,
    currentTime,
    duration,
    volume,
    isMuted,
    rate,
    togglePlay,
    seekTo,
    skip,
    changeVolume,
    toggleMute,
    changeRate,
    mediaProps,
    onKeyDown,
  };
}

export function MuteButton({
  muted,
  onClick,
}: {
  muted: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      onClick={onClick}
      aria-label={muted ? "Unmute" : "Mute"}
      title={muted ? "Unmute (M)" : "Mute (M)"}
    >
      {muted ? (
        <VolumeX strokeWidth={1.75} />
      ) : (
        <Volume2 strokeWidth={1.75} />
      )}
    </Button>
  );
}

export function SkipButton({
  seconds,
  onClick,
}: {
  seconds: number;
  onClick: () => void;
}) {
  const back = seconds < 0;
  const label = back
    ? `Back ${Math.abs(seconds)} seconds`
    : `Forward ${seconds} seconds`;
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      onClick={onClick}
      aria-label={label}
      title={`${label} (${back ? "J" : "L"})`}
    >
      {back ? (
        <RotateCcw strokeWidth={1.75} />
      ) : (
        <RotateCw strokeWidth={1.75} />
      )}
    </Button>
  );
}

export function PlayButton({
  playing,
  onClick,
  className,
  variant = "default",
}: {
  playing: boolean;
  onClick: () => void;
  className?: string;
  variant?: "default" | "ghost";
}) {
  return (
    <Button
      variant={variant}
      size="icon"
      onClick={onClick}
      aria-label={playing ? "Pause" : "Play"}
      title={playing ? "Pause (Space)" : "Play (Space)"}
      className={cn("rounded-full", className)}
    >
      {playing ? (
        <Pause className="fill-current" strokeWidth={1.75} />
      ) : (
        <Play className="translate-x-px fill-current" strokeWidth={1.75} />
      )}
    </Button>
  );
}

/* ------------------------------------------------------------------------ */
/* Audio player                                                             */
/* ------------------------------------------------------------------------ */

interface EnhancedAudioPlayerProps {
  src: string;
  fileName: string;
  onLoadedData: () => void;
  /** Called with a reason and next step when the file can't be played. */
  onError: (message: string) => void;
}

export function EnhancedAudioPlayer({
  src,
  fileName,
  onLoadedData,
  onError,
}: EnhancedAudioPlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const c = useMediaControls(audioRef);
  const muted = c.isMuted || c.volume === 0;

  return (
    <div
      tabIndex={0}
      onKeyDown={c.onKeyDown}
      role="group"
      aria-label={`Audio player: ${fileName}. Space to play or pause, arrow keys to seek.`}
      className="rounded-lg border bg-card p-4 shadow-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onLoadedMetadata={onLoadedData}
        onError={(e) => onError(describeMediaError(e.currentTarget.error, "audio"))}
        {...c.mediaProps}
      />

      {/* Track */}
      <div className="flex items-center gap-3">
        <div className="grid size-10 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
          <Music className="size-5" strokeWidth={1.75} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground" title={fileName}>
            {fileName}
          </p>
          <p className="eyebrow">{c.isPlaying ? "Playing" : "Audio"}</p>
        </div>
      </div>

      {/* Scrubber + timecodes */}
      <div className="mt-4">
        <MediaScrubber
          value={c.currentTime}
          max={c.duration}
          onChange={c.seekTo}
          label="Seek"
          valueText={`${formatTimecode(c.currentTime)} of ${formatTimecode(c.duration)}`}
        />
        <div className="mt-1 flex justify-between font-mono text-2xs tabular-nums text-muted-foreground">
          <span>{formatTimecode(c.currentTime)}</span>
          <span>−{formatTimecode(Math.max(0, c.duration - c.currentTime))}</span>
        </div>
      </div>

      {/* Control bar */}
      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <MuteButton muted={muted} onClick={c.toggleMute} />
        </div>
        <div className="flex items-center gap-2">
          <SkipButton seconds={-10} onClick={() => c.skip(-10)} />
          <PlayButton playing={c.isPlaying} onClick={c.togglePlay} className="size-10" />
          <SkipButton seconds={10} onClick={() => c.skip(10)} />
        </div>
        <div className="flex items-center gap-1">
          <SpeedMenu rate={c.rate} onChange={c.changeRate} />
        </div>
      </div>
    </div>
  );
}
