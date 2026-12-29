import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { apiFetch } from "../../lib/api";
import { isChatArchived, isChatMuted, resolveOtherMembers } from "../../lib/chats";
import {
  addGroupMembers,
  groupKey,
  leaveGroup,
  loadGroup,
  removeGroupMember,
  renameGroup,
  transferGroup,
  updateChatSettings,
  type ChatSettings,
} from "../../lib/groups";
import { useQuery, useQueryClient } from "../../lib/query";
import { fullName } from "../../lib/time";
import type { Chat, User, UsersMap } from "../../types";
import { Avatar, GroupAvatar } from "../Avatar";
import { LogOut, UserPlus, X } from "../Icons";
import { Archive, BellOff, Pin } from "./ChatIcons";

/** Runs a change, blocks a second one meanwhile, and shows what went wrong. */
type Run = (change: () => Promise<void>, done?: () => void) => void;
type Question = { text: string; confirm: string; change: () => Promise<void> };

export default function ChatDetails({
  chat,
  currentUserId,
  usersMap,
  onClose,
}: {
  chat: Chat;
  currentUserId: string;
  usersMap: UsersMap;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const run: Run = (change, done) => {
    setBusy(true);
    setError(null);
    change()
      .then(done, (reason: unknown) =>
        setError(reason instanceof Error ? reason.message : "Something went wrong"),
      )
      .finally(() => setBusy(false));
  };

  const others = resolveOtherMembers(chat, currentUserId, usersMap);
  const setting = (settings: ChatSettings) =>
    run(() => updateChatSettings(queryClient, chat.id, settings));
  const pinned = chat.ext?.pinned === true;
  const muted = isChatMuted(chat);
  const archived = isChatArchived(chat);

  return (
    <dialog
      ref={dialogRef}
      aria-label={chat.isGroup ? "Group details" : "Chat details"}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-0 ml-auto h-dvh max-h-none w-full max-w-sm border-l border-line bg-panel text-ink backdrop:bg-ink/40"
    >
      <div className="scrollbar-soft flex h-full flex-col overflow-y-auto p-5">
        <div className="mb-5 flex items-center justify-between">
          <h2 className="font-serif text-3xl">{chat.isGroup ? "Group" : "Chat"}</h2>
          <button
            onClick={onClose}
            aria-label="Close details"
            className="grid h-11 w-11 place-items-center rounded-md"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mb-4 flex items-center gap-3">
          {chat.isGroup ? <GroupAvatar users={others} /> : <Avatar user={others[0]} />}
          <p className="min-w-0 break-words text-lg font-semibold">{chat.name}</p>
        </div>

        {error && (
          <p role="alert" className="mb-3 rounded-md bg-coral/10 px-3 py-2 text-sm text-coral">
            {error}
          </p>
        )}

        <div className="border-y border-line py-1">
          <Toggle icon={<Pin size={18} />} label="Pin to the top" on={pinned} disabled={busy} onClick={() => setting({ pinned: !pinned })} />
          <Toggle icon={<BellOff size={18} />} label="Mute" on={muted} disabled={busy} onClick={() => setting({ muted: !muted })} />
          <Toggle icon={<Archive size={18} />} label="Archive" on={archived} disabled={busy} onClick={() => setting({ archived: !archived })} />
        </div>

        {chat.isGroup && (
          <GroupSection
            chat={chat}
            currentUserId={currentUserId}
            usersMap={usersMap}
            busy={busy}
            run={run}
          />
        )}
      </div>
    </dialog>
  );
}

function GroupSection({
  chat,
  currentUserId,
  usersMap,
  busy,
  run,
}: {
  chat: Chat;
  currentUserId: string;
  usersMap: UsersMap;
  busy: boolean;
  run: Run;
}) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  const groupQuery = useQuery({
    queryKey: groupKey(chat.id),
    queryFn: () => loadGroup(chat.id),
  });

  if (!groupQuery.data) {
    return (
      <p className="py-4 text-sm text-muted">
        {groupQuery.isError ? "Could not load the members." : "Loading members…"}
      </p>
    );
  }

  const { members, users } = groupQuery.data;
  const isOwner = members.some((m) => m.userId === currentUserId && m.role === "OWNER");
  const nameOf = (userId: string) => {
    const person = usersMap[userId] ?? users[userId];
    return person ? fullName(person) : "Someone";
  };

  return (
    <>
      {isOwner && <RenameForm key={chat.name} chat={chat} busy={busy} run={run} />}

      <div className="mt-5 flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
          {members.length} {members.length === 1 ? "member" : "members"}
        </h3>
        {isOwner && !adding && (
          <button
            onClick={() => setAdding(true)}
            className="inline-flex h-11 items-center gap-2 text-sm font-semibold text-fern"
          >
            <UserPlus size={16} /> Add people
          </button>
        )}
      </div>
      {isOwner && adding && (
        <AddPeople
          memberIds={chat.memberIds}
          busy={busy}
          onCancel={() => setAdding(false)}
          onAdd={(ids) => run(() => addGroupMembers(queryClient, chat.id, ids), () => setAdding(false))}
        />
      )}

      <ul aria-label="Members">
        {members.map(({ userId, role }) => (
          <li key={userId} className="border-b border-line/60 py-2">
            <div className="flex items-center gap-3">
              <Avatar user={usersMap[userId] ?? users[userId]} size="sm" />
              <span className="min-w-0 flex-1 truncate">
                {nameOf(userId)}
                {userId === currentUserId && " (you)"}
              </span>
              {role === "OWNER" && <span className="text-xs font-semibold text-fern">Owner</span>}
            </div>
            {isOwner && userId !== currentUserId && (
              <div className="flex gap-4 pl-12 text-sm">
                <button
                  disabled={busy}
                  aria-label={`Make ${nameOf(userId)} the owner`}
                  onClick={() =>
                    setQuestion({
                      text: `Make ${nameOf(userId)} the owner? You will no longer manage this group.`,
                      confirm: "Make owner",
                      change: () => transferGroup(queryClient, chat.id, userId),
                    })
                  }
                  className="h-9 text-muted hover:text-ink"
                >
                  Make owner
                </button>
                <button
                  disabled={busy}
                  aria-label={`Remove ${nameOf(userId)}`}
                  onClick={() =>
                    setQuestion({
                      text: `Remove ${nameOf(userId)} from the group?`,
                      confirm: "Remove",
                      change: () => removeGroupMember(queryClient, chat.id, userId),
                    })
                  }
                  className="h-9 text-coral"
                >
                  Remove
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <button
        disabled={busy}
        onClick={() =>
          setQuestion({
            text:
              members.length === 1
                ? "Leave the group? You are the last member, so the group and its messages will be deleted."
                : "Leave the group? You will no longer see its messages.",
            confirm: "Leave",
            change: () => leaveGroup(queryClient, chat.id),
          })
        }
        className="mt-4 inline-flex h-11 items-center gap-2 text-sm font-semibold text-coral"
      >
        <LogOut size={16} /> Leave group
      </button>

      {question && (
        <div
          role="alertdialog"
          aria-label={question.text}
          className="sticky bottom-0 mt-auto rounded-md border border-line bg-paper p-4 shadow-2xl"
        >
          <p className="text-sm">{question.text}</p>
          <div className="mt-3 flex gap-2">
            <button
              autoFocus
              disabled={busy}
              onClick={() => run(question.change, () => setQuestion(null))}
              className="h-11 flex-1 rounded-md bg-coral text-sm font-semibold text-white disabled:opacity-50"
            >
              {question.confirm}
            </button>
            <button
              onClick={() => setQuestion(null)}
              className="h-11 flex-1 rounded-md border border-line text-sm font-semibold"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function RenameForm({ chat, busy, run }: { chat: Chat; busy: boolean; run: Run }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(chat.name);
  const trimmed = name.trim();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(() => renameGroup(queryClient, chat.id, trimmed));
  };
  return (
    <form onSubmit={submit} className="mt-4 flex gap-2">
      <input
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={40}
        aria-label="Group name"
        className="h-11 min-w-0 flex-1 rounded-md border border-line bg-paper px-3 outline-none focus:border-fern"
      />
      <button
        disabled={busy || !trimmed || trimmed === chat.name}
        className="h-11 rounded-md bg-ink px-4 text-sm font-semibold text-panel disabled:opacity-50"
      >
        Rename
      </button>
    </form>
  );
}

function AddPeople({
  memberIds,
  busy,
  onCancel,
  onAdd,
}: {
  memberIds: string[];
  busy: boolean;
  onCancel: () => void;
  onAdd: (ids: string[]) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const usersQuery = useQuery({
    queryKey: ["users"],
    queryFn: async () => (await apiFetch<{ users: User[] }>("/api/users")).users,
  });
  const available = (usersQuery.data ?? []).filter((user) => !memberIds.includes(user.id));
  const wanted = search.trim().toLowerCase();
  const shown = available.filter((user) => fullName(user).toLowerCase().includes(wanted));

  return (
    <div className="mb-3 rounded-md border border-line p-3">
      <input
        autoFocus
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Search people"
        aria-label="Search people to add"
        className="h-11 w-full rounded-md bg-paper px-3 text-sm outline-none"
      />
      <div className="scrollbar-soft max-h-56 overflow-y-auto">
        {shown.map((user) => (
          <label key={user.id} className="flex items-center gap-3 py-2">
            <input
              type="checkbox"
              checked={selected.includes(user.id)}
              onChange={(event) =>
                setSelected((current) =>
                  event.target.checked
                    ? [...current, user.id]
                    : current.filter((id) => id !== user.id),
                )
              }
            />
            <Avatar user={user} size="sm" />
            <span className="truncate">{fullName(user)}</span>
          </label>
        ))}
        {shown.length === 0 && (
          <p className="py-3 text-sm text-muted">
            {usersQuery.isLoading
              ? "Loading people…"
              : usersQuery.isError
                ? "Could not load people."
                : "No one to add."}
          </p>
        )}
      </div>
      <div className="mt-2 flex gap-2">
        <button
          disabled={busy || selected.length === 0}
          onClick={() => onAdd(selected)}
          className="h-11 flex-1 rounded-md bg-fern text-sm font-semibold text-white disabled:opacity-50"
        >
          Add{selected.length > 0 ? ` (${selected.length})` : ""}
        </button>
        <button onClick={onCancel} className="h-11 flex-1 rounded-md border border-line text-sm font-semibold">
          Cancel
        </button>
      </div>
    </div>
  );
}

function Toggle({
  icon,
  label,
  on,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  on: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={onClick}
      className="flex h-11 w-full items-center gap-3 text-left text-sm"
    >
      {icon}
      <span className="flex-1">{label}</span>
      <span className={`flex h-6 w-10 rounded-full p-0.5 transition ${on ? "bg-fern" : "bg-line"}`}>
        <span className={`h-5 w-5 rounded-full bg-white transition ${on ? "translate-x-4" : ""}`} />
      </span>
    </button>
  );
}
