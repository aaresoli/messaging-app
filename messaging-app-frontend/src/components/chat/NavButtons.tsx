import type { ReactNode } from "react";

export function RailButton({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      className={`mb-3 grid h-10 w-10 place-items-center rounded-md transition ${
        active
          ? "bg-[#fffaf2] text-[#15171a] dark:bg-white/15 dark:text-panel"
          : "text-panel/65 hover:bg-white/10 hover:text-panel"
      }`}
    >
      {icon}
    </button>
  );
}

export function MobileNav({
  active,
  icon,
  label,
  onClick,
}: {
  active?: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`flex flex-col items-center justify-center gap-0.5 text-xs font-semibold ${
        active ? "text-fern" : "text-muted"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}
