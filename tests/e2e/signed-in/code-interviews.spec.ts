import { expect, test } from "@playwright/test"

import { INTERVIEW_FOLLOW_UPS } from "../../../lib/code/interviews"

test.use({ storageState: { cookies: [], origins: [] } })
test.skip(process.env.KRPEX_MOCK_INTERVIEWS !== "1", "The mock interview pilot is off.")

for (const language of ["JavaScript", "Python"]) {
  test(`an approved tester can finish a ${language} mock interview`, async ({ page }) => {
    test.setTimeout(120_000)
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    await page.goto("/create-account")
    await page.getByLabel("Your name").fill("Interview Tester")
    await page.getByLabel("Email").fill(`interview-e2e-${language.toLowerCase()}-${Date.now()}@example.com`)
    await page.getByLabel("Password", { exact: true }).fill("testpass123")
    await page.getByRole("button", { name: "Create account" }).click()
    await expect(page).toHaveURL(/\/onboarding$/)

    if (language === "Python") await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/code/interviews")
    await page.getByLabel("Language").selectOption(language.toLowerCase())
    await page.getByRole("button", { name: "Start interview" }).click()
    await expect(page).toHaveURL(/\/code\/interviews\/[a-f0-9-]+$/)
    await expect(page.getByRole("timer")).toBeVisible()

    if (language === "Python") await page.getByRole("button", { name: "Code", exact: true }).click()
    const editor = page.getByRole("textbox", { name: "Interview code editor" })
    const starter = await editor.innerText()
    const code = language === "Python" ? starter.replace("pass", "return 0") : starter.replace("// Write your code here", "return 0;")
    await editor.fill(code)
    await expect(page.getByText("Draft saved")).toBeVisible()
    await page.reload()
    if (language === "Python") await page.getByRole("button", { name: "Code", exact: true }).click()
    await expect(editor).toContainText("return 0")

    if (language === "JavaScript") {
      await page.getByRole("button", { name: "Run examples" }).click()
      await expect(page.getByText(/\d\/\d examples passed/)).toBeVisible()
    }
    if (language === "Python") await page.getByRole("button", { name: "Interviewer", exact: true }).click()
    const answer = "I want to check which inputs are allowed first."
    await page.getByLabel("Your answer").fill(language === "Python" ? `INVALID-QUESTION ${answer}` : answer)
    await page.getByRole("button", { name: "Send answer" }).click()
    await expect(page.getByText(language === "Python"
      ? "What assumptions are you making about the inputs and the required output?"
      : "What would you expect your code to return for the smallest input?")).toBeVisible()

    const lastAnswer = "I would add a boundary test and explain the worst-case running time."
    if (language === "Python") {
      await expect(page.getByText(`1/${INTERVIEW_FOLLOW_UPS} follow-ups`)).toBeVisible()
      const conversation = page.getByRole("log", { name: "Interview conversation" })
      for (let turn = 2; turn <= INTERVIEW_FOLLOW_UPS; turn++) {
        await page.getByLabel("Your answer").fill(`Answer ${turn}. I would exercise the smallest valid input and explain the expected output before running the example.`)
        await page.getByRole("button", { name: "Send answer" }).click()
        await expect(page.getByText(`${turn}/${INTERVIEW_FOLLOW_UPS} follow-ups`)).toBeVisible()
      }
      await expect.poll(() => conversation.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(2)
      const panel = page.getByRole("region", { name: "AI interviewer" })
      const blankScroll = await panel.evaluate((el) => {
        const contentBottom = Math.max(window.innerHeight, el.getBoundingClientRect().bottom + window.scrollY)
        return document.documentElement.scrollHeight - contentBottom
      })
      expect(blankScroll).toBeLessThanOrEqual(24)
      await expect(page.getByLabel("Your answer")).toBeEnabled()
      await page.getByLabel("Your answer").fill(lastAnswer)
      await page.getByRole("button", { name: "Send answer" }).click()
      await expect(page.getByText("All questions answered.", { exact: false })).toBeVisible()
      await expect(conversation.getByText(lastAnswer)).toBeVisible()
      await expect(page.getByLabel("Your answer")).toHaveCount(0)
    }

    await page.getByRole("button", { name: "Finish interview", exact: true }).click()
    await page.getByRole("button", { name: "Finish and get feedback" }).click()
    await expect(page.getByRole("heading", { name: "Interview report" })).toBeVisible()
    await expect(page.getByText("You described the shape of the input.")).toBeVisible()
    if (language === "Python") await expect(page.locator("dl").getByText(lastAnswer)).toBeVisible()
    await expect(page.getByText("Explain the cost of your main loop.")).toBeVisible()
    await page.getByRole("button", { name: "Delete interview" }).click()
    await page.getByRole("button", { name: "Delete interview" }).click()
    await expect(page.getByText(/used today's interview/)).toBeVisible()
    expect(errors).toEqual([])
  })
}
