/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments */

// Time modules on the last day of the month: Period(0) without weekdays. For
// every n-th month, ReGaHss used the last day of the month before.
// And on the last of a weekday in the month: Period(6) with weekdays.
// see https://github.com/OpenCCU/OpenCCU/issues/4883

const {
    rega,
    regaLabel,
    initTest,
    cleanupTest,
    requireRegaVersion
} = require('../lib/helper.js');
const {createSysvars, createProgram, value, until} = require('../lib/script-helpers.js');
const {timerScript} = require('../lib/program-builder.js');

require('should');

const LAST = 6;
const MONDAY = 1;
const FRIDAY = 16;
const SUNDAY = 64;
const WORKDAYS = 31;

const number = async name => Number(await value(name));
// time of the day of ReGaHss (its faked clock) in seconds
const secondsOfDay = async () => {
    const {output} = await rega.exec('Write(system.Date("%H:%M:%S"));');
    const [hours, minutes, seconds] = output.split(':').map(Number);
    return (((hours * 60) + minutes) * 60) + seconds;
};

const timeOfDay = seconds => new Date(seconds * 1000).toISOString().slice(11, 19);

// creates a monthly time module, by default on the last day of the month,
// returns its ID
const createTimer = async ({name, time, period = 0, weekdays = 0, repetition = 1, properties = {}}) => {
    const {output} = await rega.exec(timerScript({
        name, type: 'monthly', time: '2027-01-01 ' + time, period,
        properties: {
            Begin: '2027-01-01 00:00:00', Weekdays: weekdays, CalRepetitionValue: repetition, ...properties
        }
    }));
    return Number(output);
};

// a script which writes Next() of a time module
const nextScript = ([begin, repetition]) => `
object tm = dom.CreateObject(OT_CALENDARDP, "LM Next");
tm.Enabled(false);
tm.TimerType(ttCalMonthly);
tm.Time("${begin} 08:00:00");
tm.Begin("${begin} 00:00:00");
tm.Weekdays(0);
tm.Period(0);
tm.CalRepetitionValue(${repetition});
dom.GetObject(ID_CALENDARDPS).Add(tm);
WriteLine(tm.Next());
dom.GetObject(ID_CALENDARDPS).Remove(tm.ID());
dom.DeleteObject(tm.ID());
`;
// the same for the last of the weekdays, monthly or yearly
const nextWeekdayScript = timerType => ([begin, weekdays, repetition]) => nextScript([begin, repetition])
    .replace('ttCalMonthly', timerType)
    .replace('tm.Weekdays(0)', `tm.Weekdays(${weekdays})`)
    .replace('tm.Period(0)', `tm.Period(${LAST})`);
const nextScripts = (cases, script = nextScript) => cases.map(testcase => script(testcase)).join('');
const nextExpected = cases => cases.map(testcase => testcase.at(-1) + ' 08:00:00');

