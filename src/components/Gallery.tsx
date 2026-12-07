import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { prefersLightMedia, ratioOf, smallOf, smallPosterOf } from "../data/media";
import { isVideo, posterOf } from "../data/projects";
import { useLang } from "../i18n/LanguageContext";
import { useStrings } from "../i18n/strings";
import Lightbox from "./Lightbox";
import { isSettled, useImageLoaded, useImageReady, useReadyWhen } from "./mediaReady";
import { protectedVideoProps } from "./protectMedia";
import "./Gallery.css";

/** `auto` keeps the file's own proportions once it is known; until then the box has the ratio we expect, so nothing jumps. */
const reserve = (ratio?: number) => (ratio ? { aspectRatio: `auto ${ratio}` } : undefined);

/** The gallery's first picture is what the visitor sees first: it is never lazy and goes to the front of the queue. */
function ImageMedia({ src, ratio, first, onReady }: { src: string; ratio?: number; first: boolean; onReady: () => void }) {
  const { attach, onLoad } = useImageReady(src, onReady);
  return (
    <img
      src={src}
      alt=""
      loading={first ? "eager" : "lazy"}
      fetchPriority={first ? "high" : undefined}
      style={reserve(ratio)}
      ref={attach}
      onLoad={onLoad}
      onError={onReady}
    />
  );
}

function VideoMedia({
  src,
  light,
  eager,
  near,
  quiet,
  held,
  ratio,
  videoRef,
  onPlay,
  onPause,
  onReady,
  onLightFailed,
}: {
  src: string;
  /** Use the light copy (phones and slow links), unless it has failed (then GalleryItem passes false and the full file takes over). */
  light: boolean;
  eager: boolean;
  /** The visitor has got within a screen's reach of this (not the first) video: time to fetch the whole file. */
  near: boolean;
  /** The gallery's first picture has not arrived yet and this is not the first cell: not even its poster is asked for. */
  quiet: boolean;
  /** The same wait for the video's own file (the first cell's too): nothing is fetched until the first picture is in. */
  held: boolean;
  ratio?: number;
  videoRef: RefObject<HTMLVideoElement | null>;
  onPlay: () => void;
  onPause: () => void;
  onReady: () => void;
  onLightFailed: () => void;
}) {
  const poster = light ? smallPosterOf(src) : posterOf(src);
  // The cell stops showing its skeleton as soon as the poster (the first thing the visitor sees) is in, or the first frame decoded.
  useReadyWhen(useImageLoaded(quiet ? null : poster), onReady);
  // No autoPlay: GalleryItem starts the video once it is on screen (and pauses it again when it leaves).
  // Until the gallery's first picture is in, no video fetches anything (preload "none"; GalleryItem does not start it either), so
  // that picture does not queue behind them. After that only the first video fetches its whole file up front; the others fetch
  // just their metadata until the visitor gets close (see GalleryItem).
  return (
    <video
      ref={videoRef}
      src={light ? smallOf(src) : src}
      poster={quiet ? undefined : poster}
      style={reserve(ratio)}
      muted
      loop
      playsInline
      preload={held ? "none" : eager || near ? "auto" : "metadata"}
      {...protectedVideoProps}
      onPlay={onPlay}
      onPause={onPause}
      onLoadedData={onReady}
      onError={onLightFailed}
    />
  );
}

