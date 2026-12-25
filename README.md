# Messaging App

Production-oriented React/Express messaging app with cookie-based auth, Prisma/Postgres, Socket.IO realtime updates, Cloudinary image uploads, and a responsive chat UI.

## Stack

- Frontend: React 19 (Preact 11 in production builds), Vite 8, Tailwind CSS 4, Vitest. The router, data cache and Socket.IO client are small ones in `messaging-app-frontend/src/lib`.
- Backend: Node 24 LTS, Express 5, Socket.IO, Prisma 7, Postgres, Zod, Argon2id, httpOnly signed-token cookies, CSRF protection, Vitest.

## Setup

```bash
nvm use
npm install
cp .env.example .env
npm run build
```

Set the backend environment variables from `.env.example`, then run migrations and seed data:

```bash
npm run prisma:migrate --workspace messaging-app-backend
npm run seed --workspace messaging-app-backend
```

Run both apps during development:

```bash
npm run dev
```

Frontend: `http://localhost:5173`
Backend: `http://localhost:3000`

Demo accounts created by the seed:

- `user1@example.com` / `pass123`
- `user2@example.com` / `pass123`

## Checks

```bash
npm run lint
npm run test
npm run build
npm audit --workspaces --audit-level=high
```
