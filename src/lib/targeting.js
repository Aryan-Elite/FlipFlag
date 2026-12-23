export const TARGETING_OPERATORS = Object.freeze([
  "in",
  "contains",
  "startsWith",
  "endsWith",
  "matches",
]);

const MAX_REGEX_LENGTH = 256;

function hasRiskyRegexStructure(pattern) {
  // Reject backreferences, lookarounds, and quantified groups containing
  // repetition or alternation; these patterns can trigger costly backtracking.
  if (/\\[1-9]|\(\?[=!<]/.test(pattern)) return true;
  return /\((?:[^()\\]|\\.)*[+*{](?:[^()\\]|\\.)*\)[+*{]/.test(pattern)
    || /\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)[+*{]/.test(pattern);
}

export function validateTargetingRule({ fieldName, operator = "in", values }) {
  if (typeof fieldName !== "string" || !fieldName.trim()) {
    return "fieldName is required";
  }
  if (!TARGETING_OPERATORS.includes(operator)) {
    return `Unsupported operator. Use one of: ${TARGETING_OPERATORS.join(", ")}`;
  }
  if (!Array.isArray(values) || values.length === 0 || values.some((value) => typeof value !== "string" || !value.length)) {
    return "values must be a non-empty array of non-empty strings";
  }
  if (operator === "matches") {
    if (values.length !== 1) return "matches requires exactly one regular expression";
    if (values[0].length > MAX_REGEX_LENGTH) return `Regular expressions must be ${MAX_REGEX_LENGTH} characters or fewer`;
    if (hasRiskyRegexStructure(values[0])) {
      return "This regular expression uses a potentially slow construct; simplify it before saving";
    }
    try {
      new RegExp(values[0]);
    } catch {
      return "Invalid regular expression";
    }
  }
  return null;
}

export function matchesTargetingRule(operator, values, userValue) {
  if (typeof userValue !== "string") return false;
  switch (operator) {
    case "in":
      return values.includes(userValue);
    case "contains":
      return values.some((value) => userValue.includes(value));
    case "startsWith":
      return values.some((value) => userValue.startsWith(value));
    case "endsWith":
      return values.some((value) => userValue.endsWith(value));
    case "matches":
      // Compile without stateful flags; persisted patterns are validated on write.
      try {
        return new RegExp(values[0]).test(userValue);
      } catch {
        return false;
      }
    default:
      return false;
  }
}