/** One gallery cell: the button that opens the lightbox and, for videos, a small pause/play toggle at the bottom right. */
function GalleryItem({
  src,
  light,
  eager,
  released,
  onFirstReady,
  ratio,
  className,
  label,
  pauseLabel,
  playLabel,
  onOpen,
}: {
  src: string;
  light: boolean;
  /** The gallery's first cell. */
  eager: boolean;
  /** The gallery's first picture is in: the other cells (and every video's file) may now ask for the network. */
  released: boolean;
  /** Called by the first cell once its picture (or a video's poster) is in. */
  onFirstReady?: () => void;
  /** Reserved proportions while the file loads (stack galleries only). */
  ratio?: number;
  className: string;
  label: string;
  pauseLabel: string;
  playLabel: string;
  onOpen: () => void;
}) {
  const cellRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  // Follows the real state of the video (its play/pause events), so the icon is right whether the visitor paused it,
  // the observer paused it, or the browser refused to start it.
  const [paused, setPaused] = useState(true);
  const pausedByUser = useRef(false);
  // The cell is a skeleton until its media has arrived (see styles/skeleton.css).
  const [ready, setReady] = useState(false);
  const markReady = useCallback(() => setReady(true), []);
  // If the light copy is missing for some reason, the full one takes over. This lives here, not in the video, because swapping
  // the file stops a video that is already playing: the observer below is made again so it can start the new file.
  const [lightFailed, setLightFailed] = useState(false);
  const useLight = light && !lightFailed;
  const onLightFailed = useCallback(() => setLightFailed(true), []);
  // What the cell shows first (the picture, or a video's poster) was already loaded earlier in this visit: no skeleton at all.
  const known = isSettled(isVideo(src) ? (useLight ? smallPosterOf(src) : posterOf(src)) : src);
  // Until the gallery's first picture is in, no video fetches or starts, and the other cells do not even ask for their posters.
  const held = !released;
  const quiet = held && !eager;
  const [near, setNear] = useState(false); // a video that is not the first has the visitor within a screen's reach (see below)

  // The first cell tells the gallery when its picture is in, and the rest may start.
  useEffect(() => {
    if (eager && (ready || known)) onFirstReady?.();
  }, [eager, ready, known, onFirstReady]);

  // A video plays only while at least half of its cell is on screen (this also accounts for the strip's own
  // horizontal scroll). Leaving the screen pauses it; coming back resumes it unless it was paused with the button.
  useEffect(() => {
    const cell = cellRef.current;
    const video = videoRef.current;
    if (!cell || !video) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) {
          video.pause();
        } else if (!pausedByUser.current && !held) {
          video.play().catch(() => {}); // refused (e.g. iOS low-power mode) or interrupted: it simply stays paused
        }
      },
      { threshold: 0.5 },
    );
    observer.observe(cell);
    return () => observer.disconnect();
  }, [src, held, lightFailed]); // when the hold ends (or the light copy is swapped for the full file) the observer is made again, and it starts a video that is already on screen

  // A video that is not the first starts fetching its file when the visitor gets within a screen's reach of it.
  useEffect(() => {
    const cell = cellRef.current;
    const video = videoRef.current;
    if (!cell || !video || eager) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setNear(true);
        observer.disconnect();
      },
      { rootMargin: "300px" },
    );
    observer.observe(cell);
    return () => observer.disconnect();
  }, [src, eager]);

  const toggle = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      pausedByUser.current = false;
      video.play().catch(() => {});
    } else {
      pausedByUser.current = true;
      video.pause();
    }
  };

  return (
    <div ref={cellRef} className={`${className} sk`} data-ready={ready || known}>
      <button type="button" className="gallery-open" aria-label={label} onClick={onOpen}>
        {isVideo(src) ? (
          <VideoMedia
            src={src}
            light={useLight}
            eager={eager}
            near={near}
            quiet={quiet}
            held={held}
            ratio={ratio}
            videoRef={videoRef}
            onPlay={() => setPaused(false)}
            onPause={() => setPaused(true)}
            onReady={markReady}
            onLightFailed={onLightFailed}
          />
        ) : (
          <ImageMedia src={src} ratio={ratio} first={eager} onReady={markReady} />
        )}
      </button>
      {isVideo(src) && (
        <button
          type="button"
          className="gallery-pause"
          aria-label={paused ? playLabel : pauseLabel}
          onClick={toggle}
        >
          <svg width="32" height="32" viewBox="0 0 32 32" fill="#fff" aria-hidden="true">
            {paused ? (
              <path d="M12 9.5 23 16 12 22.5Z" stroke="#fff" strokeWidth="2" strokeLinejoin="round" />
            ) : (
              <>
                <rect x="10" y="9" width="4" height="14" rx="1" />
                <rect x="18" y="9" width="4" height="14" rx="1" />
              </>
            )}
          </svg>
        </button>
      )}
    </div>
  );
}

