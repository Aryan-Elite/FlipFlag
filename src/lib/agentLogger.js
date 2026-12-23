// Agent OpenAI logger — remove this file and its imports when done debugging

export function logOpenAIRequest(iteration, messages, tools, confirmed) {
  console.log("\n" + "=".repeat(60))
  console.log(`[OPENAI REQUEST] Iteration ${iteration} | write tools: ${confirmed}`)
  console.log("-".repeat(60))

  // Show each message role + preview
  messages.forEach((m, i) => {
    if (m.role === "system") {
      console.log(`  [${i}] system: (system prompt — skipped)`)
    } else if (m.role === "user") {
      console.log(`  [${i}] user: "${m.content}"`)
    } else if (m.role === "assistant") {
      if (m.tool_calls?.length) {
        m.tool_calls.forEach(tc => {
          console.log(`  [${i}] assistant → tool_call: ${tc.function.name}(${tc.function.arguments})`)
        })
      } else {
        console.log(`  [${i}] assistant: "${m.content?.slice(0, 100)}..."`)
      }
    } else if (m.role === "tool") {
      const parsed = JSON.parse(m.content ?? "{}")
      console.log(`  [${i}] tool result (${m.tool_call_id?.slice(0, 8)}): ${JSON.stringify(parsed).slice(0, 150)}...`)
    }
  })

  console.log(`\n  Tools available: ${tools.map(t => t.function.name).join(", ")}`)
}

export function logOpenAIResponse(iteration, response) {
  console.log("\n" + "-".repeat(60))
  console.log(`[OPENAI RESPONSE] Iteration ${iteration}`)

  if (response.tool_calls?.length) {
    response.tool_calls.forEach(tc => {
      console.log(`  → AI decided to call: ${tc.function.name}`)
      console.log(`    with args: ${tc.function.arguments}`)
    })
  } else {
    console.log(`  → AI responded with text (no tool call):`)
    console.log(`    "${response.content?.slice(0, 200)}"`)
  }
  console.log("=".repeat(60) + "\n")
}
