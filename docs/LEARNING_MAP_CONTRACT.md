# Learning Map — Logic Contract

> **Status:** binding design contract.
> Any feature that touches lessons, topics, tasks, courses, reviews, or course
> assignment **must** comply with the rules below. This is documentation only —
> it describes the intended behaviour and the current implementation, and flags
> known gaps as "Future fixes".

The Learning Map is computed on demand by `GET /learning-map`. There is **no
stored progress** — `pct`, `status`, `locked`, and `latest_lesson_id` are all
derived per request from the underlying rows. The frontend never recomputes
progress; it only renders what the API returns.

---

## 1. Core entities

| Entity | Table | Role in the map | Key link |
|--------|-------|-----------------|----------|
| **Course** | `courses` | Root of the map; holds default `exam_date` | `course_id` |
| **Topic** | `course_topics` | Node in the map; hierarchical (`parent_topic_id`), with `prerequisite_topic_ids`, `is_locked`, `target_date` | `topic_id` |
| **Personal topic** | `course_topics` with `student_id` set | A topic that exists on ONE student's map only — see §1a | `topic_id`, `student_id` |
| **Topic order override** | `student_topic_order` | Per-(student, topic) position among siblings — see §1a | `student_id`, `topic_id` |
| **Topic name override** | `student_topic_names` | Per-(student, course topic) display name — see §1a | `student_id`, `topic_id` |
| **Hidden topic** | `student_hidden_topics` | A course topic removed from one student's map, with its subtopics — see §1a | `student_id`, `topic_id` |
| **Topic lock override** | `student_topic_locks` | Per-(student, topic) override of `course_topics.is_locked` — see §6a | `student_id`, `topic_id` |
| **Lesson session** | `lesson_sessions` | Learning content tied to a topic; `status ∈ active | completed | archived`; carries `topic_id`, `course_id` | `lesson_id` |
| **Task** (homework / todo) | `homework_items`, `todo_items` | Unit of progress; `status ∈ pending | completed | failed`; belongs to a `lesson_id` | `lesson_id` |
| **Difficulty report** | `difficulty_reports` | Signal for the AI profile; **does not** directly affect progress % | `student_id`, polymorphic `source_id` |
| **Teacher AI feedback** | `teacher_ai_feedback` | Trains the AI tutor; optionally references a lesson via `source_lesson_id` | `student_id`, `source_lesson_id` |
| **Booking (calendar lesson)** | `bookings/teacher-lesson` | Time/calendar event — **fully decoupled from the map** | `student_id`, `teacher_id` |

> **Golden rule:** a "content lesson" (`lesson_sessions`) is **not** the same as a
> "calendar booking" (`bookings`). Only the former is counted by the map. The
> Hebrew word "שיעור" is overloaded across both — keep the UI labels distinct
> ("שיעור חדש" for content, "קביעת פגישה" for calendar).

### 1a. Personal topics and per-student names (migration 034)

The teacher can add a topic or subtopic for one student, and rename a course
topic for one student, without changing the syllabus.

- **Visibility rule.** `course_topics.student_id IS NULL` is a course topic
  (syllabus). `student_id = S` is S's personal topic. Any read of a course's
  topics must go through `apps/api/src/lib/topic-visibility.ts`
  (`topicsVisibleTo`, `findVisibleTopic`). A query filtered only by
  `course_id` leaks personal topics.
- **Where each surface stands.**
  - The learning map shows course topics + this student's personal topics,
    with this student's custom names applied.
  - `GET /courses/:id` and `/:id/tree` return the syllabus only. With
    `?student_id=` (a student the teacher owns) they add that student's
    topics and names.
  - Syllabus routes (`PATCH`/`DELETE /courses/:id/topics/:topicId`) never touch a
    personal topic. Personal topics are managed through
    `POST|PATCH|DELETE /students/:id/topics[/:topicId]`, and names through
    `PUT /students/:id/topic-name`.
- **Order.** At each level: topics the teacher placed for this student
  (`student_topic_order`, migration 035) by `position`, then the rest:
  course topics by `order_index`, then personal topics by `created_at`. A
  topic added to the syllabus later therefore lands at the end for a student
  with a custom order. The "first root" the zero-activity auto-unlock opens
  follows this order. `PUT /students/:id/topic-order` sets one level (the
  full sibling list), `DELETE /students/:id/topic-order?course_id=` resets.
  The syllabus `order_index` is never changed by these.
