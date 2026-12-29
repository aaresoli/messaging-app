import type { ReactNode } from "react";

export function RailButton({
  active,
  icon,
  onClick,
}: {
  active: boolean;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`mb-3 grid h-10 w-10 place-items-center rounded-md transition ${
        active
          ? "bg-panel text-ink"
          : "text-panel/65 hover:bg-panel/10 hover:text-panel"
      }`}
    >
      {icon}
    </button>
  );
}

export function MobileNav({
  active,
  icon,
  onClick,
}: {
  active?: boolean;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`grid place-items-center ${active ? "text-fern" : "text-muted"}`}
    >
      {icon}
    </button>
  );
}
