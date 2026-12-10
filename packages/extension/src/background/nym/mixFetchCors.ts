/**
 * mix-fetch 1.4.2 accepts this mode. DOM `RequestInit['mode']` does not.
 * The value is forwarded unchanged; only the type is wider than the DOM union.
 */
export type MixFetchRequestInit = Omit<RequestInit, 'mode'> & {
  mode?: NonNullable<RequestInit['mode']> | 'unsafe-ignore-cors';
};
