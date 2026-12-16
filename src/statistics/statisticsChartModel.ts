import { uiEnglish } from '../languages/messages';
import type { StatisticsTone } from './types';
export type StatisticsAxis =
  | {
      /** Every enumerated semantic bin must keep a visible label. */
      readonly finite?: boolean | undefined;
      readonly type: 'number';
      readonly domain: readonly [number, number];
      readonly label: string;
      readonly unit?: string | undefined;
      readonly ticks?: readonly number[] | undefined;
      readonly tickLabels?: ReadonlyArray<readonly [number, string]> | undefined;
    }
  | {
      readonly finite?: boolean | undefined;
      readonly type: 'band';
      readonly categories: readonly string[];
      readonly tickLabels?: ReadonlyArray<readonly [string, string]> | undefined;
      readonly label: string;
    };
export interface StatisticsObservation {
  readonly title: string;
  readonly values: ReadonlyArray<{
    readonly label: string;
    readonly value: number | string | null;
    readonly unit?: string | undefined;
    readonly range?:
      | { readonly from: number; readonly to: number; readonly inclusiveMaximum: boolean }
      | undefined;
  }>;
  readonly note?: string | undefined;
}
export interface StatisticsMark {
  readonly observation?: StatisticsObservation | undefined;
  readonly key: string;
  readonly x: number | string;
  readonly y: number | string;
  readonly x2?: number | undefined;
  readonly y2?: number | undefined;
  readonly series?: string | undefined;
  readonly selectionId?: string | undefined;
  readonly label?: string | undefined;
  readonly detail?: string | undefined;
  readonly displayText?: string | undefined;
  readonly weight?: number | undefined;
  readonly numerator?: number | undefined;
  readonly denominator?: number | undefined;
  readonly state?: 'measured' | 'unknown' | 'immature' | 'unavailable' | undefined;
  readonly overdue?: number | undefined;
  readonly selected?: boolean | undefined;
  readonly clockRanges?: ReadonlyArray<NonNullable<StatisticsMark['clock']>> | undefined;
  /** Local-clock geometry uses this constant offset; weight remains actual elapsed minutes. */
  readonly clock?:
    | {
        readonly startMs: number;
        readonly endMs: number;
        readonly offsetMinutes: number;
        readonly localStartMinutes: number;
        readonly localEndMinutes: number;
        readonly startLabel: string;
        readonly endLabel: string;
      }
    | undefined;
}
export interface StatisticsChartModel {
  readonly emptyMessage?: string | undefined;
  readonly activation?: 'week' | undefined;
  /** Horizontal ranking with one mark per ordered y category; presentation mounts a row window. */
  readonly rowViewport?: boolean | undefined;
  readonly id: string;
  readonly accessibleLabel: string;
  readonly kind: 'bars' | 'lines' | 'scatter' | 'heatmap' | 'timeline' | 'network';
  readonly x: StatisticsAxis;
  readonly y: StatisticsAxis;
  readonly series: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly tone: StatisticsTone;
    readonly muted?: boolean | undefined;
  }>;
  readonly marks: readonly StatisticsMark[];
  readonly edges?: ReadonlyArray<{
    readonly from: string;
    readonly to: string;
    readonly selectionId?: string | undefined;
  }>;
  readonly layout?: 'stacked' | 'diverging' | 'facets' | 'density' | undefined;
  readonly intensityScale?:
    { readonly domain: readonly [number, number]; readonly unit: string } | undefined;
  readonly facet?: {
    readonly description?: string | undefined;
    readonly actionId?: string | undefined;
    readonly key: string | undefined;
    readonly label: string;
  };
  readonly guides?: ReadonlyArray<{
    readonly axis: 'x' | 'y';
    readonly value: number;
    readonly label: string;
  }>;
}
export function numeric(
  label: string,
  max: number,
  min = 0,
  unit?: string,
): Extract<StatisticsAxis, { type: 'number' }> {
  return { type: 'number', label, domain: [min, Math.max(min + 1, max)], unit };
}
export function bands(
  label: string,
  categories: readonly string[],
): Extract<StatisticsAxis, { type: 'band' }> {
  return { type: 'band', label, categories };
}

/** Keep category coordinates stable when translated labels coincide. */
export function labeledBands(
  text: typeof uiEnglish,
  label: string,
  labels: (translate: typeof uiEnglish) => string[],
): ReturnType<typeof bands> & { tickLabels: ReadonlyArray<readonly [string, string]> } {
  const categories = labels(uiEnglish);
  const localized = labels(text);
  return {
    ...bands(label, categories),
    tickLabels: categories.map((key, i) => [key, localized[i] ?? key] as const),
  };
}
