import type { CodeLanguage, HarnessCase } from "@/lib/code/harness"

export const INTERVIEW_OPENING = "Walk me through what the problem is asking. What would you clarify before you start coding?"
export const INTERVIEW_FOLLOW_UPS = 8
export const INTERVIEW_ANSWERS = INTERVIEW_FOLLOW_UPS + 1
export const INTERVIEW_CODE_LIMIT = 8000
export const INTERVIEW_ANSWER_LIMIT = 2000

export const INTERVIEW_RUBRIC = {
  understanding: "Problem understanding",
  approach: "Approach",
  implementation: "Implementation",
  testing: "Testing",
  complexity: "Complexity",
} as const

export type InterviewReport = {
  rubric: Record<keyof typeof INTERVIEW_RUBRIC, { feedback: string; quote: string | null }>
  nextSteps: [string, string]
}

export type InterviewTurn = { id: string; answer: string; question: string | null; fallback: string }

export type InterviewSession = {
  id: string
  problem: string
  language: CodeLanguage
  started_at: string
  deadline: string
  ended_at: string | null
  server_time: string
  code: string
  code_version: number
  sample_passed: number | null
  turns: InterviewTurn[]
  report: InterviewReport | null
  report_state: "idle" | "pending" | "failed" | "ready"
  report_tries: number
}

export type InterviewProblem = {
  title: string
  statement: string
  fn: string
  params: string[]
  difficulty: "easy" | "medium" | "hard"
  samples: HarnessCase[]
  unordered?: boolean
}

export type InterviewList = {
  used_today: boolean
  items: (Pick<InterviewSession, "id" | "problem" | "language" | "started_at" | "report_state"> & { active: boolean })[]
}

export type InterviewDraft = { version: number; code: string; passed: number | null }
export type InterviewError = { error: string }

export const INTERVIEW_ERRORS: Record<string, string> = {
  access: "Mock interviews are available to approved beta testers.",
  active: "The interview is still in progress.",
  closed: "The interview time has ended.",
  conflict: "Your draft changed in another tab. Reopen the interview to load the latest saved draft.",
  daily_limit: "You've used today's interview. You can start another after midnight IST.",
  invalid: "Some of the interview details were invalid. Check your input and try again.",
  missing: "This interview is unavailable.",
  pilot_limit: "Today's beta interview slots are full. Try again after midnight IST.",
  turn_limit: "You’ve answered all interview questions. You can keep working on your code.",
  turn_pending: "The interviewer is still answering your last message.",
  unavailable: "The interview service is temporarily unavailable. Try again in a moment.",
}

export const interviewError = (code: string) => INTERVIEW_ERRORS[code] ?? INTERVIEW_ERRORS.unavailable

export function interviewQuestion(value: string): string | null {
  const question = value.trim()
  if (!question.endsWith("?") || question.length < 8 || question.length > 350 || question.split("?").length !== 2 ||
      /[\r\n<>`]|\b(?:you should|you could use|try using|the solution is)\b/i.test(question)) return null
  return question
}

type ReportEvidence = { feedback: string; source: "code" | "answer" | "none"; quote: string }
const NO_EVIDENCE = { feedback: "There wasn't enough evidence to assess this part of the interview.", quote: null }

export function groundInterviewReport(
  rubric: Record<keyof typeof INTERVIEW_RUBRIC, ReportEvidence>,
  nextSteps: [string, string],
  code: string,
  answers: string[],
): InterviewReport {
  function grounded(entry: ReportEvidence) {
    const quote = entry.quote.trim()
    const feedback = entry.feedback.trim().slice(0, 400)
    const sources = entry.source === "code" ? [code] : entry.source === "answer" ? answers : []
    return feedback && quote && quote.length <= 200 && sources.some((source) => source.includes(quote))
      ? { feedback, quote }
      : NO_EVIDENCE
  }
  return {
    rubric: {
      understanding: grounded(rubric.understanding),
      approach: grounded(rubric.approach),
      implementation: grounded(rubric.implementation),
      testing: grounded(rubric.testing),
      complexity: grounded(rubric.complexity),
    },
    nextSteps,
  }
}

export const EMPTY_INTERVIEW_REPORT: InterviewReport = {
  rubric: {
    understanding: NO_EVIDENCE, approach: NO_EVIDENCE, implementation: NO_EVIDENCE,
    testing: NO_EVIDENCE, complexity: NO_EVIDENCE,
  },
  nextSteps: ["Restate the inputs and expected output before writing code.", "Walk through a small example and one edge case aloud."],
}
