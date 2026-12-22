const field = (key, label, type = 'text') => ({ id: 'company:' + key, key, label, type, company: true });
export const companyFilterFields = [
  field('name', 'Company name'), field('externalId', 'Company ID'), field('plan', 'Company plan'),
  field('website', 'Company website'), field('industry', 'Company industry'), field('size', 'Company size', 'number'),
  field('monthlySpend', 'Company monthly spend', 'number'), field('webSessions', 'Company web sessions', 'number'),
  field('signedUpAt', 'Company signed up', 'date'), field('lastSeenAt', 'Company last seen', 'date'),
  field('createdAt', 'Company record created', 'date'), field('updatedAt', 'Company record updated', 'date'),
];
