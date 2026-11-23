// Closed beta emails (migration 049): the welcome after approval, then up to two reminders for testers who
// haven't been back, sent as automatic campaigns (tracked in /admin/email, shown per tester in /admin/beta), only
// in the sending hours, never to people who unsubscribed or turned emails off.
import { beforeEach, describe, expect, it } from "vitest"

import { createTestDb, errorOf, SERVER_KEY, USER_A, USER_ADMIN, type TestDb } from "../support/db"

let t: TestDb
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (sql: string, args: unknown[] = []) => (await t.one<{ r: any }>(`select ${sql} as r`, args))!.r
const due = async () => {
  await t.asAnon()
  return (await call(`public.app_beta_nudges_due($1, 20)`, [SERVER_KEY])) as { user_id: string; step: string; email: string; missions: Record<string, boolean>; pro_until: string | null; name: string }[]
}
const start = async (step: string) => {
  await t.asAnon()
  return (await call(`public.app_beta_nudge_start($1, $2, $3)`, [SERVER_KEY, USER_A, step])) as { id: number; token: string } | null
}
/** What the job does for one email: record it, "send" it, report back. */
const deliver = async (step: string, error: string | null = null) => {
  const s = await start(step)
  if (!s) return null
  await call(`public.app_email_sent($1, $2, $3, $4)`, [SERVER_KEY, s.id, error ? "" : `msg-${step}`, error])
  if (!error) await call(`public.app_beta_nudge_sent($1, $2, $3)`, [SERVER_KEY, USER_A, step])
  return s
}
/** Moves the tester's history back in time. */
const ago = async (col: "decided_at" | "welcome_sent_at" | "last_nudge_at", days: number) => {
  await t.asOwner()
  await t.query(`update private.beta_testers set ${col} = now() - make_interval(days => $1) where user_id = $2`, [days, USER_A])
}
const campaign = async (slug: string) => {
  await t.asOwner()
  return (await t.one<{ id: string; status: string }>(`select id, status from private.email_campaigns where slug = $1`, [slug]))!
}

beforeEach(async () => {
  t = await createTestDb()
  await t.addUser(USER_ADMIN, "admin@example.com")
  await t.query(`insert into private.admins (user_id) values ($1)`, [USER_ADMIN])
  await t.addUser(USER_A, "Asha@Example.com")
  await t.query(`update private.admin_settings set beta_closed = true, email_send_from = null, email_send_to = null`)
  await t.asUser(USER_A)
  await call(`public.beta_apply('Asha Rao', 'college', 'Python', 'android', '', true)`)
  await t.asUser(USER_ADMIN)
  await call(`public.admin_beta_decide($1, 'approved', '', 30)`, [USER_A])
})

