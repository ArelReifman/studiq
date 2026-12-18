# StudIQ

StudIQ is a learning tool for tutoring, built by [Arel Reifman](https://github.com/ArelReifman), a CS tutor. It builds each student a lesson based on where they struggle and their pace of progress. Teachers see a learning map for each student.

Live app: [studiq-three.vercel.app](https://studiq-three.vercel.app)

[![CI](https://github.com/ArelReifman/studiq/actions/workflows/ci.yml/badge.svg)](https://github.com/ArelReifman/studiq/actions/workflows/ci.yml)

![Teacher view of a student's learning map. The name is blurred. The page shows course progress, days until the exam, mastery on each topic, and attached files.](docs/assets/learning-map.png)

*One student's learning map, in the teacher view. The name is blurred. The page shows how far through the course they are, how many days are left until the exam, mastery on each topic, and the files attached to the course. The interface is Hebrew first (right to left), and English is included.*

## Students

A student joins with an invite link, or signs up and waits for the teacher to approve them. They then land on their learning map: the course, each topic, and the exam date. From a topic they open a lesson for that spot, with an explanation, homework, and practice tasks, at one of three levels: foundations, applied work, or exam-style. They mark a task done or stuck, and can leave a note the teacher reads. They book a time from the teacher's open hours, switch course when they take more than one, and read a progress note once the teacher has written one.

## Teachers

The teacher approves signups and booking requests, then teaches from each student's map. On a map they can reorder, rename, or hide topics, lock a topic, set that student's own exam date, and attach files. They write a lesson by hand, or ask for one on a chosen topic. When the student turns work in, the teacher reviews it and chooses the next step: more practice at the same level, a harder level on the same topic, or the next topic. A failed attempt can be sent back as a retry lesson that uses the teacher's note. After a review, a short briefing is saved for the next session.

The student list can be searched by name, email, or course, and filtered by grade. An activity page shows sign-ins, opened lessons, map visits, saved reflections, and uploaded solutions. Approved bookings sync to the teacher's Google Calendar. With Telegram configured, the teacher gets a message on a new signup, a booking, or an uploaded solution.

A lesson, a briefing, and a progress note draw on the student's recent work, the topics they struggle with, notes the teacher has kept, and the way that teacher has been marking work. The teacher still picks the topic, reviews the solution, and decides what the student does next. A progress note covers the last 7 days, and the teacher is the one who asks for it.

## Stack

pnpm workspace, Turborepo. Node.js 22.

- Web (`apps/web`): Next.js 15, React 19, TypeScript, Tailwind CSS 3, TanStack Query. Hebrew and English, including right-to-left layout.
- API (`apps/api`): Hono, Drizzle ORM, Zod. On Vercel it runs inside the Next.js app at `/api`.
- Data: Supabase Postgres, Auth, and Realtime.
- Drafts: Anthropic Claude. Lessons, briefings, student profiles, and progress notes use Claude Sonnet.

## Local setup

```bash
pnpm install
cp .env.example apps/api/.env
cp .env.example apps/web/.env.local
pnpm --filter @studiq/api db:push
pnpm dev
```

Web: http://localhost:3000. API: http://localhost:3001.

The API process reads `apps/api/.env`, then a `.env` at the repo root. Next.js reads `apps/web/.env.local`. `db:push` runs in `apps/api`, so `DATABASE_URL` belongs in `apps/api/.env`. There is no checked-in migration folder. `db:push` applies `apps/api/src/db/schema.ts`.

`pnpm test` runs the API tests. `pnpm typecheck` checks the workspace. CI on `main` and on pull requests runs typecheck, tests, and the production build.

### Environment

Required:

| Name | Purpose |
|---|---|
| `DATABASE_URL` | Postgres (Supabase) |
| `SUPABASE_URL` | Auth and the admin client |
| `SUPABASE_ANON_KEY` | Auth on the API |
| `SUPABASE_SERVICE_ROLE_KEY` | Admin operations |
| `ANTHROPIC_API_KEY` | Lesson, briefing, and report drafts |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase in the browser |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase in the browser |
| `NEXT_PUBLIC_APP_URL` | Invite links and the Google redirect (`http://localhost:3000` locally) |
| `NEXT_PUBLIC_API_URL` | Browser API base. Locally, `http://localhost:3001` |

Optional:

| Name | Purpose |
|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Connect a teacher's Google Calendar |
| `GOOGLE_TOKEN_ENCRYPTION_KEY` | 32 random bytes in base64 (`openssl rand -base64 32`). Encrypts the stored Google Calendar tokens. If unset, they are stored unencrypted. Changing it disconnects the calendar until the teacher reconnects |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Messages to the teacher. If either is missing, those messages are skipped |
| `CRON_SECRET` | Bearer token for `GET /api/cron/sync-calendar`. Vercel cron calls it daily |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Rate limits shared across instances. If unset, each instance keeps its own in-memory limits |
| `PORT` | API port. Defaults to `3001` |

`.env.example` also lists `SUPABASE_JWT_SECRET`. The app does not read it.

## Contact

[Arel Reifman](mailto:arelreifmannn@gmail.com) · [LinkedIn](https://www.linkedin.com/in/arelreifman/) · [GitHub](https://github.com/ArelReifman)
