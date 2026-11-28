/** The Lomi pixel mark, drawn as inline SVG so it stays crisp at any size. */
export function LomiMark({ className = "h-6 w-auto" }: { className?: string }) {
  return (
    <svg viewBox="0 0 12 8" shapeRendering="crispEdges" aria-hidden className={className}>
      <rect x="0" y="0" width="2" height="2" fill="#3b78c4" />
      <rect x="10" y="0" width="2" height="2" fill="#3b78c4" />
      <rect x="2" y="1" width="8" height="5" fill="#3f86d9" />
      <rect x="2" y="1" width="8" height="0.6" fill="#7fb0ea" />
      <rect x="3" y="3" width="2" height="1.7" fill="#14161a" />
      <rect x="7" y="3" width="2" height="1.7" fill="#14161a" />
      <rect x="3.3" y="3.2" width="0.7" height="0.7" fill="#fff" />
      <rect x="7.3" y="3.2" width="0.7" height="0.7" fill="#fff" />
      <rect x="3.5" y="6" width="1.5" height="1.6" fill="#3b78c4" />
      <rect x="5.25" y="6" width="1.5" height="1.6" fill="#3b78c4" />
      <rect x="7" y="6" width="1.5" height="1.6" fill="#3b78c4" />
    </svg>
  );
}
