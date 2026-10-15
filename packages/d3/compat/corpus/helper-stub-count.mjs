let invocations = 0;

export function record() {
  invocations += 1;
}

export function stubInvocations() {
  return invocations;
}

export function resetStubInvocations() {
  invocations = 0;
}
