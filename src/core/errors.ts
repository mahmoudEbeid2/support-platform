/** Safe to show to the user as is. */
export class UserError extends Error {
  override name = "UserError";
}

/** The page asks for the person's own password, and then tries again. */
export class ConfirmError extends UserError {
  override name = "ConfirmError";
  constructor() {
    super("Confirm your password first.");
  }
}

export class ForbiddenError extends UserError {
  override name = "ForbiddenError";
  constructor(message = "You don't have permission to do this.") {
    super(message);
  }
}
