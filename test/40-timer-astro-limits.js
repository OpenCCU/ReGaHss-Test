/* global describe, step, before, after */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, unicorn/no-await-expression-member */

// Tests the limits of the begin and the end of the time ranges from sunrise or
// sunset (tm.CalStartEarliest(), tm.CalStartLatest(), tm.CalEndEarliest(),
// tm.CalEndLatest(): times of the day in seconds, -1: none) and the end of a
// time range from sunrise at sunrise (tm.CalEndAtSunrise()), e.g. "from 15
// minutes before sunrise, but not before 06:30, until sunset, but not after
// 22:00", "from 06:00 (earliest and latest) until sunrise" or "from sunset
// until 23:00".
// - The limits of a time range from sunrise are on the day of the sunrise.
//   The limits of the end of a time range from sunset before 12:00 are on the
//   next day; the limits of its begin before 12:00 are not used.
// - A latest limit wins over an earliest one after it.
// - With a duration, the limits of the end are not used.
// - A begin after the end due to the limits gives no time range on that day,
//   only a point of time at the end (the condition is not in the time range).
// ReGaHss runs with a fixed clock in Berlin on 2024-06-15/16 (sunrise 04:44,
// sunset 21:28 CEST as computed by ReGaHss).
// see https://github.com/OpenCCU/OpenCCU/issues/4828

const {
    regaLabel,
    regaPreload,
    ReGaInstance,
    requireRegaVersion
} = require('../lib/helper.js');
const {programScript, timerScript} = require('../lib/program-builder.js');

require('should');

const sleep = ms => new Promise(resolve => {
    setTimeout(resolve, ms);
});

const date = '2024-06-15';
const nextDate = '2024-06-16';

