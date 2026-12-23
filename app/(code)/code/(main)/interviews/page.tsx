import type { Metadata } from "next"

import { InterviewLobby } from "@/components/code/interview-lobby"
import { interviewRpc, requireInterviewSignIn } from "@/lib/code/interview-server"
import { interviewError } from "@/lib/code/interviews"
import { problemBySlug } from "@/lib/code/problems"

export const metadata: Metadata = { title: "Mock interviews", robots: { index: false, follow: false } }

export default async function InterviewPage() {
  const links = await requireInterviewSignIn("/code/interviews")
  const result = await interviewRpc("list")
  if (!("items" in result)) {
    const error = "error" in result ? result.error : "unavailable"
    return (
      <main className="mx-auto max-w-3xl px-4 py-12">
        <h1 className="text-3xl font-semibold">Mock interviews</h1>
        <p className="mt-4 text-muted-foreground">{interviewError(error)}</p>
        {error === "access" && <a className="mt-4 inline-block underline" href={links.main("/beta?from=%2Fcode%2Finterviews")}>View beta access</a>}
      </main>
    )
  }

  return <InterviewLobby usedToday={result.used_today} items={result.items.map((item) => ({
    ...item, title: problemBySlug(item.problem)?.title ?? "Coding interview", href: links.code(`/interviews/${item.id}`),
  }))} startHref={links.code("/interviews/")} />
}
