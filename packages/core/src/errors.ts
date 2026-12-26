/** A business rule was broken. Outer layers can show the message to the user. */
export class DomainError extends Error {
  override readonly name = "DomainError";
}
