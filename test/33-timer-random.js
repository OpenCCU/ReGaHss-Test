/* global describe, step, before, after */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, unicorn/no-await-expression-member */

// Tests the random offset of time modules (tm.CalRandomOffset(seconds)):
// each trigger time of a time module without duration is moved by a random
// offset between -seconds and +seconds. The offset of a trigger time is the
// same for each computation (also after a restart), computed from the time
// module and its regular trigger time, so that Next() shows the actual next
// trigger time and the programs are executed once at it. Since ReGaHss
// R1.00.0388.0274, each range of a time range is moved as a whole (its begin
// and its end by the same offset), also for the conditions checking it, and
// the offsets also depend on a random value of each time module, so that they
// differ between systems.
// see https://github.com/OpenCCU/OpenCCU/issues/1283

const {
    regaLabel,
    ReGaInstance,
    reportWarning,
    requireRegaVersion
} = require('../lib/helper.js');
const {programScript, timerScript} = require('../lib/program-builder.js');

require('should');

const sleep = ms => new Promise(resolve => {
    setTimeout(resolve, ms);
});

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    let instance = null;
    let dailyTime = null;
    const ids = {};

    const exec = async script => (await instance.exec(script)).output;
    const object = id => `dom.GetObject(${id})`;
    // Next() of a time module in seconds
    const next = async id => Number(await exec(`Write(${object(id)}.Next().ToInteger());`));
    // creates a time module and returns its ID
    const createTimer = async (name, timer, randomOffset) => {
        const id = Number(await exec(timerScript({name, ...timer})));
        id.should.be.above(0, 'time module ' + name + ' not created');
        if (randomOffset !== undefined) {
            (await exec(`Write(${object(id)}.CalRandomOffset(${randomOffset}));`)).should.equal('true');
        }

        return id;
    };

    // time of the day (as time of a daily time module) the given seconds from now
    const timeFromNow = seconds => exec(`time t = (system.Date("%F %T").ToTime().ToInteger() + ${seconds}).ToTime(); Write("2007-01-01 " # t.Format("%H:%M:%S"));`);

    const start = async () => {
        await instance.start({testFile: __filename});
        await instance.ready();
        await instance.waitFor(/ReGa entering normal operation/);
    };

    // added in ReGaHss R1.00.0388.0273
    before(function () {
        requireRegaVersion(this, 'R1.00.0388.0273');
    });

    describe('init', function () {
        step('should start ReGaHss [' + regaLabel + ']', async function () {
            this.timeout(60_000);
            instance = new ReGaInstance({name: 'timer-random'});
            await start();
        });
    });

    describe('CalRandomOffset()', function () {
        step('should set and get the random offset (0 to 86400 seconds)', async function () {
            this.timeout(30_000);
            const id = await createTimer('TR Property', {type: 'daily', time: '2007-01-01 07:30:00'});
            ids.property = id;
            const tm = object(id);
            (await exec(`Write(${tm}.CalRandomOffset());`)).should.equal('0');
            (await exec(`Write(${tm}.CalRandomOffset(600) # "|" # ${tm}.CalRandomOffset());`)).should.equal('true|600');
            const logged = instance.waitFor(/WARNING: CalRandomOffset\(\): -1 is not between 0 and 86400 seconds/, {buffered: false, timeout: 10_000});
            (await exec(`Write(${tm}.CalRandomOffset(-1) # "|" # ${tm}.CalRandomOffset(86401) # "|" # ${tm}.CalRandomOffset());`)).should.equal('false|false|600');
            await logged;
            (await exec(`Write(${tm}.CalRandomOffset(86400) # "|" # ${tm}.CalRandomOffset());`)).should.equal('true|86400');
        });
    });

    describe('Next()', function () {
        step('should move the next trigger time by at most the random offset, the same for each call', async function () {
            this.timeout(60_000);
            // (a time of the day 6 hours from now: the next trigger time is
            // the one of this regular time, also with the offset)
            dailyTime = await timeFromNow(6 * 3600);
            ids.regular = await createTimer('TR Regular', {type: 'daily', time: dailyTime});
            ids.random = [];
            for (let i = 0; i < 20; i++) {
                ids.random.push(await createTimer('TR Random ' + i, {type: 'daily', time: dailyTime}, 1800));
            }

            await exec('dom.RTUpdate(0);');
            const regular = await next(ids.regular);
            const offsets = [];
            for (const id of ids.random) {
                const offset = (await next(id)) - regular;
                offset.should.be.within(-1800, 1800);
                (await next(id)).should.equal(regular + offset, 'Next() changed');
                offsets.push(offset);
            }

            // (different offsets of the time modules, earlier and later)
            new Set(offsets).size.should.be.above(1, 'offsets: ' + offsets);
            offsets.some(offset => offset < 0).should.be.true('offsets: ' + offsets);
            offsets.some(offset => offset > 0).should.be.true('offsets: ' + offsets);
            ids.offset = offsets[0];
        });

        step('should not move the trigger times without random offset', async function () {
            this.timeout(30_000);
            (await exec(`Write(${object(ids.regular)}.Next().Format("%H:%M:%S"));`)).should.equal(dailyTime.slice(11));
            (await exec(`object tm = ${object(ids.random[1])}; tm.CalRandomOffset(0); Write(tm.Next().Format("%H:%M:%S")); tm.CalRandomOffset(1800);`)).should.equal(dailyTime.slice(11));
        });

        step('should move the begin of a time range by at most the random offset', async function () {
            this.timeout(30_000);
            // (not moved before ReGaHss R1.00.0388.0274)
            const range = await createTimer('TR Range', {type: 'daily', time: dailyTime, properties: {CalDuration: 3600}}, 1800);
            await exec('dom.RTUpdate(0);');
            ((await next(range)) - (await next(ids.regular))).should.be.within(-1800, 1800);
        });

        step('should move the trigger times of a periodic time module', async function () {
            this.timeout(30_000);
            const regular = await createTimer('TR Periodic Regular', {type: 'periodic', period: 300});
            const random = await createTimer('TR Periodic Random', {type: 'periodic', period: 300}, 60);
            await exec('dom.RTUpdate(0);');
            const now = Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger());'));
            const nextRegular = await next(regular);
            const nextRandom = await next(random);
            // (if the next regular time is moved before now, the next trigger
            // time is the one of the regular time after it, at most
            // now + 60 + 300 + 60)
            nextRandom.should.be.within(now, now + 300 + (2 * 60));
            // (the next regular time or one 300 seconds before or after it)
            [-300, 0, 300].some(period => Math.abs(nextRandom - (nextRegular + period)) <= 60).should.be.true(`${nextRandom} ${nextRegular}`);
            (await next(random)).should.equal(nextRandom, 'Next() changed');
        });
    });

    describe('saved DOM', function () {
        step('should keep the random offset and the trigger times after a restart', async function () {
            this.timeout(90_000);
            // (time modules are saved with the programs using them)
            const id = await exec(programScript({
                name: 'TR Saved',
                rules: [{conditions: [[{timer: ids.random[0]}], [{timer: ids.property}]], destinations: [{script: 'WriteLine("saved");'}]}]
            }));
            Number(id).should.be.above(0, 'program not created: ' + id);
            await exec('dom.RTUpdate(0);');
            const before = await next(ids.random[0]);
            await exec('system.Save();');
            await instance.stop();
            instance.copyRegadom = false;
            await start();
            (await exec(`Write(${object(ids.random[0])}.CalRandomOffset() # "|" # ${object(ids.property)}.CalRandomOffset());`)).should.equal('1800|86400');
            (await next(ids.random[0])).should.equal(before);
        });
    });

    describe('execution of programs', function () {
        step('should execute a program once at the trigger time with the random offset', async function () {
            this.timeout(120_000);
            await exec(`
object list = dom.GetObject(ID_SYSTEM_VARIABLES);
object sv = dom.CreateObject(OT_VARDP, "TR Executed");
list.Add(sv.ID());
sv.ValueType(ivtString);
sv.ValueSubType(istChar8859);
sv.State("");
sv = dom.CreateObject(OT_VARDP, "TR Count");
list.Add(sv.ID());
sv.ValueType(ivtFloat);
sv.ValueSubType(istGeneric);
sv.ValueMin(0);
sv.ValueMax(1000);
sv.State(0);
dom.RTUpdate(0);
`);
            // (a daily time module 30 seconds from now, moved by -10 to +10 seconds)
            const nominal = Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger() + 30);'));
            const time = await exec(`time t = (${nominal}).ToTime(); Write("2007-01-01 " # t.Format("%H:%M:%S"));`);
            const timer = await createTimer('TR Daily', {type: 'daily', time}, 10);
            const id = await exec(programScript({
                name: 'TR Program',
                rules: [{
                    conditions: [[{timer}]],
                    destinations: [{script: 'dom.GetObject("TR Executed").State(system.Date("%F %T").ToTime().ToInteger() # ""); object c = dom.GetObject("TR Count"); c.State(c.Value() + 1);'}]
                }]
            }));
            Number(id).should.be.above(0, 'program not created: ' + id);
            await exec('dom.RTUpdate(0);');
            const expected = await next(timer);
            const now = Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger());'));
            (expected - now).should.be.within(15, 45);
            const deadline = Date.now() + ((expected - now + 20) * 1000);
            let executed = '';
            while (executed === '' && Date.now() < deadline) {
                await sleep(200);
                executed = await exec('Write(dom.GetObject("TR Executed").Value());');
            }

            executed.should.not.equal('', 'program not executed');
            // (its destination script may only run in the next second on a slow system)
            (Number(executed) - expected).should.be.within(0, 2, `executed at ${executed} instead of ${expected}`);
            // (executed once: also not again at its regular time, so wait until
            // after the latest possible trigger time and the execution tolerance)
            while (Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger());')) < nominal + 10 + 2) {
                await sleep(500);
            }

            (await exec('Write(dom.GetObject("TR Count").Value());')).should.equal('1.000000');
        });
    });

    describe('time ranges', function () {
        // added in ReGaHss R1.00.0388.0274
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0274');
        });

        // (after the other tests: the time modules not used by a program are
        // deleted when a program is created)
        step('should move the begins of the time ranges by different random offsets, the same for each call', async function () {
            this.timeout(60_000);
            const regularRange = await createTimer('TR Range Regular', {type: 'daily', time: dailyTime, properties: {CalDuration: 3600}});
            const ranges = [];
            for (let i = 0; i < 20; i++) {
                ranges.push(await createTimer('TR Range Begin ' + i, {type: 'daily', time: dailyTime, properties: {CalDuration: 3600}}, 1800));
            }

            await exec('dom.RTUpdate(0);');
            const regular = await next(regularRange);
            (await exec(`Write(${object(regularRange)}.Next().Format("%H:%M:%S"));`)).should.equal(dailyTime.slice(11));
            const offsets = [];
            for (const id of ranges) {
                const offset = (await next(id)) - regular;
                offset.should.be.within(-1800, 1800);
                (await next(id)).should.equal(regular + offset, 'Next() changed');
                offsets.push(offset);
            }

            new Set(offsets).size.should.be.above(1, 'offsets: ' + offsets);
            offsets.some(offset => offset < 0).should.be.true('offsets: ' + offsets);
            offsets.some(offset => offset > 0).should.be.true('offsets: ' + offsets);
        });

        step('should check the conditions with the moved time ranges', async function () {
            this.timeout(180_000);
            await exec(`
object list = dom.GetObject(ID_SYSTEM_VARIABLES);
object sv = dom.CreateObject(OT_VARDP, "TR In Range");
list.Add(sv.ID());
sv.ValueType(ivtString);
sv.ValueSubType(istChar8859);
sv.State("");
sv = dom.CreateObject(OT_VARDP, "TR Check Trigger");
list.Add(sv.ID());
sv.ValueType(ivtFloat);
sv.ValueSubType(istGeneric);
sv.ValueMin(0);
sv.ValueMax(1000);
sv.State(0);
dom.RTUpdate(0);
`);
            // (regular ranges from 300 seconds ago for 4000 seconds, moved by
            // -1800 to +1800 seconds: each moved range ends in more than 1800
            // seconds and has begun if its offset is at most 300 seconds, so
            // the next trigger time is its moved end if it has begun and its
            // moved begin (within 1500 seconds) if not)
            const begin = Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger() - 300);'));
            const time = await exec(`time t = (${begin}).ToTime(); Write("2007-01-01 " # t.Format("%H:%M:%S"));`);
            const checks = [];
            for (let i = 0; i < 20; i++) {
                const timer = await createTimer('TR Range Check ' + i, {type: 'daily', time, properties: {CalDuration: 4000}}, 1800);
                // (executed by setting the trigger to i + 1: "in" if the time
                // module is in its time range, "out" if not)
                const trigger = {sysvar: 'TR Check Trigger', value: i + 1};
                const id = await exec(programScript({
                    name: 'TR Range Check ' + i,
                    rules: [
                        {conditions: [[{...trigger, trigger: 'update'}, {timer, trigger: 'check'}]], destinations: [{script: 'dom.GetObject("TR In Range").State("in");'}]},
                        {conditions: [[{...trigger, trigger: 'check'}]], destinations: [{script: 'dom.GetObject("TR In Range").State("out");'}]}
                    ]
                }));
                Number(id).should.be.above(0, 'program not created: ' + id);
                checks.push({timer, value: i + 1});
            }

            await exec('dom.RTUpdate(0);');
            const states = [];
            for (const {timer, value} of checks) {
                const now = Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger());'));
                const nextTime = await next(timer);
                const inRange = nextTime - now > 1500;
                const offset = nextTime - (inRange ? begin + 4000 : begin);
                offset.should.be.within(-1800, 1800);
                await exec(`dom.GetObject("TR In Range").State(""); dom.GetObject("TR Check Trigger").State(${value});`);
                let state = '';
                const deadline = Date.now() + 5000;
                while (state === '' && Date.now() < deadline) {
                    await sleep(50);
                    state = await exec('Write(dom.GetObject("TR In Range").Value());');
                }

                state.should.match(/^(in|out)$/, `offset ${offset}: no result`);
                // (not if the moved begin is while the condition is checked)
                const after = Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger());'));
                if (begin + offset < now - 1 || begin + offset > after + 1) {
                    state.should.equal(inRange ? 'in' : 'out', `offset ${offset}`);
                    states.push(state);
                }
            }

            // (also time ranges which have not begun yet although their regular range has)
            states.should.containEql('in');
            states.should.containEql('out');
        });

        step('should execute a program at the moved begin and end of a time range', async function () {
            this.timeout(180_000);
            await exec(`
object list = dom.GetObject(ID_SYSTEM_VARIABLES);
object sv;
string name;
foreach (name, "TR Range Begun\\tTR Range Ended") {
  sv = dom.CreateObject(OT_VARDP, name);
  list.Add(sv.ID());
  sv.ValueType(ivtString);
  sv.ValueSubType(istChar8859);
  sv.State("");
}
dom.RTUpdate(0);
`);
            // (a daily time range of 30 seconds from 40 seconds from now, moved
            // by -10 to +10 seconds)
            const nominal = Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger() + 40);'));
            const time = await exec(`time t = (${nominal}).ToTime(); Write("2007-01-01 " # t.Format("%H:%M:%S"));`);
            // (a time module moved by more than 2 seconds, so that an execution
            // at the regular begin or end is seen)
            let timer = 0;
            let expectedBegin = nominal;
            for (let i = 0; i < 10 && Math.abs(expectedBegin - nominal) <= 2; i++) {
                timer = await createTimer('TR Range Daily ' + i, {type: 'daily', time, properties: {CalDuration: 30}}, 10);
                expectedBegin = await next(timer);
            }

            Math.abs(expectedBegin - nominal).should.be.within(3, 10);
            const append = name => `object sv = dom.GetObject("${name}"); sv.State(sv.Value() # system.Date("%F %T").ToTime().ToInteger() # ";");`;
            const id = await exec(programScript({
                name: 'TR Range Program',
                rules: [
                    {conditions: [[{timer}]], destinations: [{script: append('TR Range Begun')}]},
                    {destinations: [{script: append('TR Range Ended')}]}
                ]
            }));
            Number(id).should.be.above(0, 'program not created: ' + id);
            await exec('dom.RTUpdate(0);');
            (await next(timer)).should.equal(expectedBegin);
            const waitFor = async (name, expected) => {
                const deadline = Date.now() + ((expected - Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger());')) + 20) * 1000);
                let executed = '';
                while (executed === '' && Date.now() < deadline) {
                    await sleep(200);
                    executed = await exec(`Write(dom.GetObject("${name}").Value());`);
                }

                executed.should.not.equal('', name + ': program not executed');
                // (its destination script may only run in the next second on a slow system)
                (Number(executed.split(';')[0]) - expected).should.be.within(0, 2, `${name}: executed at ${executed} instead of ${expected}`);
            };

            await waitFor('TR Range Begun', expectedBegin);
            while (Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger());')) <= expectedBegin) {
                await sleep(200);
            }

            // (the end is moved by the same offset as the begin)
            const expectedEnd = await next(timer);
            (expectedEnd - expectedBegin).should.equal(30);
            await waitFor('TR Range Ended', expectedEnd);
            // (executed once each: also not at the regular begin or end)
            while (Number(await exec('Write(system.Date("%F %T").ToTime().ToInteger());')) < nominal + 30 + 10 + 2) {
                await sleep(500);
            }

            const count = async name => (await exec(`Write(dom.GetObject("${name}").Value());`)).split(';').length - 1;
            (await count('TR Range Begun')).should.equal(1);
            (await count('TR Range Ended')).should.equal(1);
        });
    });

    describe('timer list built again at a trigger time', function () {
        // fixed in ReGaHss R1.00.0388.0285
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0285');
        });

        // (the timer list is built again at the change of the day and by
        // dom.RTUpdate(), e.g. when a program is saved: a time module whose
        // trigger time with the random offset was the time the list was built
        // again, e.g. 00:00:00 at the change of the day, was not added to it
        // anymore and never triggered again until the list was built again)
        // see https://github.com/OpenCCU/OpenCCU/issues/4889
        step('should trigger a time module again after the timer list was built again at its trigger time', async function () {
            this.timeout(180_000);
            await exec(`
object list = dom.GetObject(ID_SYSTEM_VARIABLES);
object sv = dom.CreateObject(OT_VARDP, "TR Rebuild Executed");
list.Add(sv.ID());
sv.ValueType(ivtString);
sv.ValueSubType(istChar8859);
sv.State("");
dom.RTUpdate(0);
`);
            // (every 20 seconds, moved by -2 to +2 seconds)
            const timer = await createTimer('TR Rebuild Periodic', {type: 'periodic', period: 20}, 2);
            const id = await exec(programScript({
                name: 'TR Rebuild Program',
                rules: [{
                    conditions: [[{timer}]],
                    destinations: [{script: 'object sv = dom.GetObject("TR Rebuild Executed"); sv.State(sv.Value() # system.Date("%F %T").ToTime().ToInteger() # ";");'}]
                }]
            }));
            Number(id).should.be.above(0, 'program not created: ' + id);
            await exec('dom.RTUpdate(0);');
            const nowScript = 'string date = system.Date("%F %T"); integer now = date.ToTime().ToInteger();';
            const executions = async () => (await exec('Write(dom.GetObject("TR Rebuild Executed").Value());')).split(';').filter(Boolean).map(Number);
            // (times at which the timer thread built its list again after a
            // reinitialization: it then logs the time it waits from)
            const rebuilds = new Set();
            let reinitialized = false;
            const untap = instance.log.tap(line => {
                if (/called Reinizialize \[ThreadFunction\(\):iseRTTimer\.cpp/.test(line)) {
                    reinitialized = true;
                    return;
                }

                const match = /Info: timeLastWakedUp \(([^)]+)\) !/.exec(line);
                if (match && reinitialized) {
                    rebuilds.add(match[1]);
                    reinitialized = false;
                }
            });
            // (the next trigger time after the current second: the timer list
            // holds only the trigger times after the second it was built in,
            // so that a trigger time in the second the time module was created
            // in, which Next() still returns in this second, is not in it and
            // is not triggered, as for a program saved in the second of its
            // trigger time; the list must have been built before the trigger
            // time to test building it again at it)
            const nextAfterNow = async () => {
                for (let i = 0; i < 50; i++) {
                    const [expected, now] = (await exec(`${nowScript} Write(${object(timer)}.Next().ToInteger() # "|" # now);`)).split('|').map(Number);
                    expected.should.be.above(0, 'no next trigger time');
                    if (expected > now) {
                        return expected;
                    }

                    await sleep(100);
                }

                throw new Error('no next trigger time after the current second');
            };

            // (the timer list is built again in the second of a trigger time:
            // retried with the next one if the polling missed it or the timer
            // thread built its list in a later second, e.g. on a slow system)
            let trigger = 0;
            try {
                for (let i = 0; i < 5 && trigger === 0; i++) {
                    const expected = await nextAfterNow();
                    let now = 0;
                    let date = '';
                    while (now < expected) {
                        await sleep(50);
                        [now, date] = (await exec(`${nowScript} if (now >= ${expected}) { dom.RTUpdate(0); } Write(now # "|" # date);`)).split('|');
                        now = Number(now);
                    }

                    if (now === expected) {
                        const deadline = Date.now() + 5000;
                        while (!rebuilds.has(date) && Date.now() < deadline) {
                            await sleep(50);
                        }

                        if (rebuilds.has(date)) {
                            trigger = expected;
                        }
                    }
                }
            } finally {
                untap();
            }

            if (trigger === 0) {
                // (the program is then executed at the trigger times as usual)
                reportWarning('33-timer-random.js [' + regaLabel + ']: the timer list was not built again in the second of a trigger time, the fix was not tested');
                return;
            }

            // (executed once at the trigger time, also not again when the list
            // was built again: its destination script may only run some seconds
            // later on a slow system, e.g. with ASan or emulated)
            const around = async () => (await executions()).filter(time => time >= trigger - 2);
            const executedDeadline = Date.now() + 10_000;
            while ((await around()).length === 0 && Date.now() < executedDeadline) {
                await sleep(200);
            }

            await sleep(3000);
            const executedAround = await around();
            executedAround.should.have.length(1, `program executed at [${executedAround.join(', ')}] instead of once at the trigger time ${trigger}`);
            (executedAround[0] - trigger).should.be.within(0, 2);
            // (and at the next trigger time)
            const expected = await next(timer);
            (expected - trigger).should.be.within(16, 24);
            const deadline = Date.now() + ((expected - Number(await exec(`${nowScript} Write(now);`)) + 20) * 1000);
            let executed = [];
            while (executed.length === 0 && Date.now() < deadline) {
                await sleep(200);
                executed = (await executions()).filter(time => time > trigger + 2);
            }

            executed.length.should.be.above(0, 'program not executed anymore after the timer list was built again at its trigger time ' + trigger);
            (executed[0] - expected).should.be.within(0, 2);
        });
    });

    describe('random value of the time modules', function () {
        // added in ReGaHss R1.00.0388.0274
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0274');
        });

        step('should keep the offsets if the random offset is set again', async function () {
            this.timeout(30_000);
            const id = await createTimer('TR Seed', {type: 'daily', time: dailyTime}, 1800);
            await exec('dom.RTUpdate(0);');
            const before = await next(id);
            // (e.g. by saving the time module in the WebUI)
            for (const randomOffset of [1800, 600, 0, 1800]) {
                (await exec(`Write(${object(id)}.CalRandomOffset(${randomOffset}));`)).should.equal('true');
            }

            (await next(id)).should.equal(before);
        });

        step('should give the time modules of another system other offsets', async function () {
            this.timeout(120_000);
            // (the same time modules with the same IDs, created in two systems
            // started with the same regadom)
            const systems = [];
            for (let i = 0; i < 2; i++) {
                await instance.stop();
                instance.copyRegadom = true;
                await start();
                const regular = await createTimer('TR Other Regular', {type: 'daily', time: dailyTime});
                const random = [];
                for (let j = 0; j < 10; j++) {
                    random.push(await createTimer('TR Other ' + j, {type: 'daily', time: dailyTime}, 1800));
                }

                await exec('dom.RTUpdate(0);');
                const regularNext = await next(regular);
                const offsets = [];
                for (const id of random) {
                    offsets.push((await next(id)) - regularNext);
                }

                systems.push({ids: [regular, ...random], offsets});
            }

            systems[1].ids.should.eql(systems[0].ids);
            systems[1].offsets.should.not.eql(systems[0].offsets);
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
