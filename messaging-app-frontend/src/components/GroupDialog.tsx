import { FormEvent, useState } from "react";
import { UserPlus, X } from "./Icons";
import { Avatar } from "./Avatar";
import { Dialog } from "./Dialog";
import { apiFetch } from "../lib/api";
import { fullName } from "../lib/time";
import type { Chat, User, UsersMap } from "../types";

export default function GroupDialog({
  users,
  loading,
  onClose,
  onCreated,
}: {
  users: User[];
  loading: boolean;
  onClose: () => void;
  onCreated: (result: { chat: Chat; users: UsersMap }) => void;
}) {
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setError(null);
    setSaving(true);
    try {
      const result = await apiFetch<{ chat: Chat; users: UsersMap }>(
        "/api/chats/group",
        {
          method: "POST",
          body: { name, memberIds: selected },
        },
      );
      onCreated(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create group");
      setSaving(false);
    }
  };

  return (
    <Dialog label="New group" onClose={onClose} className="m-auto">
      <form onSubmit={submit} className="p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-serif text-3xl">New group</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-9 w-9 place-items-center rounded-md text-muted transition hover:bg-paper hover:text-ink"
          >
            <X size={18} />
          </button>
        </div>
        <label className="mb-4 block">
          <span className="mb-1.5 block text-sm font-semibold">Name</span>
          <input
            data-autofocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={40}
            className="h-11 w-full rounded-md border border-line bg-paper px-3 text-base md:text-sm"
          />
        </label>
        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold">
            Members{selected.length > 0 && ` (${selected.length})`}
          </legend>
          <div className="scrollbar-soft max-h-[min(18rem,40dvh)] overflow-y-auto border-y border-line">
            {users.map((user) => (
              <label
                key={user.id}
                className="flex cursor-pointer items-center gap-3 border-b border-line/60 px-2 py-3 last:border-0 hover:bg-paper"
              >
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0"
                  checked={selected.includes(user.id)}
                  onChange={(event) =>
                    setSelected((current) =>
                      event.target.checked
                        ? [...current, user.id]
                        : current.filter((item) => item !== user.id),
                    )
                  }
                />
                <Avatar user={user} size="sm" />
                <span className="min-w-0 truncate">{fullName(user)}</span>
              </label>
            ))}
            {users.length === 0 && (
              <p role="status" className="px-2 py-6 text-center text-sm text-muted">
                {loading ? "Loading people…" : "No one to add yet."}
              </p>
            )}
          </div>
        </fieldset>
        {error && (
          <p role="alert" className="mt-3 text-sm text-coral">
            {error}
          </p>
        )}
        <button
          disabled={saving || !name.trim() || selected.length === 0}
          className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-md bg-fern font-semibold text-white transition enabled:hover:bg-skyline disabled:opacity-50"
        >
          <UserPlus size={18} /> {saving ? "Creating…" : "Create group"}
        </button>
      </form>
    </Dialog>
  );
}
