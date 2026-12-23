import "server-only"

import { notFound, redirect } from "next/navigation"

import { codeLinks } from "@/lib/code/host"
import type { InterviewError, InterviewList, InterviewSession } from "@/lib/code/interviews"
import { getSignedInUser } from "@/lib/supabase/profile"
import { serverKey } from "@/lib/supabase/server-key"
import { createClient } from "@/lib/supabase/server"

export function interviewsEnabled() {
  return process.env.KRPEX_MOCK_INTERVIEWS === "1"
}

export type InterviewRpc = InterviewError | InterviewList | { id: string } | { version: number } |
  { deleted: true } | { session: InterviewSession; generate?: true }

export async function interviewRpc(
  action: string, id: string | null = null, data: Record<string, unknown> = {},
): Promise<InterviewRpc> {
  if (!interviewsEnabled()) return { error: "unavailable" }
  try {
    const supabase = await createClient()
    const key = serverKey()
    const response = await supabase.rpc("app_code_interview", {
      p_key: key, p_action: action, p_id: id, p_data: data,
    })
    // The existing limit counts generated questions. The final answer needs no AI call.
    const { data: result, error } = action === "turn" && !response.error && response.data?.error === "turn_limit"
      ? await supabase.rpc("app_code_interview_final_answer", {
          p_key: key, p_id: id, p_request: data.request, p_answer: data.answer,
        })
      : response
    if (error) {
      console.error("Interview database request failed:", action, error.code)
      return { error: "unavailable" }
    }
    return result as InterviewRpc
  } catch {
    return { error: "unavailable" }
  }
}

export async function requireInterviewSignIn(path: string) {
  if (!interviewsEnabled()) notFound()
  const [user, links] = await Promise.all([getSignedInUser(), codeLinks()])
  if (!user) redirect(links.main(`/login?next=${encodeURIComponent(path)}`))
  return links
}
