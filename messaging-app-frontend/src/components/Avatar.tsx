import { memo } from "react";
import type { User } from "../types";

const CLOUDINARY_UPLOAD_MARKER = "/image/upload/";

/**
 * Rewrites Cloudinary `/image/upload/` URLs to request auto-format, auto-quality,
 * and bounded dimensions so full-resolution photos aren't transferred for small UI slots.
 */
export function optimizeMediaUrl(
  url: string,
  width: number,
  height?: number,
): string {
  if (!url || !Number.isFinite(width) || width <= 0 || !/^https?:\/\//i.test(url)) {
    return url;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }

  if (!parsed.hostname.endsWith("cloudinary.com")) return url;

  const markerIndex = parsed.pathname.indexOf(CLOUDINARY_UPLOAD_MARKER);
  if (markerIndex === -1) return url;

  const prefix = parsed.pathname.slice(
    0,
    markerIndex + CLOUDINARY_UPLOAD_MARKER.length,
  );
  const suffix = parsed.pathname.slice(
    markerIndex + CLOUDINARY_UPLOAD_MARKER.length,
  );
  if (!suffix) return url;

  const firstSegment = suffix.split("/", 1)[0];
  // Avoid double-inserting transformations when a Cloudinary transform segment already exists.
  if (
    !/^v\d+$/.test(firstSegment) &&
    /(?:^|,)(?:f|q|w|h|c|g)_/.test(firstSegment)
  ) {
    return url;
  }

  const w = Math.round(width);
  const transform =
    height !== undefined && Number.isFinite(height) && height > 0
      ? `f_auto,q_auto,w_${w},h_${Math.round(height)},c_fill,g_face`
      : `f_auto,q_auto,w_${w},c_limit`;

  parsed.pathname = `${prefix}${transform}/${suffix}`;
  return parsed.toString();
}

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
      data-avatar
      className={`relative inline-flex h-fit shrink-0${stacked ? " -ml-3 first:ml-0" : ""}`}
    >
      {user?.avatar ? (
        <img
          src={optimizeMediaUrl(user.avatar, px * 2, px * 2)}
          alt={`${user.firstName} ${user.lastName}`}
          width={px}
          height={px}
          loading="lazy"
          decoding="async"
          className={`${dimensions} rounded-full border border-panel object-cover`}
        />
      ) : (
        <span
          className={`${dimensions} grid place-items-center rounded-full border border-panel bg-skyline text-sm font-semibold text-white`}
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
