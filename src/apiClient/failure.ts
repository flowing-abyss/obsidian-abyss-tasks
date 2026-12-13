export class ClientFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function required<T>(value: T | undefined): T {
  if (value === undefined) throw new ClientFailure('UNSUPPORTED', 'This operation is unavailable.');
  return value;
}
