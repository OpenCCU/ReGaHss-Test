/* global describe, step, after */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, unicorn/no-await-expression-member */

// Tests the seconds of the times of the time modules: the WebUI time module
// dialog sets the time of the day of a point of time and the begin and the
// end of a time range to the second (tm.Time("2007-01-01 hh:mm:ss") and
// tm.CalDuration(seconds)), e.g. to spread time modules which would trigger
// at the same full minute, and the intervals of a periodic time module start
// at the begin of its time range.
// see https://github.com/OpenCCU/OpenCCU/issues/4810

const {
    regaLabel,
    ReGaInstance
} = require('../lib/helper.js');
const {programScript, timerScript} = require('../lib/program-builder.js');

require('should');

const sleep = ms => new Promise(resolve => {
    setTimeout(resolve, ms);
});

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    let instance = null;

    const exec = async script => (await instance.exec(script)).output;
    const object = id => `dom.GetObject(${id})`;
    const now = async () => Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger());'));
    // Next() of a time module in seconds
    const next = async id => Number(await exec(`Write(${object(id)}.Next().ToInteger());`));
    // creates a time module and returns its ID
    const createTimer = async (name, timer) => {
        const id = Number(await exec(timerScript({name, ...timer})));
        id.should.be.above(0, 'time module ' + name + ' not created');
        return id;
    };

    // a time the given seconds from now, moved to a second which is not 0
    // (not at a full minute), and its time of the day as time of a time module
    const timeFromNow = async seconds => {
        let time = (await now()) + seconds;
        if (time % 60 === 0) {
            time += 17;
        }

        return {time, day: await exec(`time t = (${time}).ToTime(); Write("2007-01-01 " # t.Format("%H:%M:%S"));`)};
    };

    describe('init', function () {
        step('should start ReGaHss [' + regaLabel + ']', async function () {
            this.timeout(60_000);
            instance = new ReGaInstance({name: 'timer-seconds'});
            await instance.start({testFile: __filename});
            await instance.ready();
            await instance.waitFor(/ReGa entering normal operation/);
        });
    });

    describe('times with seconds', function () {
        step('should keep the seconds of the time of a time module', async function () {
            this.timeout(30_000);
            const id = await createTimer('TS Time', {type: 'daily', time: '2007-01-01 07:30:17', properties: {CalDuration: 1825}});
            (await exec(`Write(${object(id)}.Time() # "|" # ${object(id)}.CalDuration());`)).should.equal('2007-01-01 07:30:17|1825');
        });

        step('should trigger a point of time at its seconds', async function () {
            this.timeout(30_000);
            const {time, day} = await timeFromNow(3600);
            const id = await createTimer('TS Point', {type: 'daily', time: day});
            (await next(id)).should.equal(time);
        });

        step('should begin and end a time range at its seconds', async function () {
            this.timeout(30_000);
            // (a time range which begins later and one which has begun)
            const later = await timeFromNow(3600);
            const id = await createTimer('TS Range Later', {type: 'daily', time: later.day, properties: {CalDuration: 1825}});
            (await next(id)).should.equal(later.time);
            const begun = await timeFromNow(-600);
            const range = await createTimer('TS Range Begun', {type: 'daily', time: begun.day, properties: {CalDuration: 1825}});
            (await next(range)).should.equal(begun.time + 1825);
        });

        step('should trigger a periodic time module limited to a time range from the seconds of its begin', async function () {
            this.timeout(30_000);
            const {time, day} = await timeFromNow(-600);
            const id = await createTimer('TS Periodic', {
                type: 'periodic', time: day, period: 300, properties: {CalDuration: 3600}
            });
            // (the next trigger time after the time of the query)
            const before = await now();
            const nextTime = await next(id);
            const after = await now();
            ((nextTime - time) % 300).should.equal(0, `next ${nextTime}, begin ${time}`);
            nextTime.should.be.within(before + 1, after + 300, `next ${nextTime}, queried from ${before} to ${after}`);
        });
    });

    describe('execution of programs', function () {
        step('should execute the programs at the seconds of their time modules', async function () {
            this.timeout(120_000);
            await exec(`
object list = dom.GetObject(ID_SYSTEM_VARIABLES);
object sv;
string name;
foreach (name, "TS Point Executed\\tTS Periodic Executed") {
  sv = dom.CreateObject(OT_VARDP, name);
  list.Add(sv.ID());
  sv.ValueType(ivtString);
  sv.ValueSubType(istChar8859);
  sv.State("");
}
dom.RTUpdate(0);
`);
            const append = name => `object sv = dom.GetObject("${name}"); sv.State(sv.Value() # system.Date("%F %T").ToTime().ToInteger() # ";");`;
            // (a point of time in 25 seconds and a periodic time module every
            // 20 seconds from 13 seconds ago)
            const point = await timeFromNow(25);
            const periodic = await timeFromNow(-13);
            const timers = {
                'TS Point Executed': {name: 'TS Point Daily', type: 'daily', time: point.day},
                'TS Periodic Executed': {
                    name: 'TS Periodic 20', type: 'periodic', time: periodic.day, period: 20, properties: {CalDuration: 600}
                }
            };
            // (each time module is created right before its program, as the
            // time modules not used by a program are deleted when a program is
            // created; triggered on each update like the WebUI does, a periodic
            // time module is updated with the same value)
            for (const [name, timer] of Object.entries(timers)) {
                const id = await exec(programScript({
                    name: name.replace('Executed', 'Program'),
                    rules: [{conditions: [[{timer: await createTimer(timer.name, timer), trigger: 'update'}]], destinations: [{script: append(name)}]}]
                }));
                Number(id).should.be.above(0, 'program not created: ' + id);
            }

            await exec('dom.RTUpdate(0);');
            const executed = async name => (await exec(`Write(dom.GetObject("${name}").Value());`)).split(';').filter(Boolean).map(Number);
            const deadline = Date.now() + 90_000;
            while (Date.now() < deadline && ((await executed('TS Point Executed')).length === 0 || (await executed('TS Periodic Executed')).length < 2)) {
                await sleep(500);
            }

            // (their destination scripts may only run in the next second on a slow system)
            const pointTimes = await executed('TS Point Executed');
            pointTimes.length.should.equal(1, 'point of time: ' + pointTimes);
            (pointTimes[0] - point.time).should.be.within(0, 2, `executed at ${pointTimes[0]} instead of ${point.time}`);
            const periodicTimes = await executed('TS Periodic Executed');
            periodicTimes.length.should.be.aboveOrEqual(2, 'periodic: ' + periodicTimes);
            // (at consecutive trigger times: begin + 20, + 40, ...)
            const periods = periodicTimes.map(time => Math.floor((time - periodic.time) / 20));
            for (const [index, time] of periodicTimes.entries()) {
                ((time - periodic.time) % 20).should.be.within(0, 2, `executed at ${time}, begin ${periodic.time}`);
                periods[index].should.equal(periods[0] + index, 'periods: ' + periods);
            }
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
