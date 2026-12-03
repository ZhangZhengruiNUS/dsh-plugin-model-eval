import publicDistribution from '../channels/public.json' with {type:'json'};

type RuntimeDistribution = Pick<typeof publicDistribution,
  'packageName' | 'apiPrefix' | 'dataDirectory' | 'dataOwner' | 'preferencePrefix'>;

declare const __MODEL_EVAL_DISTRIBUTION__: RuntimeDistribution;

// Source execution and previews use public defaults; both bundles receive the
// same immutable build-time identity so the client cannot switch data channels.
export const distribution: Readonly<RuntimeDistribution> = Object.freeze(
  typeof __MODEL_EVAL_DISTRIBUTION__ === 'undefined' ? publicDistribution : __MODEL_EVAL_DISTRIBUTION__,
);
