import { Router } from "express";
import { getFlagsForSdkKey, pingEnvironmentBySdkKey } from "../../db/queries.js";

const router = Router();

// ─── Bucketing ────────────────────────────────────────────────────────────────
// Turns (flagKey + userId) into a stable number 0–99.
// Same user + same flag always lands in the same bucket → no flicker.

function getBucket(flagKey, userId) {
  let hash = 2166136261; // FNV offset basis
  const str = flagKey + userId;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = (hash * 16777619) >>> 0; // keep 32-bit unsigned
  }
  return hash % 100;
}

// ─── Evaluation ───────────────────────────────────────────────────────────────

function evaluateFlag(flag, userContext) {
  const { userId, attributes = {} } = userContext;

  // Kill switch — flag is globally off
  if (!flag.is_active) return false;

  // Evaluate rules top-to-bottom (already sorted by priority ASC from DB)
  for (const rule of flag.rules) {
    const userValue = attributes[rule.field_name];

    // Condition check: does user's attribute match this rule's values?
    if (!rule.values.includes(userValue)) continue; // no match → try next rule

    // Rule matched — now check rollout
    if (rule.rollout_percent !== null) {
      if (!userId) continue; // can't hash without userId → passthrough
      if (getBucket(flag.key, userId) < rule.rollout_percent) return rule.serve; // selected → STOP
      continue; // not selected → passthrough to next rule
    }

    // No rollout → all matched users get serve value immediately
    return rule.serve;
  }

  // No rules matched → fall back to flag's default_rollout
  if (flag.default_rollout > 0) {
    if (!userId) return false;
    return getBucket(flag.key, userId) < flag.default_rollout;
  }

  return false;
}

//main core evaluation engine — receives SDK requests, looks up flags by SDK key, evaluates them, and returns results
router.post("/sdk/flags", async (req, res) => {
  const sdkKey = req.headers["x-sdk-key"];
  if (!sdkKey) return res.status(401).json({ error: "Missing X-SDK-Key header" });

  const { userContext = {} } = req.body;

  // console.log("\n[SDK] Request received")
  // console.log("  SDK Key    :", sdkKey)
  // console.log("  userId     :", userContext.userId ?? "(none)")
  // console.log("  attributes :", JSON.stringify(userContext.attributes ?? {}))

  const flags = await getFlagsForSdkKey(sdkKey);
  if (!flags.length) return res.status(404).json({ error: "Invalid SDK key or no flags found" });

  pingEnvironmentBySdkKey(sdkKey).catch(() => {});

  // First pass — evaluate all flags normally
  const result = {};
  for (const flag of flags) {
    result[flag.key] = evaluateFlag(flag, userContext);
  }

  // Second pass — apply prerequisite overrides
  for (const flag of flags) {
    if (!flag.prerequisites?.length) continue;
    for (const prereq of flag.prerequisites) {
      if (result[prereq.required_flag_key] !== prereq.required_value) {
        result[flag.key] = false;
        break;
      }
    }
  }

  res.json({ flags: result });
});

export default router;
