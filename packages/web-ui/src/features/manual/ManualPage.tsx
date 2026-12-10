import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { CHAPTERS } from "../../copy/manual";

export function ManualPage() {
  // A link such as /manual#exporting opens at that chapter
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView();
  }, [hash]);

  return (
    <div className="tp-manual">
      <header className="tp-page-head">
        <h1>Manual</h1>
      </header>
      <div className="tp-manual-body">
        <nav className="tp-manual-contents" aria-label="Contents">
          <ol>
            {CHAPTERS.map((c) => (
              <li key={c.id}>
                <a href={`#${c.id}`}>{c.title}</a>
              </li>
            ))}
          </ol>
        </nav>
        <div className="tp-manual-text">
          {CHAPTERS.map(({ id, title, Body }, i) => (
            <section key={id} id={id} className="tp-manual-chapter">
              <h2>
                <span className="tp-step">{String(i + 1).padStart(2, "0")}</span>
                {title}
              </h2>
              <Body />
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
