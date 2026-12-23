import { notFound } from "next/navigation"

import { InterviewRoom } from "@/components/code/interview-room"
import { requireInterviewSignIn } from "@/lib/code/interview-server"
import { interviewError } from "@/lib/code/interviews"
import { problemBySlug } from "@/lib/code/problems"

import { loadInterview } from "../actions"

export { metadata } from "../page"

export default async function InterviewSessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const links = await requireInterviewSignIn(`/code/interviews/${id}`)
  const result = await loadInterview(id)
  if ("error" in result) {
    if (result.error !== "unavailable") notFound()
    return <main className="mx-auto max-w-3xl px-4 py-12"><p>{interviewError(result.error)}</p></main>
  }
  const problem = problemBySlug(result.session.problem)
  if (!problem) notFound()
  const { title, statement, fn, params: inputs, difficulty, tests, samples, unordered } = problem
  return (
    <InterviewRoom
      key={id}
      initial={result.session}
      problem={{ title, statement, fn, params: inputs, difficulty, samples: tests.slice(0, samples), unordered }}
      backHref={links.code("/interviews")}
    />
  )
}
