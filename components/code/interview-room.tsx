"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useCallback, useEffect, useRef, useState } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"

import { deleteInterview, finishInterview, loadInterview, sendInterviewAnswer } from "@/app/(code)/code/(main)/interviews/actions"
import { CodeEditor } from "@/components/code/editor"
import { useInterviewDraft } from "@/components/code/use-interview-draft"
import { useRunner } from "@/components/code/use-runner"
import { Button } from "@/components/site/ui/button"
import { buildProgram, fnName, parseResults, show, starterCode } from "@/lib/code/harness"
import {
  INTERVIEW_ANSWER_LIMIT, INTERVIEW_ANSWERS, INTERVIEW_CODE_LIMIT, INTERVIEW_FOLLOW_UPS, INTERVIEW_OPENING, INTERVIEW_RUBRIC,
  interviewError, type InterviewProblem, type InterviewSession,
} from "@/lib/code/interviews"

const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm"

function secondsLeft(session: InterviewSession) {
  return Math.max(0, Math.ceil((Date.parse(session.deadline) - Date.parse(session.server_time)) / 1000))
}

function countdown(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

export function InterviewRoom({ initial, problem, backHref }: {
  initial: InterviewSession
  problem: InterviewProblem
  backHref: string
}) {
  const router = useRouter()
  const [session, setSession] = useState(initial)
  const [remaining, setRemaining] = useState(() => secondsLeft(initial))
  const [answer, setAnswer] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState<"answer" | "finish" | "delete" | null>(null)
  const [confirmFinish, setConfirmFinish] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [custom, setCustom] = useState("")
  const [testResult, setTestResult] = useState("")
  const [tab, setTab] = useState<"problem" | "code" | "chat">("problem")
  const operation = useRef(false)
  const autoFinish = useRef(false)
  const transcript = useRef<HTMLDivElement>(null)
  const messageRequest = useRef<{ id: string; answer: string } | null>(null)
  const active = session.ended_at === null
  const editable = active && remaining > 0 && busy !== "finish"
  const pending = session.turns.some((turn) => turn.question === null) || session.report_state === "pending"
  const answered = session.turns.length
  const lastQuestion = session.turns.at(-1)?.question
  const allAnswered = answered >= INTERVIEW_ANSWERS

  useEffect(() => {
    const scroll = transcript.current
    if (scroll) scroll.scrollTop = scroll.scrollHeight
  }, [answered, lastQuestion, tab])

  const runner = useRunner()
  const { draft, change, flush, saveState } = useInterviewDraft(initial.id, {
    version: initial.code_version,
    code: initial.code_version ? initial.code : starterCode(problem.fn, problem.params, initial.language),
    passed: initial.sample_passed,
  }, active)

  useEffect(() => {
    if (!active) return
    const offset = Date.parse(session.server_time) - Date.now()
    const tick = () => setRemaining(Math.max(0, Math.ceil((Date.parse(session.deadline) - Date.now() - offset) / 1000)))
    tick()
    const interval = window.setInterval(tick, 500)
    return () => window.clearInterval(interval)
  }, [active, session.deadline, session.server_time])

  useEffect(() => {
    if (active) void runner.warm(initial.language)
  }, [active, initial.language, runner.warm])

  const refresh = useCallback(async () => {
    try {
      const result = await loadInterview(initial.id)
      if ("session" in result) setSession(result.session)
      else setError(interviewError(result.error))
    } catch {
      setError(interviewError("unavailable"))
    }
  }, [initial.id])

  useEffect(() => {
    if (!pending || busy) return
    let cancelled = false
    let timer: number
    const poll = async () => {
      try {
        const result = await loadInterview(initial.id)
        if (cancelled) return
        if ("error" in result && result.error !== "unavailable") {
          setError(interviewError(result.error))
          return
        }
        if ("session" in result) {
          setSession(result.session)
          if (!result.session.turns.some((turn) => turn.question === null) && result.session.report_state !== "pending") return
        }
      } catch {}
      if (!cancelled) timer = window.setTimeout(poll, 2000)
    }
    timer = window.setTimeout(poll, 2000)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [busy, initial.id, pending])

  const finish = useCallback(async (manual: boolean, retry = false) => {
    if (operation.current) return
    operation.current = true
    setBusy("finish")
    setError("")
    try {
      let version: number | null = null
      if (manual) {
        const saved = await flush()
        if ("version" in saved) version = saved.version
        else if (saved.error !== "closed") {
          setError(interviewError(saved.error))
          return
        }
      }
      const result = await finishInterview(initial.id, crypto.randomUUID(), version, retry)
      if ("session" in result) setSession(result.session)
      else if (result.error === "active") await refresh()
      else setError(interviewError(result.error))
    } catch {
      setError(interviewError("unavailable"))
    } finally {
      setBusy(null)
      operation.current = false
    }
  }, [flush, initial.id, refresh])

  useEffect(() => {
    const ready = active ? remaining === 0 : session.report_state === "idle"
    if (ready && !busy && !autoFinish.current) {
      autoFinish.current = true
      void finish(false)
    }
    if (active && remaining > 0) autoFinish.current = false
  }, [active, busy, finish, remaining, session.report_state])

  async function send() {
    const text = answer.trim()
    if (!editable || operation.current || pending || allAnswered || !text) return
    operation.current = true
    setBusy("answer")
    setError("")
    try {
      const saved = await flush()
      if ("error" in saved) {
        setError(interviewError(saved.error))
        return
      }
      if (messageRequest.current?.answer !== text) messageRequest.current = { id: crypto.randomUUID(), answer: text }
      const result = await sendInterviewAnswer(session.id, messageRequest.current.id, text)
      if ("session" in result) {
        setSession(result.session)
        setAnswer("")
        messageRequest.current = null
      } else {
        setError(interviewError(result.error))
        if (result.error === "turn_pending" || result.error === "unavailable") await refresh()
      }
    } catch {
      setError(interviewError("unavailable"))
    } finally {
      setBusy(null)
      operation.current = false
    }
  }

  async function remove() {
    if (operation.current) return
    operation.current = true
    setBusy("delete")
    setError("")
    try {
      const result = await deleteInterview(session.id)
      if ("deleted" in result) {
        router.replace(backHref)
        return
      }
      setError(interviewError(result.error))
    } catch {
      setError(interviewError("unavailable"))
    }
    setBusy(null)
    operation.current = false
  }

  const code = draft.code
  const codeTooLong = code.length > INTERVIEW_CODE_LIMIT
  const [lastRunCode, setLastRunCode] = useState("")
  const currentCode = useRef(code)
  currentCode.current = code
  const language = session.language
  const label = language === "python" ? "Python" : "JavaScript"

  async function run(useCustom = false) {
    if (!editable || runner.state !== "idle" || codeTooLong) return
    setLastRunCode(code)
    setTestResult("")
    const cases = problem.samples
    let inputs: unknown[] = []
    if (useCustom) {
      try {
        const parsed: unknown = JSON.parse(custom)
        if (!Array.isArray(parsed) || parsed.length !== problem.params.length) throw new Error()
        inputs = parsed
      } catch {
        setTestResult(`Enter a JSON array with ${problem.params.length} argument(s).`)
        return
      }
    }
    const end = await runner.run(language, buildProgram(language, code, problem.fn,
      useCustom ? [{ args: inputs, expected: null }] : cases, problem.unordered))
    const result = parseResults(end.stdout)
    if (end.status !== "done" || result.kind !== "results") {
      setTestResult(end.stderr.trim() || (end.status === "timeout" ? "Time limit exceeded." : "The code did not return a test result."))
      if (!useCustom && currentCode.current === code) change({ code, passed: null })
      return
    }
    if (useCustom) {
      const test = result.results[0]
      setTestResult(test?.error ?? (test ? `Returned ${show(test.got, language, 300)}` : "No result."))
      return
    }
    const passed = result.results.slice(0, cases.length).filter((test) => test.ok).length
    const failed = result.results.findIndex((test) => !test.ok)
    const firstFailure = failed >= 0 ? result.results[failed] : null
    setTestResult(`${passed}/${cases.length} examples passed.${firstFailure
      ? ` Example ${failed + 1}: ${firstFailure.error ?? `returned ${show(firstFailure.got, language)}`}.` : ""}`)
    if (currentCode.current === code) change({ code, passed })
  }

  if (!active) {
    return (
      <main className="mx-auto max-w-4xl space-y-6 px-4 pt-8 pb-24">
        <Link href={backHref} className="text-sm underline">All interviews</Link>
        <header>
          <p className="text-sm text-muted-foreground">{label} · {problem.difficulty}</p>
          <h1 className="mt-1 text-3xl font-semibold">Interview report</h1>
          <p className="mt-1 text-muted-foreground">{problem.title}</p>
        </header>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {session.report ? (
          <>
            <p className="text-sm text-muted-foreground">
              AI feedback based on the interview. {session.sample_passed !== null && session.sample_passed <= problem.samples.length
                ? `Your browser reported ${session.sample_passed}/${problem.samples.length} examples passed for the final draft.`
                : "There are no saved example results for the final draft."}
            </p>
            <dl className="grid gap-3 sm:grid-cols-2">
              {Object.entries(INTERVIEW_RUBRIC).map(([key, title]) => {
                const item = session.report!.rubric[key as keyof typeof INTERVIEW_RUBRIC]
                return (
                  <div key={key} className="rounded-xl border bg-card p-4">
                    <dt className="font-semibold">{title}</dt>
                    <dd className="mt-2 text-sm">
                      {item.feedback}
                      {item.quote && <blockquote className="mt-2 whitespace-pre-wrap break-words border-l-2 pl-3 text-muted-foreground">{item.quote}</blockquote>}
                    </dd>
                  </div>
                )
              })}
            </dl>
            <section className="rounded-xl border bg-card p-4">
              <h2 className="font-semibold">What to practise next</h2>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
                {session.report.nextSteps.map((step) => <li key={step}>{step}</li>)}
              </ol>
            </section>
          </>
        ) : (
          <section aria-live="polite" className="rounded-xl border bg-card p-4">
            {busy === "finish" || session.report_state === "pending" ? "Generating your report…" : (
              <>
                <p>{session.report_state === "failed" ? "The report couldn't be generated. Your interview is saved." : "Your interview is saved."}</p>
                {session.report_tries < 2 && (
                  <Button type="button" className="mt-3" onClick={() => { void finish(false, session.report_state === "failed") }}>
                    {session.report_tries ? "Retry report" : "Generate report"}
                  </Button>
                )}
              </>
            )}
          </section>
        )}

        <details className="rounded-xl border p-4">
          <summary className="cursor-pointer font-medium">Submitted code and conversation</summary>
          <pre className="mt-3 max-h-72 overflow-auto rounded-md bg-muted p-3 text-sm">{session.code || "No code saved."}</pre>
          <div className="mt-4"><Transcript session={session} /></div>
        </details>
        {confirmDelete ? (
          <div className="flex flex-wrap items-center justify-end gap-3">
            <p className="text-sm">Delete the saved code, conversation, and report?</p>
            <Button variant="destructive" disabled={Boolean(busy)} onClick={() => { void remove() }}>Delete interview</Button>
            <Button variant="ghost" disabled={Boolean(busy)} onClick={() => setConfirmDelete(false)}>Cancel</Button>
          </div>
        ) : (
          <div className="flex justify-end">
            <Button variant="outline" onClick={() => setConfirmDelete(true)}>Delete interview</Button>
          </div>
        )}
      </main>
    )
  }

  return (
    <main className={`mx-auto max-w-[96rem] space-y-4 px-4 pt-5 ${tab === "chat" ? "pb-5 lg:pb-24" : "pb-24"}`}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href={backHref} className="text-sm underline">All interviews</Link>
          <h1 className="mt-1 text-2xl font-semibold">{problem.title}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span role="timer" aria-label="Time remaining" className={`font-mono text-xl tabular-nums ${remaining <= 60 ? "text-destructive" : ""}`}>
            {countdown(remaining)}
          </span>
          <Button type="button" disabled={!editable || Boolean(busy)} onClick={() => setConfirmFinish(true)}>Finish interview</Button>
        </div>
      </header>
      {confirmFinish && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3" role="group" aria-label="Confirm finish">
          <p className="text-sm">Finish this round and generate feedback from your saved work?</p>
          <Button type="button" size="sm" disabled={Boolean(busy) || codeTooLong} onClick={() => { void finish(true) }}>Finish and get feedback</Button>
          <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => setConfirmFinish(false)}>Keep working</Button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!remaining && <p role="status" className="text-sm">Time is up. Finishing with the last saved draft.</p>}
      {!remaining && error && <Button size="sm" onClick={() => { void finish(false) }} disabled={Boolean(busy)}>Try finishing again</Button>}
      <nav aria-label="Interview panels" className="flex gap-2 lg:hidden">
        {(["problem", "code", "chat"] as const).map((panel) => (
          <Button key={panel} size="sm" variant={tab === panel ? "default" : "outline"} aria-pressed={tab === panel} onClick={() => setTab(panel)}>
            {panel === "chat" ? "Interviewer" : panel === "code" ? "Code" : "Problem"}
          </Button>
        ))}
      </nav>

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_minmax(0,1fr)]">
        <section aria-labelledby="interview-problem" className={`min-w-0 rounded-xl border bg-card p-4 lg:block ${tab === "problem" ? "" : "hidden"}`}>
          <h2 id="interview-problem" className="font-semibold">Problem</h2>
          <div className="mt-2 space-y-2 break-words text-sm"><ReactMarkdown remarkPlugins={[remarkGfm]}>{problem.statement}</ReactMarkdown></div>
          <h3 className="mt-4 text-sm font-semibold">Examples</h3>
          <ol className="mt-2 space-y-2">
            {problem.samples.map((example, index) => (
              <li key={index} className="break-words rounded-md bg-muted p-2 font-mono text-xs">
                {fnName(problem.fn, language)}({example.args.map((arg) => show(arg, language)).join(", ")}) → {show(example.expected, language)}
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="interview-editor" className={`min-w-0 overflow-hidden rounded-xl border bg-card lg:block ${tab === "code" ? "" : "hidden"}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
            <h2 id="interview-editor" className="font-semibold">{label} editor</h2>
            <Button size="sm" variant="outline" disabled={!editable || runner.state !== "idle" || codeTooLong} onClick={() => { void run() }}>Run examples</Button>
          </div>
          <div className="h-64 md:h-80">
            <CodeEditor value={code} language={language} label="Interview code editor" readOnly={!editable}
              onRun={() => { void run() }} onChange={(value) => {
                if (value !== code) change({ code: value, passed: null })
              }} />
          </div>
          <div className="space-y-3 border-t p-3">
            <p className="text-xs text-muted-foreground" role="status">
              {codeTooLong ? `Drafts can contain up to ${INTERVIEW_CODE_LIMIT.toLocaleString()} characters.`
                : saveState === "saved" ? "Draft saved" : saveState === "saving" ? "Saving draft…"
                  : saveState === "unsaved" ? "Unsaved changes" : interviewError(saveState)}
            </p>
            <details>
              <summary className="cursor-pointer text-sm font-medium">Try custom input</summary>
              <label className="mt-2 block text-xs">Arguments as a JSON array ({problem.params.join(", ")})
                <input value={custom} maxLength={1500} onChange={(event) => setCustom(event.target.value)} className={`mt-1 font-mono ${inputClass}`} />
              </label>
              <Button size="sm" variant="outline" className="mt-2" disabled={!editable || runner.state !== "idle" || codeTooLong} onClick={() => { void run(true) }}>Run custom input</Button>
            </details>
            {runner.state !== "idle" ? (
              <div className="flex items-center gap-2 text-sm" role="status">
                {runner.state === "loading" ? "Preparing runner…" : "Running…"}
                <Button variant="ghost" size="sm" onClick={runner.stop}>Stop</Button>
              </div>
            ) : testResult && lastRunCode === code ? (
              <p role="status" className="break-words text-sm">{testResult}</p>
            ) : draft.passed !== null ? (
              <p className="text-sm">{draft.passed}/{problem.samples.length} examples passed for this draft.</p>
            ) : null}
          </div>
        </section>

        <section aria-labelledby="interview-chat" className={`min-w-0 rounded-xl border bg-card p-4 lg:block ${tab === "chat" ? "" : "hidden"}`}>
          <h2 id="interview-chat" className="font-semibold">AI interviewer</h2>
          {/* Keep the transcript's screen-reader labels inside its scroll bounds. */}
          <div ref={transcript} role="log" aria-label="Interview conversation"
            className="relative my-3 max-h-[min(20rem,38dvh)] overflow-y-auto overscroll-y-contain lg:max-h-80">
            <Transcript session={session} />
          </div>
          {allAnswered ? (
            <p role="status" className="text-sm text-muted-foreground">All questions answered. Finish when you’re ready.</p>
          ) : (
            <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void send() }}>
              <label className="block text-sm font-medium">Your answer
                <textarea className={`mt-1 resize-none lg:resize-y ${inputClass}`} rows={3} value={answer} maxLength={INTERVIEW_ANSWER_LIMIT}
                  onChange={(event) => setAnswer(event.target.value)} disabled={!editable || busy === "answer"} />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">{Math.min(answered, INTERVIEW_FOLLOW_UPS)}/{INTERVIEW_FOLLOW_UPS} follow-ups</span>
                <Button type="submit" size="sm" disabled={!editable || Boolean(busy) || pending || codeTooLong || !answer.trim()}>
                  {busy === "answer" ? "Sending…" : "Send answer"}
                </Button>
              </div>
            </form>
          )}
        </section>
      </div>
    </main>
  )
}

function Transcript({ session }: { session: InterviewSession }) {
  return (
    <ol className="space-y-3 text-sm">
      <li className="rounded-lg bg-muted p-2.5">{INTERVIEW_OPENING}</li>
      {session.turns.map((turn) => (
        <li key={turn.id} className="space-y-2">
          <p className="ml-4 whitespace-pre-wrap break-words rounded-lg border p-2.5"><span className="sr-only">Your answer: </span>{turn.answer}</p>
          {turn.question !== "" && (
            <p className="break-words rounded-lg bg-muted p-2.5"><span className="sr-only">Interviewer: </span>{turn.question ?? "Thinking…"}</p>
          )}
        </li>
      ))}
    </ol>
  )
}
