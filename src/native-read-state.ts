export type NativeReadState<T> = {
  identity: string;
  data: T;
  error: string;
  errorStatus?: number;
  accessDenied?: boolean;
  loading: boolean;
  refreshing: boolean;
  hasData: boolean;
  settled: boolean;
  stale: boolean;
};
export function emptyNativeRead<T>(
  identity: string,
  initial: T,
  enabled = true,
): NativeReadState<T> {
  return {
    identity,
    data: initial,
    error: "",
    loading: enabled,
    refreshing: false,
    hasData: false,
    settled: !enabled,
    stale: false,
  };
}
export function beginNativeRead<T>(
  previous: NativeReadState<T>,
  identity: string,
  initial: T,
): NativeReadState<T> {
  const state =
    previous.identity === identity
      ? previous
      : emptyNativeRead(identity, initial);
  // Successful empty lists and failed initial reads have also settled. A poll
  // must never replace either of those with a fresh loading placeholder.
  return { ...state, loading: !state.settled, refreshing: state.settled };
}
export function failNativeRead<T>(
  previous: NativeReadState<T>,
  identity: string,
  initial: T,
  error: string,
  status = 0,
): NativeReadState<T> {
  const retain =
    previous.identity === identity &&
    previous.hasData &&
    ![401, 403, 404, 410].includes(status);
  return {
    identity,
    data: retain ? previous.data : initial,
    error,
    errorStatus: status,
    accessDenied:
      [401, 403, 404, 410].includes(status) ||
      (previous.identity === identity && previous.accessDenied === true),
    loading: false,
    refreshing: false,
    hasData: retain,
    settled: true,
    stale: retain,
  };
}
