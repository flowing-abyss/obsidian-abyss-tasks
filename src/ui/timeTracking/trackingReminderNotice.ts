import { countWord, uiText } from '../../languages/messages';
export function createTrackingReminderMessage(
  doc: Document,
  title: string,
  minutes: number,
): DocumentFragment {
  const fragment = doc.adoptNode(createFragment());
  const content = fragment.createDiv({ cls: 'abyss-tracking-reminder' });
  content.createDiv({
    cls: 'abyss-tracking-reminder-time',
    text: uiText('trackingForValueValue', {
      minutes,
      value2: countWord('minute', minutes),
    }),
  });
  const text = title.replace(/\s+/gu, ' ').trim();
  content.createDiv({ cls: 'abyss-tracking-reminder-title', text, attr: { title: text } });
  return fragment;
}
