import { useState, useRef, useEffect } from "react";
import { Maximize, Minimize } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  MediaScrubber,
  MuteButton,
  PlayButton,
  SkipButton,
  SpeedMenu,
  describeMediaError,
  formatTimecode,
  useMediaControls,
} from "./EnhancedAudioPlayer";

interface EnhancedVideoPlayerProps {
  src: string;
  onLoadedData: () => void;
  /** Called with a reason and next step when the file can't be played. */
  onError: (message: string) => void;
  /** Optional: used for the accessible name of the player. */
  fileName?: string;
  /** Optional: let the video grow taller (e.g. in an expanded preview panel). */
  tall?: boolean;
}

export function EnhancedVideoPlayer({
  src,
  onLoadedData,
  onError,
  fileName,
  tall = false,
}: EnhancedVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const toggleFullscreen = () => {
    const container = containerRef.current;
    if (!container) return;
    // Fullscreen can be refused (iframe without allowfullscreen, no user
    // gesture); the button simply has no effect, which is self-explanatory.
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      container.requestFullscreen?.().catch(() => {});
    }
  };

  const c = useMediaControls(videoRef, (e) => {
    if (e.key === "f" || e.key === "F") {
      toggleFullscreen();
      return true;
    }
    return false;
  });
  const muted = c.isMuted || c.volume === 0;

  useEffect(() => {
    const handle = () =>
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener("fullscreenchange", handle);
    return () => document.removeEventListener("fullscreenchange", handle);
  }, []);

  const showHours = c.duration >= 3600;

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={c.onKeyDown}
      role="group"
      aria-label={`Video player${fileName ? `: ${fileName}` : ""}. Space to play or pause, arrow keys to seek, F for fullscreen.`}
      className={cn(
        "flex flex-col overflow-hidden rounded-lg border bg-card shadow-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        isFullscreen && "h-full rounded-none border-0",
      )}
    >
      <div className="relative grid min-h-0 flex-1 place-items-center bg-sunken">
        <video
          ref={videoRef}
          src={src}
          preload="metadata"
          playsInline
          className={cn(
            "block w-full object-contain",
            isFullscreen ? "h-full max-h-none" : tall ? "max-h-[72vh]" : "max-h-[50vh]",
          )}
          onLoadedMetadata={onLoadedData}
          onError={(e) => onError(describeMediaError(e.currentTarget.error, "video"))}
          onClick={c.togglePlay}
          onDoubleClick={toggleFullscreen}
          {...c.mediaProps}
        />
        {!c.isPlaying && (
          <PlayButton
            playing={false}
            onClick={c.togglePlay}
            className="absolute size-14 shadow-float [&_svg]:size-6"
          />
        )}
      </div>

      {/* Control bar */}
      <div className="border-t bg-card px-3 pb-2 pt-1.5">
        <MediaScrubber
          value={c.currentTime}
          max={c.duration}
          onChange={c.seekTo}
          label="Seek"
          valueText={`${formatTimecode(c.currentTime)} of ${formatTimecode(c.duration)}`}
        />
        <div className="mt-1 flex items-center gap-1">
          <PlayButton
            playing={c.isPlaying}
            onClick={c.togglePlay}
            variant="ghost"
            className="size-8 rounded-md text-foreground [&_svg]:size-3.5"
          />
          <SkipButton seconds={-10} onClick={() => c.skip(-10)} />
          <SkipButton seconds={10} onClick={() => c.skip(10)} />
          <MuteButton muted={muted} onClick={c.toggleMute} />
          <span className="ml-1 font-mono text-2xs tabular-nums text-muted-foreground">
            {formatTimecode(c.currentTime, showHours)}
            <span className="text-border-strong"> / </span>
            {formatTimecode(c.duration)}
          </span>
          <div className="ml-auto flex items-center gap-1">
            <SpeedMenu rate={c.rate} onChange={c.changeRate} />
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              title={isFullscreen ? "Exit fullscreen (F)" : "Fullscreen (F)"}
            >
              {isFullscreen ? (
                <Minimize strokeWidth={1.75} />
              ) : (
                <Maximize strokeWidth={1.75} />
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
