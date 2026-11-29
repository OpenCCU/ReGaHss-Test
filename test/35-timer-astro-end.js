/* global describe, step, before, after */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, unicorn/no-await-expression-member */

// Tests the offset of the end of a time range from sunrise or sunset
// (tm.CalEndOffset(seconds)): a time range from sunrise without duration
// ends at sunset and one from sunset at sunrise of the next day, moved by the
// end offset (-43200 to 43200 seconds), e.g. from 30 minutes before sunset
// until 30 minutes after sunrise. tm.CalStartOffset(seconds) gets and sets
// the offset of the begin likewise as one value (kept as the sun offset type
// and the time of the time module). With a duration, the duration applies
// (from sunrise: until one hour after sunrise, not 30 minutes after sunset).
// ReGaHss runs with a fixed clock in Berlin on 2024-06-15 (sunrise 04:44,
// sunset 21:28 CEST as computed by ReGaHss).
// see https://github.com/OpenCCU/OpenCCU/issues/1245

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

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    let instance = null;
    let sunrise = null;
    let sunset = null;
    const ids = {};

    const exec = async script => (await instance.exec(script)).output;
    const object = id => `dom.GetObject(${id})`;
    // Next() of a time module in seconds
    const next = async id => Number(await exec(`Write(${object(id)}.Next().ToInteger());`));
    // creates a time module and returns its ID
    const createTimer = async (name, timer) => {
        const id = Number(await exec(timerScript({name, ...timer})));
        id.should.be.above(0, 'time module ' + name + ' not created');
        return id;
    };

    // (an offset of 0 minutes to sunrise or sunset, in CET, valid from
    // before the test, as the time range of the night before the begin date
    // is not valid)
    const day = (endOffset, properties = {}) => ({
        type: 'daily', sunOffset: 'afterSunrise', time: '1970-01-01 01:00:00', properties: {Begin: '2024-06-01', ...properties, CalEndOffset: endOffset}
    });
    const night = (endOffset, properties = {}) => ({
        type: 'daily', sunOffset: 'afterSunset', time: '1970-01-01 01:00:00', properties: {Begin: '2024-06-01', ...properties, CalEndOffset: endOffset}
    });

    // starts ReGaHss with a fixed clock in Berlin
    const start = async (fixedTime, copyRegadom = true) => {
        if (instance) {
            await instance.stop();
        }

        instance = new ReGaInstance({name: 'timer-astro-end', fixedTime});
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
object sv = dom.CreateObject(OT_VARDP, "TA In Range");
list.Add(sv.ID());
sv.ValueType(ivtString);
sv.ValueSubType(istChar8859);
sv.State("");
sv = dom.CreateObject(OT_VARDP, "TA Check Trigger");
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
            const trigger = {sysvar: 'TA Check Trigger', value: index + 1};
            const timerId = await createTimer('TA ' + name, timer);
            const id = await exec(programScript({
                name: 'TA Check ' + name,
                rules: [
                    {conditions: [[{...trigger, trigger: 'update'}, {timer: timerId, trigger: 'check'}]], destinations: [{script: 'dom.GetObject("TA In Range").State("in");'}]},
                    {conditions: [[{...trigger, trigger: 'check'}]], destinations: [{script: 'dom.GetObject("TA In Range").State("out");'}]}
                ]
            }));
            Number(id).should.be.above(0, 'program not created: ' + id);
            await exec('dom.RTUpdate(0);');
            // (initializes the time module, which the timer thread may not have
            // done yet after dom.RTUpdate())
            await next(timerId);
            await exec(`dom.GetObject("TA In Range").State(""); dom.GetObject("TA Check Trigger").State(${index + 1});`);
            let state = '';
            const deadline = Date.now() + 5000;
            while (state === '' && Date.now() < deadline) {
                await sleep(50);
                state = await exec('Write(dom.GetObject("TA In Range").Value());');
            }

            states[name] = state;
        }

        return states;
    };

    // added in ReGaHss R1.00.0388.0275
    before(function () {
        // libfaketime (fixed clock) and a preloaded sanitizer runtime (ASan)
        // deadlock at the start of ReGaHss, thus the tests are skipped
        // (reported as pending) there like the other time based tests (see
        // initTest())
        if (regaPreload) {
            return this.skip();
        }

        requireRegaVersion(this, 'R1.00.0388.0275');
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

    describe('CalEndOffset()', function () {
        step('should set and get the end offset (-43200 to 43200 seconds)', async function () {
            this.timeout(30_000);
            const id = await createTimer('TA Property', day(0));
            ids.property = id;
            const tm = object(id);
            (await exec(`Write(${tm}.CalEndOffset());`)).should.equal('0');
            (await exec(`Write(${tm}.CalEndOffset(1800) # "|" # ${tm}.CalEndOffset());`)).should.equal('true|1800');
            (await exec(`Write(${tm}.CalEndOffset(-1800) # "|" # ${tm}.CalEndOffset());`)).should.equal('true|-1800');
            const logged = instance.waitFor(/WARNING: CalEndOffset\(\): 43201 is not between -43200 and 43200 seconds/, {buffered: false, timeout: 10_000});
            (await exec(`Write(${tm}.CalEndOffset(43201) # "|" # ${tm}.CalEndOffset(-43201) # "|" # ${tm}.CalEndOffset());`)).should.equal('false|false|-1800');
            await logged;
            (await exec(`Write(${tm}.CalEndOffset(43200) # "|" # ${tm}.CalEndOffset(-43200) # "|" # ${tm}.CalEndOffset());`)).should.equal('true|true|-43200');
        });
    });

    describe('CalStartOffset()', function () {
        step('should get and set the offset of the begin as one value', async function () {
            this.timeout(30_000);
            const id = await createTimer('TA Start', day(0));
            const tm = object(id);
            const state = async () => exec(`Write(${tm}.CalStartOffset() # "|" # ${tm}.SunOffsetType() # "|" # ${tm}.TimeSeconds());`);
            // (the sun offset type and the time (its seconds) are set accordingly)
            (await exec(`Write(${tm}.CalStartOffset(-1800));`)).should.equal('true');
            (await state()).should.equal('-1800|2|1800');
            (await exec(`Write(${tm}.CalStartOffset(900));`)).should.equal('true');
            (await state()).should.equal('900|3|900');
            (await exec(`Write(${tm}.CalStartOffset(0));`)).should.equal('true');
            (await state()).should.equal('0|1|0');
            (await exec(`Write(${tm}.SunOffsetType(sotBeforeSunrise) # ${tm}.TimeSeconds(600) # "|" # ${tm}.CalStartOffset());`)).should.equal('truetrue|-600');
            // (sunset is kept for a time range from sunset)
            const nightId = await createTimer('TA Start Night', night(0));
            (await exec(`Write(${object(nightId)}.CalStartOffset(-600) # "|" # ${object(nightId)}.SunOffsetType() # "|" # ${object(nightId)}.CalStartOffset(60) # "|" # ${object(nightId)}.SunOffsetType());`)).should.equal('true|5|true|6');
            // (not for a time module without sunrise or sunset or out of range)
            const fixed = await createTimer('TA Start Fixed', {type: 'daily', time: '2007-01-01 07:30:00'});
            const logged = instance.waitFor(/WARNING: CalStartOffset\(\): the time module is not from sunrise or sunset/, {buffered: false, timeout: 10_000});
            (await exec(`Write(${object(fixed)}.CalStartOffset(60) # "|" # ${object(fixed)}.CalStartOffset() # "|" # ${object(fixed)}.TimeSeconds());`)).should.equal('false|0|' + (await exec(`Write(${object(fixed)}.TimeSeconds());`)));
            await logged;
            (await exec(`Write(${tm}.CalStartOffset(43201) # "|" # ${tm}.CalStartOffset(-43201) # "|" # ${tm}.CalStartOffset());`)).should.equal('false|false|-600');
        });

        step('should move the begin of a time range from sunset by the offset of the begin', async function () {
            this.timeout(30_000);
            // (at noon before the time range: the next trigger time is its begin)
            const regular = await next(await createTimer('TA Start Regular', night(0)));
            const earlier = await createTimer('TA Start Earlier', night(0));
            (await exec(`Write(${object(earlier)}.CalStartOffset(-1800));`)).should.equal('true');
            (await next(earlier)).should.equal(regular - 1800);
        });
    });

    describe('Next()', function () {
        step('should end a time range from sunrise at sunset moved by the end offset', async function () {
            this.timeout(30_000);
            // (at noon in the time range: the next trigger time is its end)
            const regular = await next(await createTimer('TA Day', day(0)));
            (await exec(`time t = (${regular}).ToTime(); Write(t.Format("%F %H:%M:%S"));`)).should.equal(date + ' ' + sunset);
            (await next(await createTimer('TA Day Later', day(1800)))).should.equal(regular + 1800);
            (await next(await createTimer('TA Day Earlier', day(-1800)))).should.equal(regular - 1800);
        });

        step('should not move the begin of a time range from sunset by the end offset', async function () {
            this.timeout(30_000);
            // (at noon before the time range: the next trigger time is its begin)
            const regular = await next(await createTimer('TA Night', night(0)));
            (await exec(`time t = (${regular}).ToTime(); Write(t.Format("%F %H:%M:%S"));`)).should.equal(date + ' ' + sunset);
            (await next(await createTimer('TA Night Later', night(1800)))).should.equal(regular);
        });
    });

    describe('saved DOM', function () {
        step('should keep the end offset after a restart', async function () {
            this.timeout(90_000);
            // (time modules are saved with the programs using them)
            const id = await exec(programScript({
                name: 'TA Saved',
                rules: [{conditions: [[{timer: ids.property}]], destinations: [{script: 'WriteLine("saved");'}]}]
            }));
            Number(id).should.be.above(0, 'program not created: ' + id);
            await exec('system.Save();');
            await start(date + ' 12:00:00 CEST', false);
            (await exec(`Write(${object(ids.property)}.CalEndOffset());`)).should.equal('-43200');
        });
    });

    describe('conditions', function () {
        step('should check a time range from sunrise with its moved end (15 minutes after sunset)', async function () {
            this.timeout(120_000);
            const time = await exec(`time t = ("${date} ${sunset}").ToTime().ToInteger() + 900; Write(t.ToTime().Format("%F %H:%M:%S"));`);
            await start(time + ' CEST');
            (await inRange({
                Regular: day(0), Later: day(1800), Earlier: day(-1800), Duration: day(1800, {CalDuration: 3600})
            })).should.eql({
                Regular: 'out', Later: 'in', Earlier: 'out', Duration: 'out'
            });
        });

        step('should check a time range from sunset with its moved end (15 minutes after sunrise of the next day)', async function () {
            this.timeout(120_000);
            // (sunrise of the next day is at most one minute earlier)
            const time = await exec(`time t = ("${nextDate} ${sunrise}").ToTime().ToInteger() + 900; Write(t.ToTime().Format("%F %H:%M:%S"));`);
            await start(time + ' CEST');
            (await inRange({
                Regular: night(0), Later: night(1800), Earlier: night(-1800)
            })).should.eql({Regular: 'out', Later: 'in', Earlier: 'out'});
            // (the next trigger time of the later one is its end)
            const sunriseToday = await exec('Write(system.SunriseTime("%H:%M:%S"));');
            const end = Number(await exec(`Write(("${nextDate} ${sunriseToday}").ToTime().ToInteger() + 1800);`));
            (await next(Number(await exec('Write(dom.GetObject("TA Later").ID());')))).should.equal(end);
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
