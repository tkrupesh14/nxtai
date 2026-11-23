/**
 * Closed beta emails that get approved testers started (B.7, migration 049): the welcome with three first
 * missions, and up to two reminders for testers who haven't been back. Subject, plain text and HTML in the style
 * of the notification emails. Sent through SES as automatic campaigns, so they carry the campaign open image,
 * click tracking and unsubscribe link. Pure: the caller passes how to wrap links (signed click URLs on the server).
 */
import { LEGAL } from "@/lib/legal"

export type BetaStep = "welcome" | "nudge1" | "nudge2"
export type Missions = { course: boolean; lesson: boolean; problem: boolean }
export type BetaMail = { subject: string; text: string; html: string; unsubscribeUrl: string; oneClickUrl: string }

const SITE = "https://krpex.in"
const FONT = "'Geist','Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
const DAY = 86_400_000

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")

/** "Asha" from "  asha   rao ", or "" when there is no usable name. */
export function firstName(name: string) {
  const w = name.replace(/[\r\n\t]+/g, " ").trim().split(/\s+/)[0] ?? ""
  if (!/^\p{L}[\p{L}'.-]{0,39}$/u.test(w)) return ""
  return w.charAt(0).toLocaleUpperCase("en-IN") + w.slice(1)
}

export function missionList(site = SITE) {
  return [
    { key: "course", title: "Build your first course", hint: "Tell Krpex what you want to learn. Your course is ready in about a minute.", url: `${site}/onboarding` },
    { key: "lesson", title: "Finish a lesson and its quiz", hint: "Stuck on a line? Ask your AI professor about it.", url: `${site}/learn` },
    { key: "problem", title: "Solve one coding problem", hint: "Python or JavaScript, with hints from the AI coach.", url: site.replace("://", "://code.") + "/problems" },
  ] as const
}

/** "15 December" in India time. */
const longDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "long", timeZone: "Asia/Kolkata" })

