/** Move to the next provider and let this quota recover. */
export class QuotaExceededError extends Error {}

export class InvalidKeyError extends Error {}

/** A confirmed missing story ends the lookup without spending other providers’ quotas. */
export class StoryNotFoundError extends Error {}

/** An invalid response or temporary outage allows trying the next provider. */
export class ProviderError extends Error {}
