import { clsx } from "clsx";
import { memo } from "react";
import type { User } from "../types";

export const Avatar = memo(function Avatar({
  user,
  size = "md",
  stacked = false,
}: {
  user?: Pick<User, "firstName" | "lastName" | "avatar" | "isOnline">;
  size?: "sm" | "md" | "lg";
  stacked?: boolean;
}) {
  const dimensions =
    size === "lg" ? "h-16 w-16" : size === "sm" ? "h-9 w-9" : "h-11 w-11";
  const px = size === "lg" ? 64 : size === "sm" ? 36 : 44;
  const initials = user
    ? `${user.firstName[0] ?? ""}${user.lastName[0] ?? ""}`
    : "?";

  return (
    <span
      className={clsx(
        "relative inline-flex shrink-0",
        stacked && "-ml-3 first:ml-0",
      )}
    >
      {user?.avatar ? (
        <img
          src={user.avatar}
          alt={`${user.firstName} ${user.lastName}`}
          width={px}
          height={px}
          loading="lazy"
          decoding="async"
          className={clsx(
            dimensions,
            "rounded-full border border-white/80 object-cover",
          )}
        />
      ) : (
        <span
          className={clsx(
            dimensions,
            "grid place-items-center rounded-full border border-white/80 bg-skyline text-sm font-semibold text-white",
          )}
        >
          {initials}
        </span>
      )}
      {user?.isOnline && (
        <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-panel bg-fern" />
      )}
    </span>
  );
});

export const GroupAvatar = memo(function GroupAvatar({
  users,
}: {
  users: Array<Pick<User, "id" | "firstName" | "lastName" | "avatar" | "isOnline">>;
}) {
  return (
    <span className="flex min-w-14 pl-3">
      {users.slice(0, 3).map((user) => (
        <Avatar key={user.id} user={user} size="sm" stacked />
      ))}
    </span>
  );
});
