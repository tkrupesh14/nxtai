import { expect, test } from "vitest"

import { groundInterviewReport, interviewQuestion } from "@/lib/code/interviews"

test("interview follow-ups must be single concise questions without code or direct suggestions", () => {
  expect(interviewQuestion(" What does your loop keep track of? ")).toBe("What does your loop keep track of?")
  for (const value of ["?", "Questions? Several?", "You should use a map?", "Try using a queue?", "What about `return result`?", "Here is the answer."]) {
    expect(interviewQuestion(value)).toBeNull()
  }
})

test("the report keeps only exact quotes from the specified learner evidence", () => {
  const rubric = groundInterviewReport({
    understanding: { source: "answer", quote: "a sorted list", feedback: "You clarified the input order." },
    approach: { source: "answer", quote: "invented", feedback: "An invented claim." },
    implementation: { source: "code", quote: "return best", feedback: "The function returns the running best value." },
    testing: { source: "code", quote: "a sorted list", feedback: "This was only in the conversation." },
    complexity: { source: "none", quote: "", feedback: "No supported assessment." },
  }, ["Try the empty input.", "Explain the worst case."], "return best", ["The input is a sorted list."]).rubric
  expect(rubric.understanding.quote).toBe("a sorted list")
  expect(rubric.implementation.quote).toBe("return best")
  for (const key of ["approach", "testing", "complexity"] as const) {
    expect(rubric[key].quote).toBeNull()
    expect(rubric[key].feedback).toContain("enough evidence")
  }
})
