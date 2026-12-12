// Independently declared UTC expectations; never derived from nextOccurrence.
export const calendarCases = {
  'Europe/Berlin': [
    ['daily target in spring gap', '2026-03-28T12:00:00Z', {frequency:'daily',time:'02:30'}, '2026-03-29T01:30:00.000Z'],
    ['daily after shifted occurrence', '2026-03-29T01:30:00Z', {frequency:'daily',time:'02:30'}, '2026-03-30T00:30:00.000Z'],
    ['daily before spring gap', '2026-03-29T00:00:00Z', {frequency:'daily',time:'02:30'}, '2026-03-29T01:30:00.000Z'],
    ['weekly Monday from gap Sunday', '2026-03-29T12:00:00Z', {frequency:'weekly',time:'02:30',day:1}, '2026-03-30T00:30:00.000Z'],
    ['weekly after shifted Sunday', '2026-03-29T01:30:00Z', {frequency:'weekly',time:'02:30',day:0}, '2026-04-05T00:30:00.000Z'],
    ['weekly target in spring gap', '2026-03-28T12:00:00Z', {frequency:'weekly',time:'02:30',day:0}, '2026-03-29T01:30:00.000Z'],
    ['daily after first overlap', '2026-10-25T00:30:00Z', {frequency:'daily',time:'02:30'}, '2026-10-26T01:30:00.000Z'],
    ['daily inside second overlap', '2026-10-25T01:15:00Z', {frequency:'daily',time:'02:30'}, '2026-10-26T01:30:00.000Z'],
  ],
  'America/New_York': [
    ['daily target in spring gap', '2026-03-07T12:00:00Z', {frequency:'daily',time:'02:30'}, '2026-03-08T07:30:00.000Z'],
    ['daily after shifted occurrence', '2026-03-08T07:30:00Z', {frequency:'daily',time:'02:30'}, '2026-03-09T06:30:00.000Z'],
    ['weekly Monday from gap Sunday', '2026-03-08T12:00:00Z', {frequency:'weekly',time:'02:30',day:1}, '2026-03-09T06:30:00.000Z'],
    ['weekly after shifted Sunday', '2026-03-08T07:30:00Z', {frequency:'weekly',time:'02:30',day:0}, '2026-03-15T06:30:00.000Z'],
    ['daily chooses first overlap', '2026-11-01T04:00:00Z', {frequency:'daily',time:'01:30'}, '2026-11-01T05:30:00.000Z'],
    ['daily after first overlap', '2026-11-01T05:30:00Z', {frequency:'daily',time:'01:30'}, '2026-11-02T06:30:00.000Z'],
    ['weekly inside second overlap', '2026-11-01T06:15:00Z', {frequency:'weekly',time:'01:30',day:0}, '2026-11-08T06:30:00.000Z'],
  ],
  'Australia/Lord_Howe': [
    ['daily target in half-hour gap', '2026-10-03T02:00:00Z', {frequency:'daily',time:'02:15'}, '2026-10-03T15:45:00.000Z'],
    ['daily after half-hour shift', '2026-10-03T15:45:00Z', {frequency:'daily',time:'02:15'}, '2026-10-04T15:15:00.000Z'],
    ['weekly Monday from gap Sunday', '2026-10-04T02:00:00Z', {frequency:'weekly',time:'02:15',day:1}, '2026-10-04T15:15:00.000Z'],
    ['weekly after half-hour shift', '2026-10-03T15:45:00Z', {frequency:'weekly',time:'02:15',day:0}, '2026-10-10T15:15:00.000Z'],
    ['daily after first half-hour overlap', '2026-04-04T14:45:00Z', {frequency:'daily',time:'01:45'}, '2026-04-05T15:15:00.000Z'],
    ['weekly inside second half-hour overlap', '2026-04-04T15:00:00Z', {frequency:'weekly',time:'01:45',day:0}, '2026-04-11T15:15:00.000Z'],
  ],
  'UTC': [
    ['daily at exact boundary', '2026-12-31T09:00:00Z', {frequency:'daily',time:'09:00'}, '2027-01-01T09:00:00.000Z'],
    ['daily before boundary', '2026-12-31T08:59:59.999Z', {frequency:'daily',time:'09:00'}, '2026-12-31T09:00:00.000Z'],
    ['daily after boundary with milliseconds', '2026-12-31T09:00:00.001Z', {frequency:'daily',time:'09:00'}, '2027-01-01T09:00:00.000Z'],
    ['daily across leap day', '2028-02-28T09:00:00Z', {frequency:'daily',time:'09:00'}, '2028-02-29T09:00:00.000Z'],
    ['weekly across year end', '2026-12-31T10:00:00Z', {frequency:'weekly',time:'09:00',day:5}, '2027-01-01T09:00:00.000Z'],
    ['weekly at exact boundary', '2027-01-01T09:00:00Z', {frequency:'weekly',time:'09:00',day:5}, '2027-01-08T09:00:00.000Z'],
    ['once is an absolute instant', '2026-03-28T12:00:00Z', {frequency:'once',onceAt:'2026-03-29T01:30:00Z'}, '2026-03-29T01:30:00.000Z'],
    ['interval is elapsed minutes', '2026-03-29T00:45:00Z', {frequency:'interval',intervalMinutes:60}, '2026-03-29T01:45:00.000Z'],
    ['daily in year zero', '0000-02-28T09:00:00Z', {frequency:'daily',time:'09:00'}, '0000-02-29T09:00:00.000Z'],
    ['daily in year 99', '0099-12-31T09:00:00Z', {frequency:'daily',time:'09:00'}, '0100-01-01T09:00:00.000Z'],
    ['daily in year 100', '0100-02-28T09:00:00Z', {frequency:'daily',time:'09:00'}, '0100-03-01T09:00:00.000Z'],
    ['daily in expanded year', '+010000-01-01T09:00:00Z', {frequency:'daily',time:'09:00'}, '+010000-01-02T09:00:00.000Z'],
  ],
  'America/Santiago': [
    ['daily target in midnight gap', '2026-09-05T16:00:00Z', {frequency:'daily',time:'00:30'}, '2026-09-06T04:30:00.000Z'],
    ['daily after midnight gap', '2026-09-06T05:00:00Z', {frequency:'daily',time:'00:30'}, '2026-09-07T03:30:00.000Z'],
    ['weekly Monday from midnight gap Sunday', '2026-09-06T16:00:00Z', {frequency:'weekly',time:'00:30',day:1}, '2026-09-07T03:30:00.000Z'],
  ],
  'Pacific/Apia': [
    ['daily target on skipped date shifts forward', '2011-12-29T22:00:00Z', {frequency:'daily',time:'09:00'}, '2011-12-30T19:00:00.000Z'],
    ['weekly target on skipped Friday shifts forward', '2011-12-29T22:00:00Z', {frequency:'weekly',time:'09:00',day:5}, '2011-12-30T19:00:00.000Z'],
    ['weekly already-past nominal date stays past', '2011-12-30T10:00:00Z', {frequency:'weekly',time:'09:00',day:5}, '2012-01-05T19:00:00.000Z'],
    ['daily after skipped-date occurrence', '2011-12-30T19:00:00Z', {frequency:'daily',time:'09:00'}, '2011-12-31T19:00:00.000Z'],
  ],
};

export const transitionCases = {
  'Europe/Berlin': {time:'02:30',before:'2026-03-28T12:00:00Z',gap:'2026-03-29T01:30:00.000Z',late:'2026-03-29T04:00:00Z',next:'2026-03-30T00:30:00.000Z',following:'2026-03-31T00:30:00.000Z',weekly:'2026-04-05T00:30:00.000Z'},
  'America/New_York': {time:'02:30',before:'2026-03-07T12:00:00Z',gap:'2026-03-08T07:30:00.000Z',late:'2026-03-08T12:00:00Z',next:'2026-03-09T06:30:00.000Z',following:'2026-03-10T06:30:00.000Z',weekly:'2026-03-15T06:30:00.000Z'},
  'Australia/Lord_Howe': {time:'02:15',before:'2026-10-03T02:00:00Z',gap:'2026-10-03T15:45:00.000Z',late:'2026-10-04T02:00:00Z',next:'2026-10-04T15:15:00.000Z',following:'2026-10-05T15:15:00.000Z',weekly:'2026-10-10T15:15:00.000Z'},
};
