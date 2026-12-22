import { contactGroups, coreContactFields } from './contact-fields.js';

const option = (id, label, input) => ({ id, label, input });
const known = [option('unknown', 'Is unknown'), option('known', 'Has any value')];
const equality = input => [option('is', 'Is', input), option('is_not', 'Is not', input)];
const textMatch = [
  option('contains', 'Contains', 'text'), option('contains_word', 'Contains exact word', 'text'),
  option('starts', 'Starts with', 'text'), option('ends', 'Ends with', 'text'),
  option('not_contains', 'Does not contain', 'text'),
];
const dateMatch = [
  option('on', 'Is on', 'date'), option('before', 'Is before', 'date'), option('after', 'Is after', 'date'),
  option('days_less', 'Less than … days ago', 'days'),
  option('days_more', 'More than … days ago', 'days'), option('days_exact', 'Exactly … days ago', 'days'),
];

export const filterOperators = {
  text: [...textMatch, ...equality('text'), ...known],
  number: [...equality('number'), option('more', 'Greater than', 'number'), option('less', 'Less than', 'number'),
    option('at_least', 'At least', 'number'), option('at_most', 'At most', 'number'), ...known],
  boolean: [option('true', 'Is true'), option('false', 'Is false'), ...known],
  date: [...dateMatch, ...known],
  select: [...equality('option'), ...known],
  member: [...equality('member'), ...known],
  list: [option('has', 'Includes', 'text'), option('lacks', 'Does not include', 'text'), ...textMatch, ...known],
  segment: [option('in', 'Is in', 'segment'), option('not_in', 'Is not in', 'segment')],
  event: [
    option('occurred', 'Occurred'), option('never', 'Never occurred'),
    option('count_is', 'Occurred exactly … times', 'count'),
    option('count_more', 'Occurred more than … times', 'count'),
    option('count_less', 'Occurred fewer than … times', 'count'),
    option('count_at_least', 'Occurred at least … times', 'count'),
    option('within', 'Occurred in the last … days', 'duration'),
    option('not_within', 'Did not occur in the last … days', 'duration'),
    ...['first', 'last'].flatMap(metric => dateMatch.map(condition => ({
      ...condition, id: `${metric}_${condition.id}`,
      label: `${metric === 'first' ? 'First occurrence' : 'Last occurrence'} · ${condition.label.toLowerCase()}`,
    }))),
  ],
};

export const contactFilterGroups = [
  { title: 'Contact details', fields: coreContactFields },
  ...contactGroups,
].map(group => ({
  title: group.title,
  fields: group.fields.map(field => ({
    ...field, id: `contact:${field.key}`, type: ['id', 'workspaceId'].includes(field.key) ? 'number'
      : { count: 'number', datetime: 'date', timestamp: 'date', readonly: 'text',
        email: 'text', tel: 'text', url: 'text' }[field.type] || field.type,
  })),
}));

export const segmentFilter = { id: 'segment', label: 'Segment membership', type: 'segment' };
export const filterDepth = 2;
export const filterLimit = 30;