export function renderBetaNudge({
  step,
  name,
  missions,
  proUntil,
  token,
  trackLink = (u) => u,
  now = Date.now(),
  site = SITE,
}: {
  step: BetaStep
  name: string
  missions: Missions
  proUntil: string | null
  /** Per-recipient send token (open image, unsubscribe); null for a preview. */
  token: string | null
  /** Wraps a link for click tracking. */
  trackLink?: (url: string) => string
  now?: number
  site?: string
}): BetaMail {
  const first = firstName(name)
  const hello = first ? `Hi ${first},` : "Hi,"
  const list = missionList(site)
  const next = list.find((m) => !missions[m.key]) ?? list[0]
  const daysLeft = proUntil ? Math.max(1, Math.ceil((Date.parse(proUntil) - now) / DAY)) : null
  const pro = proUntil ? `, with Pro free until ${longDate(proUntil)}` : ""

  let subject: string
  let paras: string[]
  let after: string[] = []
  let button: string
  if (step === "welcome") {
    subject = "You're in: welcome to the Krpex beta"
    paras = [`You're in! Krpex courses, Krpex Code and Krpex Community are now open to you${pro}.`, "Start with these three missions. Each takes about 10 minutes:"]
    button = `Start mission 1 →`
    after = ["Something broken or confusing? Tap Feedback on any page, or just reply to this email. Every report helps."]
  } else if (step === "nudge1") {
    subject = daysLeft ? `Your free Pro is waiting: ${daysLeft} ${daysLeft === 1 ? "day" : "days"} left` : "Your Krpex beta missions are waiting"
    paras = ["Your Krpex beta is ready when you are. Here's where you are:"]
    button = `${next.title} →`
    after = ["Ten minutes is enough for the next one. And if anything gets in the way, reply and tell us. We read every reply."]
  } else {
    subject = first ? `Quick question, ${first}` : "Quick question about Krpex"
    paras = [
      "You joined the Krpex beta, but it looks like it hasn't clicked yet. That's useful for us to know too.",
      "What got in the way? Just reply with one line, like \"no time\", \"didn't know where to start\" or \"not what I expected\". We read every reply, and it shapes what we fix next.",
      "If you'd like to give it another go, here's where you are:",
    ]
    button = `${next.title} →`
  }

  const mark = (done: boolean, i: number) => (step === "welcome" ? `${i + 1}.` : done ? "✓" : "○")
  const unsubscribeUrl = `${site}/email/unsubscribe${token ? `?t=${token}` : ""}`
  const oneClickUrl = `${site}/api/email/u${token ? `?t=${token}` : ""}`
  const address = [LEGAL.operator, LEGAL.address].filter(Boolean).join(", ")
  const preview = step === "welcome" ? "Three missions to start, about 10 minutes each." : step === "nudge1" ? "Here's where you are, and the next step." : "One line is enough."

  const text = [
    hello,
    "",
    ...paras.flatMap((p) => [p, ""]),
    ...list.flatMap((m, i) => [`${mark(missions[m.key], i)} ${m.title}${step !== "welcome" && missions[m.key] ? " (done)" : ""}`, `  ${m.hint}`, `  ${m.url}`, ""]),
    ...after.flatMap((p) => [p, ""]),
    "The Krpex team",
    "",
    "—",
    "You get this because you joined the Krpex beta.",
    `Unsubscribe: ${unsubscribeUrl}`,
    ...(address ? [address] : []),
  ].join("\n")

  const p = (s: string) => `<p class="body" style="margin:0 0 14px;font-family:${FONT};font-size:15px;line-height:1.6;color:#3f3f46;">${esc(s)}</p>`
  const rows = list
    .map((m, i) => {
      const done = step !== "welcome" && missions[m.key]
      const badge = done
        ? `<td width="30" valign="top" style="padding-top:1px;"><div style="width:24px;height:24px;border-radius:12px;background:#16a34a;color:#fff;font-family:${FONT};font-size:13px;font-weight:700;line-height:24px;text-align:center;">&#10003;</div></td>`
        : `<td width="30" valign="top" style="padding-top:1px;"><div class="chip" style="width:24px;height:24px;border-radius:12px;background:#eff4ff;color:#2563eb;font-family:${FONT};font-size:13px;font-weight:700;line-height:24px;text-align:center;">${i + 1}</div></td>`
      return `<tr><td style="padding:12px 0;border-top:1px solid #e7e7ec;" class="rule"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${badge}
<td style="padding-left:10px;"><a href="${esc(trackLink(m.url))}" target="_blank" class="strong" style="font-family:${FONT};font-size:15px;font-weight:600;color:#18181b;text-decoration:${done ? "line-through" : "none"};">${esc(m.title)}</a>
<p class="muted" style="margin:3px 0 0;font-family:${FONT};font-size:13px;line-height:1.5;color:#71717a;">${esc(done ? "Done" : m.hint)}</p></td></tr></table></td></tr>`
    })
    .join("\n")

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${esc(subject)}</title>
<style>
  body { margin:0; padding:0; }
  a { color:#2563eb; }
  @media (max-width:600px) { .card-pad { padding:28px 22px !important; } }
  @media (prefers-color-scheme: dark) {
    .bg { background:#09090b !important; }
    .card { background:#141417 !important; border-color:#27272a !important; }
    .strong, .brand { color:#fafafa !important; }
    .body { color:#d4d4d8 !important; }
    .muted { color:#a1a1aa !important; }
    .rule { border-color:#27272a !important; }
    .chip { background:#172554 !important; color:#93c5fd !important; }
  }
</style>
</head>
<body class="bg" style="margin:0;padding:0;background:#f5f6f8;-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preview)}&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg" style="background:#f5f6f8;">
<tr><td align="center" style="padding:36px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
<tr><td style="padding:0 4px 20px;">
  <a href="${site}" target="_blank" style="text-decoration:none;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
    <td width="26" height="26" bgcolor="#2563eb" style="width:26px;height:26px;border-radius:7px;background:#2563eb;background-image:linear-gradient(135deg,#3b82f6,#1d4ed8);font-size:0;line-height:0;">&nbsp;</td>
    <td class="brand" style="padding-left:10px;font-family:${FONT};font-size:19px;font-weight:600;letter-spacing:-.02em;color:#18181b;">Krpex</td>
  </tr></table></a>
</td></tr>
<tr><td class="card" style="background:#ffffff;border:1px solid #e7e7ec;border-radius:16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="card-pad" style="padding:32px 36px;">
    ${p(hello)}
    ${paras.map(p).join("\n    ")}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${rows}
    </table>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 18px;"><tr>
      <td style="border-radius:10px;background:#2563eb;"><a href="${esc(trackLink(next.url))}" target="_blank" style="display:inline-block;padding:11px 20px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">${esc(button)}</a></td>
    </tr></table>
    ${after.map(p).join("\n    ")}
    <p class="body" style="margin:0;font-family:${FONT};font-size:15px;line-height:1.6;color:#3f3f46;">The Krpex team</p>
  </td></tr></table>
</td></tr>
<tr><td style="padding:20px 4px 0;">
  <p class="muted" style="margin:0;font-family:${FONT};font-size:12px;line-height:1.6;color:#71717a;">You get this because you joined the Krpex beta.
  <a href="${esc(unsubscribeUrl)}" target="_blank" style="color:#71717a;">Unsubscribe</a>${address ? `<br>${esc(address)}` : ""}</p>
  ${token ? `<img src="${site}/api/email/o/${esc(token)}" width="1" height="1" alt="" style="width:1px;height:1px;border:0;">` : ""}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`

  return { subject, text, html, unsubscribeUrl, oneClickUrl }
}
