import { useEffect, useState } from "react";
import { DocumentDetail } from "./components/DocumentDetail";
import { DocumentList } from "./components/DocumentList";
import { LomiMark } from "./components/Logo";

type Route = { name: "list" } | { name: "doc"; id: string };

export function parseHash(hash: string): Route {
  const m = /^#\/doc\/(.+)$/.exec(hash);
  return m?.[1] ? { name: "doc", id: decodeURIComponent(m[1]) } : { name: "list" };
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));

  useEffect(() => {
    const onChange = (): void => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  const open = (id: string): void => {
    window.location.hash = `#/doc/${encodeURIComponent(id)}`;
  };

  const width = route.name === "doc" ? "max-w-7xl" : "max-w-4xl";

  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main"
        className="sr-only rounded-full bg-ink px-4 py-2 text-sm font-semibold text-white focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-10"
      >
        Skip to content
      </a>
      <nav className="sticky top-0 z-20 border-b border-line/70 bg-page/80 backdrop-blur">
        <div className={`mx-auto flex ${width} items-center justify-between px-4 py-3 sm:px-6`}>
          <a href="#/" className="flex items-center gap-2.5 rounded-full">
            <LomiMark className="h-6 w-auto" />
            <span className="text-lg font-semibold tracking-tight">Dock Review</span>
          </a>
          <span className="hidden rounded-full border border-dashed border-ink/30 px-3 py-0.5 font-mono text-xs text-muted sm:inline">
            by Emmanuel Omunizua For Lomi Labs
          </span>
        </div>
      </nav>
      <main id="main" tabIndex={-1} className={`mx-auto w-full flex-1 ${width} px-4 py-8 sm:px-6 sm:py-12`}>
        {route.name === "doc" ? <DocumentDetail key={route.id} id={route.id} /> : <DocumentList onOpen={open} />}
      </main>
      <footer className="bg-ink text-white/70">
        <div className={`mx-auto flex ${width} items-center justify-between gap-3 px-4 py-5 text-sm sm:px-6`}>
          <span className="flex items-center gap-2">
            <LomiMark className="h-4 w-auto" />
            Dock Review
          </span>
          <span className="font-mono text-xs">Every value, checked against its source.</span>
        </div>
      </footer>
    </div>
  );
}
