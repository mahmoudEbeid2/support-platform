/** Safe to show to the user as is. */
export class UserError extends Error {
  override name = "UserError";
}

export class ForbiddenError extends UserError {
  override name = "ForbiddenError";
  constructor(message = "You don't have permission to do this.") {
    super(message);
  }
}