describe("beta emails", () => {
  it("welcomes a tester a minute after approval, as a tracked automatic campaign", async () => {
    expect(await due()).toEqual([]) // not yet a minute
    await t.asOwner()
    await t.query(`update private.beta_testers set decided_at = now() - interval '2 minutes'`)
    const [w] = await due()
    expect(w).toMatchObject({ user_id: USER_A, step: "welcome", email: "asha@example.com", name: "Asha Rao", missions: { course: false, lesson: false, problem: false } })
    expect(Date.parse(w.pro_until!)).toBeGreaterThan(Date.now() + 29 * 86_400_000)
    const s = await deliver("welcome")
    expect(s?.token).toMatch(/^[0-9a-f]{32}$/)
    expect(await due()).toEqual([])
    expect(await start("welcome")).toBeNull() // never twice

    await t.asOwner()
    expect(await t.query(`select emailed_at is not null as emailed, read_at is null as unread from public.notifications where kind = 'beta_approved'`)).toEqual([
      { emailed: true, unread: true },
    ])
    // Campaign claiming leaves automatic campaigns alone (and doesn't mark them finished).
    await t.asAnon()
    expect(await call(`public.app_email_claim($1, 20)`, [SERVER_KEY])).toEqual([])
    expect((await campaign("beta-welcome")).status).toBe("sending")

    // Tracking and the admin views.
    await call(`public.app_email_track($1, $2, 'click')`, [SERVER_KEY, s!.token])
    await t.asOwner()
    await t.query(`insert into private.page_views (user_id, site, path, started_at, seconds) values ($1, 'main', '/learn', now() + interval '1 second', 5)`, [USER_A])
    await t.asUser(USER_ADMIN)
    const o = await call(`public.admin_email_overview()`)
    const auto = o.campaigns.filter((c: { kind: string }) => c.kind === "automatic")
    expect(auto.map((c: { slug: string }) => c.slug).sort()).toEqual(["beta-reminder-1", "beta-reminder-2", "beta-welcome"])
    expect(auto.find((c: { slug: string }) => c.slug === "beta-welcome").stats).toMatchObject({ sent: 1, opened: 1, clicked: 1, came_back: 1 })
    const welcomeId = (await campaign("beta-welcome")).id
    await t.asUser(USER_ADMIN)
    const page = await call(`public.admin_email_campaign($1, 'came_back', 50, 0)`, [welcomeId])
    expect(page.rows).toMatchObject([{ email: "asha@example.com", name: "Asha Rao", came_back: true }])
    const beta = await call(`public.admin_beta_list('approved', '', 50, 0)`)
    expect(beta.rows[0]).toMatchObject({
      missions: { course: false, lesson: false, problem: false },
      nudges_sent: 0,
      emails: [{ slug: "beta-welcome", status: "sent" }],
    })
    expect(beta.rows[0].last_seen).toBeTruthy()
    // Only pausing and resuming.
    expect(await call(`public.admin_email_campaign_set($1, 'stop')`, [welcomeId])).toBe("bad_state")
    expect(await call(`public.admin_email_campaign_set($1, 'pause')`, [welcomeId])).toBe("ok")
  })

  it("reminds twice at most, only after time away, and stops when the missions are done", async () => {
    await ago("decided_at", 1)
    await deliver("welcome")
    expect(await due()).toEqual([]) // welcome was just now
    await ago("welcome_sent_at", 3)
    expect((await due()).map((d) => d.step)).toEqual(["nudge1"])

    // On Krpex yesterday: not due.
    await t.asOwner()
    await t.query(`insert into private.page_views (user_id, site, path, started_at, seconds) values ($1, 'main', '/learn', now() - interval '1 day', 5)`, [USER_A])
    expect(await due()).toEqual([])
    await t.asOwner()
    await t.query(`update private.page_views set started_at = now() - interval '3 days'`)
    expect((await due()).map((d) => d.step)).toEqual(["nudge1"])
    await deliver("nudge1")
    expect(await due()).toEqual([])

    await ago("last_nudge_at", 5)
    await t.asOwner()
    await t.query(`update private.page_views set started_at = now() - interval '5 days'`)
    expect((await due()).map((d) => d.step)).toEqual(["nudge2"])
    await deliver("nudge2")
    await ago("last_nudge_at", 30)
    expect(await due()).toEqual([]) // never a third

    // A tester who did all three missions gets no reminder.
    await t.asOwner()
    await t.query(`update private.beta_testers set nudges_sent = 0, last_nudge_at = null`)
    await t.query(`delete from private.email_sends`)
    await t.asUser(USER_A)
    const { lessonIds } = await t.createCourse(1)
    await t.asOwner()
    await t.query(`update public.lessons set completed_at = now() where id = $1`, [lessonIds[0]])
    expect((await due())[0].missions).toEqual({ course: true, lesson: true, problem: false })
    await t.asOwner()
    await t.query(`insert into public.coding_submissions (user_id, problem, language, code, passed, total) select $1, slug, 'python', 'x', 3, 3 from public.coding_problems order by position limit 1`, [USER_A])
    expect(await due()).toEqual([])
  })

  it("tries a failed send 3 times, then gives up on that email", async () => {
    await ago("decided_at", 1)
    expect(await deliver("welcome", "SMTP timeout")).toBeTruthy()
    expect((await due()).map((d) => d.step)).toEqual(["welcome"]) // tried again on the next pass
    await deliver("welcome", "SMTP timeout")
    await deliver("welcome", "SMTP timeout")
    expect(await start("welcome")).toBeNull()
    expect(await due()).toEqual([])
    await t.asOwner()
    expect(await t.query(`select status, attempts from private.email_sends`)).toEqual([{ status: "failed", attempts: 3 }])
  })

  it("sends nothing while paused, outside the sending hours, after an unsubscribe or with emails off", async () => {
    await ago("decided_at", 5)
    await deliver("welcome")
    await ago("welcome_sent_at", 5)
    expect(await due()).toHaveLength(1)

    const r1 = (await campaign("beta-reminder-1")).id
    await t.asUser(USER_ADMIN)
    await call(`public.admin_email_campaign_set($1, 'pause')`, [r1])
    expect(await due()).toEqual([])
    expect(await start("nudge1")).toBeNull()
    await t.asUser(USER_ADMIN)
    await call(`public.admin_email_campaign_set($1, 'resume')`, [r1])
    expect(await due()).toHaveLength(1)

    await t.asOwner()
    const hour = Number((await t.one<{ h: number }>(`select extract(hour from now() at time zone 'Asia/Kolkata')::int as h`))!.h)
    const from = (hour + 2) % 22 // a two-hour window that leaves out the current hour
    await t.query(`update private.admin_settings set email_send_from = $1, email_send_to = $2`, [from, from + 2])
    expect(await due()).toEqual([])
    await t.asOwner()
    await t.query(`update private.admin_settings set email_send_from = null, email_send_to = null`)

    await t.asOwner()
    await t.query(`update public.notification_email_settings set frequency = 'off' where user_id = $1`, [USER_A])
    expect(await due()).toEqual([])
    await t.asOwner()
    await t.query(`update public.notification_email_settings set frequency = 'hourly' where user_id = $1`, [USER_A])
    expect(await due()).toHaveLength(1)

    // The unsubscribe link in the welcome puts them on the do-not-send list.
    await t.asOwner()
    const token = (await t.one<{ token: string }>(`select token from private.email_sends`))!.token
    await t.asAnon()
    expect(await call(`public.app_email_unsubscribe($1, $2)`, [SERVER_KEY, token])).toBe("ok")
    expect(await due()).toEqual([])
  })

  it("is for the server only", async () => {
    await t.asUser(USER_A)
    expect(await errorOf(call(`public.app_beta_nudges_due('wrong', 20)`))).toBeTruthy()
    expect(await errorOf(call(`public.app_beta_nudge_start('wrong', $1, 'welcome')`, [USER_A]))).toBeTruthy()
    expect(await errorOf(call(`public.app_beta_nudge_sent('wrong', $1, 'welcome')`, [USER_A]))).toBeTruthy()
    await t.asAnon()
    expect(await errorOf(call(`public.app_beta_nudge_start($1, $2, 'other')`, [SERVER_KEY, USER_A]))).toMatch(/bad step/)
  })
})
