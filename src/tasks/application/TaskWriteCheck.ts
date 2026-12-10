/** The native transaction supplies a check against its exact file and candidate bytes. */
export type TaskWriteCheck = (() => boolean) & {
  readonly candidate?: (retains: () => boolean) => void;
};
export function withTaskWriteCheck(check: TaskWriteCheck, extra: () => boolean): TaskWriteCheck {
  return Object.assign(() => check() && extra(), check);
}
