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

  return (
    <div className="min-h-screen">
      <nav className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center px-4 py-3">
          <a href="#/" className="text-lg font-bold">Document review</a>
        </div>
      </nav>
      <main className="mx-auto max-w-7xl px-4 py-6">
        {route.name === "doc" ? <DocumentDetail key={route.id} id={route.id} /> : <DocumentList onOpen={open} />}
      </main>
    </div>
  );
}