export default function Gallery({
  images,
  name,
  layout = "stack",
  children,
}: {
  images: string[];
  name: string;
  layout?: "stack" | "strip";
  /** Shown after the last item (e.g. a live demo), spaced like one more gallery item. */
  children?: ReactNode;
}) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [light] = useState(prefersLightMedia);
  // The first picture goes first: until it is in, no video fetches or starts and the other cells do not ask for their posters,
  // so on a slow link the first thing the visitor sees does not wait in line behind them (see GalleryItem). A safety timer ends the wait
  // anyway, so a first picture that never settles cannot keep the rest of the gallery blank.
  const [released, setReleased] = useState(false);
  const release = useCallback(() => setReleased(true), []);
  useEffect(() => {
    if (released) return;
    const timer = window.setTimeout(release, 6000);
    return () => window.clearTimeout(timer);
  }, [released, release]);
  const [active, setActive] = useState(0);
  const [edges, setEdges] = useState({ start: true, end: false });
  const trackRef = useRef<HTMLDivElement>(null);
  const { lang } = useLang();
  const t = useStrings(lang).gallery;

  const sync = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const pad = parseFloat(getComputedStyle(track).paddingLeft) || 0;
    const items = Array.from(track.children) as HTMLElement[];
    const atEnd = track.scrollLeft + track.clientWidth >= track.scrollWidth - 2;
    let nearest = 0;
    let nearestDistance = Infinity;
    items.forEach((item, i) => {
      const distance = Math.abs(item.offsetLeft - pad - track.scrollLeft);
      if (distance < nearestDistance) {
        nearest = i;
        nearestDistance = distance;
      }
    });
    setActive(atEnd ? items.length - 1 : nearest);
    setEdges({ start: track.scrollLeft <= 2, end: atEnd });
  }, []);

  useEffect(() => {
    if (layout !== "strip") return;
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, [layout, sync]);

  const step = (direction: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    const items = Array.from(track.children) as HTMLElement[];
    const target = items[Math.min(items.length - 1, Math.max(0, active + direction))];
    const pad = parseFloat(getComputedStyle(track).paddingLeft) || 0;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    track.scrollTo({ left: target.offsetLeft - pad, behavior: reduced ? "auto" : "smooth" });
  };

  const label = (i: number) => t.open.replace("{i}", String(i + 1)).replace("{n}", String(images.length));

  return (
    <>
      {layout === "strip" ? (
        <div className="gallery-strip" role="region" aria-label={t.dialog}>
          <div className="gallery-strip-track" ref={trackRef} onScroll={sync}>
            {images.map((src, i) => (
              <GalleryItem
                key={src}
                src={src}
                light={light}
                eager={i === 0}
                released={released}
                onFirstReady={release}
                className="gallery-strip-item"
                label={label(i)}
                pauseLabel={t.pauseVideo}
                playLabel={t.playVideo}
                onOpen={() => setOpenIndex(i)}
              />
            ))}
          </div>

          <div className="gallery-strip-bar" hidden={images.length < 2}>
            <p className="gallery-strip-count" aria-live="polite">
              {active + 1} / {images.length}
            </p>
            <div className="gallery-strip-arrows">
              <button type="button" aria-label={t.prev} disabled={edges.start} onClick={() => step(-1)}>
                [&nbsp;←&nbsp;]
              </button>
              <button type="button" aria-label={t.next} disabled={edges.end} onClick={() => step(1)}>
                [&nbsp;→&nbsp;]
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="work-gallery">
          {images.map((src, i) => (
            <GalleryItem
              key={src}
              src={src}
              light={light}
              eager={i === 0}
              released={released}
              onFirstReady={release}
              ratio={ratioOf(src)}
              className="work-gallery-item"
              label={label(i)}
              pauseLabel={t.pauseVideo}
              playLabel={t.playVideo}
              onOpen={() => setOpenIndex(i)}
            />
          ))}
          {children}
        </div>
      )}
      {layout === "strip" && children}

      {openIndex !== null && (
        <Lightbox images={images} startIndex={openIndex} name={name} onClose={() => setOpenIndex(null)} />
      )}
    </>
  );
}