- **Attachments.** A lesson, lock override or AI topic pick may use a personal
  topic only for its own student. A learning resource on a personal topic must
  carry that same `student_id`. A course topic can't have a personal parent or
  prerequisite.
- **Markers.** `is_personal` / `original_name` are returned on the teacher's
  view of the map only. The student's response has neither.
- **Deletion.** Deleting a personal topic deletes its personal subtopics and
  its resources. Its lessons stay, with `topic_id = NULL`.
- **Removing a course topic for one student** (`student_hidden_topics`,
  migration 036). `PUT /students/:id/hidden-topics` `{ course_id, topic_id,
  delete_lessons? }` removes a course topic and its subtopics (personal ones
  under it too) from that student's map only; the syllabus and other students
  are untouched. `topicsVisibleTo(S)` leaves them out, so the map, lesson
  creation, the AI topic pick, resources, locks, names and order all stop
  seeing them for S. Lessons, resources and progress are kept unless
  `delete_lessons` is set, which hard-deletes S's lessons on the topic and its
  subtopics. `DELETE /students/:id/hidden-topics/:topicId` restores it. A
  personal topic is deleted, never hidden (400). A removed prerequisite
  doesn't lock anything. The teacher's view of the map lists the removed
  topics in `hidden_topics` (a subtopic removed with its parent isn't listed
  separately); the student's response never has it.

---

## 2. What counts as progress

### Tasks vs. lessons
- **Has tasks** (`tasks_total > 0`) → progress is driven by tasks only.
- **No tasks** (`tasks_total === 0`) → fall back to completed lessons.

### `pct` formula
```
tasks_total   > 0  → round(tasks_completed   / tasks_total   * 100)
lessons_total > 0  → round(lessons_completed / lessons_total * 100)
otherwise          → 0
```

### `status` derivation
| Status | Condition |
|--------|-----------|
| `struggling` | `tasks_total > 0` AND `tasks_failed > 0` AND `tasks_completed < tasks_total / 2` |
| `mastered` | (tasks) all tasks completed and no failures · (lessons) `lessons_completed === lessons_total` |
| `in_progress` | partial progress (tasks or lessons) |
| `not_started` | no tasks and no completed lessons |

> **Single source of truth:** `computeStatus()` and the `pct` formula live in
> `apps/api/src/routes/learning-map.ts`. The frontend must never recompute them.

### `locked` derivation (per student)

`locked` is **not** a single course-wide flag — it's computed per student,
per request:

```
override      = student_topic_locks row for (this student, this topic), if any
baseLocked    = override.is_locked ?? course_topics.is_locked   ← per-topic default, course-wide
explicitLocked = any prerequisite_topic_ids not yet "mastered"  ← per-student, from that student's stats
locked         = baseLocked || explicitLocked
```

- `course_topics.is_locked` is the **global/default fallback** for the whole
  course — set via `PATCH /courses/:courseId/topics/:topicId`, unchanged by
  the per-student override.
- `student_topic_locks` (student_id, topic_id) stores the **per-student
  override**. When a row exists for this student + topic, it takes priority
  over the topic's global default for that student only. Set/cleared via
  `PUT /students/:id/topic-lock` (`is_locked: null` deletes the override and
  reverts the student to the course default).
- `explicitLocked` (unmet prerequisite) **always takes precedence over an
  unlock** — even a student-specific override that says "unlocked" cannot open
  a topic whose prerequisites this student hasn't mastered yet.
- The brand-new-student "Option B" rule (§8 case 3) is applied *after* this
  calculation and only when the student has zero activity in the course. It
  opens the first root (+ its first child) and locks every other topic,
  regardless of `course_topics.is_locked`. It skips any topic the teacher set
  for this student: one with a `student_topic_locks` row, or a personal topic.
  Those keep the value computed above, so a teacher's lock or unlock for a new
  student takes effect at once.

> **Single source of truth:** the merge logic above lives in `asMapTopic()` in
> `apps/api/src/routes/learning-map.ts`. The frontend only ever reads the
> resulting `locked` boolean; it never recomputes it.

---

## 3. Required IDs per flow

