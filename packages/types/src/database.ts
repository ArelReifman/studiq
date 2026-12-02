// ─── Core Auth ───────────────────────────────────────────────────────────────

export type UserRole = "teacher" | "student";

export interface Profile {
  id: string;
  role: UserRole;
  full_name: string;
  email: string;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface Teacher {
  id: string;
  bio: string | null;
  subjects: string[];
}

export interface Student {
  id: string;
  teacher_id: string;
  onboarded_at: string | null;
  grade_level: string | null;
  notes: string | null;
  /** Long-form static background written by the teacher (e.g. learning needs, family context). */
  background_note: string | null;
}

/** One observation the teacher recorded about a student — append-only log. */
export interface StudentInsight {
  id: string;
  student_id: string;
  teacher_id: string;
  content: string;
  created_at: string;
}

// ─── Topics ──────────────────────────────────────────────────────────────────

export type TopicSource = "initial_choice" | "ai_inferred" | "teacher_added";

export interface StudentTopic {
  id: string;
  student_id: string;
  topic: string;
  source: TopicSource;
  weight: number;
  created_at: string;
}

// ─── Courses ─────────────────────────────────────────────────────────────────

export interface Course {
  id: string;
  teacher_id: string;
  name: string;
  description: string | null;
  /** ISO timestamp of the course exam, or null if not yet set. */
  exam_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface CourseTopic {
  id: string;
  course_id: string;
  name: string;
  description: string | null;
  is_shared: boolean;
  prerequisite_topic_ids: string[];
  order_index: number;
  parent_topic_id: string | null;
  is_locked: boolean;
  /** ISO date (YYYY-MM-DD) by which this topic should be mastered, or null
   *  to fall back to the course's exam_date. */
  target_date: string | null;
  created_at: string;
}

export interface CourseTopicWithChildren extends CourseTopic {
  children: CourseTopic[];
}

export interface CourseWithTopics extends Course {
  topics: CourseTopic[];
}

export interface CourseWithTree extends Course {
  topics: CourseTopicWithChildren[];
}

// ─── Lessons ─────────────────────────────────────────────────────────────────

export type LessonStatus = "active" | "completed" | "archived";
export type LessonLevel = "base" | "medium" | "exam";

export interface LessonSession {
  id: string;
  student_id: string;
  teacher_id: string;
  title: string;
  description: string | null;
  ai_generated: boolean;
  status: LessonStatus;
  generated_at: string;
  completed_at: string | null;
  ai_generation_context: Record<string, unknown> | null;
  material_url: string | null;
  material_name: string | null;
  student_solution_url: string | null;
  student_solution_name: string | null;
  student_reflection: string | null;
  // Teacher review (optional — null until teacher has reviewed the submission)
  teacher_review_note: string | null;
  teacher_decision: TeacherDecision | null;
  teacher_reviewed_at: string | null;
  course_id: string | null;
  topic_id: string | null;
  lesson_level: LessonLevel | null;
}

/** Teacher's verdict after inspecting a student's submitted solution. */
export type TeacherDecision = "repeat" | "next_level" | "next_topic";

// ─── Homework & Todos ─────────────────────────────────────────────────────────

export type TaskStatus = "pending" | "completed" | "failed";

export interface HomeworkItem {
  id: string;
  lesson_id: string;
  student_id: string;
  title: string;
  description: string | null;
  order_index: number;
  status: TaskStatus;
  file_url: string | null;
  file_name: string | null;
  marked_at: string | null;
  created_at: string;
}

export interface TodoItem {
  id: string;
  lesson_id: string;
  student_id: string;
  title: string;
  description: string | null;
  order_index: number;
  status: TaskStatus;
  marked_at: string | null;
  created_at: string;
}

// ─── Difficulty Reports ───────────────────────────────────────────────────────

export type DifficultySource = "homework" | "todo" | "manual";

export interface DifficultyReport {
  id: string;
  student_id: string;
  teacher_id: string;
  source_type: DifficultySource;
  source_id: string;
  topic_tags: string[];
  description: string | null;
  reviewed: boolean;
  teacher_note: string | null;
  created_at: string;
}

// ─── AI Profile ───────────────────────────────────────────────────────────────

export type LearningStyle =
  | "visual"
  | "step_by_step"
  | "example_first"
  | "theory_first"
  | "unknown";

export interface StudentAiProfile {
  id: string;
  student_id: string;
  strong_topics: string[];
  weak_topics: string[];
  learning_style: LearningStyle;
  avg_completion_rate: number;
  total_lessons: number;
  total_homework: number;
  total_failures: number;
  ai_summary: string | null;
  teacher_feedback_summary: string | null;
  next_session_briefing: string | null;
  updated_at: string;
}

// ─── Teacher AI Feedback ──────────────────────────────────────────────────────

export type FeedbackType =
  | "lesson_quality"
  | "difficulty_level"
  | "topic_relevance"
  | "general";

export type FeedbackSentiment = "positive" | "negative" | "neutral";

export interface TeacherAiFeedback {
  id: string;
  teacher_id: string;
  student_id: string;
  feedback_type: FeedbackType;
  sentiment: FeedbackSentiment | null;
  content: string;
  source_lesson_id: string | null;
  incorporated: boolean;
  created_at: string;
}

// ─── Reports ──────────────────────────────────────────────────────────────────

export interface StudentReport {
  id: string;
  student_id: string;
  teacher_id: string;
  period_start: string;
  period_end: string;
  summary: string | null;
  completion_rate: number | null;
  difficulty_count: number | null;
  // Teacher-only — grounded in private signals (teacher review notes,
  // student reflections). Never render this to a student.
  // improve/maintain are optional because rows generated before this shape
  // existed carry the legacy {focus_topics, notes} JSON instead — always
  // guard with `?.` when reading them.
  ai_recommendations: {
    improve?: string[];
    maintain?: string[];
    suggested_difficulty: "easier" | "same" | "harder";
  } | null;
  // Student-safe — topic names only, derived from the learning-map snapshot
  // (no LLM, no private notes). This is what the student page renders.
  student_recommendations: {
    improve: string[];
    maintain: string[];
  } | null;
  generated_at: string;
}

// ─── Joined / View types ──────────────────────────────────────────────────────

export interface StudentWithProfile extends Student {
  profile: Profile;
  ai_profile: StudentAiProfile | null;
}

export interface LessonWithItems extends LessonSession {
  homework_items: HomeworkItem[];
  todo_items: TodoItem[];
}

// ─── Learning Map ─────────────────────────────────────────────────────────────

export type TopicStatus = "mastered" | "in_progress" | "struggling" | "not_started";

export interface TopicStats {
  lessons_total: number;
  lessons_completed: number;
  tasks_total: number;
  tasks_completed: number;
  tasks_failed: number;
  pct: number; // 0..100
  status: TopicStatus;
}

export interface LearningMapTopic {
  id: string;
  /** Display name: the student's custom name when the teacher set one. */
  name: string;
  /** Teacher view only: true for a topic that exists only for this student. */
  is_personal?: boolean;
  /** Teacher view only: the course name when `name` is a custom name, else null. */
  original_name?: string | null;
  description: string | null;
  order_index: number;
  parent_topic_id: string | null;
  is_shared: boolean;
  prerequisite_topic_ids: string[];
  locked: boolean; // prerequisites not yet mastered
  /** Effective deadline for this topic (topic.target_date ?? course.exam_date),
   *  or null if neither is set. ISO YYYY-MM-DD. */
  effective_deadline: string | null;
  /** Most-recent lesson for this topic + student, or null if none exist.
   *  Lets the Learning Map switch the topic action between "create lesson"
   *  (none) and "open lesson" (navigate to this id). */
  latest_lesson_id: string | null;
  stats: TopicStats;
  children: LearningMapTopic[];
}

export interface LearningMap {
  course_id: string;
  course_name: string;
  /** ISO timestamp of the course exam, or null if the teacher hasn't set one. */
  exam_date: string | null;
  student_id: string;
  topics: LearningMapTopic[]; // top-level (parent_topic_id = null)
  overall: {
    total_topics: number;
    mastered: number;
    in_progress: number;
    struggling: number;
    overall_pct: number;
  };
  /** Teacher view only: this student has a custom topic order in this course. */
  has_custom_order?: boolean;
  /**
   * Teacher view only: course topics the teacher removed from this student's
   * map (migration 036), so they can be restored. A subtopic hidden only
   * through its removed parent isn't listed; restoring the parent brings it
   * back. Never sent to the student.
   */
  hidden_topics?: { id: string; name: string }[];
}

export type LearningResourceVisibility = "teacher_only" | "student_visible";

export interface LearningResource {
  id: string;
  teacher_id: string;
  course_id: string;
  topic_id: string | null;
  student_id: string | null;
  title: string;
  description: string | null;
  file_name: string;
  file_url: string;
  storage_path: string;
  file_type: string;
  file_size_bytes: number | null;
  visibility: LearningResourceVisibility;
  created_at: string;
  updated_at: string;
}
