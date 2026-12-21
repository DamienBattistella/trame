// Action secondaire avec texte, dans une carte ou un popover (docs/design-system.md, §4) :
// outline, h-8, rounded-full. Un seul composant pour tous les écrans.
export function Chip({ icon, children, onClick, disabled }: { icon: React.ReactNode; children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-8 items-center gap-1.5 rounded-full border bg-background px-3 text-xs font-medium outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-60"
    >
      {icon}
      {children}
    </button>
  );
}
