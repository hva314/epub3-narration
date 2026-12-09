// The one place the site reads the time or makes a random id; everything else takes them as
// parameters, so the same inputs give the same book and tests can pass their own.
export const systemNow = (): Date => new Date();
export const randomId = (): string => crypto.randomUUID();
