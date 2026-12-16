import { uiText } from '../../languages/messages';
import type { ProjectFieldCatalogItem } from '../../projects/projectFields';

export function projectFieldLabel(field: ProjectFieldCatalogItem): string {
  const { id } = field;
  if (id === 'tracked') return uiText('time');
  if (
    id === 'name' ||
    id === 'progress' ||
    id === 'status' ||
    id === 'start' ||
    id === 'end' ||
    id === 'description'
  )
    return uiText(id);
  return field.label;
}
