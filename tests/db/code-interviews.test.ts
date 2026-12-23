import { afterAll, beforeAll, expect, test } from "vitest"

import type { InterviewSession } from "@/lib/code/interviews"

import { createTestDb, errorOf, SERVER_KEY, USER_A, USER_B, type TestDb } from "../support/db"

const FIRST = "00000000-0000-0000-0000-000000000001"
const SECOND = "00000000-0000-0000-0000-000000000002"
const THIRD = "00000000-0000-0000-0000-000000000003"
const FOURTH = "00000000-0000-0000-0000-000000000004"
const PILOT = { difficulty: "easy", language: "javascript" }
type Result = { error?: string; id?: string; version?: number; generate?: true; session: InterviewSession }

let database: TestDb
beforeAll(async () => {
  database = await createTestDb()
  await database.addUser(USER_A)
  await database.addUser(USER_B)
})
afterAll(async () => { await database?.db.close() })

async function action(action: string, id: string | null = null, data: unknown = {}, key = SERVER_KEY) {
  const row = await database.one<{ result: Result }>(
    "select public.app_code_interview($1, $2, $3, $4) as result",
    [key, action, id, JSON.stringify(data)],
  )
  return row!.result
}

async function finalAnswer(id: string | undefined, request: string, answer: string, key = SERVER_KEY) {
  const row = await database.one<{ result: Result }>(
    "select public.app_code_interview_final_answer($1, $2, $3, $4) as result",
    [key, id, request, answer],
  )
  return row!.result
}

async function approve(user: string) {
  await database.asOwner()
  await database.query("insert into private.beta_testers (user_id, status) values ($1, 'approved') on conflict do nothing", [user])
  await database.asUser(user)
}

test("requires approval and the server credential, then isolates sessions and deduplicates starts", async () => {
  await database.asAnon()
  expect(await errorOf(action("start", null, PILOT))).toMatch(/permission denied/)
  await database.asUser(USER_A)
  expect(await errorOf(action("start", null, PILOT, "bad-key"))).toMatch(/server key required/)
  expect(await action("start", null, PILOT)).toEqual({ error: "access" })
  await approve(USER_A)

  // Previously attempted or revealed problems require explicit consent to a repeat.
  for (const slug of ["move-zeros", "greatest-common-divisor", "sort-by-length", "valid-sudoku-row"]) {
    await database.query("select public.reveal_coding_solution($1)", [slug])
  }
  expect(await action("start", null, PILOT)).toEqual({ error: "repeat" })
  const { id } = await action("start", null, { ...PILOT, repeat: true, request: FIRST })
  expect(id).toBeTruthy()
  expect(await action("start", null, PILOT)).toEqual({ id })
  const { session } = await action("get", id)
  expect(session.language).toBe("javascript")
  expect(Date.parse(session.deadline) - Date.parse(session.started_at)).toBe(30 * 60 * 1000)

  await approve(USER_B)
  expect(await action("get", id)).toEqual({ error: "missing" })
  expect(await action("delete", id)).toEqual({ error: "missing" })
  expect(await finalAnswer(id, FIRST, "Someone else's answer")).toEqual({ error: "missing" })
})

test("persists drafts and turns, freezes the snapshot, and bounds report retries and deletion", async () => {
  await database.asUser(USER_A)
  const { id } = await action("start", null, PILOT)
  const draft = { code: "function solve() { return 3 }", version: 0, passed: 1 }
  expect(await action("save", id, draft)).toEqual({ version: 1 })
  expect(await action("save", id, draft)).toEqual({ version: 1 })
  expect(await action("save", id, { ...draft, code: "stale" })).toEqual({ error: "conflict" })

  const turn = { request: FIRST, answer: "I'll start by checking the inputs.", version: 1 }
  expect((await action("turn", id, turn)).generate).toBe(true)
  expect((await action("turn", id, turn)).generate).toBeUndefined()
  expect(await action("turn", id, { ...turn, request: SECOND })).toEqual({ error: "turn_pending" })
  const reply = await action("reply", id, { request: FIRST, question: "What assumptions did you make?" })
  expect(reply.session.turns[0].question).toBe("What assumptions did you make?")
  expect((await action("turn", id, { ...turn, request: SECOND })).generate).toBe(true)

  const finished = await action("finish", id, { request: FIRST, version: 1 })
  expect(finished.generate).toBe(true)
  expect(finished.session).toMatchObject({ code: draft.code, report_state: "pending", report_tries: 1 })
  expect(finished.session.turns[1].question).toBe(finished.session.turns[1].fallback)
  expect(await action("start", null, { ...PILOT, request: FIRST })).toEqual({ id })
  expect((await action("turn", id, turn)).session.turns[0].question).toBe("What assumptions did you make?")
  expect((await action("finish", id, { request: FIRST, version: 1 })).generate).toBeUndefined()
  expect(await action("save", id, { ...draft, version: 1 })).toEqual({ error: "closed" })

  await action("report", id, { request: FIRST, report: null })
  expect((await action("finish", id, { request: SECOND })).generate).toBeUndefined()
  expect((await action("finish", id, { request: SECOND, retry: true })).generate).toBe(true)
  const late = await action("report", id, { request: FIRST, report: { old: true } })
  expect(late.session.report_state).toBe("pending")
  await action("report", id, { request: SECOND, report: null })
  expect((await action("finish", id, { request: THIRD, retry: true })).session.report_tries).toBe(2)

  expect(await action("delete", id)).toEqual({ deleted: true })
  expect(await action("get", id)).toEqual({ error: "missing" })
  expect(await action("start", null, PILOT)).toEqual({ error: "daily_limit" })
  await database.asOwner()
  const erased = await database.one("select code, problem, report from private.code_interviews where id = $1", [id])
  expect(erased).toEqual({ code: "", problem: null, report: null })
  expect(await database.query("select id from private.code_interview_turns where interview_id = $1", [id])).toHaveLength(0)
})

