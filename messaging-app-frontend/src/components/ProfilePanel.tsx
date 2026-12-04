import { useRef, useState } from "react";
import { Camera, Check } from "lucide-react";
import { Avatar } from "./Avatar";
import { apiFetch } from "../lib/api";
import { fullName } from "../lib/time";
import type { User } from "../types";

export default function ProfilePanel({
  user,
  refreshUser,
}: {
  user: User;
  refreshUser: () => Promise<void>;
}) {
  const [about, setAbout] = useState(user.about ?? "");
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const saveAbout = async () => {
    setSaving(true);
    try {
      await apiFetch<{ user: User }>("/api/users/me/about", {
        method: "PATCH",
        body: { about },
      });
      await refreshUser();
    } finally {
      setSaving(false);
    }
  };

  const uploadAvatar = async (file: File | undefined) => {
    if (!file) return;
    const formData = new FormData();
    formData.append("avatar", file);
    await apiFetch<{ user: User }>("/api/users/me/avatar", {
      method: "POST",
      body: formData,
    });
    await refreshUser();
  };

  return (
    <div className="p-5">
      <div className="mb-6 flex flex-col items-center">
        <Avatar user={user} size="lg" />
        <button
          onClick={() => fileRef.current?.click()}
          className="mt-3 inline-flex items-center gap-2 rounded-md border border-line px-3 py-2 text-sm font-semibold"
        >
          <Camera size={16} /> Change photo
        </button>
        <input
          ref={fileRef}
          hidden
          type="file"
          accept="image/*"
          onChange={(event) => void uploadAvatar(event.target.files?.[0])}
        />
      </div>
      <div className="space-y-2 border-t border-line pt-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">
          Name
        </p>
        <p className="text-lg font-semibold">{fullName(user)}</p>
      </div>
      <div className="mt-5 space-y-2 border-t border-line pt-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">
          About
        </p>
        <textarea
          value={about}
          onChange={(event) => setAbout(event.target.value)}
          maxLength={160}
          rows={4}
          className="w-full resize-none rounded-md border border-line bg-paper p-3 outline-none focus:border-fern"
        />
        <button
          disabled={saving}
          onClick={() => void saveAbout()}
          className="inline-flex h-10 items-center gap-2 rounded-md bg-ink px-4 text-sm font-semibold text-panel disabled:opacity-50"
        >
          <Check size={16} /> Save
        </button>
      </div>
    </div>
  );
}
