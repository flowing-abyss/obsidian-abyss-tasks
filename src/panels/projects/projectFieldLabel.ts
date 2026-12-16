import { uiText } from '../../languages/messages';
import { findProjectFieldById, type ProjectFieldCatalogItem } from '../../projects/projectFields';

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

export function projectFieldLabelById(
  fields: readonly ProjectFieldCatalogItem[],
  id: string,
): string {
  const field = findProjectFieldById(fields, id);
  return field === undefined ? id : projectFieldLabel(field);
}
