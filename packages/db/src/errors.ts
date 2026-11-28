export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ExtractionInProgressError extends Error {
  constructor() {
    super("The current version is still being extracted; wait for it to finish before uploading another.");
    this.name = "ExtractionInProgressError";
  }
}

export class VersionNotCurrentError extends Error {
  constructor() {
    super("Only values of the document's current version can be reviewed.");
    this.name = "VersionNotCurrentError";
  }
}

export class RetryNotAllowedError extends Error {
  constructor(readonly status: string) {
    super(`The current version is ${status}; only a failed extraction can be retried.`);
    this.name = "RetryNotAllowedError";
  }
}
