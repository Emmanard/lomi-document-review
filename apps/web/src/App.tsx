import { useEffect, useState } from "react";
import { DocumentDetail } from "./components/DocumentDetail";
import { DocumentList } from "./components/DocumentList";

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

  const width = route.name === "doc" ? "max-w-7xl" : "max-w-3xl";

  return (
    <div className="min-h-screen">
      <a
        href="#main"
        className="sr-only rounded-full bg-ink px-4 py-2 text-sm font-semibold text-white focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-10"
      >
        Skip to content
      </a>
      <nav className="border-b border-line">
        <div className={`mx-auto flex ${width} items-center px-4 py-3 sm:px-6`}>
          <a href="#/" className="rounded text-base font-semibold tracking-tight">
            Document review
          </a>
        </div>
      </nav>
      <main id="main" tabIndex={-1} className={`mx-auto ${width} px-4 py-6 sm:px-6 sm:py-8`}>
        {route.name === "doc" ? <DocumentDetail key={route.id} id={route.id} /> : <DocumentList onOpen={open} />}
      </main>
    </div>
  );
}
