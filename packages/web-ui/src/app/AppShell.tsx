import { Link, Outlet, useLocation } from "react-router-dom";
import { Mark } from "../design/components/Mark";
import { ThemeToggle } from "../design/components/ThemeToggle";
import { useSite } from "../lib/publicSite";
import { SiteFooter } from "./SiteFooter";

/**
 * Every page at full width. New analysis and an analysis's results open on the logo masthead,
 * which carries the name itself; every other page has a top bar with the name, which leads back
 * to New analysis, links to the other pages and the theme toggle.
 */
export function AppShell() {
  const { pathname } = useLocation();
  // "/" is the New analysis page; /new is the same page under its old address
  const onNew = pathname === "/" || pathname === "/new";
  const onResults = /^\/analyses\/[^/]+\/?$/.test(pathname);
  const site = useSite();

  return (
    <div className="tp-app" data-testid="tracepulse-app">
      <main className="tp-main">
        {!onNew && !onResults && (
          <div className="tp-topbar">
            <Link to="/" className="tp-wordmark" aria-label="TracePulse">
              <Mark />
              <span>
                Trace<span className="tp-wordmark-accent">Pulse</span>
              </span>
            </Link>
            <div className="tp-topbar-links">
              <Link to="/new" className={pathname === "/new" || pathname === "/" ? "active" : ""}>
                New analysis
              </Link>
              {/* Nobody signs in on a public server, so it keeps no history */}
              {!site.public && (
                <Link to="/history" className={pathname === "/history" ? "active" : ""}>
                  History
                </Link>
              )}
              <Link to="/manual" className={pathname.startsWith("/manual") ? "active" : ""}>
                Manual
              </Link>
              {!site.public && (
                <Link to="/settings/model" className={pathname.startsWith("/settings") ? "active" : ""}>
                  Settings
                </Link>
              )}
              <ThemeToggle />
            </div>
          </div>
        )}
        <div className="tp-content">
          <Outlet />
        </div>
        <SiteFooter site={site} />
      </main>
    </div>
  );
}
