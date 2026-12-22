const field = (key, label, type = 'text', options) => ({ key, label, type, options });

export const coreContactFields = [
  field('name', 'Name'),
  field('email', 'Email', 'email'),
  field('phone', 'Phone', 'tel'),
  field('store', 'Store or company'),
  field('externalId', 'User ID'),
];

export const contactGroups = [
  { title: 'Identity and ownership', fields: [
    field('firstName', 'First name', 'readonly'),
    field('lastName', 'Last name', 'readonly'),
    field('role', 'Contact type', 'select', ['User', 'Lead', 'Visitor']),
    field('ownerId', 'Owner', 'member'),
    field('ownerName', 'Owner name', 'readonly'),
    field('account', 'Account ID'),
    field('accountName', 'Account name'),
    field('leadCategory', 'Lead category'),
    field('emailDomain', 'Email domain', 'readonly'),
    field('emailVerified', 'Email verified', 'boolean'),
    field('phoneCountry', 'Phone number country'),
    field('whatsappNumber', 'WhatsApp number', 'tel'),
    field('avatarUrl', 'Avatar URL', 'url'),
    field('id', 'Contact ID', 'readonly'),
    field('workspaceId', 'Workspace ID', 'readonly'),
  ] },
  { title: 'Activity', fields: [
    field('customerSince', 'Contact created', 'timestamp'),
    field('updatedAt', 'Profile updated', 'timestamp'),
    field('firstSeenAt', 'First seen', 'datetime'),
    field('signedUpAt', 'Signed up', 'datetime'),
    field('lastSeenAt', 'Last seen', 'datetime'),
    field('lastContactedAt', 'Last contacted', 'datetime'),
    field('lastRepliedAt', 'Last heard from', 'datetime'),
    field('lastEmailOpenedAt', 'Last opened email', 'datetime'),
    field('lastEmailClickedAt', 'Last clicked an email link', 'datetime'),
    field('lastSurveyReceivedAt', 'Last survey received', 'datetime'),
    field('webSessions', 'Web sessions', 'count'),
    field('recentPageViews', 'Recent page views', 'list'),
    field('conversationRating', 'Conversation rating'),
  ] },
  { title: 'Location and language', fields: [
    field('country', 'Country'), field('region', 'Region'), field('city', 'City'),
    field('timezone', 'Time zone'), field('continentCode', 'Continent code'),
    field('countryCode', 'Country code'), field('languageOverride', 'Language override'),
    field('browserLanguage', 'Browser language'),
  ] },
  { title: 'Browser and mobile', fields: [
    field('browser', 'Browser'), field('browserVersion', 'Browser version'),
    field('browserSessions', 'Browser sessions', 'count'), field('os', 'Operating system'),
    ...['iOS', 'Android'].flatMap(platform => {
      const prefix = platform.toLowerCase();
      return [
        field(prefix + 'AppName', platform + ' app'),
        field(prefix + 'AppVersion', platform + ' app version'),
        field(prefix + 'Device', platform + ' device'),
        field(prefix + 'OsVersion', platform + ' OS version'),
        field(prefix + 'SdkVersion', platform + ' SDK version'),
        field(prefix + 'LastSeenAt', 'Last seen on ' + platform, 'datetime'),
        field(prefix + 'Sessions', platform + ' sessions', 'count'),
      ];
    }),
  ] },
  { title: 'Acquisition', fields: [
    field('referralUrl', 'Referral URL', 'url'),
    field('utmCampaign', 'UTM campaign'), field('utmContent', 'UTM content'),
    field('utmMedium', 'UTM medium'), field('utmSource', 'UTM source'), field('utmTerm', 'UTM term'),
  ] },
  { title: 'Messaging preferences', fields: [
    field('unsubscribedFromEmails', 'Unsubscribed from email', 'boolean'),
    field('markedEmailAsSpam', 'Marked email as spam', 'boolean'),
    field('hasHardBounced', 'Email hard bounced', 'boolean'),
    field('smsConsent', 'SMS consent', 'boolean'),
    field('unsubscribedFromSms', 'Unsubscribed from SMS', 'boolean'),
    field('enabledPushMessaging', 'Push notifications enabled', 'boolean'),
    field('subscriptionOptIns', 'Subscription opt-ins', 'list'),
    field('subscriptionOptOuts', 'Subscription opt-outs', 'list'),
  ] },
  { title: 'Tags and associations', fields: [
    field('tags', 'Tags', 'list'), field('companies', 'Companies', 'list'),
    field('socialProfiles', 'Social profiles', 'list'), field('mergeHistory', 'Merge history', 'list'),
  ] },
];

// Inline SVG icons for the contacts area (inline markup works under the desk CSP; data: URIs do not).
const peopleIconPaths = {
  building: '<path d="M3.75 15.25V3.5a.75.75 0 0 1 .75-.75h6a.75.75 0 0 1 .75.75v11.75M11.25 7.25h2.25a.75.75 0 0 1 .75.75v7.25M2.25 15.25h13.5M6.25 5.75h2.5M6.25 8.5h2.5M6.25 11.25h2.5"/>',
  archive: '<rect x="2.5" y="3" width="13" height="3.5" rx="1"/><path d="M3.5 6.5v7.25c0 .69.56 1.25 1.25 1.25h8.5c.69 0 1.25-.56 1.25-1.25V6.5M7.25 9.5h3.5"/>',
  filter: '<path d="M2.75 3.75h12.5l-4.75 5.5v4.25l-3 1.75v-6z"/>',
  lead: '<circle cx="7.5" cy="6" r="2.75"/><path d="M2.75 15c.4-2.6 2.3-4.25 4.75-4.25 1 0 1.9.27 2.65.75M13.75 10.5v4.5M11.5 12.75H16"/>',
  sparkle: '<path d="M8 2.75l1.35 3.9 3.9 1.35-3.9 1.35L8 13.25l-1.35-3.9L2.75 8l3.9-1.35zM13.5 11.75l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55z"/>',
  upload: '<path d="M9 11.75V3.25M5.75 6.5 9 3.25l3.25 3.25M3 11.25v2.5c0 .83.67 1.5 1.5 1.5h9c.83 0 1.5-.67 1.5-1.5v-2.5"/>',
  download: '<path d="M9 2.75v8.5M5.75 8 9 11.25 12.25 8M3 11.25v2.5c0 .83.67 1.5 1.5 1.5h9c.83 0 1.5-.67 1.5-1.5v-2.5"/>',
  list: '<path d="M7 4.75h8M7 9h8M7 13.25h8M3.25 4.75h.5M3.25 9h.5M3.25 13.25h.5"/>',
  tag: '<path d="M2.75 3.4v4.85c0 .2.08.39.22.53l6.4 6.4c.3.3.77.3 1.06 0l4.45-4.45c.3-.3.3-.77 0-1.06l-6.4-6.4a.75.75 0 0 0-.53-.22H3.4a.65.65 0 0 0-.65.65z"/><circle cx="6" cy="6.25" r="1"/>',
  plus: '<path d="M9 3.75v10.5M3.75 9h10.5"/>',
};
export const peopleIcon = name =>
  `<svg class="pd-icon" viewBox="0 0 18 18" aria-hidden="true" focusable="false">${peopleIconPaths[name] || ''}</svg>`;
