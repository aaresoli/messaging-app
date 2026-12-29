# Backend

Express 5 + Socket.IO + Prisma 7 API for the messaging app.

Important endpoints:

- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/refresh`
- `POST /api/auth/logout`
- `GET /api/auth/me`
- `GET /api/chats`
- `POST /api/chats/direct`
- `POST /api/chats/group`
- `GET /api/chats/:chatId/messages?cursor&limit`
- `GET /api/chats/:chatId/messages?around=messageId` (or `after=cursor`) for messages further back
- `GET /api/search/messages?q&chatId&cursor`
- `POST /api/chats/:chatId/messages`
- `POST /api/chats/:chatId/read`
- `GET /api/users`

Run from the repo root with workspace scripts, or from this folder with the local package scripts.
