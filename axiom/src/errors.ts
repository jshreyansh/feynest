export interface AxiomFailureLog {
  error_code: string;
  stage: string;
  ids: Record<string, string>;
  message: string;
}

export interface AxiomErrorOptions {
  errorCode: string;
  stage: string;
  ids?: Record<string, string | null | undefined>;
}

function normalizeIds(
  ids: Record<string, string | null | undefined> | undefined,
): Record<string, string> {
  const normalized: Record<string, string> = {};
  if (!ids) return normalized;

  for (const [key, value] of Object.entries(ids)) {
    if (value === undefined || value === null || value === "") {
      continue;
    }
    normalized[key] = value;
  }

  return normalized;
}

export class AxiomError extends Error {
  readonly errorCode: string;
  readonly stage: string;
  readonly ids: Record<string, string>;

  constructor(message: string, options: AxiomErrorOptions) {
    super(message);
    this.name = "AxiomError";
    this.errorCode = options.errorCode;
    this.stage = options.stage;
    this.ids = normalizeIds(options.ids);
  }
}

export function toFailureLog(
  error: unknown,
  fallback: AxiomErrorOptions,
): AxiomFailureLog {
  if (error instanceof AxiomError) {
    return {
      error_code: error.errorCode,
      stage: error.stage,
      ids: error.ids,
      message: error.message,
    };
  }

  if (error instanceof Error) {
    return {
      error_code: fallback.errorCode,
      stage: fallback.stage,
      ids: normalizeIds(fallback.ids),
      message: error.message,
    };
  }

  return {
    error_code: fallback.errorCode,
    stage: fallback.stage,
    ids: normalizeIds(fallback.ids),
    message: String(error),
  };
}

export function writeFailureLog(
  error: unknown,
  fallback: AxiomErrorOptions,
  writer: (message: string) => void = console.error,
): AxiomFailureLog {
  const payload = toFailureLog(error, fallback);
  writer(JSON.stringify(payload));
  return payload;
}
