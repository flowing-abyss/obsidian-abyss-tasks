import type { ListViewState } from '../settings/types';
import {
  isMalformedTaskKanbanSettings,
  normalizeTaskKanbanSettings,
  type TaskKanbanSettings,
} from './taskKanbanSettings';

export const CANVAS_MIN_SCALE = 0.000001;
export const CANVAS_MAX_SCALE = 2.4;

/** Point on the graph under the center of the visible pane. */
export interface CanvasViewport {
  readonly centerX: number;
  readonly centerY: number;
  readonly scale: number;
}

export function readCanvasViewport(value: unknown): CanvasViewport | undefined {
  if (!isRecord(value)) return;
  const { centerX, centerY, scale } = value;
  if (
    typeof centerX !== 'number' ||
    !Number.isFinite(centerX) ||
    typeof centerY !== 'number' ||
    !Number.isFinite(centerY) ||
    typeof scale !== 'number' ||
    !Number.isFinite(scale) ||
    scale < CANVAS_MIN_SCALE ||
    scale > CANVAS_MAX_SCALE
  )
    return;
  return { centerX, centerY, scale };
}

export interface TaskCanvasSettings extends Pick<
  TaskKanbanSettings,
  'sortBy' | 'hiddenStatuses' | 'descriptionLines' | 'showMetadata'
> {
  /** Older views with an explicit field keep that field as the primary order. */
  branchOrder?: boolean;
  showGrid: boolean;
  showUnlinked: boolean;
  unlinkedFilter: 'active' | 'all';
  unlinkedRows: 1 | 2;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeTaskCanvasSettings(value: unknown): TaskCanvasSettings {
  const raw = isRecord(value) ? value : {};
  const { sortBy, hiddenStatuses, descriptionLines, showMetadata } = normalizeTaskKanbanSettings(
    raw,
    'date',
  );
  return {
    sortBy,
    hiddenStatuses,
    descriptionLines,
    showMetadata,
    ...(typeof raw['branchOrder'] === 'boolean'
      ? { branchOrder: raw['branchOrder'] }
      : raw['sortBy'] === undefined && { branchOrder: true }),
    showGrid: raw['showGrid'] !== false,
    showUnlinked: raw['showUnlinked'] !== false,
    unlinkedFilter: raw['unlinkedFilter'] === 'all' ? 'all' : 'active',
    unlinkedRows: raw['unlinkedRows'] === 2 ? 2 : 1,
  };
}

export function defaultTaskCanvasSettings(): TaskCanvasSettings {
  return normalizeTaskCanvasSettings(undefined);
}

function malformedCanvasOptions(value: Record<string, unknown>): boolean {
  const { unlinkedFilter, unlinkedRows } = value;
  return (
    [value['branchOrder'], value['showGrid'], value['showUnlinked']].some(
      (option) => option !== undefined && typeof option !== 'boolean',
    ) ||
    (unlinkedFilter !== undefined && unlinkedFilter !== 'active' && unlinkedFilter !== 'all') ||
    (unlinkedRows !== undefined && unlinkedRows !== 1 && unlinkedRows !== 2)
  );
}

export function isMalformedTaskCanvasSettings(value: unknown): boolean {
  if (value === undefined) return false;
  if (!isRecord(value)) return true;
  return (
    malformedCanvasOptions(value) ||
    isMalformedTaskKanbanSettings({
      sortBy: value['sortBy'],
      hiddenStatuses: value['hiddenStatuses'],
      descriptionLines: value['descriptionLines'],
      showMetadata: value['showMetadata'],
    })
  );
}

export function taskCanvasCustomized(view: ListViewState): boolean {
  return (
    JSON.stringify(normalizeTaskCanvasSettings(view.canvas)) !==
    JSON.stringify(defaultTaskCanvasSettings())
  );
}
