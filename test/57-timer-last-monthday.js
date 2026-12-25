/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments */

// Time modules on the last day of the month: Period(0) without weekdays. For
// every n-th month, ReGaHss used the last day of the month before.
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

const number = async name => Number(await value(name));
// time of the day of ReGaHss (its faked clock) in seconds
const secondsOfDay = async () => {
    const {output} = await rega.exec('Write(system.Date("%H:%M:%S"));');
    const [hours, minutes, seconds] = output.split(':').map(Number);
    return (((hours * 60) + minutes) * 60) + seconds;
};

const timeOfDay = seconds => new Date(seconds * 1000).toISOString().slice(11, 19);

// creates a time module on the last day of the month, returns its ID
const createTimer = async ({name, time, repetition, properties = {}}) => {
    const {output} = await rega.exec(timerScript({
        name, type: 'monthly', time: '2027-01-01 ' + time, period: 0,
        properties: {
            Begin: '2027-01-01 00:00:00', Weekdays: 0, CalRepetitionValue: repetition, ...properties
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
const nextScripts = cases => cases.map(testcase => nextScript(testcase)).join('');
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

        describe('Next()', function () {
            it('should return the last day of the month', async function () {
                this.timeout(30_000);
                const script = nextScripts(cases);
                const {output} = await rega.exec(script);
                output.split('\r\n').slice(0, -1).should.deepEqual(nextExpected(cases));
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
                        name: 'LM Range', time: '22:00:00', repetition: 1, properties: {CalDuration: 8 * 3600}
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

    // Programs on the last day of every month and of every second month from
    // January on, the latter is not due (2027-10-31: change to standard time)
    for (const faketime of ['2027-02-28 12:00:00 CET', '2028-02-29 12:00:00 CET', '2027-10-31 12:00:00 CET']) {
        describe('programs on ' + faketime, function () {
            initTest({sim: false, faketime, normalOperation: true});

            describe('programs', function () {
                it('should run on the last day of a month of the repetition', async function () {
                    this.timeout(60_000);
                    await createSysvars({'LM Due': 'number', 'LM Not Due': 'number'});
                    const start = await secondsOfDay();
                    for (const [name, repetition, time] of [['LM Not Due', 2, start + 15], ['LM Due', 1, start + 17]]) {
                        // eslint-disable-next-line no-await-in-loop
                        const timer = await createTimer({name, time: timeOfDay(time), repetition});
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
