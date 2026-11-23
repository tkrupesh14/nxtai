import "server-only"

import { createClient } from "@supabase/supabase-js"

import { renderBetaNudge, type BetaStep, type Missions } from "@/lib/email/beta-nudge"
import { trackedLink } from "@/lib/email/campaign-links"
import { sendCampaignMail, sesConfigured } from "@/lib/email/ses"
import { logError } from "@/lib/error-log"
import { serverKey } from "@/lib/supabase/server-key"

type Due = { user_id: string; step: BetaStep; email: string; name: string; missions: Missions; pro_until: string | null }

let running = false

/**
 * One pass: the beta welcome and reminder emails that are due (migration 049 decides who and which), sent through
 * SES as the automatic campaigns, so /admin/email tracks them. Returns how many were sent. Never logs addresses.
 */
export async function sendBetaNudges(): Promise<number> {
  if (running || !sesConfigured()) return 0
  running = true
  let sent = 0
  try {
    const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data, error } = await supabase.rpc("app_beta_nudges_due", { p_key: serverKey(), p_limit: 20 })
    if (error) throw new Error(`due: ${error.message}`)
    for (const d of (data ?? []) as Due[]) {
      const { data: send, error: startError } = await supabase.rpc("app_beta_nudge_start", { p_key: serverKey(), p_user: d.user_id, p_step: d.step })
      if (startError) throw new Error(`start: ${startError.message}`)
      if (!send) continue // paused, or already sent
      const { id, token } = send as { id: number; token: string }

      let messageId: string | null = null
      let failure: string | null = null
      try {
        const mail = renderBetaNudge({ step: d.step, name: d.name, missions: d.missions, proUntil: d.pro_until, token, trackLink: (u) => trackedLink(token, u) })
        messageId = await sendCampaignMail({ to: d.email, fromName: "Krpex", ...mail })
      } catch (e) {
        failure = (e instanceof Error ? e.message : String(e)).replace(/\S+@\S+/g, "<address>").slice(0, 300)
      }
      const { error: markError } = await supabase.rpc("app_email_sent", { p_key: serverKey(), p_id: id, p_message_id: messageId ?? "", p_error: failure })
      if (markError) logError("server", `beta email mark failed: ${markError.message}`, "beta-nudges")
      if (failure) {
        logError("server", `beta email failed: ${failure}`, "beta-nudges") // tried again on a later pass, 3 times at most
        continue
      }
      const { error: doneError } = await supabase.rpc("app_beta_nudge_sent", { p_key: serverKey(), p_user: d.user_id, p_step: d.step })
      if (doneError) logError("server", `beta email done failed: ${doneError.message}`, "beta-nudges")
      sent++
    }
  } catch (e) {
    logError("server", `beta emails: ${e instanceof Error ? e.message : e}`, "beta-nudges")
  } finally {
    running = false
  }
  return sent
}
