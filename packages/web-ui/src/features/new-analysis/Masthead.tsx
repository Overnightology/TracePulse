import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { site } from "../../copy/site";
import { ThemeToggle } from "../../design/components/ThemeToggle";
import { STAGE, STAGE_LIGHT } from "../../design/palette";
import { useSite } from "../../lib/publicSite";
import { useTheme } from "../../lib/theme";
import { createLogoScene, type LogoScene, type Rect } from "./logoScene";

/**
 * The name on the logo stage. The canvas draws the trace and the glass behind the words; it keeps
 * still with reduced motion, and pauses while the masthead is scrolled out of view.
 * On New analysis the name is the page's heading; elsewhere (`home`) it is a link back there,
 * and the page keeps its own heading.
 */
export function Masthead({ home = false }: { home?: boolean }) {
  const stage = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const lens = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const scene = useRef<LogoScene | null>(null);
  // White in the light theme, the dark instrument stage in the dark one
  const colours = useTheme() === "dark" ? STAGE : STAGE_LIGHT;
  const { public: onPublic } = useSite();

  useEffect(() => {
    const host = stage.current;
    const logo = canvas.current && createLogoScene(canvas.current);
    if (!host || !logo || !lens.current || !words.current) return;
    scene.current = logo;

    const within = (el: HTMLElement, box: DOMRect): Rect => {
      const r = el.getBoundingClientRect();
      return { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height };
    };
    const layout = () => {
      const box = host.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return;
      logo.layout({
        width: box.width,
        height: box.height,
        dpr: Math.min(window.devicePixelRatio || 1, 2),
        lens: within(lens.current!, box),
        shield: within(words.current!, box),
      });
    };
    layout();
    const resize = new ResizeObserver(layout);
    resize.observe(host);
    // The words can change width when the web font arrives
    document.fonts?.ready.then(layout);

    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let raf = 0;
    let last = 0;
    let visible = true;
    const frame = (t: number) => {
      logo.tick(last ? Math.min(0.05, (t - last) / 1000) : 0);
      last = t;
      raf = requestAnimationFrame(frame);
    };
    const run = () => {
      cancelAnimationFrame(raf);
      last = 0;
      if (!still && visible) raf = requestAnimationFrame(frame);
    };
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      run();
    });
    seen.observe(host);
    run();

    return () => {
      scene.current = null;
      cancelAnimationFrame(raf);
      resize.disconnect();
      seen.disconnect();
    };
  }, []);

  // The stage follows the theme; the same frame is drawn again in the new colours
  useEffect(() => {
    scene.current?.setStage(colours);
  }, [colours]);

  return (
    <header ref={stage} className={`tp-masthead${home ? " tp-masthead--compact" : ""}`}>
      <canvas
        ref={canvas}
        className="tp-masthead-canvas"
        data-testid="masthead-logo"
        role="img"
        aria-label="Animated TracePulse logo"
      />
      <div className="tp-masthead-lockup">
        <div ref={lens} className="tp-masthead-lens" aria-hidden="true" />
        <div ref={words} className="tp-masthead-words">
          {home ? (
            <Link to="/" className="tp-masthead-title tp-masthead-home" aria-label="TracePulse">
              Trace<span className="tp-masthead-accent">Pulse</span>
            </Link>
          ) : (
            <h1 className="tp-masthead-title" aria-label="TracePulse">
              Trace<span className="tp-masthead-accent">Pulse</span>
            </h1>
          )}
          <p className="tp-masthead-sub">{site.tagline}</p>
        </div>
      </div>
      {/* The results open on the compact masthead, which carries the way to the other pages */}
      {home && (
        <nav className="tp-masthead-nav" aria-label="Pages">
          <Link to="/">New analysis</Link>
          {/* Nobody signs in on a public server, so it keeps no history */}
          {!onPublic && <Link to="/history">History</Link>}
          <Link to="/manual">Manual</Link>
          <ThemeToggle />
        </nav>
      )}
    </header>
  );
}
