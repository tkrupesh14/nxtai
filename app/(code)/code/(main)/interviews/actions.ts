"use server"

import { revalidatePath } from "next/cache"

import { evaluateInterview, interviewFollowUp } from "@/lib/ai/llm"
import { interviewRpc } from "@/lib/code/interview-server"
import {
  EMPTY_INTERVIEW_REPORT, INTERVIEW_ANSWER_LIMIT, INTERVIEW_CODE_LIMIT, INTERVIEW_OPENING,
  type InterviewDraft, type InterviewError, type InterviewSession,
} from "@/lib/code/interviews"
import { starterCode, type CodeLanguage } from "@/lib/code/harness"
import { problemBySlug } from "@/lib/code/problems"

type SessionResult = InterviewError | { session: InterviewSession }
const INVALID = { error: "invalid" }
const UNAVAILABLE = { error: "unavailable" }
const uuid = (value: string) => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)

export async function startInterview(request: string, difficulty: string, language: CodeLanguage, repeat = false) {
  if (!uuid(request) || (difficulty !== "easy" && difficulty !== "medium") || (language !== "python" && language !== "javascript")) {
    return INVALID
  }
  const result = await interviewRpc("start", null, { request, difficulty, language, repeat: repeat === true })
  return "id" in result || "error" in result ? result : UNAVAILABLE
}

export async function loadInterview(id: string): Promise<SessionResult> {
  if (!uuid(id)) return INVALID
  const result = await interviewRpc("get", id)
  return "session" in result || "error" in result ? result : UNAVAILABLE
}

export async function saveInterview(id: string, draft: InterviewDraft) {
  if (!uuid(id) || !Number.isSafeInteger(draft?.version) || draft.version < 0 ||
    typeof draft.code !== "string" || draft.code.length > INTERVIEW_CODE_LIMIT ||
    (draft.passed !== null && (!Number.isInteger(draft.passed) || draft.passed < 0 || draft.passed > 20))) {
    return INVALID
  }
  const result = await interviewRpc("save", id, draft)
  return "version" in result || "error" in result ? result : UNAVAILABLE
}

export async function deleteInterview(id: string) {
  if (!uuid(id)) return INVALID
  const result = await interviewRpc("delete", id)
  if ("deleted" in result) revalidatePath("/code/interviews")
  return "deleted" in result || "error" in result ? result : UNAVAILABLE
}

function interviewContext(session: InterviewSession) {
  const problem = problemBySlug(session.problem)
  if (!problem) return null
  const { title, statement, fn, params, samples } = problem
  const code = session.code.trim() === starterCode(fn, params, session.language).trim() ? "" : session.code
  return {
    problem: { title, statement },
    language: session.language,
    code,
    transcript: session.turns.map((turn, index) => ({
      question: index === 0 ? INTERVIEW_OPENING : session.turns[index - 1].question ?? session.turns[index - 1].fallback,
      answer: turn.answer,
    })),
    examples: session.sample_passed !== null && session.sample_passed <= samples
      ? { passed: session.sample_passed, total: samples }
      : null,
  }
}

export async function sendInterviewAnswer(id: string, request: string, answer: string): Promise<SessionResult> {
  if (!uuid(id) || !uuid(request) || typeof answer !== "string" || !answer.trim() ||
    answer.length > INTERVIEW_ANSWER_LIMIT) return INVALID

  const result = await interviewRpc("turn", id, { request, answer: answer.trim() })
  if ("error" in result) return result
  if (!("session" in result)) return UNAVAILABLE
  if (!result.generate) return { session: result.session }

  let question: string | null = null
  const context = interviewContext(result.session)
  const turn = result.session.turns.at(-1)
  if (context && turn) {
    try {
      question = await interviewFollowUp(context, turn.fallback)
    } catch {
      // The database has a scripted question ready for this turn.
    }
  }
  const saved = await interviewRpc("reply", id, { request, question })
  return "session" in saved || "error" in saved ? saved : UNAVAILABLE
}

export async function finishInterview(id: string, request: string, version: number | null, retry = false): Promise<SessionResult> {
  if (!uuid(id) || !uuid(request) || (version !== null && (!Number.isSafeInteger(version) || version < 0))) return INVALID

  const result = await interviewRpc("finish", id, { request, version, retry: retry === true })
  if ("error" in result) return result
  if (!("session" in result)) return UNAVAILABLE
  if (!result.generate) return { session: result.session }

  let report = null
  const context = interviewContext(result.session)
  if (context) {
    try {
      report = context.code.trim() || context.transcript.length ? await evaluateInterview(context) : EMPTY_INTERVIEW_REPORT
    } catch {
      console.warn("Mock interview report generation failed")
    }
  }
  const saved = await interviewRpc("report", id, { request, report })
  return "session" in saved || "error" in saved ? saved : UNAVAILABLE
}
