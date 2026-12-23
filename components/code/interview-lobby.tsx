"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useRef, useState } from "react"

import { startInterview } from "@/app/(code)/code/(main)/interviews/actions"
import { Button } from "@/components/site/ui/button"
import type { CodeLanguage } from "@/lib/code/harness"
import { interviewError, type InterviewList } from "@/lib/code/interviews"

const selectClass = "mt-2 block w-full rounded-md border bg-background px-3 py-2 text-sm"

export function InterviewLobby({ items, usedToday, startHref }: {
  items: (InterviewList["items"][number] & { title: string; href: string })[]
  usedToday: boolean
  startHref: string
}) {
  const router = useRouter()
  const active = items.find((item) => item.active)
  const history = items.filter((item) => !item.active)
  const [difficulty, setDifficulty] = useState("easy")
  const [language, setLanguage] = useState<CodeLanguage>("python")
  const [confirmRepeat, setConfirmRepeat] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const startRequest = useRef<{ id: string; setup: string } | null>(null)

  async function start(repeat: boolean) {
    setBusy(true)
    setError("")
    try {
      const setup = `${difficulty}:${language}:${repeat}`
      if (startRequest.current?.setup !== setup) startRequest.current = { id: crypto.randomUUID(), setup }
      const result = await startInterview(startRequest.current.id, difficulty, language, repeat)
      if ("id" in result) {
        router.push(startHref + result.id)
        return
      }
      if (result.error === "repeat") setConfirmRepeat(true)
      else setError(interviewError(result.error))
    } catch {
      setError(interviewError("unavailable"))
    }
    setBusy(false)
  }

  return (
    <main className="mx-auto max-w-3xl space-y-8 px-4 py-10 md:py-14">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Mock interviews</h1>
        <p className="mt-3 max-w-xl text-muted-foreground">
          Practise a 30-minute placement coding round. Explain your approach to an AI interviewer, write and test your code, then get private feedback.
        </p>
      </div>

      {active ? (
        <section className="rounded-xl border bg-card p-5">
          <h2 className="text-lg font-semibold">Interview in progress</h2>
          <p className="mt-1 text-sm text-muted-foreground">{active.title}. The timer keeps running when you leave the page.</p>
          <Button asChild className="mt-4"><Link href={active.href}>Resume interview</Link></Button>
        </section>
      ) : (
        <form className="space-y-5 rounded-xl border bg-card p-5" onSubmit={(event) => {
          event.preventDefault()
          void start(confirmRepeat)
        }}>
          <h2 className="text-lg font-semibold">Start a coding interview</h2>
          <fieldset disabled={busy || usedToday} className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm font-medium">Difficulty
              <select className={selectClass} value={difficulty} onChange={(event) => {
                setDifficulty(event.target.value)
                setConfirmRepeat(false)
              }}>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
              </select>
            </label>
            <label className="text-sm font-medium">Language
              <select className={selectClass} value={language} onChange={(event) => {
                setLanguage(event.target.value === "javascript" ? "javascript" : "python")
              }}>
                <option value="python">Python</option>
                <option value="javascript">JavaScript</option>
              </select>
            </label>
          </fieldset>
          <p className="text-sm text-muted-foreground">
            One free start per day during the beta. We save your draft and chat and send them to our AI provider for interview questions and feedback.
          </p>
          {confirmRepeat && <p role="status" className="text-sm">You've already seen all the problems at this difficulty. You can repeat one or switch difficulty.</p>}
          {usedToday && <p className="text-sm">{interviewError("daily_limit")}</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={busy || usedToday}>
            {busy ? "Starting…" : confirmRepeat ? "Start with a repeat problem" : "Start interview"}
          </Button>
        </form>
      )}

      {history.length > 0 && (
        <section aria-labelledby="interview-history">
          <h2 id="interview-history" className="text-lg font-semibold">Past interviews</h2>
          <ul className="mt-3 divide-y rounded-xl border bg-card">
            {history.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div>
                  <p className="font-medium">{item.title}</p>
                  <p className="text-sm text-muted-foreground">
                    {new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(new Date(item.started_at))} · {item.language === "python" ? "Python" : "JavaScript"}
                  </p>
                </div>
                <Link className="text-sm font-medium text-primary underline" href={item.href}>
                  {item.report_state === "ready" ? "View report" : "Open interview"}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  )
}
