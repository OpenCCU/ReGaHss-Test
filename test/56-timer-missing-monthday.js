/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments */

// Time modules on a day that not every month has: the fifth weekday, the
// 29th to 31st day and the 29th of February. In a month without the day,
// ReGaHss used the day of the date in the following month: a time module on
// the fifth Monday triggered e.g. on the first Monday (2027-02-01) or on a
// Saturday (2027-06-05), and Next() of the others returned a day of the
// following month. Such months and years are skipped now.
// see https://github.com/OpenCCU/OpenCCU/issues/4960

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

const MONDAY = 1;
const SUNDAY = 64;
const WEEKEND = 96;
const NONE = 0;

const number = async name => Number(await value(name));
// time of the day of ReGaHss (its faked clock) in seconds
const secondsOfDay = async () => {
    const {output} = await rega.exec('Write(system.Date("%H:%M:%S"));');
    const [hours, minutes, seconds] = output.split(':').map(Number);
    return (((hours * 60) + minutes) * 60) + seconds;
};

const timeOfDay = seconds => new Date(seconds * 1000).toISOString().slice(11, 19);
const triggered = async name => await number(name) === 1;

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    // fixed in ReGaHss R1.00.0388.0290
    before(function () {
        requireRegaVersion(this, 'R1.00.0388.0290');
    });

    describe('next time of the time modules', function () {
        initTest({sim: false, fixedTime: '2026-12-15 12:00:00 CET', normalOperation: true});

        // [begin, weekdays (0: day of the month), n-th weekday or day, repetition (months) or month (yearly), expected date of Next()]
        const monthly = [
            // the fifth weekday
            ['2027-01-01', MONDAY, 5, 1, '2027-03-29'],
            ['2027-02-01', MONDAY, 5, 1, '2027-03-29'],
            ['2027-03-29', MONDAY, 5, 1, '2027-03-29'],
            ['2027-03-30', MONDAY, 5, 1, '2027-05-31'],
            ['2027-06-01', MONDAY, 5, 1, '2027-08-30'],
            ['2027-06-01', SUNDAY, 5, 1, '2027-08-29'],
            ['2027-12-01', MONDAY, 5, 1, '2028-01-31'],
            ['2027-02-01', MONDAY, 5, 2, '2027-08-30'],
            ['2027-02-01', MONDAY, 5, 12, '2044-02-29'],
            ['2027-03-29', SUNDAY, 5, 1, '2027-05-30'],
            // (the n-th day of the weekend in weeks after the first one)
            ['2027-02-01', WEEKEND, 5, 1, '2027-05-29'],
            // the fourth weekday exists in each month
            ['2027-02-01', MONDAY, 4, 1, '2027-02-22'],
            ['2027-02-23', MONDAY, 4, 1, '2027-03-22'],
            // days of the month
            ['2027-02-01', NONE, 31, 1, '2027-03-31'],
            ['2027-04-05', NONE, 31, 1, '2027-05-31'],
            ['2027-04-05', NONE, 31, 2, '2027-08-31'],
            ['2027-01-31', NONE, 30, 1, '2027-03-30'],
            ['2027-02-01', NONE, 29, 1, '2027-03-29'],
            ['2028-02-01', NONE, 29, 1, '2028-02-29'],
            ['2027-02-01', NONE, 28, 1, '2027-02-28'],
            // days that never come
            ['2027-02-01', NONE, 30, 12, ''],
            ['2027-02-01', NONE, 32, 1, '']
        ];
        const yearly = [
            ['2027-01-01', MONDAY, 5, 5, '2027-05-31'],
            ['2027-01-01', MONDAY, 5, 6, '2031-06-30'],
            ['2027-01-01', MONDAY, 5, 2, '2044-02-29'],
            ['2027-01-01', NONE, 29, 2, '2028-02-29'],
            ['2028-03-01', NONE, 29, 2, '2032-02-29'],
            // (the year of a month still to come was one year late)
            ['2027-02-10', NONE, 24, 12, '2027-12-24'],
            ['2027-12-24', NONE, 24, 12, '2027-12-24'],
            ['2027-12-25', NONE, 24, 12, '2028-12-24'],
            ['2027-01-01', MONDAY, 1, 5, '2027-05-03'],
            ['2027-01-01', NONE, 30, 2, '']
        ];

        const next = async (timerType, cases) => {
            const script = cases.map(([begin, weekdays, period, repetition]) => `
object tm = dom.CreateObject(OT_CALENDARDP, "MM Next");
tm.Enabled(false);
tm.TimerType(${timerType});
tm.Time("${begin} 08:00:00");
tm.Begin("${begin} 00:00:00");
tm.Weekdays(${weekdays});
tm.Period(${period});
tm.CalRepetitionValue(${repetition});
dom.GetObject(ID_CALENDARDPS).Add(tm);
WriteLine(tm.Next());
dom.GetObject(ID_CALENDARDPS).Remove(tm.ID());
dom.DeleteObject(tm.ID());
`).join('');
            const {output} = await rega.exec(script);
            return output.split('\r\n').slice(0, -1);
        };

        const expected = cases => cases.map(testcase => testcase.at(-1) && testcase.at(-1) + ' 08:00:00');

        describe('Next()', function () {
            it('should skip months without the day', async function () {
                this.timeout(30_000);
                const lines = await next('ttCalMonthly', monthly);
                lines.should.deepEqual(expected(monthly));
            });

            it('should skip years without the day', async function () {
                this.timeout(30_000);
                const lines = await next('ttCalYearly', yearly);
                lines.should.deepEqual(expected(yearly));
            });
        });

        cleanupTest();
    });

    // [start of ReGaHss, position of the Monday which triggers, position which does not]
    for (const [faketime, due, notDue] of [
        ['2027-02-01 12:00:00 CET', 1, 5],
        ['2027-03-29 12:00:00 CEST', 5, 4]
    ]) {
        describe('programs on Monday, ' + faketime, function () {
            initTest({sim: false, faketime, normalOperation: true});

            describe('programs', function () {
                it('should only run the program of the Monday number ' + due, async function () {
                    this.timeout(60_000);
                    await createSysvars({'MM Due': 'number', 'MM Not Due': 'number'});
                    // (the times of the day depend on the time now, as the
                    // start of ReGaHss takes longer on some architectures)
                    const start = await secondsOfDay();
                    for (const [name, period, time] of [['MM Not Due', notDue, start + 15], ['MM Due', due, start + 17]]) {
                        // eslint-disable-next-line no-await-in-loop
                        const {output} = await rega.exec(timerScript({
                            name, type: 'monthly', time: '2027-01-01 ' + timeOfDay(time), period,
                            properties: {Begin: '2027-01-01 00:00:00', Weekdays: MONDAY, CalRepetitionValue: 1}
                        }));
                        // eslint-disable-next-line no-await-in-loop
                        await createProgram({
                            name, rules: [{conditions: [[{timer: Number(output)}]], destinations: [{sysvar: name, value: 1}]}]
                        });
                    }

                    await rega.exec('dom.RTUpdate(1);');
                    // (otherwise the check of the program not due proves nothing)
                    const ready = await secondsOfDay();
                    ready.should.be.below(start + 15, 'programs created too late');
                    await until(triggered.bind(null, 'MM Due'), true, 45_000);
                    const notRun = await number('MM Not Due');
                    notRun.should.equal(0);
                });
            });

            cleanupTest();
        });
    }
});
