/* global describe, step, before, after */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, unicorn/no-await-expression-member */

// Tests that a time module is triggered if the timers are updated in the
// second it is due (e.g. by dom.RTUpdate(), by saving, activating or
// deactivating a program with a time module or by a repeated alarm message):
// the timer thread then built its timer list again without triggering the due
// timers, and the new list only contains the times after the current time, so
// that e.g. a program triggered daily at a point of time was not executed on
// that day and a periodic one lost a cycle.
// see https://github.com/OpenCCU/OpenCCU/issues/4809

const {
    regaLabel,
    requireRegaVersion,
    reportWarning,
    ReGaInstance
} = require('../lib/helper.js');
const {programScript, timerScript} = require('../lib/program-builder.js');

require('should');

const sleep = ms => new Promise(resolve => {
    setTimeout(resolve, ms);
});

// period of the time module in seconds and number of its trigger times at
// which the timers are updated
const period = 10;
const rounds = 4;

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    let instance = null;
    // trigger times (ReGaHss time in seconds) at which the timers were updated
    const dueTimes = [];
    // number of updates of the timers which triggered a due timer
    let triggeredOnUpdate = 0;

    const exec = async script => (await instance.exec(script)).output;
    const now = async () => Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger());'));
    const executed = async () => (await exec('Write(dom.GetObject("TR Executed").Value());')).split(';').filter(Boolean).map(Number);

    before(function () {
        requireRegaVersion(this, 'R1.00.0388.0273');
    });

    describe('init', function () {
        step('should start ReGaHss [' + regaLabel + ']', async function () {
            this.timeout(60_000);
            instance = new ReGaInstance({name: 'timer-reinit'});
            await instance.start({testFile: __filename});
            await instance.ready();
            await instance.waitFor(/ReGa entering normal operation/);
            instance.log.tap(line => {
                if (/Timer trigger count = \d+ \(before reinitialization\)/.test(line)) {
                    triggeredOnUpdate++;
                }
            });
        });

        step('should create a program with a periodic time module', async function () {
            this.timeout(30_000);
            await exec(`
object sv = dom.CreateObject(OT_VARDP, "TR Executed");
dom.GetObject(ID_SYSTEM_VARIABLES).Add(sv.ID());
sv.ValueType(ivtString);
sv.ValueSubType(istChar8859);
sv.State("");
dom.RTUpdate(0);
`);
            // (every 10 seconds, at the seconds 0, 10, ... of a minute, from 10
            // minutes ago for an hour)
            const begin = (Math.floor((await now()) / period) * period) - 600;
            const day = await exec(`time t = (${begin}).ToTime(); Write("2007-01-01 " # t.Format("%H:%M:%S"));`);
            const timer = Number(await exec(timerScript({
                name: 'TR Periodic', type: 'periodic', time: day, period, properties: {CalDuration: 3600}
            })));
            timer.should.be.above(0, 'time module not created');
            const id = await exec(programScript({
                name: 'TR Program',
                rules: [{
                    conditions: [[{timer, trigger: 'update'}]],
                    destinations: [{script: 'object sv = dom.GetObject("TR Executed"); sv.State(sv.Value() # system.Date("%F %T").ToTime().ToInteger() # ";");'}]
                }]
            }));
            Number(id).should.be.above(0, 'program not created: ' + id);
            await exec('dom.RTUpdate(0);');
        });
    });

    describe('update of the timers in the second a time module is due', function () {
        step('should update the timers at ' + rounds + ' trigger times of the time module', async function () {
            this.timeout(((rounds + 3) * period * 1000) + 45_000);
            // difference of the time of ReGaHss (in the seconds of its scripts)
            // to the system time, whole minutes
            const offset = Math.round(((await now()) - (Date.now() / 1000)) / 60) * 60;
            // waits for a time of ReGaHss (in seconds, with fraction)
            const until = time => sleep(Math.max(0, ((time - offset) * 1000) - Date.now()));
            let due = (Math.ceil(((Date.now() / 1000) + offset) / period) + 1) * period;
            for (let round = 0; round < rounds; round++) {
                // The timer thread waits whole seconds from the time it built
                // its timer list: an update 3.4 seconds before the trigger time
                // lets it wake up 0.6 seconds after the begin of the due second ...
                await until(due - 3.4);
                await exec('dom.RTUpdate(2);');
                // ... and the update 0.15 seconds after its begin then reaches
                // the timer thread before it triggered the due time module.
                await until(due + 0.15);
                await exec('dom.RTUpdate(2);');
                dueTimes.push(due);
                due += period;
            }

            // (waits for the execution at a further trigger time without an
            // update, whose destination script may run late on a slow system)
            await until(due + 1);
            const deadline = Date.now() + 15_000;
            while (Date.now() < deadline && !(await executed()).some(time => time >= due)) {
                await sleep(500);
            }
        });

        step('should have executed the program once at each of these trigger times', async function () {
            this.timeout(30_000);
            const times = await executed();
            for (const due of dueTimes) {
                // (its destination script may only run in the next seconds on a slow system)
                const matching = times.filter(time => time >= due && time < due + period);
                matching.length.should.equal(1, `executions for the trigger time ${due}: [${matching}], all: [${times}]`);
                (matching[0] - due).should.be.within(0, 3, `executed at ${matching[0]} instead of ${due}`);
            }
        });

        step('should have executed the program once at the trigger times without an update', async function () {
            this.timeout(30_000);
            const times = await executed();
            const first = dueTimes[0] - period;
            const last = dueTimes.at(-1) + period;
            for (const due of [first, last]) {
                const matching = times.filter(time => time >= due && time < due + period);
                matching.length.should.equal(1, `executions for the trigger time ${due}: [${matching}], all: [${times}]`);
            }

            // The updates only test the fix if they reach the timer thread
            // before it woke up for the due time module, which a slow system
            // (e.g. an emulated ReGaHss) may not achieve.
            if (triggeredOnUpdate === 0) {
                reportWarning('35-timer-reinit.js [' + regaLabel + ']: no update of the timers reached the timer thread before it triggered the due time module, the fix was not tested');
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
