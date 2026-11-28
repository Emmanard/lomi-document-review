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
