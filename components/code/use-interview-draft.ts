"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import { saveInterview } from "@/app/(code)/code/(main)/interviews/actions"
import type { InterviewDraft } from "@/lib/code/interviews"

type Draft = Omit<InterviewDraft, "version">

// The server revision protects another tab's saved work. A tab-local copy covers edits made just before refresh.
export function useInterviewDraft(id: string, initial: InterviewDraft, active: boolean) {
  const [draft, setDraft] = useState<Draft>(initial)
  const [saveState, setSaveState] = useState("saved")
  const latest = useRef<Draft>(initial)
  const saved = useRef<InterviewDraft>(initial)
  const inFlight = useRef<Promise<{ version: number } | { error: string }> | null>(null)
  const key = `krpex-interview:${id}`

  const remember = useCallback(() => {
    try {
      if (latest.current.code === saved.current.code && latest.current.passed === saved.current.passed) {
        sessionStorage.removeItem(key)
      } else {
        sessionStorage.setItem(key, JSON.stringify({ ...latest.current, version: saved.current.version }))
      }
    } catch {}
  }, [key])

  const change = useCallback((next: Draft) => {
    latest.current = next
    setDraft(next)
    setSaveState((state) => state === "conflict" ? state : "unsaved")
    remember()
  }, [remember])

  useEffect(() => {
    if (!active) {
      try { sessionStorage.removeItem(key) } catch {}
      return
    }
    try {
      const raw = sessionStorage.getItem(key)
      if (!raw) return
      const local = JSON.parse(raw) as InterviewDraft
      if (local.version === saved.current.version && typeof local.code === "string") change(local)
    } catch {}
  }, [active, change, key])

  const flush = useCallback(async () => {
    for (;;) {
      if (inFlight.current) {
        const result = await inFlight.current
        if ("error" in result) return result
      }
      const snapshot = latest.current
      if (snapshot.code === saved.current.code && snapshot.passed === saved.current.passed) {
        return { version: saved.current.version }
      }
      setSaveState("saving")
      const request = (async () => {
        try {
          const result = await saveInterview(id, { ...snapshot, version: saved.current.version })
          if ("version" in result) {
            saved.current = { ...snapshot, version: result.version }
            remember()
            setSaveState(latest.current === snapshot ? "saved" : "unsaved")
          } else {
            setSaveState(result.error)
          }
          return result
        } catch {
          setSaveState("unavailable")
          return { error: "unavailable" }
        } finally {
          inFlight.current = null
        }
      })()
      inFlight.current = request
      const result = await request
      if ("error" in result) return result
    }
  }, [id, remember])

  useEffect(() => {
    if (!active || (draft.code === saved.current.code && draft.passed === saved.current.passed)) return
    const timer = window.setTimeout(() => { void flush() }, 700)
    return () => window.clearTimeout(timer)
  }, [active, draft, flush])

  return { draft, change, flush, saveState }
}
