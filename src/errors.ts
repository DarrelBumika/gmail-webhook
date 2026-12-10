export class PermanentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentError';
  }
}

export class NotConfiguredError extends Error {
  constructor(section: string) {
    super(`not configured: ${section}`);
    this.name = 'NotConfiguredError';
  }
}

export class RetryableError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'RetryableError';
  }
}
