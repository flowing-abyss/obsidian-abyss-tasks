import { uiText } from '../../languages/messages';
import type { StatisticsViewId, StatisticsViewModel } from '../../statistics';
import { openAnchoredPopover, type AnchoredPopover } from '../../ui/anchoredPopover';
import type { InteractionOwnershipPort } from '../../ui/interactionOwnership';

const help = (): Record<StatisticsViewId, readonly string[]> => ({
  rhythm: [
    uiText('createdTasksRiseAboveZeroCompletedAnd'),
    uiText('belowSeeTheCurrentStatusOfNew'),
  ],
  completion: [
    uiText('calendarDaysFromCreationToCompletionFor'),
    uiText('halfFinishedWithinTheMedian90Finished'),
  ],
  deadlines: [uiText('tasksDueInThisPeriodSplitBy'), uiText('belowSeeHowEarlyOrLateTasks')],
  cohorts: [
    uiText('eachRowGroupsTasksCreatedInOne'),
    uiText('openAndCancelledTasksStayInThe'),
    uiText('selectACellToInspectTheWhole'),
  ],
  allocation: [uiText('recordedTimeByProjectTagOrPriority'), uiText('belowSeeHowMuchTimeWentTo')],
  timeline: [
    uiText('recordedSessionsAcrossAWeekBusyWeeks'),
    uiText('emptySpaceMeansNoTimeWasRecorded'),
  ],
  sessions: [
    uiText('theDistributionUsesTheFullLengthsOf'),
    uiText('taskChangesCountDifferentTasksRecordedWithin'),
  ],
  patterns: [
    uiText('recordedMinutesDividedByElapsedCalendarHours'),
    uiText('overlappingSessionsAddTogetherStrongerColorMeans'),
  ],
  movement: [
    uiText('tasksCreatedCompletedAndCancelledInEach'),
    uiText('belowSeeWhetherCompletedTasksWereNew'),
  ],
  aging: [
    uiText('currentOpenTasksByDaysSinceCreation'),
    uiText('marksCanContainSeveralTasksColorOr'),
  ],
  dependencies: [
    uiText('whichUnfinishedTasksOthersAreWaitingFor'),
    uiText('countsCanOverlapPrerequisitesOutsideYourFilters'),
  ],
});

/** Short help for the accepted view, owned by the panel's existing popover lifetime. */
export class StatisticsDetails {
  private popover_abyssPrivate: AnchoredPopover | undefined;
  constructor(private readonly ownership_abyssPrivate?: InteractionOwnershipPort) {}
  open(owner: HTMLElement, anchor: HTMLElement, model: StatisticsViewModel): void {
    if (this.popover_abyssPrivate !== undefined) {
      this.close();
      return;
    }
    const popover = openAnchoredPopover({
      owner,
      anchor,
      boundary: owner,
      preferred: 'below-end',
      cls: 'abyss-statistics-details',
      ownership: this.ownership_abyssPrivate,
      attr: { role: 'dialog', 'aria-label': uiText('aboutValue', { title: model.title }) },
      onClose: (restore) => {
        this.popover_abyssPrivate = undefined;
        if (restore && anchor.isConnected) anchor.focus({ preventScroll: true });
      },
    });
    this.popover_abyssPrivate = popover;
    const element = popover.element;
    element.createEl('h3', { text: uiText('aboutValue', { title: model.title }) });
    for (const paragraph of help()[model.view]) element.createEl('p', { text: paragraph });
    popover.reposition();
  }
  close(): void {
    this.popover_abyssPrivate?.close();
  }
}
