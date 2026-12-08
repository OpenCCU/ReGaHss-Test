/* global describe, step, before, after */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop */

// Value changes right after the start of ReGaHss: as soon as its HTTP server
// accepts requests, a script setting a system variable has to trigger the
// programs depending on it. Before, the HTTP server was started before the
// threads processing the value changes had registered for them, and a value
// change in between was lost (seen as a program not executed in
// 17-object-model.js with the ASan build).
// The test restarts ReGaHss with its saved regadom several times and sets the
// system variable as soon as the HTTP server accepts connections (retried
// while the connection is refused, without waiting for its log line "HTTP
// server started successfully", which is read too late to hit the time before
// the registration).

const {
    regaLabel,
    ReGaInstance,
    requireRegaVersion
} = require('../lib/helper.js');
const {programScript} = require('../lib/program-builder.js');

require('should');

const sleep = ms => new Promise(resolve => {
    setTimeout(resolve, ms);
});

// number of restarts
const restarts = 5;

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    let instance = null;

    const exec = async script => {
        const result = await instance.exec(script);
        return result.output;
    };

    const value = name => exec(`Write(dom.GetObject("${name}").Value());`);

    // starts ReGaHss, executes the script as soon as its HTTP server accepts
    // connections (retried while the connection is refused, without waiting for its log
    // line) and waits until it is ready
    const start = async (copyRegadom = true, script = '') => {
        if (instance) {
            await instance.stop();
        }

        instance = new ReGaInstance({name: 'startup-value-events'});
        instance.copyRegadom = copyRegadom;
        const state = {done: false, failure: null};
        const ready = instance.start({testFile: __filename}).then(() => instance.ready());
        // (a failed start, e.g. ReGaHss exited, ends the retries below at once)
        ready.catch(error => {
            state.failure = error;
        });
        if (script) {
            const deadline = Date.now() + 60_000;
            while (!state.done) {
                if (state.failure) {
                    throw state.failure;
                }

                try {
                    await instance.exec(script);
                    state.done = true;
                } catch (error) {
                    // (retried only if the connection was refused, i.e. the script was
                    // not executed: executing it again after another error, e.g. a lost
                    // response, could trigger the program again and hide a lost change)
                    if (error.code !== 'ECONNREFUSED' || Date.now() > deadline) {
                        throw error;
                    }

                    await sleep(2);
                }
            }
        }

        await ready;
    };

    // fixed in ReGaHss R1.00.0388.0284
    before(function () {
        requireRegaVersion(this, 'R1.00.0388.0284');
    });

    describe('init', function () {
        step('should create a program triggered by a system variable and save it', async function () {
            this.timeout(120_000);
            await start();
            await instance.waitFor(/ReGa entering normal operation/);
            await exec(`
object list = dom.GetObject(ID_SYSTEM_VARIABLES);
object sv = dom.CreateObject(OT_VARDP, "SU Trigger");
list.Add(sv.ID());
sv.ValueType(ivtFloat);
sv.ValueSubType(istGeneric);
sv.ValueMin(0);
sv.ValueMax(1000);
sv.State(0);
sv = dom.CreateObject(OT_VARDP, "SU Result");
list.Add(sv.ID());
sv.ValueType(ivtFloat);
sv.ValueSubType(istGeneric);
sv.ValueMin(0);
sv.ValueMax(1000);
sv.State(0);
`);
            const id = await exec(programScript({
                name: 'SU Program',
                rules: [{
                    conditions: [[{
                        sysvar: 'SU Trigger', compare: '>', value: 0, trigger: 'update'
                    }]],
                    destinations: [{script: 'dom.GetObject("SU Result").State(dom.GetObject("SU Trigger").Value());'}]
                }]
            }));
            Number(id).should.be.above(0, 'program not created: ' + id);
            const saved = await exec('Write(system.Save());');
            saved.should.equal('true');
        });
    });

    describe('restarts', function () {
        for (let index = 1; index <= restarts; index++) {
            step('should trigger the program by a system variable set right after start ' + index, async function () {
                this.timeout(120_000);
                // (at once: as soon as the HTTP server accepts requests)
                await start(false, `dom.GetObject("SU Trigger").State(${index});`);
                let result = await value('SU Result');
                const deadline = Date.now() + 10_000;
                while (Number(result) !== index && Date.now() < deadline) {
                    await sleep(100);
                    result = await value('SU Result');
                }

                Number(result).should.equal(index, 'SU Result after setting SU Trigger to ' + index + ' right after start ' + index);
            });
        }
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