test("falls back on an abandoned turn and uses the last saved draft at the server deadline", async () => {
  await database.asUser(USER_B)
  const { id } = await action("start", null, { ...PILOT, difficulty: "medium", language: "python" })
  expect(await errorOf(finalAnswer(id, FOURTH, "Too early", "bad-key"))).toMatch(/server key required/)
  expect(await finalAnswer(id, FOURTH, "Too early")).toEqual({ error: "invalid" })
  expect(await action("save", id, { code: "draft", version: 0, passed: null })).toEqual({ version: 1 })
  await action("turn", id, { request: FIRST, answer: "A small input first.", version: 1 })
  await database.asOwner()
  await database.query("update private.code_interview_turns set created_at = now() - interval '26 seconds' where interview_id = $1", [id])
  await database.asUser(USER_B)
  const current = await action("get", id)
  expect(current.session.turns[0].question).toBe(current.session.turns[0].fallback)
  for (let i = 0; i < 7; i++) {
    const request = `00000000-0000-0000-0001-${String(i).padStart(12, "0")}`
    expect((await action("turn", id, { request, answer: "Another answer", version: 1 })).generate).toBe(true)
    if (i === 6) expect(await finalAnswer(id, FOURTH, "Before the last question")).toEqual({ error: "turn_pending" })
    await action("reply", id, { request, question: null })
  }
  const lastAnswer = "I would add a boundary test."
  expect(await action("turn", id, { request: FOURTH, answer: lastAnswer })).toEqual({ error: "turn_limit" })
  const final = await finalAnswer(id, FOURTH, lastAnswer)
  expect(final.generate).toBeUndefined()
  expect(final.session.turns).toHaveLength(9)
  expect(final.session.turns.at(-1)).toMatchObject({ answer: lastAnswer, question: "" })
  expect((await finalAnswer(id, FOURTH, lastAnswer)).session.turns).toHaveLength(9)
  expect(await finalAnswer(id, THIRD, "One too many")).toEqual({ error: "turn_limit" })
  await database.asOwner()
  await database.query("update private.code_interviews set deadline = now() - interval '1 second' where id = $1", [id])
  await database.asUser(USER_B)
  expect(await action("save", id, { code: "late", version: 1 })).toEqual({ error: "closed" })
  const expired = await action("finish", id, { request: FIRST })
  expect(expired.session.ended_at).toBe(expired.session.deadline)
  expect(expired.session.code).toBe("draft")
  expect(expired.session.turns.at(-1)?.answer).toBe(lastAnswer)
  expect(await finalAnswer(id, THIRD, "Late answer")).toEqual({ error: "closed" })
  const ready = await action("report", id, { request: FIRST, report: { nextSteps: ["One", "Two"] } })
  expect(ready.session.report_state).toBe("ready")
})

test("shares ten starts per IST day across the pilot", async () => {
  await database.asOwner()
  const user = "00000000-0000-0000-0000-00000000000c"
  await database.addUser(user)
  await database.query(`insert into private.code_interviews (user_id, started_at, deadline, ended_at, deleted_at)
    select $1, now(), now(), now(), now() from generate_series(1, 8)`, [USER_A])
  await approve(user)
  expect(await action("start", null, PILOT)).toEqual({ error: "pilot_limit" })
})
