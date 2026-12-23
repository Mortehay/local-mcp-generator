# Core Engineering Standards

These defaults apply across languages and frameworks. Project-specific
instructions and established safe patterns take precedence.

## Design and changes

- Understand the existing system before changing it. Prefer the smallest clear
  change that solves the stated need.
- Keep responsibilities explicit. Add layers and abstractions when they reduce
  real duplication or isolate a meaningful boundary.
- Preserve public behavior unless the change intentionally updates its contract.
- Make side effects, ownership, authorization, and failure behavior visible.
- Avoid hidden work in constructors, lifecycle callbacks, signals, or global
  state when an explicit call is clearer.

## Security and data

- Treat input from users, files, services, databases, and queues as data to
  validate at the relevant boundary.
- Enforce authentication and authorization on the server. UI gating is not an
  access-control boundary.
- Do not log or return secrets, credentials, tokens, or sensitive payloads.
- Use transactions, idempotency, locking, and retries when they protect a
  concrete consistency or delivery requirement.
- Keep schema and data changes safe for existing records. Follow the project's
  rollout and rollback process.

## Errors and observability

- Handle failures where the code can recover, translate them, or add useful
  context. Let unexpected failures surface to the configured error boundary.
- Give users actionable errors without exposing internal traces or unsafe
  exception details.
- Log meaningful operational events with enough context to investigate them,
  while omitting sensitive values.

## Testing and review

- Test behavior and failure modes that matter to users or system integrity.
- Choose the narrowest test boundary that proves the behavior; add integration
  coverage when cross-layer contracts are at risk.
- Use focused regression checks for authorization, state transitions,
  persistence, task retries, and externally visible contracts as relevant.
- Treat lint, format, type, and test results as evidence; do not claim a check
  passed unless it ran.

## Automate mechanical rules

Use the project's current tools rather than adding a second tool for the same
job. Good candidates for automation include:

| Check | Typical tool |
|---|---|
| Formatting and import order | Formatter and import/lint rules |
| Common correctness and style issues | Language/framework linter |
| Static type errors | Python type checker or TypeScript compiler |
| Accessibility patterns | UI accessibility lint rules |
| Behavioral regressions | Unit, integration, and end-to-end tests |
| Framework configuration errors | Framework system checks |

Keep architecture choices, transaction scope, component boundaries, API design,
and project-specific exceptions documented and reviewed. Add custom automated
rules only when the convention is stable and the check has low false-positive
cost.