// time of the day in seconds
const hm = (hours, minutes = 0) => (hours * 3600) + (minutes * 60);

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    let instance = null;
    let sunrise = null;
    let sunset = null;
    let propertyId = null;

    const exec = async script => (await instance.exec(script)).output;
    const object = id => `dom.GetObject(${id})`;
    // Next() of a time module in seconds
    const next = async id => Number(await exec(`Write(${object(id)}.Next().ToInteger());`));
    // a local time in seconds
    const at = async time => Number(await exec(`Write(("${time}").ToTime().ToInteger());`));
    // creates a time module and returns its ID
    const createTimer = async (name, timer) => {
        const id = Number(await exec(timerScript({name, ...timer})));
        id.should.be.above(0, 'time module ' + name + ' not created');
        return id;
    };

    // a time range from sunrise or sunset (an offset of 0 minutes, in CET),
    // valid from before the test
    const day = (properties = {}) => ({
        type: 'daily', sunOffset: 'afterSunrise', time: '1970-01-01 01:00:00', properties: {Begin: '2024-06-01', ...properties}
    });
    const night = (properties = {}) => ({
        type: 'daily', sunOffset: 'afterSunset', time: '1970-01-01 01:00:00', properties: {Begin: '2024-06-01', ...properties}
    });

    // starts ReGaHss with a fixed clock in Berlin
    const start = async (fixedTime, copyRegadom = true) => {
        if (instance) {
            await instance.stop();
        }

        instance = new ReGaInstance({name: 'timer-astro-limits', fixedTime});
        instance.copyRegadom = copyRegadom;
        await instance.start({testFile: __filename});
        await instance.ready();
        await instance.waitFor(/ReGa entering normal operation/);
        // (the location is changed like the WebUI does)
        await exec('system.Latitude(52.5); system.Longitude(13.4); var x = dom.ChangedTimeManually();');
    };

    // checks with programs whether the time modules are in their time range
    // ("in" or "out"), triggered by a system variable
    const inRange = async timers => {
        await exec(`
object list = dom.GetObject(ID_SYSTEM_VARIABLES);
object sv = dom.CreateObject(OT_VARDP, "TL In Range");
list.Add(sv.ID());
sv.ValueType(ivtString);
sv.ValueSubType(istChar8859);
sv.State("");
sv = dom.CreateObject(OT_VARDP, "TL Check Trigger");
list.Add(sv.ID());
sv.ValueType(ivtFloat);
sv.ValueSubType(istGeneric);
sv.ValueMin(0);
sv.ValueMax(1000);
sv.State(0);
dom.RTUpdate(0);
`);
        const states = {};
        for (const [index, [name, timer]] of Object.entries(timers).entries()) {
            // (each time module is created right before its program, as the
            // time modules not used by a program are deleted when a program
            // is created)
            const trigger = {sysvar: 'TL Check Trigger', value: index + 1};
            const timerId = await createTimer('TL ' + name, timer);
            const id = await exec(programScript({
                name: 'TL Check ' + name,
                rules: [
                    {conditions: [[{...trigger, trigger: 'update'}, {timer: timerId, trigger: 'check'}]], destinations: [{script: 'dom.GetObject("TL In Range").State("in");'}]},
                    {conditions: [[{...trigger, trigger: 'check'}]], destinations: [{script: 'dom.GetObject("TL In Range").State("out");'}]}
                ]
            }));
            Number(id).should.be.above(0, 'program not created: ' + id);
            await exec('dom.RTUpdate(0);');
            // (initializes the time module, which the timer thread may not have
            // done yet after dom.RTUpdate())
            await next(timerId);
            states[name] = await checkRange(index);
        }

        return states;
    };

    // triggers the check of the program of the time module with the given
    // index of inRange() and returns its result ("in" or "out")
    const checkRange = async index => {
        await exec(`dom.GetObject("TL In Range").State(""); dom.GetObject("TL Check Trigger").State(${index + 1});`);
        let state = '';
        const deadline = Date.now() + 5000;
        while (state === '' && Date.now() < deadline) {
            await sleep(50);
            state = await exec('Write(dom.GetObject("TL In Range").Value());');
        }

        return state;
    };

    // added in ReGaHss R1.00.0388.0280
    before(function () {
        // libfaketime (fixed clock) and a preloaded sanitizer runtime (ASan)
        // deadlock at the start of ReGaHss, thus the tests are skipped
        // (reported as pending) there like the other time based tests
        if (regaPreload) {
            return this.skip();
        }

        requireRegaVersion(this, 'R1.00.0388.0280');
    });

    describe('init', function () {
        step('should start ReGaHss at noon [' + regaLabel + ']', async function () {
            this.timeout(60_000);
            await start(date + ' 12:00:00 CEST');
            sunrise = await exec('Write(system.SunriseTime("%H:%M:%S"));');
            sunset = await exec('Write(system.SunsetTime("%H:%M:%S"));');
            sunrise.should.match(/^04:\d\d:00$/);
            sunset.should.match(/^21:\d\d:00$/);
        });
    });

    describe('properties', function () {
        step('should set and get the limits (-1 or 0 to 86399 seconds)', async function () {
            this.timeout(30_000);
            propertyId = await createTimer('TL Property', day());
            const tm = object(propertyId);
            for (const method of ['CalStartEarliest', 'CalStartLatest', 'CalEndEarliest', 'CalEndLatest']) {
                (await exec(`Write(${tm}.${method}());`)).should.equal('-1', method);
                (await exec(`Write(${tm}.${method}(0) # "|" # ${tm}.${method}());`)).should.equal('true|0', method);
                (await exec(`Write(${tm}.${method}(86399) # "|" # ${tm}.${method}());`)).should.equal('true|86399', method);
                const logged = instance.waitFor(new RegExp(`WARNING: ${method}\\(\\): 86400 is not -1 or between 0 and 86399 seconds`), {buffered: false, timeout: 10_000});
                (await exec(`Write(${tm}.${method}(86400) # "|" # ${tm}.${method}(-2) # "|" # ${tm}.${method}());`)).should.equal('false|false|86399', method);
                await logged;
                (await exec(`Write(${tm}.${method}(-1) # "|" # ${tm}.${method}());`)).should.equal('true|-1', method);
            }

            (await exec(`Write(${tm}.CalEndAtSunrise());`)).should.equal('false');
            (await exec(`Write(${tm}.CalEndAtSunrise(true) # "|" # ${tm}.CalEndAtSunrise());`)).should.equal('true|true');
            // (kept for the saved DOM)
            (await exec(`Write(${tm}.CalStartEarliest(${hm(6, 30)}) # ${tm}.CalStartLatest(${hm(7)}) # ${tm}.CalEndEarliest(${hm(20)}) # ${tm}.CalEndLatest(${hm(22)}));`)).should.equal('truetruetruetrue');
        });
    });

    describe('Next() at noon', function () {
        step('should limit the end of a time range from sunrise', async function () {
            this.timeout(30_000);
            // (at noon in the time range: the next trigger time is its end)
            (await next(await createTimer('TL Day', day()))).should.equal(await at(date + ' ' + sunset));
            (await next(await createTimer('TL Day Not After', day({CalEndLatest: hm(20)})))).should.equal(await at(date + ' 20:00:00'));
            (await next(await createTimer('TL Day Not Before', day({CalEndEarliest: hm(22, 30)})))).should.equal(await at(date + ' 22:30:00'));
            // (limits which do not apply)
            (await next(await createTimer('TL Day Not After Later', day({CalEndLatest: hm(23)})))).should.equal(await at(date + ' ' + sunset));
            (await next(await createTimer('TL Day Not Before Earlier', day({CalEndEarliest: hm(20)})))).should.equal(await at(date + ' ' + sunset));
            // (a fixed end: earliest and latest)
            (await next(await createTimer('TL Day Until 23', day({CalEndEarliest: hm(23), CalEndLatest: hm(23)})))).should.equal(await at(date + ' 23:00:00'));
            // (a limit exact to the second)
            (await next(await createTimer('TL Day Seconds', day({CalEndLatest: hm(20) + 30})))).should.equal(await at(date + ' 20:00:30'));
            // (a latest limit before an earliest one wins)
            (await next(await createTimer('TL Day Latest Wins', day({CalEndEarliest: hm(22, 30), CalEndLatest: hm(20)})))).should.equal(await at(date + ' 20:00:00'));
            // (the limit after the end offset)
            (await next(await createTimer('TL Day End Offset', day({CalEndOffset: 3600, CalEndLatest: hm(22)})))).should.equal(await at(date + ' 22:00:00'));
        });

        step('should not limit the end of a time range with a duration', async function () {
            this.timeout(30_000);
            // (from sunrise for 10 hours: ends at 14:44)
            const regular = await next(await createTimer('TL Duration', day({CalDuration: 36_000})));
            (await next(await createTimer('TL Duration Limit', day({CalDuration: 36_000, CalEndLatest: hm(13)})))).should.equal(regular);
        });

        step('should limit the begin of a time range from sunset from 12:00', async function () {
            this.timeout(30_000);
            // (at noon before the time range: the next trigger time is its begin)
            (await next(await createTimer('TL Night', night()))).should.equal(await at(date + ' ' + sunset));
            (await next(await createTimer('TL Night Not Before', night({CalStartEarliest: hm(22, 30)})))).should.equal(await at(date + ' 22:30:00'));
            (await next(await createTimer('TL Night Not After', night({CalStartLatest: hm(20)})))).should.equal(await at(date + ' 20:00:00'));
            // (a fixed begin: earliest and latest)
            (await next(await createTimer('TL Night From 20', night({CalStartEarliest: hm(20), CalStartLatest: hm(20)})))).should.equal(await at(date + ' 20:00:00'));
            // (limits of the begin before 12:00 are not used)
            (await next(await createTimer('TL Night Morning', night({CalStartEarliest: hm(1)})))).should.equal(await at(date + ' ' + sunset));
        });
    });

    describe('Next() before sunrise', function () {
        step('should start ReGaHss at 03:00', async function () {
            this.timeout(60_000);
            await start(date + ' 03:00:00 CEST');
        });

        step('should limit the begin of a time range from sunrise', async function () {
            this.timeout(30_000);
            (await next(await createTimer('TL Day', day()))).should.equal(await at(date + ' ' + sunrise));
            (await next(await createTimer('TL Day Not Before', day({CalStartEarliest: hm(6, 30)})))).should.equal(await at(date + ' 06:30:00'));
            (await next(await createTimer('TL Day Not After', day({CalStartLatest: hm(4)})))).should.equal(await at(date + ' 04:00:00'));
            // (the limit after the offset of the begin: 15 minutes before sunrise,
            // set when the time module is created: see 'changed time module' for
            // an offset changed later)
            const offset = await createTimer('TL Day Offset', day({CalStartEarliest: hm(4, 40), CalStartOffset: -900}));
            (await next(offset)).should.equal(await at(date + ' 04:40:00'));
        });

        step('should end a time range from sunrise at sunrise', async function () {
            this.timeout(30_000);
            // (from 03:30 until 15 minutes after sunrise)
            const id = await createTimer('TL Morning', day({
                CalStartEarliest: hm(3, 30), CalStartLatest: hm(3, 30), CalEndAtSunrise: true, CalEndOffset: 900
            }));
            (await next(id)).should.equal(await at(date + ' 03:30:00'));
        });

        step('should end a time range from sunset of the day before by the limits of the next morning', async function () {
            this.timeout(30_000);
            // (in the time range of the night before: the next trigger time is its end)
            (await next(await createTimer('TL Night', night()))).should.equal(await at(date + ' ' + sunrise));
            (await next(await createTimer('TL Night Not After', night({CalEndLatest: hm(3, 30)})))).should.equal(await at(date + ' 03:30:00'));
            (await next(await createTimer('TL Night Not Before', night({CalEndEarliest: hm(6)})))).should.equal(await at(date + ' 06:00:00'));
        });
    });

    describe('conditions', function () {
        step('should check the time ranges with limits at 04:00', async function () {
            this.timeout(120_000);
            await start(date + ' 04:00:00 CEST');
            (await inRange({
                // (03:30 until sunrise + 15 minutes)
                Morning: day({
                    CalStartEarliest: hm(3, 30), CalStartLatest: hm(3, 30), CalEndAtSunrise: true, CalEndOffset: 900
                }),
                // (06:00 until sunrise: no time range in June)
                MorningLate: day({CalStartEarliest: hm(6), CalStartLatest: hm(6), CalEndAtSunrise: true}),
                // (sunset until 03:30 of the next morning: ended)
                NightNotAfter: night({CalEndLatest: hm(3, 30)}),
                // (sunset until 06:00 of the next morning)
                NightNotBefore: night({CalEndEarliest: hm(6)}),
                Night: night()
            })).should.eql({
                Morning: 'in', MorningLate: 'out', NightNotAfter: 'out', NightNotBefore: 'in', Night: 'in'
            });
        });

        step('should end the time range from 03:30 at sunrise (not at sunset)', async function () {
            this.timeout(30_000);
            // (at 04:00 in the time range: the next trigger time is its end, 15 minutes after sunrise)
            const id = Number(await exec('Write(dom.GetObject("TL Morning").ID());'));
            (await next(id)).should.equal(await at(date + ' ' + sunrise) + 900);
        });

        step('should check the time ranges with limits at 22:00', async function () {
            this.timeout(120_000);
            await start(date + ' 22:00:00 CEST');
            (await inRange({
                // (sunrise until sunset, but not before 22:30: ends at 22:30)
                DayNotBefore: day({CalEndEarliest: hm(22, 30)}),
                // (sunset until 23:00 of the same evening)
                NightUntil23: night({CalEndEarliest: hm(23), CalEndLatest: hm(23)}),
                // (sunset, but not before 22:30)
                NightNotBefore: night({CalStartEarliest: hm(22, 30)}),
                // (not before 23:00 until sunset: no time range)
                DayEmpty: day({CalStartEarliest: hm(23)}),
                Night: night()
            })).should.eql({
                DayNotBefore: 'in', NightUntil23: 'in', NightNotBefore: 'out', DayEmpty: 'out', Night: 'in'
            });
        });

        step('should trigger a time range ending at 23:00 of the same evening and the next one', async function () {
            this.timeout(30_000);
            const id = Number(await exec('Write(dom.GetObject("TL NightUntil23").ID());'));
            (await next(id)).should.equal(await at(date + ' 23:00:00'));
        });

        step('should trigger a time range without time range on a day at its end', async function () {
            this.timeout(30_000);
            // (at 22:00: the point of time at sunset has passed, the next one is at sunset of the next day)
            const id = Number(await exec('Write(dom.GetObject("TL DayEmpty").ID());'));
            const nextSunset = await exec(`Write(system.SunsetTime("%H:%M:%S", ("${nextDate} 12:00:00").ToTime()));`);
            (await next(id)).should.equal(await at(nextDate + ' ' + nextSunset));
        });
    });

    describe('changed time module', function () {
        // (an enabled time module changed by a script after its trigger times
        // were computed, before the timer thread is reinitialized by
        // dom.RTUpdate(): Next() and the conditions used the properties before
        // the change)
        // fixed in ReGaHss R1.00.0388.0284
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0284');
        });

        step('should start ReGaHss at 03:00', async function () {
            this.timeout(60_000);
            await start(date + ' 03:00:00 CEST');
        });

        step('should use the changed offset and limits of the begin for Next()', async function () {
            this.timeout(30_000);
            const id = await createTimer('TL Changed Next', day({CalStartEarliest: hm(4, 40)}));
            const tm = object(id);
            (await next(id)).should.equal(await at(date + ' ' + sunrise));
            // (15 minutes before sunrise, but not before 04:40)
            (await exec(`Write(${tm}.CalStartOffset(-900));`)).should.equal('true');
            (await next(id)).should.equal(await at(date + ' 04:40:00'));
            // (without the limit: 15 minutes before sunrise)
            (await exec(`Write(${tm}.CalStartEarliest(-1));`)).should.equal('true');
            (await next(id)).should.equal(await at(date + ' ' + sunrise) - 900);
            // (not after 04:00)
            (await exec(`Write(${tm}.CalStartLatest(${hm(4)}));`)).should.equal('true');
            (await next(id)).should.equal(await at(date + ' 04:00:00'));
        });

        step('should check the time range with the changed offset of the begin', async function () {
            this.timeout(120_000);
            // (at 03:00 before the time range from sunrise)
            (await inRange({Changed: day()})).should.eql({Changed: 'out'});
            // (from 2 hours before sunrise: in the time range)
            (await exec('Write(dom.GetObject("TL Changed").CalStartOffset(-7200));')).should.equal('true');
            (await checkRange(0)).should.equal('in');
        });
    });

    describe('saved DOM', function () {
        step('should keep the limits after a restart', async function () {
            this.timeout(120_000);
            await start(date + ' 12:00:00 CEST');
            propertyId = await createTimer('TL Saved', day({
                CalStartEarliest: hm(6, 30), CalStartLatest: hm(7), CalEndEarliest: hm(20), CalEndLatest: hm(22), CalEndAtSunrise: true
            }));
            const untouched = await createTimer('TL Untouched', night());
            // (time modules are saved with the programs using them)
            const id = await exec(programScript({
                name: 'TL Saved',
                rules: [{conditions: [[{timer: propertyId}], [{timer: untouched}]], destinations: [{script: 'WriteLine("saved");'}]}]
            }));
            Number(id).should.be.above(0, 'program not created: ' + id);
            await exec('system.Save();');
            await start(date + ' 12:00:00 CEST', false);
            const tm = object(propertyId);
            (await exec(`Write(${tm}.CalStartEarliest() # "|" # ${tm}.CalStartLatest() # "|" # ${tm}.CalEndEarliest() # "|" # ${tm}.CalEndLatest() # "|" # ${tm}.CalEndAtSunrise());`))
                .should.equal(`${hm(6, 30)}|${hm(7)}|${hm(20)}|${hm(22)}|true`);
            // (a time module without limits)
            const other = object(untouched);
            (await exec(`Write(${other}.CalStartEarliest() # "|" # ${other}.CalStartLatest() # "|" # ${other}.CalEndEarliest() # "|" # ${other}.CalEndLatest() # "|" # ${other}.CalEndAtSunrise());`))
                .should.equal('-1|-1|-1|-1|false');
        });
    });

    describe('cleanup', function () {
        step('should still run ReGaHss [' + regaLabel + ']', function () {
            instance.running.should.be.true('ReGaHss is not running anymore, last log lines:\n' + instance.tail(20));
        });
    });

    after(async function () {
        this.timeout(30_000);
        if (instance) {
            await instance.stop();
        }
    });
});
