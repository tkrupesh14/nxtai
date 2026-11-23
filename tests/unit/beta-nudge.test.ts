import { describe, expect, it } from "vitest"

import { firstName, renderBetaNudge } from "@/lib/email/beta-nudge"

const none = { course: false, lesson: false, problem: false }
const NOW = Date.parse("2026-11-23T06:00:00Z")
const PRO = "2026-12-23T06:00:00Z"

describe("beta emails", () => {
  it("welcomes with the three missions, Pro end date and unsubscribe link", () => {
    const m = renderBetaNudge({ step: "welcome", name: "asha rao", missions: none, proUntil: PRO, token: "tok", now: NOW })
    expect(m.subject).toBe("You're in: welcome to the Krpex beta")
    expect(m.text).toContain("Hi Asha,")
    expect(m.text).toContain("with Pro free until 23 December")
    expect(m.text).toContain("1. Build your first course")
    expect(m.text).toContain("https://krpex.in/onboarding")
    expect(m.text).toContain("https://code.krpex.in/problems")
    expect(m.text).toContain("https://krpex.in/email/unsubscribe?t=tok")
    expect(m.oneClickUrl).toBe("https://krpex.in/api/email/u?t=tok")
    expect(m.html).toContain('src="https://krpex.in/api/email/o/tok"')
    expect(m.html).toContain("Start mission 1")
  })

  it("tracks every link, and a preview has no tracking", () => {
    const m = renderBetaNudge({ step: "nudge1", name: "Asha", missions: none, proUntil: null, token: "tok", trackLink: (u) => `T(${u})` })
    const hrefs = [...m.html.matchAll(/href="([^"]+)"/g)].map((x) => x[1]).filter((h) => !h.includes("unsubscribe") && h !== "https://krpex.in")
    expect(hrefs.length).toBe(4) // three missions and the button
    expect(hrefs.every((h) => h.startsWith("T("))).toBe(true)
    const preview = renderBetaNudge({ step: "nudge1", name: "Asha", missions: none, proUntil: null, token: null })
    expect(preview.html).not.toContain("/api/email/o/")
  })

  it("reminds with progress and points at the next mission", () => {
    const m = renderBetaNudge({ step: "nudge1", name: "Asha", missions: { course: true, lesson: false, problem: false }, proUntil: PRO, token: "t", now: NOW })
    expect(m.subject).toBe("Your free Pro is waiting: 30 days left")
    expect(m.text).toContain("✓ Build your first course (done)")
    expect(m.text).toContain("○ Finish a lesson and its quiz")
    expect(m.html).toContain("Finish a lesson and its quiz →")
    expect(renderBetaNudge({ step: "nudge1", name: "", missions: none, proUntil: null, token: "t" }).subject).toBe("Your Krpex beta missions are waiting")
  })

  it("asks what got in the way in the last reminder", () => {
    const m = renderBetaNudge({ step: "nudge2", name: "Asha", missions: none, proUntil: null, token: "t" })
    expect(m.subject).toBe("Quick question, Asha")
    expect(m.text).toContain("What got in the way?")
    expect(renderBetaNudge({ step: "nudge2", name: "", missions: none, proUntil: null, token: "t" }).subject).toBe("Quick question about Krpex")
  })

  it("never puts markup or odd names into the email", () => {
    expect(firstName("<b>x</b>")).toBe("")
    expect(firstName("12345")).toBe("")
    expect(firstName("  ravi\nkumar")).toBe("Ravi")
    const m = renderBetaNudge({ step: "welcome", name: "<script>", missions: none, proUntil: null, token: '"><x', now: NOW })
    expect(m.text.startsWith("Hi,")).toBe(true)
    expect(m.html).not.toContain("<script>")
    expect(m.html).not.toContain('"><x')
  })
})
