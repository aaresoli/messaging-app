const publicUser = (user: any) => ({
  id: user.id,
  firstName: user.firstName,
  lastName: user.lastName,
  email: user.email,
  avatar: user.avatar,
  about: user.about,
  isOnline: user.isOnline,
  lastSeen: user.lastSeen
});

export const formatUser = publicUser;

export const formatMessage = (message: any) => ({
  id: message.id,
  chatId: message.chatId,
  senderId: message.senderId,
  content: message.content,
  type: message.type,
  status: message.status,
  clientMessageId: message.clientMessageId,
  createdAt: message.createdAt,
  updatedAt: message.updatedAt,
  media: message.mediaUrl
    ? {
        url: message.mediaUrl,
        publicId: message.mediaPublicId,
        mimeType: message.mediaMimeType,
        size: message.mediaSize
      }
    : null,
  sender: message.sender ? publicUser(message.sender) : undefined
});

export const formatChat = (chat: any, currentUserId: string) => {
  const members = chat.members?.map((member: any) => ({
    id: member.id,
    role: member.role,
    joinedAt: member.joinedAt,
    lastReadAt: member.lastReadAt,
    unreadCount: member.unreadCount,
    user: publicUser(member.user)
  }));
  const currentMembership = members?.find((member: any) => member.user.id === currentUserId);
  const otherMembers = members?.filter((member: any) => member.user.id !== currentUserId) ?? [];
  const fallbackName =
    otherMembers.length === 1
      ? `${otherMembers[0].user.firstName} ${otherMembers[0].user.lastName}`
      : otherMembers.map((member: any) => member.user.firstName).join(", ") || "Saved chat";

  return {
    id: chat.id,
    name: chat.name ?? fallbackName,
    isGroup: chat.isGroup,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    lastMessageAt: chat.lastMessageAt,
    unreadCount: currentMembership?.unreadCount ?? 0,
    members,
    lastMessage: chat.messages?.[0] ? formatMessage(chat.messages[0]) : null
  };
};
