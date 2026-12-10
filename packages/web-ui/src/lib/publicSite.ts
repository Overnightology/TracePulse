import { useEffect, useState } from "react";
import type { SiteInfo } from "../api/types";

const PRIVATE: SiteInfo = { public: false, retention_days: null, imprint_url: null, privacy_url: null, cite_url: null, source_url: null };
const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

let pending: Promise<SiteInfo> | null = null;

/** What kind of server this is, asked once per page load. A server too old to say is private. */
export function getSite(): Promise<SiteInfo> {
  pending ??= fetch(`${BASE}/api/site`)
    .then((res) => (res.ok ? (res.json() as Promise<SiteInfo>) : PRIVATE))
    .catch(() => PRIVATE);
  return pending;
}

export function useSite(): SiteInfo {
  const [site, setSite] = useState<SiteInfo>(PRIVATE);
  useEffect(() => {
    let alive = true;
    getSite().then((s) => alive && setSite(s));
    return () => {
      alive = false;
    };
  }, []);
  return site;
}
