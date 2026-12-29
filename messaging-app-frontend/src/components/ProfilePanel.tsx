import { useId, useRef, useState } from "react";
import { Camera, Check } from "./Icons";
import { Avatar } from "./Avatar";
import { apiFetch } from "../lib/api";
import { IMAGE_TYPES, imageProblem } from "../lib/images";
import {
  notificationsOn,
  notificationsSupported,
  turnNotificationsOff,
  turnNotificationsOn,
} from "../lib/notifications";
import { getThemeChoice, setThemeChoice, type ThemeChoice } from "../lib/theme";
import { fullName } from "../lib/time";
import type { User } from "../types";

const ABOUT_LIMIT = 160;
const THEMES: Array<{ value: ThemeChoice; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

function ThemeSetting() {
  const [choice, setChoice] = useState(getThemeChoice);
  return (
    <fieldset className="mt-5 border-t border-line pt-4">
      <legend className="sr-only">Theme</legend>
      <p aria-hidden="true" className="mb-2 text-sm font-semibold">
        Theme
      </p>
      <div className="grid grid-cols-3 gap-1 rounded-md bg-paper p-1">
        {THEMES.map(({ value, label }) => (
          <label
            key={value}
            className={`field cursor-pointer rounded px-2 py-2 text-center text-sm font-semibold transition ${
              choice === value ? "bg-fern-soft text-ink" : "text-muted hover:text-ink"
            }`}
          >
            <input
              type="radio"
              name="theme"
              className="sr-only"
              checked={choice === value}
              onChange={() => {
                setThemeChoice(value);
                setChoice(value);
              }}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function NotificationSetting() {
  const [on, setOn] = useState(notificationsOn);
  const [problem, setProblem] = useState<string | null>(null);
  const hintId = useId();
  const supported = notificationsSupported();

  const toggle = async () => {
    setProblem(null);
    if (on) {
      turnNotificationsOff();
      setOn(false);
      return;
    }
    const reason = await turnNotificationsOn();
    setProblem(reason);
    setOn(reason === null);
  };

  return (
    <div className="mt-5 border-t border-line pt-4">
      <div className="flex items-center justify-between gap-4">
        <span>
          <span className="block text-sm font-semibold">Desktop notifications</span>
          <span id={hintId} className="mt-1 block text-sm leading-5 text-muted">
            {supported
              ? "For new messages while you are in another chat or tab. Only on this device."
              : "This browser does not support them."}
          </span>
        </span>
        <button
          role="switch"
          aria-checked={on}
          aria-label="Desktop notifications"
          aria-describedby={hintId}
          disabled={!supported}
          onClick={() => void toggle()}
          className={`h-7 w-12 shrink-0 rounded-full border p-0.5 transition disabled:opacity-50 ${
            on ? "border-fern bg-fern" : "border-muted bg-paper"
          }`}
        >
          <span
            className={`block h-5 w-5 rounded-full transition ${
              on ? "translate-x-5 bg-white" : "bg-muted"
            }`}
          />
        </button>
      </div>
      {problem && (
        <p role="alert" className="mt-2 text-sm text-coral">
          {problem}
        </p>
      )}
    </div>
  );
}

export default function ProfilePanel({
  user,
  refreshUser,
}: {
  user: User;
  refreshUser: () => Promise<void>;
}) {
  const [about, setAbout] = useState(user.about ?? "");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saved, setSaved] = useState(false);
  const [aboutError, setAboutError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const saveAbout = async () => {
    setSaving(true);
    setAboutError(null);
    try {
      await apiFetch<{ user: User }>("/api/users/me/about", {
        method: "PATCH",
        body: { about },
      });
      await refreshUser();
      setSaved(true);
    } catch {
      setAboutError("Not saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const uploadAvatar = async (file: File | undefined) => {
    if (!file) return;
    const problem = imageProblem(file);
    setPhotoError(problem);
    if (problem) return;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("avatar", file);
      await apiFetch<{ user: User }>("/api/users/me/avatar", {
        method: "POST",
        body: formData,
      });
      await refreshUser();
    } catch {
      setPhotoError("The photo was not uploaded. Try again.");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="p-5">
      <div className="mb-6 flex flex-col items-center text-center">
        <Avatar user={user} size="lg" />
        <p className="mt-3 max-w-full truncate font-serif text-2xl">{fullName(user)}</p>
        <button
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
          className="mt-3 inline-flex items-center gap-2 rounded-md border border-line px-3 py-2 text-sm font-semibold transition hover:bg-paper disabled:opacity-60"
        >
          <Camera size={16} /> {uploading ? "Uploading…" : "Change photo"}
        </button>
        <input
          ref={fileRef}
          hidden
          type="file"
          accept={IMAGE_TYPES}
          onChange={(event) => {
            void uploadAvatar(event.target.files?.[0]);
            // Lets the same file be picked again after an error.
            event.target.value = "";
          }}
        />
        {photoError && (
          <p role="alert" className="mt-2 text-sm text-coral">
            {photoError}
          </p>
        )}
      </div>
      <div className="border-t border-line pt-4">
        <div className="mb-2 flex justify-between text-sm">
          <label htmlFor="about" className="font-semibold">
            About
          </label>
          <span className="text-muted">
            {about.length}/{ABOUT_LIMIT}
          </span>
        </div>
        <textarea
          id="about"
          value={about}
          onChange={(event) => {
            setAbout(event.target.value);
            setSaved(false);
          }}
          maxLength={ABOUT_LIMIT}
          rows={3}
          className="w-full resize-none rounded-md border border-line bg-paper p-3 text-base md:text-sm"
        />
        <div className="mt-2 flex items-center gap-3">
          <button
            disabled={saving || about === (user.about ?? "")}
            onClick={() => void saveAbout()}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-action px-4 text-sm font-semibold text-on-action transition enabled:hover:bg-action-hover disabled:opacity-50"
          >
            <Check size={16} /> {saving ? "Saving…" : "Save"}
          </button>
          <span role="status" className="text-sm text-muted">
            {saved ? "Saved" : ""}
          </span>
        </div>
        {aboutError && (
          <p role="alert" className="mt-2 text-sm text-coral">
            {aboutError}
          </p>
        )}
      </div>
      <ThemeSetting />
      <NotificationSetting />
    </div>
  );
}