| Flow | student_id | teacher_id | course_id | topic_id | lesson_id |
|------|:---:|:---:|:---:|:---:|:---:|
| `GET /learning-map` | required (self / owned by teacher) | — | derived if absent | — | — |
| Create lesson | required | required | required | required | — |
| Open lesson | required | — | — | — | required (`latest_lesson_id`) |
| Delete lesson | — | required (ownership) | — | — | required |
| Review lesson | — | required | preferred | — | required |
| Complete / fail task | required | — | — | via lesson | required |
| Lock / unlock topic (per-student override) | required | required | required | required | — |
| Change student course | required | required | required | — | — |

> **Contract:** every new lesson **must** be saved with both `topic_id` **and**
> `course_id`. A lesson without `course_id` is invisible to the map (it filters
> on both). A lesson without `topic_id` is counted globally but not per topic.

---

## 4. Mutation impact matrix

For each action: does it change map data, and what is the required backend/cache
behaviour?

| Action | Affects map? | Backend requirement | Cache requirement |
|--------|:---:|---------------------|-------------------|
| Create lesson | yes | persist `topic_id` + `course_id` | invalidate `["learning-map"]` |
| Delete lesson | yes | hard delete; null out `teacher_ai_feedback.source_lesson_id` first (FK has no ON DELETE) | invalidate `["learning-map"]` |
| Review lesson (`next_level`/`next_topic`) | yes | set `lesson.status = "completed"` | invalidate `["learning-map"]` |
| Review lesson (`repeat`) | no status flip | leave `status` as-is | invalidate `["learning-map"]` (failed tasks may change) |
| Complete task | yes | task status → completed | invalidate `["learning-map"]` |
| Fail task | yes | task status → failed | invalidate `["learning-map"]` |
| Delete task | yes | remove task row | invalidate `["learning-map"]` |
| Lock / unlock topic (default, all students) | yes | toggle `course_topics.is_locked` via `PATCH /courses/:courseId/topics/:topicId` | invalidate `["learning-map"]` |
| Lock / unlock topic (per-student override) | yes | upsert/delete `student_topic_locks` row via `PUT /students/:id/topic-lock` | invalidate `["learning-map"]` |
| Edit course topics | yes | topic CRUD | invalidate `["learning-map"]` |
| Change `exam_date` / override | yes (deadlines) | upsert override | invalidate `["learning-map"]` |
| Add course to student | yes (map may switch course) | join-table insert | invalidate `["learning-map"]` |
| Remove course from student | yes | archive (soft-disable) | invalidate `["learning-map"]` |
| AI generate lesson | yes | persist `topic_id` + `course_id` (Phase AI-1 — `generateLesson` now anchors via `resolveTopic`) | invalidate `["learning-map"]` *(server persists; client-side invalidation on the trigger button still to verify)* |
| Schedule calendar booking | **no** | none | none — bookings never touch the map |

---

## 5. Required React Query invalidations

`["learning-map"]` is a **prefix**. Invalidating it covers both the student
variant `["learning-map", "self"]` and the teacher variant
`["learning-map", { student_id, course_id }]`.

| Surface (file) | Mutation | Invalidates `["learning-map"]`? |
|----------------|----------|:---:|
| `components/teacher/create-lesson-modal.tsx` | create lesson | ✅ |
| `app/(teacher)/teacher/students/[id]/page.tsx` | delete lesson | ✅ (added in `8ee3e3a`) |
| `components/teacher/lesson-review-modal.tsx` | review lesson | ✅ |
| `components/student/task-item.tsx` | complete / fail task | ✅ |
| `app/(teacher)/teacher/students/[id]/map/page.tsx` | lock/unlock, exam-date | ✅ |
| `app/(teacher)/teacher/courses/[id]/page.tsx` | course topic edits | ✅ |
| `app/(teacher)/teacher/students/[id]/page.tsx` | add / remove course | ✅ |

> **Rule:** any mutation that changes a lesson, task, topic, or course
> assignment must call `qc.invalidateQueries({ queryKey: ["learning-map"] })`
> in `onSettled` / `onSuccess`.

---

## 6. Duplicate lesson rules

- **Product rule:** a topic has **one `active` lesson at a time**. Completed
  lessons are retained as history.
- **`latest_lesson_id`** always points to the newest lesson for that
  topic + student (ordered by `generated_at desc`), regardless of status.
  For a topic with subtopics it is the newest lesson in the topic **or any
  of its subtopics** (rolled up like `stats`), so a lesson made on a
  subtopic turns the parent card into "open lesson". Each subtopic keeps its
  own.
