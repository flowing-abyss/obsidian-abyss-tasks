import { canonicalPlan, canonicalTree, readWithCoverage } from '../apiClient/reads';
import { rethrowClientFailure } from './commandTypes';

export const commandRead: typeof readWithCoverage = (...args) =>
  readWithCoverage(...args).catch(rethrowClientFailure);

export const canonicalCommandPlan: typeof canonicalPlan = (...args) =>
  canonicalPlan(...args).catch(rethrowClientFailure);

export const canonicalCommandTree: typeof canonicalTree = (...args) =>
  canonicalTree(...args).catch(rethrowClientFailure);