const answered = async name => await value(name) !== '';

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    // fixed in ReGaHss R1.00.0388.0290
    before(function () {
        requireRegaVersion(this, 'R1.00.0388.0290');
    });

    describe('next time of the time modules', function () {
        initTest({sim: false, fixedTime: '2026-12-15 12:00:00 CET', normalOperation: true});

        // [begin, repetition in months, expected date of Next()]
        const cases = [
            // the length of the months
            ['2027-01-01', 1, '2027-01-31'],
            ['2027-01-31', 1, '2027-01-31'],
            ['2027-02-01', 1, '2027-02-28'],
            ['2027-02-28', 1, '2027-02-28'],
            ['2027-03-01', 1, '2027-03-31'],
            ['2027-04-01', 1, '2027-04-30'],
            // leap year
            ['2028-02-01', 1, '2028-02-29'],
            ['2028-02-28', 1, '2028-02-29'],
            ['2028-02-29', 1, '2028-02-29'],
            // (0: every month, as saved by the WebUI without a selection)
            ['2027-02-01', 0, '2027-02-28'],
            // every n-th month, beginning with the one of the begin
            ['2027-02-01', 2, '2027-02-28'],
            ['2027-01-31', 3, '2027-01-31'],
            ['2027-04-30', 3, '2027-04-30'],
            ['2027-02-15', 12, '2027-02-28'],
            // the month of today is no month of the repetition, change of the year
            ['2026-10-31', 1, '2026-12-31'],
            ['2026-10-31', 2, '2026-12-31'],
            ['2026-11-30', 2, '2027-01-31'],
            ['2026-10-01', 3, '2027-01-31'],
            ['2026-11-01', 3, '2027-02-28'],
            ['2026-02-28', 12, '2027-02-28']
        ];
        // [begin, weekdays, repetition in months, expected date of Next()]
        const monthly = [
            // the fourth or the fifth one
            ['2027-02-01', MONDAY, 1, '2027-02-22'],
            ['2027-02-22', MONDAY, 1, '2027-02-22'],
            ['2027-02-23', MONDAY, 1, '2027-03-29'],
            ['2027-03-23', MONDAY, 1, '2027-03-29'],
            ['2027-02-01', SUNDAY, 1, '2027-02-28'],
            ['2027-03-29', SUNDAY, 1, '2027-04-25'],
            ['2028-02-01', FRIDAY, 1, '2028-02-25'],
            // every n-th month
            ['2027-01-30', FRIDAY, 2, '2027-03-26'],
            ['2027-01-29', FRIDAY, 3, '2027-01-29'],
            ['2027-02-27', FRIDAY, 12, '2028-02-25'],
            // the last workday
            ['2027-02-01', WORKDAYS, 1, '2027-02-26'],
            ['2027-03-01', WORKDAYS, 1, '2027-03-31'],
            ['2027-05-01', WORKDAYS, 1, '2027-05-31'],
            ['2027-10-01', WORKDAYS, 1, '2027-10-29']
        ];
        // [begin, weekday, month, expected date of Next()], e.g. the changes
        // to and from daylight saving time
        const yearly = [
            ['2027-01-01', SUNDAY, 3, '2027-03-28'],
            ['2027-03-29', SUNDAY, 3, '2028-03-26'],
            ['2027-03-29', SUNDAY, 10, '2027-10-31'],
            ['2027-11-01', SUNDAY, 10, '2028-10-29']
        ];

        describe('Next()', function () {
            it('should return the last day of the month', async function () {
                this.timeout(30_000);
                const script = nextScripts(cases);
                const {output} = await rega.exec(script);
                output.split('\r\n').slice(0, -1).should.deepEqual(nextExpected(cases));
            });

            it('should return the last weekday of the month', async function () {
                this.timeout(30_000);
                const {output} = await rega.exec(nextScripts(monthly, nextWeekdayScript('ttCalMonthly')));
                output.split('\r\n').slice(0, -1).should.deepEqual(nextExpected(monthly));
            });

            it('should return the last weekday of a month of the year', async function () {
                this.timeout(30_000);
                const {output} = await rega.exec(nextScripts(yearly, nextWeekdayScript('ttCalYearly')));
                output.split('\r\n').slice(0, -1).should.deepEqual(nextExpected(yearly));
            });
        });

        cleanupTest();
    });

    // a time range from 22:00 to 06:00 of the next day
    for (const [fixedTime, expected] of [
        ['2027-02-27 23:00:00 CET', 'out'],
        ['2027-02-28 21:00:00 CET', 'out'],
        ['2027-02-28 23:00:00 CET', 'in'],
        ['2027-03-01 05:00:00 CET', 'in'],
        ['2027-03-01 07:00:00 CET', 'out'],
        ['2027-03-01 23:00:00 CET', 'out']
    ]) {
        describe('time range over midnight at ' + fixedTime, function () {
            initTest({sim: false, fixedTime, normalOperation: true});

            describe('condition', function () {
                it('should be "' + expected + '"', async function () {
                    this.timeout(30_000);
                    await createSysvars({'LM Result': 'string', 'LM Trigger': 'number'});
                    const timer = await createTimer({
                        name: 'LM Range', time: '22:00:00', properties: {CalDuration: 8 * 3600}
                    });
                    const trigger = {sysvar: 'LM Trigger', value: 1};
                    await createProgram({
                        name: 'LM Check',
                        rules: [
                            {conditions: [[{...trigger, trigger: 'update'}, {timer, trigger: 'check'}]], destinations: [{script: 'dom.GetObject("LM Result").State("in");'}]},
                            {conditions: [[{...trigger, trigger: 'check'}]], destinations: [{script: 'dom.GetObject("LM Result").State("out");'}]}
                        ]
                    });
                    await rega.exec('dom.RTUpdate(0); dom.GetObject("LM Trigger").State(1);');
                    await until(answered.bind(null, 'LM Result'), true, 10_000);
                    const result = await value('LM Result');
                    result.should.equal(expected);
                });
            });

            cleanupTest();
        });
    }

    // [start of ReGaHss, time module which is due, time module which is not]
    const lastDay = {repetition: 1};
    // (from January on)
    const lastDayOfOther = {repetition: 2};
    const lastMonday = {period: LAST, weekdays: MONDAY};
    for (const [faketime, due, notDue] of [
        ['2027-02-28 12:00:00 CET', lastDay, lastDayOfOther],
        ['2028-02-29 12:00:00 CET', lastDay, lastDayOfOther],
        // (change to standard time)
        ['2027-10-31 12:00:00 CET', lastDay, lastDayOfOther],
        // the last Monday is the fourth one, the fourth one of five, the fifth one
        ['2027-02-22 12:00:00 CET', lastMonday, {period: 5, weekdays: MONDAY}],
        ['2027-03-22 12:00:00 CET', {period: 4, weekdays: MONDAY}, lastMonday],
        ['2027-03-29 12:00:00 CEST', lastMonday, {period: 4, weekdays: MONDAY}]
    ]) {
        describe('programs on ' + faketime, function () {
            initTest({sim: false, faketime, normalOperation: true});

            describe('programs', function () {
                it('should only run if the time module is due', async function () {
                    this.timeout(60_000);
                    await createSysvars({'LM Due': 'number', 'LM Not Due': 'number'});
                    const start = await secondsOfDay();
                    for (const [name, properties, time] of [['LM Not Due', notDue, start + 15], ['LM Due', due, start + 17]]) {
                        // eslint-disable-next-line no-await-in-loop
                        const timer = await createTimer({name, time: timeOfDay(time), ...properties});
                        // eslint-disable-next-line no-await-in-loop
                        await createProgram({name, rules: [{conditions: [[{timer}]], destinations: [{sysvar: name, value: 1}]}]});
                    }

                    await rega.exec('dom.RTUpdate(1);');
                    // (otherwise the check of the program not due proves nothing)
                    const ready = await secondsOfDay();
                    ready.should.be.below(start + 15, 'programs created too late');
                    await until(number.bind(null, 'LM Due'), 1, 45_000);
                    const notRun = await number('LM Not Due');
                    notRun.should.equal(0);
                });
            });

            cleanupTest();
        });
    }
});