- **Clicking "create" when one already exists** should not happen — the UI
  already switches to "open lesson" once `latest_lesson_id` is present
  (the single-action contract, §7).
- **Defense in depth (current):** the UI is the only guard.
- **Defense in depth (future):** `POST /lessons/create` could become idempotent
  per topic — return the existing `active` lesson instead of inserting another
  (see §10). Not yet implemented.

---

## 7. UI rules

Exactly **one primary action per topic**, rendered on the active topic card.
Never show two buttons that both create lessons. Each subtopic row in the
active card has its own small action by the same rule: "open lesson" when it
has one, otherwise "create lesson" on that subtopic (teacher only).

| Button | Shown when | Action |
|--------|-----------|--------|
| **"צור שיעור"** (create lesson) | `lessons_total === 0` (teacher, topic unlocked) | `onCreateLesson(topic_id)` → opens `CreateLessonModal` |
| **"פתח שיעור"** (open lesson) | `lessons_total > 0` AND `latest_lesson_id` present | `onOpenLesson(latest_lesson_id)` → navigate to the lesson |
| **"צפה בשיעורים"** (view lessons) *(future)* | `lessons_total > 1` and a history list is wanted | navigate to a lesson list filtered by `topic_id` |
| Student, no lesson | "start" / "continue" status hint | `onCreateLesson` → dashboard fallback |

Navigation targets (role-aware, built by the page, never guessed):
- Teacher → `/teacher/students/:id/lessons/:lessonId`
- Student → `/student/lessons/:lessonId`

Post-action expectations:
- **After delete:** map refreshes immediately. If the last lesson is gone, the
  action flips from "פתח שיעור" back to "צור שיעור", `pct → 0`,
  `latest_lesson_id → null`.
- **After review (`next_level`/`next_topic`):** the lesson becomes `completed`,
  topic progress rises. `repeat` does **not** mark completed.

---

## 8. Edge cases

| # | Case | Expected behaviour |
|---|------|--------------------|
| 1 | Lesson without `topic_id` | counted globally, not per topic; does not set `latest_lesson_id` |
| 2 | Lesson without `course_id` | invisible to the map — **must be prevented at creation** |
| 3 | Brand-new student (zero activity) | Option B: lock everything, unlock only the first root topic (+ first child); per-request, never written to DB. Topics with a per-student lock override, and personal topics, are skipped and keep their own value |
| 4 | Delete the only lesson in a topic | `lessons_total → 0`, `pct → 0`, `latest_lesson_id → null`, button → "צור שיעור" |
| 5 | Multiple lessons in a topic | `latest_lesson_id` = newest; "פתח שיעור" opens it |
| 6 | Manual lock + unmet prerequisite | `locked = (override.is_locked ?? course_topics.is_locked) OR prerequisite_not_mastered` — either source locks; an unlock override cannot beat an unmet prerequisite |
| 6a | Per-student lock override | `student_topic_locks` row for (student, topic), when present, overrides `course_topics.is_locked` for that student only — other students in the same course are unaffected. Cleared via `is_locked: null`, reverting to the course default. |
| 7 | Per-student exam-date override | overrides `course.exam_date`; `effective_deadline = topic.target_date ?? exam` |
| 8 | Switching a student's active course | map must re-derive; requires invalidation (see §10) |
| 9 | Teacher without ownership of the student | `GET /learning-map` returns 404 |
| 10 | Delete a task that changed the ratio | `pct` / `status` recomputed; requires invalidation |
| 11 | Parent topic with children | lessons attach to a leaf (sub-topic), not the parent |
| 12 | Delete a lesson that has AI feedback | `teacher_ai_feedback.source_lesson_id` is nulled first, then the lesson is deleted (FK would otherwise block — fixed in `97238e1`) |
| 13 | `archived` lessons | currently counted by the map (no status filter) — see §10 for the robustness gap |

---

## 9. Implementation checklist

**Backend — source of truth for calculation:**
- `apps/api/src/routes/learning-map.ts` — `computeStatus`, `pct`, `locked` (merges `student_topic_locks` override with `course_topics.is_locked`), `latest_lesson_id`, Option B
- `apps/api/src/routes/lessons.ts` — create/delete/review; persist `topic_id` + `course_id`; mark `completed`; null `source_lesson_id` before delete
- `apps/api/src/routes/students.ts` — `PUT /:id/topic-lock`, the per-student lock override read/write
- `packages/types/src/database.ts` — `LearningMapTopic`, `TopicStats` (the type contract)

