import { ClientError } from '../errors/clienterror';
import type { IValidation } from 'typia';

export type ParseResult<T> =
  | { success: true; data: T }
  | { success: false; error: ClientError };

function invalidFieldError(field: string): ClientError {
  return new ClientError(`Invalid ${field}`);
}

function missingFieldError(field: string): ClientError {
  return new ClientError(`Required argument: ${field} missing.`);
}

/** Give custom field checks the same failure result as a Typia type mismatch. */
export function invalid(field: string) {
  return { success: false, error: invalidFieldError(field) } as const;
}

/** Give custom field checks the same failure result as a missing required field. */
export function missing(field: string) {
  return { success: false, error: missingFieldError(field) } as const;
}

/**
 * Turns the first Typia failure into the ClientError the API has always used for bad input:
 * a missing field reads "Required argument: <field> missing.", anything else "Invalid <field>".
 */
export function toClientError(failure: IValidation.IFailure): ClientError {
  const [error] = failure.errors;
  const field = error.path.replace(/^\$input\.?/, '') || 'request';
  if (error.value === undefined) {
    return missingFieldError(field);
  }
  return invalidFieldError(field);
}

/** Optionally normalize input before validation and map Typia failures to BWS errors. */
export function parser<T>(
  validate: (input: unknown) => IValidation<T>,
  normalize?: (input: unknown) => unknown
): (input: unknown) => ParseResult<T> {
  return input => {
    const result = validate(normalize ? normalize(input) : input);
    if (!result.success) return { success: false, error: toClientError(result) };
    return result;
  };
}

/**
 * Removes top-level null fields. Clients may send null for an optional field, which the API has
 * always treated as absent; dropping it keeps null out of the optional-field types the service uses.
 */
export function dropNulls(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== null));
}
