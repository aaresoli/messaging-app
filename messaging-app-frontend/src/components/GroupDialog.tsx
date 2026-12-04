import { FormEvent, useState } from "react";
import { UserPlus, X } from "lucide-react";
import { Avatar } from "./Avatar";
import { apiFetch } from "../lib/api";
import { fullName } from "../lib/time";
import type { Chat, User, UsersMap } from "../types";

export default function GroupDialog({
  users,
  onClose,
  onCreated,
}: {
  users: User[];
  onClose: () => void;
  onCreated: (result: { chat: Chat; users: UsersMap }) => void;
}) {
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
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
    }
  };

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
      <form
        onSubmit={submit}
        className="w-full max-w-md rounded-lg border border-line bg-panel p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-serif text-3xl">New group</h2>
          <button
            type="button"
            onClick={onClose}
            className="grid h-9 w-9 place-items-center rounded-md"
          >
            <X size={18} />
          </button>
        </div>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={40}
          className="mb-3 h-11 w-full rounded-md border border-line bg-paper px-3 outline-none focus:border-fern"
          placeholder="Group name"
        />
        <div className="scrollbar-soft max-h-72 overflow-y-auto border-y border-line">
          {users.map((user) => (
            <label
              key={user.id}
              className="flex items-center gap-3 border-b border-line/60 py-3"
            >
              <input
                type="checkbox"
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
              <span>{fullName(user)}</span>
            </label>
          ))}
        </div>
        {error && <p className="mt-3 text-sm text-coral">{error}</p>}
        <button
          disabled={!name.trim() || selected.length === 0}
          className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-md bg-fern font-semibold text-white disabled:opacity-50"
        >
          <UserPlus size={18} /> Create group
        </button>
      </form>
    </div>
  );
}