**Frontend — invalidation + UI:**
- `apps/web/src/app/(teacher)/teacher/students/[id]/page.tsx` — delete, add/remove course
- `apps/web/src/components/teacher/create-lesson-modal.tsx` — create
- `apps/web/src/components/teacher/lesson-review-modal.tsx` — review
- `apps/web/src/components/student/task-item.tsx` — tasks
- `apps/web/src/components/learning-map/learning-map-view.tsx` — single-action rule
- `apps/web/src/app/(teacher|student)/.../map/page.tsx` — role-aware `onOpenLesson`

---

## 10. Future fixes

Ordered by priority. None of these are required for current correctness except
where noted.

1. **Faster refresh after delete.** Invalidation already works; consider an
   optimistic update of the map (mirroring the lessons-list optimistic update)
   so the topic action flips instantly instead of after the refetch round-trip.

2. ~~**Invalidate `["learning-map"]` on add/remove student course.**~~
   **Done.** Both `addCourse` and `archiveCourse` in
   `app/(teacher)/teacher/students/[id]/page.tsx` now invalidate
   `["learning-map"]` in addition to `["students", id]`.

3. **Backend duplicate prevention.** Make `POST /lessons/create` idempotent per
   `(student_id, topic_id)` for `active` lessons — return the existing one
   instead of inserting a second. The UI already prevents this in the happy
   path; this closes the API-level hole (§6).

4. **AI lesson generation from a Learning Map topic.** ✅ *Done (Phase AI-1) —
   verified in production.*
   `POST /lessons/generate` accepts an optional `topic_id`. `generateLesson`
   now anchors every AI lesson to a course + topic via `resolveTopic`
   (`apps/api/src/services/ai/resolve-topic.ts`) and persists both columns, so
   AI lessons are visible on the map and count toward the topic. The prompt is
   also enriched with course/topic/prerequisite/study-material context.
   `resolveTopic` is a **starting-point picker**, not a mastery calculator — it
   relies on `is_locked` + "no completed lesson yet" and does NOT evaluate
   `prerequisite_topic_ids` mastery (that stays the sole job of `computeStatus`
   in `learning-map.ts`). An explicit `topic_id` always overrides it.
   *Remaining:* wire a Learning Map button to send `topic_id`, and confirm the
   trigger invalidates `["learning-map"]` on success (§4).

   **Production QA (commit `561733a`, Vercel Ready, CI green).** An explicit-
   `topic_id` generation was exercised end-to-end against production:
   - The generated lesson persisted the correct `course_id` + `topic_id`,
     `ai_generated = true`, `status = active`, and its title/content matched the
     selected topic.
   - The map reflected it: `latest_lesson_id` pointed to the new lesson,
     `lessons_total` increased, and the topic moved to `in_progress`.
   - Cleanup via `DELETE /lessons/:id` fully reverted the map —
     `latest_lesson_id → null`, `lessons_total` and `tasks_total` returned to
     their prior values, and the topic returned to `not_started`. No QA data
     remains.

   **Operational note — migration 011 schema drift (resolved).** During QA the
   call initially failed with a 500 because production was missing the
   pre-existing `teachers.teaching_style_summary` and
   `teachers.teaching_feedback_count` columns from migration
   `011_teacher_style_profile.sql` (read by `generateLesson`). This was a DB/code
   drift, **not** an AI-1 bug — the columns predate AI-1 and the query simply had
   never run in production before (no UI trigger existed). The fix was applying
   the existing idempotent `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` subset of
   migration 011; **no code or schema change was required**. (Anthropic API
   credit was also topped up so the Claude call could complete.) Lesson for
   future deploys: verify that all migrations through the deployed commit are
   actually applied in production before exercising a newly-reachable code path.

5. **Status filtering robustness (optional).** Decide whether `archived` lessons
   should count toward `lessons_total`. If not, add a status filter to the
   map's lesson query so archived lessons are excluded (§8 case 13).

6. **Unify list vs. map filters.** `GET /lessons` filters by `teacher_id`
   (no course); `GET /learning-map` filters by `course_id` (no teacher). Align
   the filtering contract so the two surfaces can never disagree on counts.
