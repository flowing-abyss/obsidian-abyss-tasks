import { APICallError } from 'ai';
import type { CommandKey } from '../../languages/messages';
import { commandEnglish, commandRef, displayCommand, type CommandRef } from '../commandMessages';
export type ProviderFailureCode =
  | 'plan-storage'
  | 'plan-desktop'
  | 'plan-sign-in'
  | 'plan-permission'
  | 'plan-limit'
  | 'plan-revoke'
  | 'compatible-unavailable'
  | 'missing-key'
  | 'secret-storage'
  | 'authentication'
  | 'billing'
  | 'rate-limit'
  | 'unavailable'
  | 'invalid-response'
  | 'invalid-request'
  | 'query-too-long'
  | 'cancelled'
  | 'timeout'
  | 'busy'
  | 'too-large';
const messages: Record<ProviderFailureCode, CommandKey> = {
  'plan-storage': 'planStorage',
  'plan-desktop': 'planDesktop',
  'plan-sign-in': 'planSignIn',
  'plan-permission': 'planPermission',
  'plan-limit': 'planLimit',
  'plan-revoke': 'planRevoke',
  'compatible-unavailable': 'customServerRequiresDesktop',
  'missing-key': 'missingKey',
  'secret-storage': 'secretStorage',
  authentication: 'authentication',
  billing: 'billing',
  'rate-limit': 'rateLimit',
  unavailable: 'providerUnavailable',
  'invalid-response': 'invalidResponse',
  'invalid-request': 'invalidRequest',
  'query-too-long': 'queryTooLong',
  cancelled: 'cancelled',
  timeout: 'timeout',
  busy: 'busy',
  'too-large': 'providerSizeLimit',
};
/** Only this safe error crosses into UI, diagnostics or session state. */
export class ProviderFailure extends Error {
  readonly ref: CommandRef;
  constructor(readonly code: ProviderFailureCode) {
    const ref = commandRef(messages[code]);
    super(commandEnglish(ref));
    this.ref = ref;
    this.name = 'ProviderFailure';
  }

  get displayMessage(): string {
    return displayCommand(this.message, this.ref);
  }
}
/** Retry only generation, before any returned tool call can execute. */
export function providerRetryable(cause: unknown): boolean {
  if (!APICallError.isInstance(cause))
    return cause instanceof ProviderFailure && ['unavailable', 'rate-limit'].includes(cause.code);
  if (cause.isRetryable) return true;
  if (cause.statusCode !== 400 || cause.url !== 'https://api.cerebras.ai/v1/chat/completions')
    return false;
  const parserFailure = (value: unknown): boolean => {
    const envelope = errorRecord(value);
    const error = errorRecord('error' in envelope ? envelope.error : envelope);
    return (
      'type' in error &&
      error.type === 'generation_error' &&
      'code' in error &&
      error.code === 'parser_error'
    );
  };
  if (parserFailure(cause.data)) return true;
  if (cause.responseBody === undefined || cause.responseBody.length > 65536) return false;
  try {
    return parserFailure(JSON.parse(cause.responseBody) as unknown);
  } catch {
    return false;
  }
}
export function providerFailure(error: unknown, depth = 0): ProviderFailure {
  if (error instanceof ProviderFailure) return error;
  const data = errorRecord(error);
  const status = 'statusCode' in data ? data.statusCode : undefined;
  const http = httpFailure(status);
  if (http !== undefined) return http;
  if (isAbortFailure(data)) return new ProviderFailure('cancelled');
  if (isParseFailure(data)) return new ProviderFailure('invalid-response');
  if ('cause' in data && depth < 4) return providerFailure(data.cause, depth + 1);
  return new ProviderFailure('unavailable');
}

function isParseFailure(data: object): boolean {
  return (
    'name' in data && (data.name === 'AI_JSONParseError' || data.name === 'AI_TypeValidationError')
  );
}

function errorRecord(error: unknown): object {
  return typeof error === 'object' && error !== null ? error : {};
}

function isAbortFailure(data: object): boolean {
  return 'name' in data && data.name === 'AbortError';
}

function httpFailure(status: unknown): ProviderFailure | undefined {
  if (status === 401 || status === 403) return new ProviderFailure('authentication');
  if (status === 402) return new ProviderFailure('billing');
  if (status === 429) return new ProviderFailure('rate-limit');
  return undefined;
}
